import { tokTypes } from "acorn";
import {
    CompletionList,
    CompletionItemKind,
    InsertTextFormat,
    Position,
    Range,
    CompletionItem,
    TextEdit,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { EmbeddedDocument } from "../../embedded-languages";
import { LexedToken, tokenize } from "../../js-tokenize";
import { ProjectIndex, References } from "../../project-index";
import { isVersionAtLeast } from "../../utilities";
import { MacroInfo, MacroParent, TwineScriptKind } from "./macros";
import {
    AudioIdKind,
    audioFirstArgument,
    audioIdSymbolKinds,
    definesAudioId,
    reservedAudioGroups,
} from "./sugarcube-audio";
import {
    apiIntroducedIn,
    apiKinds,
    deprecatedApis,
    memberlessApiObjectIntroducedIn,
    scriptOnlyApiIntroducedIn,
    storyDataObjects,
    SugarCubeApiKind,
    sugarCubeExports,
    sugarCubeGlobal,
} from "./sugarcube-api";
import {
    classifyCompletionContext,
    CompletionContext,
    CompletionSite,
    MacroRef,
    OpenContainer,
    Path,
} from "./sugarcube-completion-context";
import { getSugarCubeDefinitions } from "./sugarcube-parser";
import { isSigil, sigilForRootName } from "./sugarcube-script-symbols";
import {
    completableNames,
    widgetSpecialVariables,
} from "./sugarcube-special-names";
import {
    OSugarCubeSymbolKind,
    SugarCubeParserAPI,
    SugarCubeSymbol,
} from "./types";
import { MacroParse } from "./sc2/sc2-lexer-parser";
import { desugar } from "./sc2/sc2-twinescript";
import { Arg, ArgType, argumentTokenToT3LTArg } from "./sc2/t3lt-parameters";
import * as SC2Patterns from "./sc2/sc2-patterns";

// Right now we can't tell if we're in a macro (TwineScript) or passage
// text (barewords), so this uses the looser twineScriptVariable. We need
// to take advantage of parsing information to improve completions overall.
const sigiledVarOrStoryDataObjectRegex = new RegExp(
    `^(?:(?:${SC2Patterns.twineScriptVariable})|${storyDataObjects.join("|")})`,
);

// Path that correspond to the SugarCube global object.
const sugarCubeGlobalPrefixRegex = new RegExp(
    `^(?:window\\.)?${sugarCubeGlobal}\\.`,
);

// A path's state root that matches story or temporary vars w/o a
// sigil, i.e. `State.variables.`, `variables().`,
// `State.temporary.`, or `temporary().`
const stateRootRegex =
    /^(?:State\.(?<member>variables|temporary)|(?<call>variables|temporary)\(\))\./;

/**
 * Get the widget special variables SugarCube sets at a position.
 *
 * @param widget Kind of the innermost widget around the position, if any.
 * @param formatVersion Project's SugarCube version, if known.
 * @returns The variables' names, including their sigils.
 */
function widgetSpecialVariableNames(
    widget: CompletionContext["widget"],
    formatVersion: string | undefined,
): string[] {
    if (widget === undefined) return [];
    return completableNames(
        widgetSpecialVariables.filter(
            (v) => !v.isContainerOnly || widget === "container",
        ),
        formatVersion,
    );
}

/**
 * A completion a generator offers.
 */
interface CompletionCandidate {
    label: string;
    kind?: CompletionItemKind;
    /**
     * Text the client sorts the candidate by, if it's not its label.
     */
    sortText?: string;
    /**
     * Edit that replaces the list's edit range, such as a container macro's
     * snippet.
     */
    textEdit?: TextEdit;
    insertTextFormat?: InsertTextFormat;
    filterText?: string;
}

/**
 * A generator's completions.
 */
interface GeneratedCompletions {
    candidates: CompletionCandidate[];
    editRange?: Range;
}

/**
 * Build a completion list.
 *
 * @param generated Generated completions.
 * @returns The completion list.
 */
function buildCompletionList(generated: GeneratedCompletions): CompletionList {
    const seenLabels = new Set<string>();
    const items: CompletionItem[] = [];
    for (const candidate of generated.candidates) {
        // If we've already seen the label, drop it
        if (seenLabels.has(candidate.label)) continue;
        seenLabels.add(candidate.label);
        const item: CompletionItem = { ...candidate };
        if (candidate.textEdit === undefined)
            item.textEditText = candidate.label;
        items.push(item);
    }
    const completionList = CompletionList.create(items);
    if (generated.editRange !== undefined) {
        completionList.itemDefaults = { editRange: generated.editRange };
    }
    return completionList;
}

/**
 * What path completions read from a position's completion context.
 */
interface PathSite {
    /**
     * Path that ends at the completion position.
     */
    path: Path;
    /**
     * Kind of the innermost widget around the position, if any.
     */
    widget: CompletionContext["widget"];
}

/**
 * Generate completions for variables and properties.
 *
 * @param document Document in which to generate the completions.
 * @param site The path and widget at the completion position.
 * @param index Project index.
 * @returns Completions, or null if the path isn't a variable or property.
 */
function generateVariableAndPropertyCompletions(
    document: TextDocument,
    { path, widget }: PathSite,
    index: ProjectIndex,
): GeneratedCompletions | null {
    const { text, start: textOffset } = path;
    // The path ends at the cursor
    const cursor = textOffset + text.length;

    // The path as captured by the index (e.g. `$x` for `State.variables.x`)
    const prefix = sugarCubeGlobalPrefixRegex.exec(text)?.[0] ?? "";
    let indexedPath = text.slice(prefix.length);
    const rootMatch = stateRootRegex.exec(indexedPath);
    const isRooted = rootMatch !== null;
    if (isRooted) {
        const { member, call } = rootMatch.groups!;
        // `variables()` and `temporary()` aren't SugarCube exports
        if (prefix !== "" && call !== undefined) return null;
        indexedPath =
            sigilForRootName(member ?? call)! +
            indexedPath.slice(rootMatch[0].length);
    } else if (
        prefix !== "" &&
        !sugarCubeExports.has(indexedPath.split(".")[0])
    ) {
        return null;
    }

    const segments = indexedPath.split(".");
    // A path that doesn't come through a state root has to start w/a
    // sigiled variable or a story data object
    if (!isRooted && !sigiledVarOrStoryDataObjectRegex.test(segments[0]))
        return null;
    const isVariable = segments.length === 1;
    // Leave a bare story data object to API completions
    if (isVariable && !isSigil(indexedPath[0])) return null;

    // A completion replaces the path's last segment, and a state root's
    // variable leaves out the sigil
    const labelOf = (contents: string): string => {
        const last = contents.slice(contents.lastIndexOf(".") + 1);
        return isRooted && isVariable ? last.slice(1) : last;
    };
    // The indexer records the half-typed name at the cursor as a reference,
    // & we don't want to offer that as a completion if it doesn't exist
    // as a reference elsewhere
    const isAlsoReferenceSomewhereElse = (ref: References): boolean =>
        ref.locations.some(
            (loc) =>
                loc.uri !== document.uri ||
                cursor <= document.offsetAt(loc.range.start) ||
                document.offsetAt(loc.range.end) < cursor,
        );

    // Get all variables or properties that start w/the path and have an
    // equal number of segments
    const kind = isVariable
        ? CompletionItemKind.Variable
        : CompletionItemKind.Property;
    const candidates = index
        .getProjectReferences(
            isVariable
                ? [
                      OSugarCubeSymbolKind.VariableSet,
                      OSugarCubeSymbolKind.Variable,
                  ]
                : [
                      OSugarCubeSymbolKind.PropertySet,
                      OSugarCubeSymbolKind.Property,
                  ],
        )
        .filter(
            (ref) =>
                ref.contents.startsWith(indexedPath) &&
                ref.contents.split(".").length === segments.length &&
                isAlsoReferenceSomewhereElse(ref),
        )
        .map((ref) => ({ label: labelOf(ref.contents), kind }));
    // Since no passage sets a widget's special variables and thus the index
    // never captures them, add them here
    if (isVariable) {
        const formatVersion = index.getStoryData()?.storyFormat?.formatVersion;
        candidates.push(
            ...widgetSpecialVariableNames(widget, formatVersion)
                .filter((name) => name.startsWith(indexedPath))
                .map((name) => ({ label: labelOf(name), kind })),
        );
    }
    // A completion replaces the path's last segment through the end of the
    // identifier the position is in
    return {
        candidates,
        editRange: Range.create(
            document.positionAt(cursor - labelOf(indexedPath).length),
            document.positionAt(path.identifierEnd),
        ),
    };
}

/**
 * Generate completions to close a SugarCube container <<macro>>.
 *
 * @param macro The macro whose `>>` the completions follow.
 * @returns Completions, or null if the macro doesn't open a container.
 */
function generateMacroContainerCloseCompletions(
    macro: MacroRef,
): GeneratedCompletions | null {
    if (!macro.info?.container || macro.isClosing) return null;
    return {
        candidates: [
            {
                label: `<</${macro.info.name}>>`,
                kind: CompletionItemKind.Function,
            },
        ],
    };
}

// A macro's `>>` after any spaces on its line
const closingBracketsRegex = /[ \t]*>>/y;

/**
 * Generate completions for a closing macro's name after `<</`.
 *
 * @param document Document in which to generate the completions.
 * @param nameStart Document offset of the closing macro's name.
 * @param nameEnd Document offset of the end of the closing macro's name.
 * @param position Completion position.
 * @param closable Container macros the closing macro can close, innermost
 * first.
 * @returns Completions, or null if there are none.
 */
function generateMacroCloseNameCompletions(
    document: TextDocument,
    nameStart: number,
    nameEnd: number,
    position: Position,
    closable: readonly OpenContainer[],
): GeneratedCompletions | null {
    const text = document.getText();
    const partialName = text.slice(nameStart, document.offsetAt(position));
    // Close the macro unless its `>>` is already there
    closingBracketsRegex.lastIndex = nameEnd;
    const close = closingBracketsRegex.test(text) ? "" : ">>";
    const range = Range.create(
        document.positionAt(nameStart),
        document.positionAt(nameEnd),
    );
    const names = closable
        .map((c) => c.name)
        .filter((name) => name.startsWith(partialName));
    if (names.length === 0) return null;
    return {
        // The list builder drops later duplicate names
        candidates: names.map((name, i) => ({
            label: name,
            kind: CompletionItemKind.Function,
            // Zero-padded so the client's string sort keeps this order
            sortText: String(i).padStart(4, "0"),
            textEdit: TextEdit.replace(range, name + close),
        })),
    };
}

/**
 * Should macro name completions offer a macro?
 *
 * @param info Macro information.
 * @param formatVersion Project's SugarCube version.
 * @returns True if the macro is available and not deprecated in
 * `formatVersion`, false otherwise.
 */
function isMacroOffered(
    info: MacroInfo,
    formatVersion: string | undefined,
): boolean {
    return (
        MacroInfo.availability(info, formatVersion) === "available" &&
        !MacroInfo.isDeprecated(info, formatVersion)
    );
}

/**
 * Can a macro be used where some container macros are open?
 *
 * As in the parser, a child macro can be used inside any open parent, not
 * only the innermost container.
 *
 * @param info Macro information.
 * @param openContainers Open container macros.
 * @returns True if the macro isn't a child macro or one of its parents is
 * open.
 */
function isMacroUsableIn(
    info: MacroInfo,
    openContainers: readonly OpenContainer[],
): boolean {
    if (info.parents === undefined) return true;
    const parentNames = MacroParent.namesOf(info.parents);
    return openContainers.some((c) => parentNames.includes(c.name));
}

/**
 * Generate completions for a SugarCube <<macro>>.
 *
 * @param document Document in which to generate the completions.
 * @param nameStart Document offset of the macro's name (inside the <<).
 * @param nameEnd Document offset of the end of the macro's name.
 * @param openContainers Container macros open around the macro.
 * @param index Project index.
 * @param api SugarCube parser API.
 * @returns Completions list, or null if there are none.
 */
function generateMacroNameCompletions(
    document: TextDocument,
    nameStart: number,
    nameEnd: number,
    openContainers: readonly OpenContainer[],
    index: ProjectIndex,
    api: SugarCubeParserAPI,
): GeneratedCompletions | null {
    const completions: CompletionCandidate[] = [];

    // The text from the start of the macro's name to the end of its line
    const lineEnd = document.offsetAt(
        Position.create(document.positionAt(nameStart).line + 1, 0),
    );
    const text = document.getText().slice(nameStart, lineEnd);
    const textOffset = nameStart;
    const macroNameEnd = nameEnd - nameStart;
    const partialMacroName = text.slice(0, macroNameEnd);

    // Find out how much we should replace for macros that are containers
    // (if any -- we don't add a closing macro if the text is e.g. "<<macroName stuff>>")
    const closingBracketsIndex = text.indexOf(">>", macroNameEnd);
    let containerMacroReplacementRange: Range | undefined;
    // No closing brackets, so just replace the text before the "<<"
    if (closingBracketsIndex === -1) {
        containerMacroReplacementRange = Range.create(
            document.positionAt(textOffset),
            document.positionAt(textOffset + macroNameEnd),
        );
    } else {
        // Only add a closing macro if there's no text between the macro name and the >>
        const middleText = text.slice(macroNameEnd, closingBracketsIndex);
        if (middleText.length === 0 || /^\s+$/.test(middleText)) {
            containerMacroReplacementRange = Range.create(
                document.positionAt(textOffset),
                document.positionAt(textOffset + closingBracketsIndex + 2), // + 2 to include the >>
            );
        }
    }

    // Add known macros that are available in the story's version of SugarCube
    const formatVersion = index.getStoryData()?.storyFormat?.formatVersion;
    completions.push(
        ...Object.values(api.allMacros())
            .filter(
                (info) =>
                    info.name.startsWith(partialMacroName) &&
                    isMacroOffered(info, formatVersion) &&
                    isMacroUsableIn(info, openContainers),
            )
            .map((info) => {
                const completionItem: CompletionCandidate = {
                    label: info.name,
                    kind: CompletionItemKind.Function,
                };
                if (
                    info.container &&
                    containerMacroReplacementRange !== undefined
                ) {
                    completionItem.insertTextFormat = InsertTextFormat.Snippet;
                    // Add a closing container macro. Tab stop position depends on whether or not there are arguments
                    if (info.arguments) {
                        completionItem.textEdit = TextEdit.replace(
                            containerMacroReplacementRange,
                            `${info.name} \${0}>><</${info.name}>>`,
                        );
                    } else {
                        completionItem.textEdit = TextEdit.replace(
                            containerMacroReplacementRange,
                            `${info.name}>>\${0}<</${info.name}>>`,
                        );
                    }
                }
                return completionItem;
            }),
    );

    // Add macro definitions
    completions.push(
        ...getSugarCubeDefinitions(OSugarCubeSymbolKind.KnownMacro, index)
            .filter((def) => def.contents.startsWith(partialMacroName))
            .map((def) => {
                const completionItem: CompletionCandidate = {
                    label: def.contents,
                    kind: CompletionItemKind.Function,
                };
                if (
                    (def as SugarCubeSymbol).container &&
                    containerMacroReplacementRange !== undefined
                ) {
                    completionItem.insertTextFormat = InsertTextFormat.Snippet;
                    // Add a closing container macro.
                    completionItem.textEdit = TextEdit.replace(
                        containerMacroReplacementRange,
                        `${def.contents}>>\${0}<</${def.contents}>>`,
                    );
                }
                return completionItem;
            }),
    );

    if (completions.length === 0) return null;

    // The list builder drops duplicates in case of overlaps between known
    // macros (from T3LT definition files) and macro definitions (from
    // <<widget>> macros)
    return {
        candidates: completions,
        editRange: Range.create(
            document.positionAt(nameStart),
            document.positionAt(nameEnd),
        ),
    };
}

/**
 * Generate completions for a template's name after `?` in markup.
 *
 * @param document Document in which to generate the completions.
 * @param name Document offsets of the template's name (after the `?`), which
 * a completion replaces.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateTemplateNameCompletions(
    document: TextDocument,
    { nameStart, nameEnd }: { nameStart: number; nameEnd: number },
    index: ProjectIndex,
): GeneratedCompletions | null {
    // Offer every template the project adds; the client filters them.
    const candidates = getSugarCubeDefinitions(
        OSugarCubeSymbolKind.Template,
        index,
    ).map((def) => ({
        label: def.contents,
        kind: CompletionItemKind.Constant,
    }));
    if (candidates.length === 0) return null;
    return {
        candidates,
        editRange: Range.create(
            document.positionAt(nameStart),
            document.positionAt(nameEnd),
        ),
    };
}

// Completion kind for each kind of SugarCube API
const apiCompletionKinds: Record<
    SugarCubeApiKind,
    CompletionItemKind | undefined
> = {
    object: CompletionItemKind.Module,
    method: CompletionItemKind.Method,
    function: CompletionItemKind.Function,
    property: CompletionItemKind.Property,
    config: CompletionItemKind.Property,
    "story-data-object": CompletionItemKind.Variable,
    "task-object": CompletionItemKind.Variable,
};

/**
 * Generate completions for SugarCube APIs, functions, and built-in objects.
 *
 * @param document Document in which to generate the completions.
 * @param path Path from the start of the possible API call/object to the
 * point where completions are to be generated.
 * @param index Project index.
 * @param inScript True if the path is in script code.
 * @returns Completions list.
 */
function generateApiCompletions(
    document: TextDocument,
    path: Path,
    index: ProjectIndex,
    inScript: boolean,
): GeneratedCompletions | null {
    const { text, start: textOffset } = path;
    const completions: string[] = [];

    // After `SugarCube.` or `window.SugarCube.`, complete the rest of the
    // path w/whatever SugarCube exports on its global object
    const prefix = sugarCubeGlobalPrefixRegex.exec(text)?.[0] ?? "";
    const pathText = text.slice(prefix.length);
    const isExportedOrUnprefixed = (path: string) =>
        prefix === "" || sugarCubeExports.has(path.split(".")[0]);

    // Get a list of available APIs that start with text. An object w/members
    // comes from its members' paths, so it's offered only if one of them is.
    const formatVersion = index.getStoryData()?.storyFormat?.formatVersion;
    for (const [path, availabilityVersion] of [
        ...apiIntroducedIn,
        ...memberlessApiObjectIntroducedIn,
        ...(inScript ? scriptOnlyApiIntroducedIn : []),
    ]) {
        // Cutting a script-only path back to its first segment leaves a host
        // object (`JSON`), which SugarCube doesn't provide, so offer only
        // the whole path
        const isCutBackHostObject =
            scriptOnlyApiIntroducedIn.has(path) &&
            path.indexOf(".", pathText.length) !== -1;
        if (
            path.startsWith(pathText) &&
            !isCutBackHostObject &&
            isExportedOrUnprefixed(path) &&
            (formatVersion === undefined ||
                isVersionAtLeast(formatVersion, availabilityVersion))
        ) {
            // Make sure it's not deprecated
            const deprecatedSince = deprecatedApis.get(path)?.since;
            if (
                deprecatedSince === undefined ||
                !isVersionAtLeast(formatVersion, deprecatedSince)
            ) {
                // Only complete to the next period after the starting text
                const ndx = path.indexOf(".", pathText.length);
                if (ndx === -1) completions.push(path);
                else completions.push(path.slice(0, ndx));
            }
        }
    }
    // Add in SugarCube objects
    for (const o of storyDataObjects) {
        if (o.startsWith(pathText) && isExportedOrUnprefixed(o))
            completions.push(o);
    }
    // And the global SugarCube exports its APIs on
    if (prefix === "" && sugarCubeGlobal.startsWith(pathText))
        completions.push(sugarCubeGlobal);

    if (completions.length === 0) return null;

    return {
        candidates: completions.map((c) => {
            const apiKind: SugarCubeApiKind | undefined =
                c === sugarCubeGlobal ? "object" : apiKinds.get(c);
            return {
                label: prefix + c,
                kind:
                    apiKind === undefined
                        ? undefined
                        : apiCompletionKinds[apiKind],
            };
        }),
        editRange: Range.create(
            document.positionAt(textOffset),
            document.positionAt(path.identifierEnd),
        ),
    };
}

/**
 * Generate completions for a path in TwineScript: variables and properties
 * if it starts with a sigil, otherwise those or else APIs.
 *
 * @param document Document in which to generate the completions.
 * @param site The path and widget at the completion position.
 * @param index Project index.
 * @param inScript True if the path is in script code rather than a macro's
 * arguments.
 * @returns Completions, or null if there are none.
 */
function generatePathCompletions(
    document: TextDocument,
    site: PathSite,
    index: ProjectIndex,
    inScript = false,
): GeneratedCompletions | null {
    const { path } = site;
    const variables = generateVariableAndPropertyCompletions(
        document,
        site,
        index,
    );
    // An empty variable list still blocks APIs
    if (variables !== null || isSigil(path.text[0])) return variables;
    return generateApiCompletions(document, path, index, inScript);
}

type ScriptSite = Extract<CompletionSite, { kind: "script" }>;

/**
 * Generate completions in script code (a script passage or a `<<script>>`
 * macro's body).
 *
 * @param document Document in which to generate the completions.
 * @param site The position's script site.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateScriptCompletions(
    document: TextDocument,
    site: ScriptSite,
    widget: CompletionContext["widget"],
    index: ProjectIndex,
): GeneratedCompletions | null {
    // Plain JavaScript has no sigiled variables, so a path that starts
    // w/a sigil gets nothing
    if (site.language === "javascript" && isSigil(site.path.text[0]))
        return null;
    // One through a state root (`State.variables.`) still gets variables.
    return generatePathCompletions(
        document,
        { path: site.path, widget },
        index,
        true,
    );
}

/**
 * Generate completions for a path in text that isn't TwineScript, such as
 * markup or a string.
 *
 * @param document Document in which to generate the completions.
 * @param site The path and widget at the completion position.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateSigilPathCompletions(
    document: TextDocument,
    site: PathSite,
    index: ProjectIndex,
): GeneratedCompletions | null {
    // Return variables and properties if the path starts with a
    // sigil, and nothing otherwise
    return isSigil(site.path.text[0])
        ? generateVariableAndPropertyCompletions(document, site, index)
        : null;
}

type ArgumentSite = Extract<CompletionSite, { kind: "argument" }>;
type TwineScriptSite = Extract<CompletionSite, { kind: "twinescript" }>;

/**
 * Convert the arguments before the one a position is in to T3LT arguments.
 *
 * @param document Document containing the macro.
 * @param site The position's argument site.
 * @returns The T3LT arguments.
 */
function earlierT3LTArgs(document: TextDocument, site: ArgumentSite): Arg[] {
    const args: Arg[] = [];
    for (const token of site.earlierArguments) {
        const arg = argumentTokenToT3LTArg(token, document);
        if (arg !== undefined) args.push(arg);
    }
    return args;
}

/**
 * Get the parameter type of the macro argument a position is in, from the
 * macro's parameter variant that best matches the arguments before it.
 *
 * @param document Document containing the macro.
 * @param site The position's argument site.
 * @returns The parameter type's name, such as "passage" or "text", or
 * undefined if the macro's parameters aren't known.
 */
function argumentParameterType(
    document: TextDocument,
    site: ArgumentSite,
): string | undefined {
    const parameters = site.macro.info?.parsedArguments;
    if (parameters === undefined) return undefined;
    const args = earlierT3LTArgs(document, site);
    // A string stands in for the argument being typed
    const position = document.positionAt(site.path.start);
    args.push({
        type: ArgType.String,
        text: "",
        range: Range.create(position, position),
    });
    return parameters.validate(args).info.argFormatTypes[args.length - 1];
}

/**
 * Generate completions for passage names.
 *
 * @param document Document in which to generate the completions.
 * @param start Offset where the text the completions replace starts.
 * @param end Offset where that text ends.
 * @param index Project index.
 * @param toInsertText Converts a passage name to the text to insert.
 * @returns Completions.
 */
function generatePassageNameCompletions(
    document: TextDocument,
    start: number,
    end: number,
    index: ProjectIndex,
    toInsertText: (name: string) => string,
): GeneratedCompletions {
    const editRange = Range.create(
        document.positionAt(start),
        document.positionAt(end),
    );
    return {
        candidates: index.getPassageNames().map((name) => {
            const candidate: CompletionCandidate = {
                label: name,
                kind: CompletionItemKind.Class,
            };
            const newText = toInsertText(name);
            if (newText !== name) {
                candidate.textEdit = TextEdit.replace(editRange, newText);
                // Editors filter by the text in the edit range
                candidate.filterText = newText;
            }
            return candidate;
        }),
        editRange,
    };
}

// Words SugarCube reads as something other than a passage name
const nonPassageBarewords = new Set([
    "null",
    "undefined",
    "true",
    "false",
    "NaN",
    "Infinity",
]);

/**
 * Escape text to go inside a quoted string.
 *
 * @param text Text to escape.
 * @param quote The string's quote character.
 * @returns The escaped text.
 */
function escapeStringText(text: string, quote: string): string {
    return text.replace(/\\/g, "\\\\").replaceAll(quote, `\\${quote}`);
}

/**
 * Convert a passage name to a macro argument that SugarCube reads as that
 * name.
 *
 * @param name Passage name.
 * @returns The argument text.
 */
function passageNameArgument(name: string): string {
    // Return the name as a bareword if it's a plain word, or else a string.
    return /^[A-Za-z][\w-]*$/.test(name) && !nonPassageBarewords.has(name)
        ? name
        : `"${escapeStringText(name, '"')}"`;
}

/**
 * Could the argument at a position be a bareword passage name?
 *
 * @param site The position's argument site.
 * @returns True if the argument could be a bareword passage name.
 */
function couldBePassageBareword(site: ArgumentSite): boolean {
    const token = site.currentArgument;
    if (site.in !== "expression") return false;
    // It could be if it's a new argument...
    if (token === undefined) return true;
    // ...or a bareword that isn't a variable or other path.
    return (
        token.type === MacroParse.Item.Bareword &&
        !isSigil(token.text[0]) &&
        !token.text.includes(".")
    );
}

/**
 * Generate passage name completions for a macro argument that takes a
 * passage.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's argument site.
 * @param index Project index.
 * @returns Completions, or null if the argument isn't a quoted string or a
 * bareword that could be a passage name.
 */
function generatePassageArgumentCompletions(
    document: TextDocument,
    site: ArgumentSite,
    index: ProjectIndex,
): GeneratedCompletions | null {
    const token = site.currentArgument;
    const cursor = site.path.start + site.path.text.length;
    const quote = token?.text[0];
    if (quote !== '"' && quote !== "'") {
        if (!couldBePassageBareword(site)) return null;
        return generatePassageNameCompletions(
            document,
            token?.at ?? cursor,
            cursor,
            index,
            passageNameArgument,
        );
    }
    if (token === undefined) return null;

    return generatePassageNameCompletions(
        document,
        token.at + 1,
        delimitedTextEnd(document.getText(), cursor, quote, true),
        index,
        (name) => escapeStringText(name, quote),
    );
}

/**
 * Find the end of a delimited value's text such as a string's.
 *
 * @param text Text containing the value.
 * @param cursor Position in the value.
 * @param closer The value's closing delimiter, such as a quote or `]`.
 * @param hasEscapes Whether a backslash escapes the next character.
 * @returns Offset of the closing delimiter, or the position if there isn't one.
 */
function delimitedTextEnd(
    text: string,
    cursor: number,
    closer: string,
    hasEscapes: boolean,
): number {
    // Return its closing delimiter on the same line, or else the position.
    for (let i = cursor; i < text.length && !/[\r\n]/.test(text[i]); ++i) {
        if (hasEscapes && text[i] === "\\") ++i;
        else if (text[i] === closer) return i;
    }
    return cursor;
}

/**
 * Does text SugarCube reads as a passage name start with a variable's sigil?
 *
 * @param text Text up to the completion position.
 * @returns True if the text starts with a sigil character after any whitespace.
 */
export function startsWithVariableSigil(text: string): boolean {
    return /^\s*[$_]/.test(text);
}

// An HTML tag up to the position in its `data-passage` attribute's value,
// w/attributes matched case-insensitively since browsers lower-case attribute names
const dataPassageValueRegex =
    /^<[a-z][^>]*?\sdata-passage\s*=\s*(?:"([^"]*)|'([^']*))$/i;

