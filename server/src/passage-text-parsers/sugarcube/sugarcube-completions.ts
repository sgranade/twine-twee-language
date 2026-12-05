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
import { ProjectIndex } from "../../project-index";
import { isVersionAtLeast, isVersionBefore } from "../../utilities";
import { MacroInfo } from "./macros";
import { getSugarCubeDefinitions } from "./sugarcube-parser";
import {
    apiIntroducedIn,
    apiKinds,
    deprecatedApis,
    memberlessApiObjectIntroducedIn,
    storyDataObjects,
    SugarCubeApiKind,
    sugarCubeExports,
    sugarCubeGlobal,
} from "./sugarcube-api";
import { isSigil } from "./sugarcube-script-symbols";
import {
    OSugarCubeSymbolKind,
    SugarCubeParserAPI,
    SugarCubeSymbol,
} from "./types";
import * as SC2Patterns from "./sc2/sc2-patterns";

// Right now we can't tell if we're in a macro (TwineScript) or passage
// text (barewords), so this uses the looser twineScriptVariable. We need
// to take advantage of parsing information to improve completions overall.
const sigiledVarOrStoryDataObjectRegex = new RegExp(
    `^(?:(?:${SC2Patterns.twineScriptVariable})|${storyDataObjects.join("|")})`,
);

/**
 * Generate completions for variables and properties.
 * @param document Document in which to generate the completions.
 * @param text Text from the start of the possible variable to the point where completions are to be generated.
 * @param textOffset Offset for the text in the document.
 * @param index Project index.
 * @returns Completions list.
 */
function generateVariableAndPropertyCompletions(
    document: TextDocument,
    text: string,
    textOffset: number,
    index: ProjectIndex,
): CompletionList | null {
    const completions: string[] = [];
    let editRange = Range.create(
        document.positionAt(textOffset),
        document.positionAt(textOffset + text.length),
    );

    // If there's a period and then variable characters at the end of the
    // string, assume we're being asked to generate properties. Only get ones
    // that match the full context.
    const textSegments = text.split(".");
    // If we don't start w/a sigiled var or an object, bail
    if (!sigiledVarOrStoryDataObjectRegex.test(textSegments[0])) return null;

    if (textSegments.length > 1) {
        const segmentCount = textSegments.length;
        const lastPropPart = textSegments.pop()!;
        editRange = Range.create(
            document.positionAt(textOffset + text.length - lastPropPart.length),
            document.positionAt(textOffset + text.length),
        );
        // Get all properties whose contents match the full context, whether assigned to or not
        for (const ref of index.getProjectReferences([
            OSugarCubeSymbolKind.PropertySet,
            OSugarCubeSymbolKind.Property,
        ])) {
            if (ref.contents.startsWith(text)) {
                const refSegments = ref.contents.split(".");
                if (refSegments.length === segmentCount) {
                    const lastRefProp = refSegments.pop()!;
                    if (lastRefProp.startsWith(lastPropPart)) {
                        completions.push(lastRefProp);
                    }
                }
            }
        }
    } else {
        // Get all variables (set or not) that start with the available text.
        // N.B. We skip story data in this case since they should be picked
        // up after this function's called if we return `null`.
        if (isSigil(text[0])) {
            completions.push(
                ...index
                    .getProjectReferences([
                        OSugarCubeSymbolKind.VariableSet,
                        OSugarCubeSymbolKind.Variable,
                    ])
                    .filter((ref) => ref.contents.startsWith(text))
                    .map((ref) => ref.contents),
            );
        } else {
            return null;
        }
    }
    const completionList = CompletionList.create(
        Array.from(new Set<string>(completions)).map((c) => {
            return {
                label: c,
                kind: CompletionItemKind.Variable,
                textEditText: c,
            };
        }),
    );
    completionList.itemDefaults = {
        editRange,
    };
    return completionList;
}

/**
 * Generate completions to close a SugarCube container <<macro>>.
 *
 * @param text Text from the start of the line to the point where completions will go.
 * @param api SugarCube parser API.
 * @returns Completion list.
 */
