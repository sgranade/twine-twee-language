import {
    DocumentUri,
    Location,
    Position,
    TextEdit,
} from "vscode-languageserver";

import {
    ProjectIndex,
    ProjSymbol,
    References,
    Shorthand,
} from "../../project-index";
import { isIdentifierName } from "../../script-analysis";
import {
    ConfigFileText,
    RenameRefusal,
    refuseInvalidPropertyName,
    refuseRename,
} from "../types";
import {
    audioIdDescriptions,
    audioIdKindOf,
    isAudioId,
} from "./sugarcube-audio";
import {
    allMacros,
    isBuiltInMacro,
    MacroConfigRename,
    renameInMacroConfig,
} from "./macros";
import { getReferencesToSymbolAt } from "./sugarcube-references";
import { isTemplateName } from "./sugarcube-templates";
import { isStoryMacroEndTag } from "./sugarcube-macro-containment";
import {
    isMacroName,
    isOnlyChildTag,
    storyMacroExists,
} from "./sugarcube-story-macros";
import { OSugarCubeSymbolKind } from "./types";

const variableKinds: readonly number[] = [
    OSugarCubeSymbolKind.Variable,
    OSugarCubeSymbolKind.VariableSet,
];
const propertyKinds: readonly number[] = [
    OSugarCubeSymbolKind.Property,
    OSugarCubeSymbolKind.PropertySet,
];

/**
 * Locations of the names in a story macro's closing tags.
 *
 * @returns The `<</name>>` and the `<<endname>>` locations.
 */
function closingTagLocations(
    name: string,
    index: ProjectIndex,
): { slash: Location[]; end: Location[] } {
    // `<</name>>` is recorded as its own kind, and `<<endname>>` as a use of
    // a widget `endname` (c.f. `isStoryMacroEndTag`)
    const locationsOf = (kind: number, name: string) =>
        index
            .getProjectReferences([kind])
            .filter((ref) => ref.contents === name)
            .flatMap((ref) => ref.locations);
    const endName = `end${name}`;
    return {
        slash: locationsOf(OSugarCubeSymbolKind.StoryMacroClose, name),
        end: isStoryMacroEndTag(endName, index, allMacros())
            ? locationsOf(OSugarCubeSymbolKind.StoryMacro, endName)
            : [],
    };
}

/**
 * A story macro's rename in one T3LT config file.
 */
type ConfigRename = MacroConfigRename & { uri: string };

/**
 * Get a T3LT config file's name to show to the author.
 */
function configName(uri: string): string {
    const name = uri.slice(uri.lastIndexOf("/") + 1);
    try {
        return `\`${decodeURIComponent(name)}\``;
    } catch {
        return `\`${name}\``;
    }
}

/**
 * Say why T3LT config files can't be edited to rename a story macro.
 *
 * @param oldName The story macro's current name.
 * @param newName New name for the story macro.
 * @param configs The rename in each config.
 * @returns Why not, or undefined if they can be edited.
 */
function whyConfigsBlockRename(
    oldName: string,
    newName: string,
    configs: ConfigRename[],
): string | undefined {
    const declaresOld = configs.filter((c) => c.declaresOld);
    const declaresNew = configs.filter((c) => c.declaresNew);
    if (
        newName !== oldName &&
        declaresOld.length > 0 &&
        declaresNew.length > 0
    ) {
        const both = declaresOld.find((c) => c.declaresNew);
        return both !== undefined
            ? `the T3LT config file ${configName(both.uri)} declares both`
            : `the T3LT config file ${configName(declaresOld[0].uri)} declares \`${oldName}\` and ${configName(declaresNew[0].uri)} declares \`${newName}\``;
    }
    for (const { uri, problem } of configs) {
        const config = `the T3LT config file ${configName(uri)}`;
        switch (problem) {
            case "unreadable":
                return `${config} can't be read, and it may have the old name`;
            case "unparsable":
                return `${config} has the old name, but has a syntax error; fix it first`;
            case "indirect":
                return `${config} uses \`${oldName}\` through a YAML merge or alias; rename it there by hand first`;
            case "key-taken":
                return `${config} already has a macro with the key \`${newName}\``;
        }
    }
    const mayDeclareNew = configs.find((c) => c.mayDeclareNew);
    if (declaresOld.length > 0 && mayDeclareNew !== undefined) {
        return `the T3LT config file ${configName(mayDeclareNew.uri)} may declare \`${newName}\`, but has a syntax error; fix it first`;
    }
    return undefined;
}