/**
 * Generate passage name completions in a `data-passage` attribute's value.
 *
 * @param document Document in which to generate the completions.
 * @param cursor Offset of the completion position.
 * @param index Project index.
 * @returns Completions, or null if the position isn't in such a value.
 */
function generateDataPassageCompletions(
    document: TextDocument,
    cursor: number,
    index: ProjectIndex,
): GeneratedCompletions | null {
    const text = document.getText();
    const tagStart = text.lastIndexOf("<", cursor - 1);
    if (tagStart === -1) return null;
    const m = dataPassageValueRegex.exec(text.slice(tagStart, cursor));
    if (m === null) return null;
    const [quote, entity] =
        m[1] !== undefined ? ['"', "&quot;"] : ["'", "&#39;"];
    const value = m[1] ?? m[2];
    if (startsWithVariableSigil(value)) return null;
    return generatePassageNameCompletions(
        document,
        cursor - value.length,
        delimitedTextEnd(text, cursor, quote, false),
        index,
        (name) => name.replaceAll(quote, entity),
    );
}

// Image markup up to the position in its link (`[img[source][link]]`)
const imageLinkRegex = /\[[<>]?img\[[^\]\r\n]*\]\[([^\]\r\n]*)$/i;

/**
 * Generate passage name completions in image markup's link.
 *
 * @param document Document in which to generate the completions.
 * @param cursor Offset of the completion position.
 * @param index Project index.
 * @returns Completions, or null if the position isn't in an image's link.
 */
