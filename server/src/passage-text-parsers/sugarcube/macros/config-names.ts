/**
 * Macro names' locations in T3LT config files.
 */

import { TextEdit } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";
import * as YAML from "yaml";

import { ConfigFileText } from "../../types";
import { isYamlMacroConfig } from "./custom";

/**
 * Why a macro can't be renamed in a config:
 *
 * - `unreadable`: there's no text, so there's no telling if it has the name.
 * - `unparsable`: it has the old name, but isn't valid YAML or JSON.
 * - `indirect`: a YAML merge or alias shares the old name, so changing it in
 *   one place would change something else or miss something.
 * - `key-taken`: another macro has the new name as its key.
 */
export type MacroConfigProblem =
    "unreadable" | "unparsable" | "indirect" | "key-taken";

export interface MacroConfigRename {
    /** Whether the config declares a macro with the old name. */
    declaresOld: boolean;
    /** Whether the config declares a macro with the new name. */
    declaresNew: boolean;
    /** Whether the config can't be parsed, but has the new name in its text. */
    mayDeclareNew: boolean;
    /** Edits that rename the macro in the config. */
    edits: TextEdit[];
    /** Why the edits can't be used, if they can't. */
    problem?: MacroConfigProblem;
}

/**
 * A YAML node and whether we got to it indirectly through a merge or alias.
 */
interface Found {
    node: unknown;
    indirect: boolean;
}

interface FoundPair {
    key: Found;
    value: Found;
}

/**
 * Parse a config the way loading it does, but keeping positions.
 *
 * @returns The parsed document, or undefined if loading would fail on its syntax.
 */
function parseConfig(
    text: string,
    isYaml: boolean,
): YAML.Document.Parsed | undefined {
    try {
        if (!isYaml) JSON.parse(text);
        const doc = YAML.parseDocument(text, {
            merge: isYaml,
            uniqueKeys: isYaml,
            logLevel: "error",
        });
        if (doc.errors.length > 0) return undefined;
        doc.toJS(); // Throws on bad merges and aliases
        return doc;
    } catch {
        return undefined;
    }
}

function isMergeKey(key: unknown): boolean {
    // The parser turns a merge key's value into a symbol
    return YAML.isScalar(key) && typeof key.value === "symbol";
}

/**
 * Finds nodes in a config, following YAML merges and aliases.
 */
class ConfigReader {
    constructor(private readonly doc: YAML.Document.Parsed) {}

    /**
     * Follow a node that's an alias to what it stands for.
     */
    resolve({ node, indirect }: Found): Found {
        return YAML.isAlias(node)
            ? { node: node.resolve(this.doc), indirect: true }
            : { node, indirect };
    }

    /**
     * Get a scalar's value as a string if it's a string or, for the names that
     * loading a config turns into strings, any scalar.
     */
    text(found: Found, stringsOnly = false): string | undefined {
        const { node } = this.resolve(found);
        if (!YAML.isScalar(node)) return undefined;
        if (typeof node.value === "string") return node.value;
        return stringsOnly ? undefined : String(node.value);
    }

    /**
     * Get a mapping's pairs, including merged ones that it doesn't override.
     */
    pairs(found: Found): FoundPair[] {
        const { node, indirect } = this.resolve(found);
        if (!YAML.isMap(node)) return [];
        const own = node.items.filter((pair) => !isMergeKey(pair.key));
        const pairs: FoundPair[] = own.map(({ key, value }) => ({
            key: { node: key, indirect },
            value: { node: value, indirect },
        }));
        const keys = new Set(pairs.map((pair) => this.text(pair.key)));
        for (const merge of node.items.filter((p) => isMergeKey(p.key))) {
            const source = this.resolve({ node: merge.value, indirect: true });
            const maps = YAML.isSeq(source.node)
                ? source.node.items
                : [source.node];
            for (const map of maps) {
                for (const pair of this.pairs({ node: map, indirect: true })) {
                    const key = this.text(pair.key);
                    if (keys.has(key)) continue; // The first one wins
                    keys.add(key);
                    pairs.push(pair);
                }
            }
        }
        return pairs;
    }

    /**
     * Get the value of a mapping's key.
     */
    get(map: Found, key: string): Found {
        return (
            // The last one wins if JSON repeats a key
            this.pairs(map).findLast((pair) => this.text(pair.key) === key)
                ?.value ?? { node: undefined, indirect: false }
        );
    }

    /**
     * Get a list's entries.
     */
    entries(found: Found): Found[] {
        const { node, indirect } = this.resolve(found);
        return YAML.isSeq(node)
            ? node.items.map((item) => ({ node: item, indirect }))
            : [];
    }
}