/**
 * Refuse renaming a story macro to a name SugarCube's `<<widget>>` or
 * `Macro.add` wouldn't take, renaming from an `<<endname>>` closing tag,
 * renaming a custom macro that the story doesn't define, or renaming one whose
 * T3LT config files can't be edited to match. The new name can be one that only
 * a config declares.
 *
 * @param oldName The story macro's current name.
 * @param newName New name for the story macro.
 * @param index Project index.
 * @param configs The rename in each T3LT config file.
 * @returns A refusal, or undefined if the rename can go ahead.
 */
function refuseStoryMacroRename(
    oldName: string,
    newName: string,
    index: ProjectIndex,
    configs: ConfigRename[],
): RenameRefusal | undefined {
    const refuse = (why: string) =>
        refuseRename(`Can't rename \`${oldName}\` to \`${newName}\`: ${why}.`);
    if (isStoryMacroEndTag(oldName, index, allMacros())) {
        const openingName = oldName.slice(3);
        return refuse(
            `\`<<${oldName}>>\` closes \`<<${openingName}>>\`; rename \`${openingName}\` instead`,
        );
    }
    if (
        !storyMacroExists(oldName, index) &&
        configs.some((c) => c.declaresOld)
    ) {
        return refuse(
            `a T3LT config file declares \`<<${oldName}>>\`, but we can't find where the story defines it`,
        );
    }
    if (!isMacroName(newName)) {
        return refuse(
            "a macro name starts with a letter and has only letters, digits, `_` and `-`",
        );
    }
    if (isBuiltInMacro(newName)) {
        return refuse(`\`<<${newName}>>\` is a built-in macro`);
    }
    if (newName !== oldName && storyMacroExists(newName, index)) {
        const what = isOnlyChildTag(newName, index)
            ? "macro or child tag"
            : "macro";
        return refuse(`a ${what} named \`${newName}\` already exists`);
    }
    if (
        closingTagLocations(oldName, index).end.length > 0 &&
        storyMacroExists(`end${newName}`, index)
    ) {
        if (isOnlyChildTag(`end${newName}`, index)) {
            return refuse(
                `its \`<<end${oldName}>>\` closing tags would clash with a macro or child tag named \`end${newName}\``,
            );
        }
        return refuse(
            `its \`<<end${oldName}>>\` closing tags would become uses of the macro \`end${newName}\``,
        );
    }
    const blocked = whyConfigsBlockRename(oldName, newName, configs);
    if (blocked !== undefined) return refuse(blocked);
    return undefined;
}

/**
 * Rename a story macro's definition, its uses, the closing tags of its uses
 * as a container (`<</name>>` and `<<endname>>`), and its T3LT config entries.
 *
 * @param oldName The story macro's current name.
 * @param documentUri Document URI.
 * @param position Cursor position.
 * @param newName New name for the story macro.
 * @param index Project index.
 * @param configs The rename in each T3LT config file.
 * @returns Generated renames, or undefined if renames aren't possible.
 */