function generateMacroContainerCloseCompletions(
    text: string,
    api: SugarCubeParserAPI,
): CompletionList | null {
    // Find the start and end of the macro name
    let macroNameStart: number | undefined;
    let macroNameEnd: number | undefined;
    for (
        let i = text.length - 2 /* skip the closing ">>" */;
        i > 0 /* since we need two "<<" */;
        --i
    ) {
        if (text[i] === "<" && text[i - 1] === "<") {
            macroNameStart = i + 1;
            break;
        }

        // Keep track of the possible end of the macro name
        if (/\w/.test(text[i])) {
            if (macroNameEnd === undefined) {
                macroNameEnd = i + 1;
            }
        } else {
            macroNameEnd = undefined;
        }
    }
    if (macroNameStart === undefined || macroNameEnd === undefined) {
        return null; // No macro name found
    }

    // Get the possible matching macroInfo
    const macroInfo = api.allMacros()[text.slice(macroNameStart, macroNameEnd)];
    if (macroInfo === undefined) {
        return null; // No matching macro found
    }
    return CompletionList.create([
        {
            label: `<</${macroInfo.name}>>`,
            kind: CompletionItemKind.Function,
        },
    ]);
}

// Earliest SugarCube version we deal with
const firstSugarCubeVersion = "2.0.0";

/**
 * Should macro name completions offer a macro?
 *
 * @param info Macro information.
 * @param formatVersion Project's SugarCube version.
 * @returns False if the macro isn't available yet, has been removed, or is
 * deprecated in `formatVersion`; true otherwise, including when
 * `formatVersion` is missing or doesn't parse.
 */
function isMacroOffered(
    info: MacroInfo,
    formatVersion: string | undefined,
): boolean {
    if (info.since !== undefined && isVersionBefore(formatVersion, info.since))
        return false;
    if (
        info.removed !== undefined &&
        isVersionAtLeast(formatVersion, info.removed)
    )
        return false;
    if (
        info.deprecated !== undefined &&
        (isVersionAtLeast(formatVersion, info.deprecated) ||
            // Deprecated in every SugarCube version, as a T3LT custom macro
            // marked `deprecated: true` is, so drop it even without a version
            isVersionAtLeast(firstSugarCubeVersion, info.deprecated))
    )
        return false;
    return true;
}

/**
 * Generate completions for a SugarCube <<macro>>.
 *
 * @param document Document in which to generate the completions.
 * @param text Text from the start of the macro (inside the <<) to the end of the line.
 * @param textOffset Offset for the start of the text in the document.
 * @param completionPointOffset Where the completion occurs *relative to the start of the text string*.
 * @param index Project index.
 * @param api SugarCube parser API.
 * @returns Completions list.
 */