/**
 * Would YAML read an unquoted name as something other than that string?
 */
function needsQuotes(name: string, doc: YAML.Document.Parsed): boolean {
    const { version } = doc.directives.yaml;
    return YAML.parseDocument(name, { version }).toJS() !== name;
}

/**
 * Make the edit that replaces a scalar's text and leaves its quotes and comments.
 */
function replaceScalar(
    scalar: YAML.Scalar,
    oldName: string,
    newName: string,
    doc: YAML.Document.Parsed,
    text: TextDocument,
): TextEdit {
    let [start, end] = scalar.range!;
    let replacement = newName;
    switch (scalar.type) {
        case "QUOTE_DOUBLE":
        case "QUOTE_SINGLE":
            start++;
            end--;
            break;
        case "BLOCK_FOLDED":
        case "BLOCK_LITERAL": {
            // Skip the header, which can have a comment
            const source = text.getText();
            start = source.indexOf(oldName, source.indexOf("\n", start));
            end = start + oldName.length;
            break;
        }
        default:
            if (needsQuotes(newName, doc)) replacement = `"${newName}"`;
    }
    return TextEdit.replace(
        { start: text.positionAt(start), end: text.positionAt(end) },
        replacement,
    );
}

/**
 * Rename a macro everywhere a T3LT config file declares or lists it.
 *
 * That's its declared name (its `name` or, without one, its key; both if they're
 * the same) and entries in macros' `children`, `parents` and
 * `deprecatedSuggestions`. Keep this in step with how `t3ltMacrosToMacroInfos`
 * reads names.
 *
 * @param config Config file's current text.
 * @param oldName Macro's current name.
 * @param newName Macro's new name. Must be a valid macro name.
 * @returns The edits, what the config declares, and any problem.
 */
export function renameInMacroConfig(
    config: ConfigFileText,
    oldName: string,
    newName: string,
): MacroConfigRename {
    const ret: MacroConfigRename = {
        declaresOld: false,
        declaresNew: false,
        mayDeclareNew: false,
        edits: [],
    };
    if (config.text === undefined) return { ...ret, problem: "unreadable" };

    const isYaml = isYamlMacroConfig(config.uri);
    const doc = parseConfig(config.text, isYaml);
    if (doc === undefined) {
        // Macro names have only word characters and `-`
        const words = config.text.split(/[^\w-]+/);
        ret.mayDeclareNew = words.includes(newName);
        if (words.includes(oldName)) ret.problem = "unparsable";
        return ret;
    }

    const reader = new ConfigReader(doc);
    const found: Found[] = [];
    const macrosNode = reader.get(
        reader.get({ node: doc.contents, indirect: false }, "sugarcube-2"),
        "macros",
    );
    const macros: { key?: Found; value: Found }[] = [
        ...reader.pairs(macrosNode),
        // Loading a config takes a list of macros with `name`s, too
        ...reader.entries(macrosNode).map((value) => ({ value })),
    ];
    let renamesKey = false;
    for (const { key, value } of macros) {
        const keyText = key && reader.text(key);
        const name = reader.get(value, "name");
        const declared = reader.text(name) ?? keyText;
        if (declared === newName) ret.declaresNew = true;
        if (declared === oldName) {
            ret.declaresOld = true;
            if (reader.text(name) !== undefined) found.push(name);
            if (key && keyText === oldName) {
                found.push(key);
                renamesKey = true;
            }
        }
        found.push(
            ...[
                ...reader
                    .entries(reader.get(value, "children"))
                    .flatMap((child) => [child, reader.get(child, "name")]),
                ...reader.entries(reader.get(value, "parents")),
                ...reader.entries(reader.get(value, "deprecatedSuggestions")),
            ].filter((entry) => reader.text(entry, true) === oldName),
        );
    }

    // Changing an anchored name would change everything that uses the anchor
    const aliased = new Set<unknown>();
    YAML.visit(doc, {
        Alias: (_key, alias) => void aliased.add(alias.resolve(doc)),
    });

    const text = TextDocument.create(config.uri, "yaml", 1, config.text);
    for (const entry of found) {
        const { node, indirect } = reader.resolve(entry);
        if (indirect || aliased.has(node)) {
            return { ...ret, edits: [], problem: "indirect" };
        }
        ret.edits.push(
            replaceScalar(node as YAML.Scalar, oldName, newName, doc, text),
        );
    }
    if (
        renamesKey &&
        newName !== oldName &&
        macros.some(({ key }) => key && reader.text(key) === newName)
    ) {
        ret.problem = "key-taken";
    }
    return ret;
}