function renameStoryMacro(
    oldName: string,
    documentUri: string,
    position: Position,
    newName: string,
    index: ProjectIndex,
    configs: ConfigRename[],
): { [uri: DocumentUri]: TextEdit[] } | undefined {
    const locations = getReferencesToSymbolAt(
        documentUri,
        position,
        index,
        true,
    );
    if (locations === undefined) return undefined;

    const changes: { [uri: DocumentUri]: TextEdit[] } = {};
    const add = (location: Location, replacement: string) => {
        (changes[location.uri] ??= []).push(
            TextEdit.replace(location.range, replacement),
        );
    };
    const closingTags = closingTagLocations(oldName, index);
    for (const location of [...locations, ...closingTags.slash]) {
        add(location, newName);
    }
    for (const location of closingTags.end) add(location, `end${newName}`);
    for (const { uri, edits } of configs) {
        if (edits.length > 0) changes[uri] = edits;
    }

    return changes;
}

/**
 * Does renaming the symbol at a position need the T3LT config files' text?
 *
 * @param documentUri Document URI.
 * @param position Cursor position.
 * @param index Project index.
 */
export function renameNeedsConfigs(
    documentUri: string,
    position: Position,
    index: ProjectIndex,
): boolean {
    const symbol =
        index.getReferenceAt(documentUri, position) ??
        index.getDefinitionAt(documentUri, position);
    return symbol?.kind === OSugarCubeSymbolKind.StoryMacro;
}

/**
 * Rename every occurrence of a variable or property.
 *
 * @param symbol Symbol being renamed.
 * @param documentUri Document URI.
 * @param position Cursor position.
 * @param index Project index.
 * @param kinds Kinds of the symbol's references.
 * @param replacementFor Gets an occurrence's new text, given its reference (if any).
 * @returns Generated renames, or undefined if renames aren't possible.
 */
function renameOccurrences(
    symbol: ProjSymbol,
    documentUri: string,
    position: Position,
    index: ProjectIndex,
    kinds: readonly number[],
    replacementFor: (reference: References | undefined) => string,
): { [uri: DocumentUri]: TextEdit[] } | undefined {
    const locations = getReferencesToSymbolAt(
        documentUri,
        position,
        index,
        true,
    );
    if (locations === undefined) return undefined;

    // Match by start and not `getReferenceAt()`, which can return an adjacent
    // symbol that ends where this one starts
    const referenceAt = ({ uri, range: { start } }: Location) =>
        kinds
            .flatMap((kind) => index.getReferences(uri, kind) ?? [])
            .find(
                (ref) =>
                    ref.contents === symbol.contents &&
                    ref.locations.some(
                        ({ range }) =>
                            range.start.line === start.line &&
                            range.start.character === start.character,
                    ),
            );
    const changes: { [uri: DocumentUri]: TextEdit[] } = {};
    for (const location of locations) {
        (changes[location.uri] ??= []).push(
            TextEdit.replace(
                location.range,
                replacementFor(referenceAt(location)),
            ),
        );
    }
    return changes;
}

/**
 * Get a renamed key's text, keeping a shorthand key's local binding or value
 * (`{ old }` -> `{ new: old }`).
 */
function renamedKey(
    oldName: string,
    newName: string,
    reference: Shorthand | undefined,
): string {
    return reference?.shorthand ? `${newName}: ${oldName}` : newName;
}

/**
 * Generate renames for a SugarCube symbol.
 *
 * @param documentUri Document URI.
 * @param position Cursor position.
 * @param newName New name for the symbol.
 * @param index Project index.
 * @param configFiles Every T3LT config file, if the symbol is a story macro.
 * @returns Generated renames, undefined if renames aren't possible, a refusal if the new name can't be right, or null if we'll let the regular logic handle it.
 */