function generateImageLinkCompletions(
    document: TextDocument,
    cursor: number,
    index: ProjectIndex,
): GeneratedCompletions | null {
    const text = document.getText();
    const lineStart = document.offsetAt(
        Position.create(document.positionAt(cursor).line, 0),
    );
    const m = imageLinkRegex.exec(text.slice(lineStart, cursor));
    if (m === null || startsWithVariableSigil(m[1])) return null;
    return generatePassageNameCompletions(
        document,
        cursor - m[1].length,
        delimitedTextEnd(text, cursor, "]", false),
        index,
        (name) => name,
    );
}

/**
 * Generate completions in passage markup.
 *
 * @param document Document in which to generate the completions.
 * @param site The path and widget at the completion position.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateMarkupCompletions(
    document: TextDocument,
    site: PathSite,
    index: ProjectIndex,
): GeneratedCompletions | null {
    const cursor = site.path.start + site.path.text.length;
    return (
        generateDataPassageCompletions(document, cursor, index) ??
        generateImageLinkCompletions(document, cursor, index) ??
        generateSigilPathCompletions(document, site, index)
    );
}

/**
 * Get the literals a macro's parameters accept at an argument's position.
 *
 * @param document Document containing the macro.
 * @param site The position's argument site.
 * @returns The literals that start with the argument's text.
 */