function generateMacroNameCompletions(
    document: TextDocument,
    text: string,
    textOffset: number,
    completionPointOffset: number,
    index: ProjectIndex,
    api: SugarCubeParserAPI,
): CompletionList | null {
    const completions: CompletionItem[] = [];

    // See if there's any text after the completion point
    let macroNameEnd = completionPointOffset;
    for (; macroNameEnd < text.length; ++macroNameEnd) {
        if (!/\w/.test(text[macroNameEnd])) {
            break;
        }
    }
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
                    isMacroOffered(info, formatVersion),
            )
            .map((info) => {
                const completionItem: CompletionItem = {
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
                const completionItem: CompletionItem = {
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

    if (completions.length > 0) {
        // Get rid of duplicates in case of overlaps between known macros (via T3LT
        // definition files) and macro definitions (from <<widget>> macros)
        const seenCompletions: Set<string> = new Set();
        const completionList = CompletionList.create(
            completions.filter((c) => {
                if (seenCompletions.has(c.label)) {
                    return false;
                }
                seenCompletions.add(c.label);
                return true;
            }),
        );
        completionList.itemDefaults = {
            editRange: Range.create(
                document.positionAt(textOffset),
                document.positionAt(textOffset + macroNameEnd),
            ),
        };
        return completionList;
    }

    return null;
}

// Path that correspond to the SugarCube global object.
const sugarCubeGlobalPrefixRegex = new RegExp(
    `^(?:window\\.)?${sugarCubeGlobal}\\.`,
);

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
    "task-object": undefined, // Not completed
};

/**
 * Generate completions for SugarCube APIs, functions, and built-in objects.
 * @param document Document in which to generate the completions.
 * @param text Text from the start of the possible API call/object to the
 * point where completions are to be generated.
 * @param textOffset Offset for the text in the document.
 * @param index Project index.
 * @returns Completions list.
 */
function generateApiCompletions(
    document: TextDocument,
    text: string,
    textOffset: number,
    index: ProjectIndex,
): CompletionList | null {
    const completions: string[] = [];

    // After `SugarCube.` or `window.SugarCube.`, complete the rest of the
    // path w/whatever SugarCube exports on its global object
    const prefix = sugarCubeGlobalPrefixRegex.exec(text)?.[0] ?? "";
    const pathText = text.slice(prefix.length);
    const isExportedOrUnprefixed = (path: string) =>
        prefix === "" || sugarCubeExports.has(path.split(".")[0]);

    // Get a list of available APIs that start with text
    const formatVersion = index.getStoryData()?.storyFormat?.formatVersion;
    for (const [path, availabilityVersion] of [
        ...apiIntroducedIn,
        ...memberlessApiObjectIntroducedIn,
    ]) {
        if (
            path.startsWith(pathText) &&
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

    const completionList = CompletionList.create(
        Array.from(new Set<string>(completions)).map((c) => {
            const apiKind: SugarCubeApiKind | undefined =
                c === sugarCubeGlobal ? "object" : apiKinds.get(c);
            const label = prefix + c;
            return {
                label,
                kind:
                    apiKind === undefined
                        ? undefined
                        : apiCompletionKinds[apiKind],
                textEditText: label,
            };
        }),
    );
    completionList.itemDefaults = {
        editRange: Range.create(
            document.positionAt(textOffset),
            document.positionAt(textOffset + text.length),
        ),
    };
    return completionList;
}

export function generateCompletions(
    document: TextDocument,
    position: Position,
    deferredEmbeddedDocuments: EmbeddedDocument[],
    index: ProjectIndex,
    api: SugarCubeParserAPI,
): CompletionList | null {
    const lineStartPosition = Position.create(position.line, 0);
    const lineEndPosition = Position.create(position.line + 1, 0);
    const lineOffset = document.offsetAt(lineStartPosition);
    const completionRelativeOffset = document.offsetAt(position) - lineOffset; // Relative to the start of the line
    const line = document.getText(
        Range.create(lineStartPosition, lineEndPosition),
    );

    let i = completionRelativeOffset - 1;
    // If we're at a macro close (>>), generate matching close macros for containers
    if (i > 1 && line[i] === ">" && line[i - 1] === ">") {
        return generateMacroContainerCloseCompletions(
            line.slice(0, i + 1),
            api,
        );
    }
    for (; i >= 0; --i) {
        // A macro opening?
        if (line[i] === "<" && i >= 1 && line[i - 1] === "<") {
            return generateMacroNameCompletions(
                document,
                line.slice(i + 1),
                lineOffset + i + 1,
                completionRelativeOffset - (i + 1),
                index,
                api,
            );
        }
        // A variable? (we're looking for $ or _ with no $ or _ before it)
        if (isSigil(line[i]) && (i === 0 || !/[\w.$]/.test(line[i - 1]))) {
            return generateVariableAndPropertyCompletions(
                document,
                line.slice(i, completionRelativeOffset),
                lineOffset + i,
                index,
            );
        }
        // Once we run out of identifier characters or periods or line length, if
        // we're in a macro, try to auto-complete API, functions, or objects
        const periodOrNonIdentifierChar = /[\w.$]/.test(line[i]);
        if (!periodOrNonIdentifierChar || i === 0) {
            // i either points to the period or non-word character in front of
            // the actual text we care about (in which case we need to shift
            // i forward) or the beginning of the line (in which case we don't)
            if (!periodOrNonIdentifierChar) i++;
            const subLine = line.slice(i, completionRelativeOffset);
            const subLineOffset = lineOffset + i;
            for (let l = position.line; l >= 0; --l) {
                let testLine = document.getText(
                    Range.create(
                        Position.create(l, 0),
                        Position.create(l + 1, 0),
                    ),
                );
                if (l === position.line) {
                    testLine = testLine.slice(0, i);
                }
                // If we've reached the start of the passage, break
                if (testLine.startsWith("::")) break;

                const openMacroNdx = testLine.lastIndexOf("<<");
                const closeMacroNdx = testLine.lastIndexOf(">>");
                if (openMacroNdx !== -1 && openMacroNdx > closeMacroNdx) {
                    // We're in a macro, so see if we're at a non-sigiled var/prop
                    const completions = generateVariableAndPropertyCompletions(
                        document,
                        subLine,
                        subLineOffset,
                        index,
                    );
                    if (completions !== null) return completions;
                    return generateApiCompletions(
                        document,
                        subLine,
                        subLineOffset,
                        index,
                    );
                }
                // If we hit either `<<` or `>>` regardless of whether we
                // found anything, we're done searching
                if (openMacroNdx !== -1 || closeMacroNdx !== -1) break;
            }
            break;
        }
    }

    return null;
}