export function generateRenames(
    documentUri: string,
    position: Position,
    newName: string,
    index: ProjectIndex,
    configFiles: readonly ConfigFileText[] = [],
): { [uri: DocumentUri]: TextEdit[] } | RenameRefusal | undefined | null {
    // Here's the deal: SugarCube has $permanent and _temporary variables.
    // In JavaScript, you get access to them using `State.variables.permanent` and
    // `State.temporary.temporary`. We index both of those, which, great, until it
    // comes time to rename them. We'll handle those renames special so that e.g.
    // renaming `$foo` to `$bar` also changes `State.variables.foo` to
    // `State.variables.var`.
    const symbol =
        index.getReferenceAt(documentUri, position) ??
        index.getDefinitionAt(documentUri, position);
    if (symbol === undefined) return null;
    if (symbol.kind === OSugarCubeSymbolKind.Template) {
        // Let regular rename logic take care of it as long as SugarCube
        // would take the new name
        return isTemplateName(newName)
            ? null
            : refuseRename(
                  `Can't rename \`${symbol.contents}\` to \`${newName}\`: a template name starts with a letter and has only letters, digits, \`_\` and \`-\`.`,
              );
    }
    if (symbol.kind === OSugarCubeSymbolKind.KnownMacro) {
        return refuseRename(
            `Can't rename \`${symbol.contents}\` to \`${newName}\`: \`<<${symbol.contents}>>\` is a built-in macro.`,
        );
    }
    if (symbol.kind === OSugarCubeSymbolKind.StoryMacro) {
        // An invalid name is refused whatever's in the configs
        const configs = isMacroName(newName)
            ? configFiles.map((config) => ({
                  uri: config.uri,
                  ...renameInMacroConfig(config, symbol.contents, newName),
              }))
            : [];
        return (
            refuseStoryMacroRename(symbol.contents, newName, index, configs) ??
            renameStoryMacro(
                symbol.contents,
                documentUri,
                position,
                newName,
                index,
                configs,
            )
        );
    }
    const audioKind = audioIdKindOf(symbol.kind);
    if (audioKind !== undefined) {
        // Let regular rename logic take care of it as long as SugarCube
        // would take the new ID
        return isAudioId(audioKind, newName)
            ? null
            : refuseRename(
                  `Can't rename \`${symbol.contents}\` to \`${newName}\`: ${audioIdDescriptions[audioKind].rules}.`,
              );
    }
    if (propertyKinds.includes(symbol.kind)) {
        const refusal = refuseInvalidPropertyName(symbol.contents, newName);
        if (refusal !== undefined) return refusal;
        // Let regular rename logic take care of it unless it's a shorthand
        // key somewhere
        const isShorthandKey = index
            .getProjectReferences(propertyKinds)
            .some((ref) => ref.shorthand && ref.contents === symbol.contents);
        if (!isShorthandKey) return null;
        const oldName = symbol.contents.slice(
            symbol.contents.lastIndexOf(".") + 1,
        );
        return renameOccurrences(
            symbol,
            documentUri,
            position,
            index,
            propertyKinds,
            (ref) => renamedKey(oldName, newName, ref),
        );
    }
    if (!variableKinds.includes(symbol.kind)) {
        return null; // This isn't a variable, so we don't need to mess w/ it
    }
    const origContents = symbol.contents;

    // If the original contents don't start w/a sigil, we'll go ahead
    // and let the default rename logic handle it.
    if (origContents[0] !== "$" && origContents[0] !== "_") return null;

    // An omitted sigil means the original one
    const sigil = origContents[0];
    let name = newName;
    if (newName[0] === "$" || newName[0] === "_") {
        if (newName[0] !== sigil) {
            return refuseRename(
                `Can't rename \`${origContents}\` to \`${newName}\`: we don't support swapping between \`$\` story variables and \`_\` temporary variables.`,
            );
        }
        name = newName.slice(1);
    }
    if (!isIdentifierName(name)) {
        return refuseRename(
            `Can't rename \`${origContents}\` to \`${sigil}${name}\`: \`${name}\` isn't a valid JavaScript identifier.`,
        );
    }

    return renameOccurrences(
        symbol,
        documentUri,
        position,
        index,
        variableKinds,
        (ref) =>
            (ref?.sigilOutsideRange ? "" : sigil) +
            renamedKey(origContents.slice(1), name, ref),
    );
}