function macroKeywordsAt(document: TextDocument, site: ArgumentSite): string[] {
    const parameters = site.macro.info?.parsedArguments;
    if (parameters === undefined || site.in === "comment") return [];
    // Only a word being typed (as a bareword or a string's text) completes
    const prefix = site.path.text;
    const tokenText = site.currentArgument?.text ?? "";
    const argumentText = site.in === "string" ? tokenText.slice(1) : tokenText;
    if (argumentText !== prefix) return [];
    return [
        ...parameters.literalsAfter(earlierT3LTArgs(document, site)),
    ].filter((literal) => literal.startsWith(prefix));
}

// TwineScript operators that go between operands
const binaryTwineScriptOperators = [
    "to",
    "eq",
    "neq",
    "is",
    "isnot",
    "gt",
    "gte",
    "lt",
    "lte",
    "and",
    "or",
];
// TwineScript operators that go before an operand
const unaryTwineScriptOperators = ["not", "def", "ndef"];

/**
 * Does an operand go after a token?
 *
 * @param tokens Tokens up to and including the token.
 * @param i Index of the token.
 * @param isFor True if the tokens are a `<<for>>` macro's arguments.
 * @returns True if an operand goes next.
 */
function operandGoesAfter(
    tokens: readonly LexedToken[],
    i: number,
    isFor: boolean,
): boolean {
    const token = tokens[i];
    // Acorn reads `<<for>>`'s `range` as a name
    if (isFor && token.type === tokTypes.name && token.value === "range")
        return true;
    // `++` and `--` are prefix unless an operand comes before them
    if (token.type === tokTypes.incDec)
        return i === 0 || operandGoesAfter(tokens, i - 1, isFor);
    return token.type.beforeExpr;
}

/**
 * Get the TwineScript operators that can go at a path in TwineScript.
 *
 * @param twineScriptBefore The TwineScript before the path.
 * @param pathText The path's text: the word being typed.
 * @param kind Kind of TwineScript.
 * @param hasRange True if `<<for>>`'s `range` can come before the path.
 * @returns The operators that start with the word being typed.
 */
function twineScriptOperatorsAt(
    twineScriptBefore: string,
    pathText: string,
    kind: TwineScriptKind,
    hasRange: boolean,
): string[] {
    if (!/^[A-Za-z]*$/.test(pathText)) return [];
    // As JavaScript so that e.g. TwineScript's `to` is `=`
    const before = desugar(twineScriptBefore).desugared;
    const { tokens, complete } = tokenize(before);
    // A lexing fault, such as an unterminated string, hides what comes next
    if (!complete) return [];

    let depth = 0;
    for (const token of tokens) {
        if (
            token.type === tokTypes.parenL ||
            token.type === tokTypes.bracketL ||
            token.type === tokTypes.braceL ||
            token.type === tokTypes.dollarBraceL
        )
            depth++;
        else if (
            token.type === tokTypes.parenR ||
            token.type === tokTypes.bracketR ||
            token.type === tokTypes.braceR
        )
            depth = Math.max(0, depth - 1);
    }
    const last = tokens.at(-1);
    // A setter's assignments start it, and follow a `,` or
    // `;` outside brackets. `not` and the like make no sense there.
    const startsAssignment =
        kind === "setter" &&
        (last === undefined ||
            (depth === 0 &&
                (last.type === tokTypes.comma || last.type === tokTypes.semi)));
    let operators: string[];
    if (startsAssignment) return [];
    else if (
        last === undefined ||
        operandGoesAfter(tokens, tokens.length - 1, hasRange)
    )
        operators = unaryTwineScriptOperators;
    // Whitespace or a comment separates a binary operator from its operand
    else if (last.end < before.length) operators = binaryTwineScriptOperators;
    else return [];
    return operators.filter((op) => op.startsWith(pathText));
}

/**
 * Get the TwineScript operators that can go at an argument's position.
 *
 * @param document Document containing the macro.
 * @param site The position's argument site.
 * @returns The operators that start with the word being typed.
 */
function argumentOperatorsAt(
    document: TextDocument,
    site: ArgumentSite,
): string[] {
    const { macro, path } = site;
    const kind = macro.info?.twineScriptArguments;
    if (kind === undefined || site.in !== "expression") return [];
    return twineScriptOperatorsAt(
        // The macro's text from after its `<<` and name to the path
        document
            .getText()
            .slice(macro.start + 2 + macro.name.length, path.start),
        path.text,
        kind,
        macro.name === "for",
    );
}

/**
 * Get the TwineScript operators that can go at a position in markup
 * TwineScript.
 *
 * @param document Document containing the TwineScript.
 * @param site The position's TwineScript site.
 * @returns The operators that start with the word being typed.
 */
function markupOperatorsAt(
    document: TextDocument,
    site: TwineScriptSite,
): string[] {
    if (site.in !== "expression") return [];
    return twineScriptOperatorsAt(
        document.getText().slice(site.start, site.path.start),
        site.path.text,
        site.twineScriptKind,
        false,
    );
}

/**
 * Put keyword completions ahead of other completions.
 *
 * @param document Document in which to generate the completions.
 * @param path Path the keywords replace.
 * @param keywords The keywords.
 * @param others The other completions.
 * @returns The combined completions, or null if there are none.
 */
function withKeywordsFirst(
    document: TextDocument,
    path: Path,
    keywords: string[],
    others: GeneratedCompletions | null,
): GeneratedCompletions | null {
    return withCandidatesFirst(
        document,
        path.start,
        path.start + path.text.length,
        keywords.map((keyword) => ({
            label: keyword,
            kind: CompletionItemKind.Keyword,
        })),
        others,
    );
}

/**
 * Put completion candidates ahead of other completions.
 *
 * @param document Document in which to generate the completions.
 * @param start Offset where the text the candidates replace starts.
 * @param end Offset where that text ends.
 * @param first The candidates to put first.
 * @param others The other completions.
 * @returns The combined completions, or null if there are none.
 */
function withCandidatesFirst(
    document: TextDocument,
    start: number,
    end: number,
    first: CompletionCandidate[],
    others: GeneratedCompletions | null,
): GeneratedCompletions | null {
    if (first.length === 0) return others;
    const editRange = Range.create(
        document.positionAt(start),
        document.positionAt(end),
    );
    // The first candidates replace their own range if the list's is different
    const sameRange =
        others === null ||
        (others.editRange !== undefined &&
            document.offsetAt(others.editRange.start) === start &&
            document.offsetAt(others.editRange.end) === end);
    const firstCandidates = first.map((c) => {
        const candidate: CompletionCandidate = {
            ...c,
            sortText: `0${c.sortText ?? c.label}`,
        };
        if (!sameRange && candidate.textEdit === undefined)
            candidate.textEdit = TextEdit.replace(editRange, c.label);
        return candidate;
    });
    if (others === null) return { candidates: firstCandidates, editRange };
    return {
        candidates: [
            ...firstCandidates,
            ...others.candidates.map((c) => ({
                ...c,
                sortText: `1${c.sortText ?? c.label}`,
            })),
        ],
        editRange: others.editRange,
    };
}

/**
 * Generate completions for a macro argument.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's argument site.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateArgumentCompletions(
    document: TextDocument,
    site: ArgumentSite,
    widget: CompletionContext["widget"],
    index: ProjectIndex,
): GeneratedCompletions | null {
    return withKeywordsFirst(
        document,
        site.path,
        [
            ...macroKeywordsAt(document, site),
            ...argumentOperatorsAt(document, site),
        ],
        generateArgumentValueCompletions(document, site, widget, index),
    );
}

// An audio ID up to the position and the rest of it after the position
const audioIdBeforeRegex = /:?[^\s:()]*$/;
const audioIdAfterRegex = /^[^\s:()"'<>]*/;

/**
 * Generate audio ID completions for a macro argument that takes an audio
 * ID or selector (`audioFirstArgument`), in a quoted string or a bareword.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's argument site.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @returns Completions, null if there are none, or undefined if the
 * argument doesn't take an audio ID.
 */
function generateAudioArgumentCompletions(
    document: TextDocument,
    site: ArgumentSite,
    widget: CompletionContext["widget"],
    index: ProjectIndex,
): GeneratedCompletions | null | undefined {
    // The IDs replace the whole ID at the position. In a bareword, the IDs
    // come before the variables and APIs.
    const audio =
        site.argumentIndex === 0
            ? audioFirstArgument(site.macro.name)
            : undefined;
    if (audio === undefined || definesAudioId(audio)) return undefined;
    const token = site.currentArgument;
    const cursor = site.path.start + site.path.text.length;
    const quote = token?.text[0];
    const isQuoted = quote === '"' || quote === "'";
    if (!isQuoted && !couldBePassageBareword(site)) return undefined;

    const text = document.getText();
    const valueStart =
        token === undefined ? cursor : token.at + (isQuoted ? 1 : 0);
    const before = audioIdBeforeRegex.exec(text.slice(valueStart, cursor))![0];
    const after = audioIdAfterRegex.exec(text.slice(cursor))![0];
    const ids = (kind: AudioIdKind): CompletionCandidate[] =>
        getSugarCubeDefinitions(audioIdSymbolKinds[kind], index).map((def) => ({
            label: def.contents,
            kind: CompletionItemKind.Constant,
        }));
    const candidates: CompletionCandidate[] =
        audio.kind === "selector"
            ? [
                  ...ids("track"),
                  ...ids("group"),
                  ...reservedAudioGroups
                      .filter((id) => id !== ":not")
                      .map((id) => ({
                          label: id,
                          kind: CompletionItemKind.Constant,
                      })),
                  { label: ":not(", kind: CompletionItemKind.Keyword },
              ]
            : ids(audio.kind);
    const start = cursor - before.length;
    const end = cursor + after.length;
    if (isQuoted) {
        if (candidates.length === 0) return null;
        return {
            candidates,
            editRange: Range.create(
                document.positionAt(start),
                document.positionAt(end),
            ),
        };
    }
    return withCandidatesFirst(
        document,
        start,
        end,
        candidates,
        generateTwineScriptPathCompletions(
            document,
            site.in,
            { path: site.path, widget },
            index,
        ),
    );
}

/**
 * Generate completions for a macro argument's value.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's argument site.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateArgumentValueCompletions(
    document: TextDocument,
    site: ArgumentSite,
    widget: CompletionContext["widget"],
    index: ProjectIndex,
): GeneratedCompletions | null {
    // Image markup that's still open, as in `<<link [img[x.png][Ne`
    if (site.currentArgument?.text.startsWith("[")) {
        const imageLink = generateImageLinkCompletions(
            document,
            site.path.start + site.path.text.length,
            index,
        );
        if (imageLink !== null) return imageLink;
    }
    const audio = generateAudioArgumentCompletions(
        document,
        site,
        widget,
        index,
    );
    if (audio !== undefined) return audio;
    if (argumentParameterType(document, site) === "passage") {
        const passages = generatePassageArgumentCompletions(
            document,
            site,
            index,
        );
        if (passages !== null) return passages;
    }
    return generateTwineScriptPathCompletions(
        document,
        site.in,
        { path: site.path, widget },
        index,
    );
}

/**
 * Generate completions for a path in TwineScript.
 *
 * @param document Document in which to generate the completions.
 * @param spot What the path is in.
 * @param site The path and widget at the completion position.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateTwineScriptPathCompletions(
    document: TextDocument,
    spot: "expression" | "string" | "comment",
    site: PathSite,
    index: ProjectIndex,
): GeneratedCompletions | null {
    // A string or comment gets no APIs
    return spot === "expression"
        ? generatePathCompletions(document, site, index)
        : generateSigilPathCompletions(document, site, index);
}
/**
 * Generate SugarCube completions.
 *
 * @param document Document in which to generate the completions.
 * @param position Completion position.
 * @param deferredEmbeddedDocuments Embedded documents.
 * @param index Project index.
 * @param api SugarCube parser API.
 * @returns Completions list, or null if there are no completions.
 */
export function generateCompletions(
    document: TextDocument,
    position: Position,
    deferredEmbeddedDocuments: EmbeddedDocument[], // unused for now
    index: ProjectIndex,
    api: SugarCubeParserAPI,
): CompletionList | null {
    const { site, openContainers, widget } = classifyCompletionContext(
        document,
        position,
        api.allMacros(),
        index.getStoryData()?.storyFormat?.formatVersion,
    );
    // Given a path, what path completions read from the context
    const pathSite = (path: Path): PathSite => ({ path, widget });

    let generated: GeneratedCompletions | null = null;
    switch (site.kind) {
        case "markup":
            generated = generateMarkupCompletions(
                document,
                pathSite(site.path),
                index,
            );
            break;
        case "macro-name":
            generated = generateMacroNameCompletions(
                document,
                site.nameStart,
                site.nameEnd,
                openContainers,
                index,
                api,
            );
            break;
        case "template-name":
            generated = generateTemplateNameCompletions(document, site, index);
            break;
        case "macro-close-name":
            generated = generateMacroCloseNameCompletions(
                document,
                site.nameStart,
                site.nameEnd,
                position,
                site.closable,
            );
            break;
        case "after-macro":
            generated = generateMacroContainerCloseCompletions(site.macro);
            break;
        case "argument":
            generated = generateArgumentCompletions(
                document,
                site,
                widget,
                index,
            );
            break;
        case "twinescript":
            generated = withKeywordsFirst(
                document,
                site.path,
                markupOperatorsAt(document, site),
                generateTwineScriptPathCompletions(
                    document,
                    site.in,
                    pathSite(site.path),
                    index,
                ),
            );
            break;
        case "script":
            generated = generateScriptCompletions(
                document,
                site,
                widget,
                index,
            );
            break;
        case "header":
        case "svg-block":
            break;
    }

    return generated === null ? null : buildCompletionList(generated);
}
