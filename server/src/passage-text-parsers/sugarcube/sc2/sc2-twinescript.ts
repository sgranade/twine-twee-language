import { TextDocument } from "vscode-languageserver-textdocument";

import {
    isEveryIdentifierAVariable,
    JSPropertyLabel,
    JSVariableLabel,
    parseJSStrict,
    TokenizedJS,
    tokenizeJavaScript,
} from "../../../js-parser";
import { createLocationFor, rangeOf } from "../../../utilities";
import {
    browserGlobals,
    collisionProneBrowserGlobals,
    jQueryGlobals,
} from "../../host-globals";
import { StoryFormatParsingState, tokenizeWithScratchState } from "../../types";
import {
    isStoryDataObject,
    storyDataObjects,
    sugarCubeBuiltInFunctions,
} from "../sugarcube-api";
import { decodeHtmlEntitiesWithPositions } from "../sugarcube-html-entities";
import { createTwineScriptExtractor } from "../sugarcube-script-symbols";
import { twineScriptVariable } from "./sc2-patterns";

/**
 * Globals that are never SugarCube story variables.
 *
 * Since story and temp variables are sigiled with `$` and `_`, respectively,
 * no bare host name will collide with them, unlike in Chapbook. A bare `$`
 * that survives desugaring is going to be jQuery.
 */
export const sugarCubeExcludedGlobals: ReadonlySet<string> = new Set([
    ...sugarCubeBuiltInFunctions,
    ...browserGlobals,
    ...collisionProneBrowserGlobals,
    ...jQueryGlobals,
]);

/**
 * Whether a bit of text starts with a variable sigil ($, _) or
 * is a member of a story data object and thus is a SugarCube variable.
 */
export const startIsVarRegexp = new RegExp(
    `^(?:\\$|_|(?:${storyDataObjects.join("|")})[.[])`,
);

/**
 * Mapping of TwineScript sugaring to replacements.
 *
 * Adapted from SugarCube's `scripting.js`
 */
const desugarMap: ReadonlyMap<string, string> = new Map([
    // We replace variable sigils with a letter so that later tokenizing works
    // properly
    // Story $variable sigil-prefix.
    ["$", "X"],
    // Temporary _variable sigil-prefix.
    ["_", "Y"],
    // Assignment operator.
    ["to", "="],
    // Equality operators.
    ["eq", "=="],
    ["neq", "!="],
    ["is", "==="],
    ["isnot", "!=="],
    // Relational operators.
    ["gt", ">"],
    ["gte", ">="],
    ["lt", "<"],
    ["lte", "<="],
    // Logical operators.
    ["and", "&&"],
    ["or", "||"],
    // Unary operators.
    ["not", "!"],
    // `def` and `ndef` expand to multi-element expressions like `"undefined" !== typeof`.
    // Since we're only desugaring TwineScript to create semantic tokens, we'll fake the
    // funk and swap them out with a single unary operator so we get the right semantic token
    ["def", "!"],
    ["ndef", "!"],
]);
/**
 * RegExp that splits TwineScript into SugarCube's desugaring tokens.
 *
 * Matches `desugarRE` in SugarCube's `src/markup/scripting.js`.
 * Only template literals and barewords can hold sugar. Characters like
 * whitespace or a quote with no closing quote are skipped. A template
 * literal ends at its first unescaped backtick, so SugarCube doesn't
 * handle nested template literals, and an unterminated
 * template literal's backtick is part of a bareword.
 */
const desugarTokenRegExp = new RegExp(
    [
        "(?:\"\"|''|``)", // Empty quotes (incl. template literal)
        '(?:"(?:\\\\.|[^"\\\\])+")', // Double quoted, non-empty
        "(?:'(?:\\\\.|[^'\\\\])+')", // Single quoted, non-empty
        "(`(?:\\\\.|[^`\\\\])+`)", // 1=Template literal, non-empty
        "(?:[=+\\-*/%<>&|^~!?:,;()[\\]{}]+)", // Operator characters
        "(?:\\.{3})", // Spread/rest syntax
        "([^\"'=+\\-*/%<>&|^~!?:,;()[\\]{}\\s]+)", // 2=Barewords
    ].join("|"),
    "g",
);

/**
 * RegExp that finds the end of a template literal's `${…}` group.
 *
 * Matches `templateGroupParseRE` in SugarCube's `src/markup/scripting.js`.
 */
const templateGroupTokenRegExp = new RegExp(
    [
        "(?:\"\"|'')", // Empty quotes
        '(?:"(?:\\\\.|[^"\\\\])+")', // Double quoted, non-empty
        "(?:'(?:\\\\.|[^'\\\\])+')", // Single quoted, non-empty
        "(\\{)", // 1=Opening curly brace
        "(\\})", // 2=Closing curly brace
    ].join("|"),
    "g",
);

/**
 * RegExp that tests whether a bareword starts with a variable.
 */
const barewordStartsWithVariableRegExp = new RegExp(`^${twineScriptVariable}`);

/**
 * Find the sugar in a span of TwineScript.
 *
 * Matches `desugar()` in SugarCube's `src/markup/scripting.js`.
 *
 * @param str TwineScript expression.
 * @param start Start of the span.
 * @param end End of the span.
 * @param found Sugar found so far, by offset in `str`; found sugar is added.
 */
function findSugar(
    str: string,
    start: number,
    end: number,
    found: Map<number, string>,
): void {
    // A bareword that starts with a variable has only its sigil desugared, so
    // `$$x` is the story variable `$x` and the `to` in `$p.to` is a property.
    // Other barewords are desugared only when the whole bareword is sugar.

    for (const m of str.slice(start, end).matchAll(desugarTokenRegExp)) {
        const index = start + m.index;
        if (m[1] !== undefined) {
            findTemplateSugar(str, index, index + m[1].length, found);
        } else if (m[2] !== undefined) {
            let token = m[2];
            // A lone sigil is the raw character or a function alias
            if (token === "$" || token === "_") continue;
            if (barewordStartsWithVariableRegExp.test(token)) token = token[0];
            if (desugarMap.has(token)) found.set(index, token);
        }
    }
}

/**
 * Find the sugar in a template literal's `${…}` groups the way SugarCube's
 * `desugarTemplate()` does (`src/markup/scripting.js`).
 *
 * @param str TwineScript expression.
 * @param start Offset of the template literal's opening backtick.
 * @param end Offset just past its closing backtick.
 * @param found Sugar found so far, by offset in `str`; found sugar is added.
 */
function findTemplateSugar(
    str: string,
    start: number,
    end: number,
    found: Map<number, string>,
): void {
    // Every `${` starts a group, even an escaped one, and a group with no
    // closing brace is skipped. The search for the next `${` resumes at the
    // start of the group just desugared, so a `${` inside that group (in one of
    // its strings, say) starts a group too. SugarCube resumes there plus the
    // desugared group's change in length, which depends on its replacements
    // (`$` becomes `State.variables.`); we don't model that offset.
    for (const groupMatch of str.slice(start, end).matchAll(/\$\{/g)) {
        const groupStart = start + groupMatch.index + 2;
        let depth = 1;
        for (const m of str
            .slice(groupStart, end)
            .matchAll(templateGroupTokenRegExp)) {
            if (m[1] !== undefined) depth++;
            else if (m[2] !== undefined) depth--;
            if (depth === 0) {
                findSugar(str, groupStart, groupStart + m.index, found);
                break;
            }
        }
    }
}

/**
 * Position mapping for position-preserving substitution.
 */
interface PositionMapping {
    originalStart: number;
    originalString: string; // Save the original string for undoing the substitution
    newStart: number;
    newEnd: number;
}

interface DesugarResult {
    desugared: string;
    positionMapping: PositionMapping[];
}

/**
 * Replace TwineScript syntactic sugar with its Javascript equivalents.
 *
 * Note that `def` and `ndef` aren't properly translated to
 * `"undefined" !== typeof` and `"undefined" === typeof`, while
 * variable sigils `$` and `_` are replaced by `X` and `Y`
 *
 * @param str TwineScript string to desugar.
 * @returns The desugared string and mapping of old to new positions.
 */
export function desugar(str: string): DesugarResult {
    const result: DesugarResult = {
        desugared: "",
        positionMapping: [],
    };

    const desugaredSubstrs: string[] = [];

    // Replace all sugar constructs with their JavaScript equivalent
    // using position-preserving substitution.
    let sliceStart = 0;
    let runningDelta = 0;
    // SugarCube can reach the same sugar twice (see `findTemplateSugar()`),
    // so sugar is keyed by its offset
    const found = new Map<number, string>();
    findSugar(str, 0, str.length, found);
    for (const [index, sugar] of [...found].sort(([a], [b]) => a - b)) {
        const replacement = desugarMap.get(sugar) ?? "";
        result.positionMapping.push({
            originalStart: index,
            originalString: sugar,
            newStart: index + runningDelta,
            newEnd: index + runningDelta + replacement.length,
        });
        runningDelta += replacement.length - sugar.length;
        desugaredSubstrs.push(str.slice(sliceStart, index), replacement);
        sliceStart = index + sugar.length;
    }
    desugaredSubstrs.push(str.slice(sliceStart));

    result.desugared = desugaredSubstrs.join("");
    return result;
}

interface SugaredPositionAndText {
    /**
     * Position in a sugared string.
     */
    sugaredPosition: number;
    /**
     * The original sugared text at the desugared position, if any.
     */
    sugaredText?: string;
}

/**
 * Get the delta from desugared to sugared TwineScript string and original sugared text (if any).
 *
 * @param desugaredPosition Position in the desugared string.
 * @param positionMapping Position mapping from desugaring the TwineScript string.
 * @returns Delta from desugared to sugared position
 */
function getSugaredPositionAndNewText(
    desugaredPosition: number,
    positionMapping: PositionMapping[],
): SugaredPositionAndText {
    const ret: SugaredPositionAndText = {
        sugaredPosition: desugaredPosition,
    };

    // Find the position mapping right before the desugared position
    let ndx = positionMapping.findIndex((p) => desugaredPosition < p.newStart);
    if (ndx === -1) ndx = positionMapping.length;
    // Adjustments are only needed after the first position mapping
    if (ndx !== 0) {
        // The mapping we want is the one before the index
        const mapping = positionMapping[ndx - 1];

        // If the offsets match, then we're at a desugared value and need to
        // swap in the original sugared value
        if (desugaredPosition === mapping.newStart) {
            ret.sugaredText = mapping.originalString;
            ret.sugaredPosition += mapping.originalStart - mapping.newStart;
        } else {
            ret.sugaredPosition +=
                mapping.originalStart +
                mapping.originalString.length -
                mapping.newEnd;
        }
    }

    return ret;
}

/**
 * Map a span of the desugared string to the original TwineScript.
 *
 * If the span covers only part of a replacement, like the `<=` in the `<==`
 * that `<eq` turns into, the result includes all of the original sugar.
 *
 * @param start Start of the span in the desugared string.
 * @param end End of the span in the desugared string.
 * @param positionMapping Position mapping from desugaring the TwineScript string.
 * @returns The span in the original string.
 */
function getSugaredSpan(
    start: number,
    end: number,
    positionMapping: PositionMapping[],
): { start: number; end: number } {
    const replacementAround = (position: number) =>
        positionMapping.find(
            (p) => p.newStart < position && position < p.newEnd,
        );
    const first = replacementAround(start);
    const last = replacementAround(end);
    return {
        start:
            first?.originalStart ??
            getSugaredPositionAndNewText(start, positionMapping)
                .sugaredPosition,
        end: last
            ? last.originalStart + last.originalString.length
            : getSugaredPositionAndNewText(end, positionMapping)
                  .sugaredPosition,
    };
}

/**
 * See if an expression is valid TwineScript.
 *
 * Note that this expects an expression (like `{prop: "value"}`) and not a full program.
 *
 * @param expression Expression to test.
 * @returns True if it's TwineScript; false otherwise.
 */
export function isTwineScriptExpression(expression: string): boolean {
    // We'll claim it's TwineScript if it strictly parses as JavaScript
    const { desugared, positionMapping } = desugar(expression);
    try {
        const ast = parseJSStrict(desugared, false);
        // Make sure all variables are SugarCube variables, as barewords will look like
        // variables to the JS parser
        return isEveryIdentifierAVariable(
            ast,
            (name, at) => {
                // Resugar text (if needed) & test to see if it's an SC2 variable
                const { sugaredText } = getSugaredPositionAndNewText(
                    at,
                    positionMapping,
                );
                let text = name;
                if (sugaredText === "$" || sugaredText === "_") {
                    text = sugaredText + name.slice(1);
                } else if (sugaredText !== undefined) {
                    text = sugaredText;
                }
                return startIsVarRegexp.test(text);
            },
            sugarCubeExcludedGlobals,
        );
    } catch {
        return false;
    }
}

/**
 * Restore the sigils in tokenized labels' shape sources, and in the paths of
 * `Object.assign` targets, from the desugared expression.
 *
 * Targets that aren't story state are removed.
 *
 * @param jsTokens Tokenized labels to update in place.
 * @param desugared Desugared expression.
 * @param positionMapping Mapping from the desugared expression to the original one.
 */
function resugarShapePaths(
    jsTokens: TokenizedJS,
    desugared: string,
    positionMapping: PositionMapping[],
): void {
    const sugaredNames = new Map<string, string>();
    for (const mapping of positionMapping) {
        const sigil = mapping.originalString;
        if (sigil !== "$" && sigil !== "_") continue;
        const name = /^[\w$]+/.exec(desugared.slice(mapping.newStart))?.[0];
        if (name === undefined) continue;
        sugaredNames.set(
            name,
            sigil + name.slice(mapping.newEnd - mapping.newStart),
        );
    }

    // Get a path w/its sigil, or undefined if its root had none and so isn't
    // story state
    const resugar = (path: string): string | undefined => {
        const [root, ...rest] = path.split(".");
        // A state root's path is already sigiled, since desugaring
        // leaves no sigil at the start of a name; the setup and
        // settings objects need no de-sugaring
        if (
            root.startsWith("$") ||
            root.startsWith("_") ||
            isStoryDataObject(root)
        )
            return path;
        const sugaredRoot = sugaredNames.get(root);
        return sugaredRoot && [sugaredRoot, ...rest].join(".");
    };

    jsTokens.variables = jsTokens.variables.flatMap((v) => {
        if (v.role !== "object-assign-target") return [v];
        const contents = resugar(v.contents);
        return contents === undefined ? [] : [{ ...v, contents }];
    });
    for (const label of [...jsTokens.variables, ...jsTokens.properties]) {
        if (label.shapeSources === undefined) continue;
        const sources = label.shapeSources.map(resugar);
        if (sources.every((s) => s !== undefined)) {
            label.shapeSources = sources;
        } else {
            label.opaque = true;
            delete label.shapeSources;
        }
    }
}

/**
 * Make an error's message quote the original text instead of what it was
 * turned into to be parsed.
 *
 * @param error Error to update in place, if its message quotes the text.
 * @param original The original text.
 * @param offset Offset into the document where the original text occurs.
 * @param toOriginal Maps a span of the parsed text to the original text.
 */
function requoteError(
    error: NonNullable<TokenizedJS["error"]>,
    original: string,
    offset: number,
    toOriginal: (start: number, end: number) => { start: number; end: number },
): void {
    if (!error.quoted) return;
    const { messageIndex, start, end } = error.quoted;
    const span = toOriginal(start, end);
    error.message =
        error.message.slice(0, messageIndex) +
        original.slice(span.start, span.end) +
        error.message.slice(messageIndex + end - start);
    error.quoted = {
        messageIndex,
        start: offset + span.start,
        end: offset + span.end,
    };
}

/**
 * How to tokenize TwineScript.
 */
interface TwineScriptOptions {
    /**
     * True if the expression comes from a state-setting context (`<<set>>`,
     * `<<run>>`, setter links, `data-setter`), so write-shaped syntax counts
     * as assignment.
     */
    isSetterContext?: boolean;
    /**
     * True (the default) to parse as a full JS program; false to parse as an
     * expression.
     */
    isProgram?: boolean;
}

/**
 * Tokenize TwineScript and find referenced variables and properties in it.
 *
 * Returned properties are only those for which the parser could trace their "ownership"
 * back to a root variable.
 *
 * @param twinescript TwineScript to parse.
 * @param offset Offset into the document where the expression occurs.
 * @param state Parsing state.
 * @param storyFormatState Passage state object that will collect tokens.
 * @param options Tokenizing options.
 * @returns Tokenized variables and properties, and any parsing error.
 */
export function tokenizeTwineScript(
    twinescript: string,
    offset: number,
    textDocument: TextDocument,
    storyFormatState: StoryFormatParsingState,
    { isSetterContext = false, isProgram = true }: TwineScriptOptions = {},
): TokenizedJS {
    const { desugared, positionMapping } = desugar(twinescript);

    // Turning TwineScript into JavaScript changes positions within a string.
    // We have to translate the positions of Javascript variable and property labels,
    // as well as semantic tokens, into positions relative to the original TwineScript
    // expression. As part of that, we'll stash the JavaScript semantic tokens in
    // a temporary story format parsing state and parse a fake document that contains
    // just the expression.
    const desugaredDocument = TextDocument.create(
        "fake-uri",
        "javascript",
        1,
        desugared,
    );

    // Story variables are sigiled names (`$x`, `_x`) and those reached through a
    // SugarCube state root (`State.variables.x`). Other bare names and their properties
    // aren't returned, and neither are properties whose "ownership" the parser couldn't
    // trace back to a story variable or to `settings` or `setup`.

    const jsTokens = tokenizeWithScratchState(
        storyFormatState,
        (desugaredStoryFormatState) =>
            tokenizeJavaScript(
                isProgram,
                desugared,
                0, // offset of 0 since the desugared expression starts at the start of the doc
                desugaredDocument,
                desugaredStoryFormatState,
                {
                    isAssignmentContext: isSetterContext,
                    extractScriptSymbols: createTwineScriptExtractor({
                        formatVersion: storyFormatState.formatVersion,
                    }),
                },
            ),
        // Adjust semantic token locations and (if needed) text
        (t) => {
            const { sugaredPosition, sugaredText } =
                getSugaredPositionAndNewText(t.at, positionMapping);
            let text = t.text;
            // Variable sigils need to replace the first part of the existing string
            if (sugaredText === "$" || sugaredText === "_") {
                text = sugaredText + text.slice(1);
            } else if (sugaredText !== undefined) text = sugaredText;
            return { text, at: offset + sugaredPosition };
        },
    );

    // Adjust variable and property locations and (if needed) text
    const seenUnsugaredVars: Record<string, string> = {};
    // Unbound bare names that the author wrote, rather than desugaring
    // (like the `State` in `State.variables`)
    const writtenUnboundNames = new Set<JSVariableLabel>();
    const variables = new Set<JSVariableLabel | JSPropertyLabel>(
        jsTokens.variables,
    );
    const isVariable = (
        l: JSVariableLabel | JSPropertyLabel,
    ): l is JSVariableLabel => variables.has(l);
    for (const v of [...jsTokens.variables, ...jsTokens.properties]) {
        const desugaredOffset = desugaredDocument.offsetAt(
            v.location.range.start,
        );

        const { sugaredPosition, sugaredText } = getSugaredPositionAndNewText(
            desugaredOffset,
            positionMapping,
        );

        // Its path is resugared along with the shape sources
        if ("role" in v && v.role === "object-assign-target") {
            v.location = createLocationFor(
                "",
                offset + sugaredPosition,
                textDocument,
            );
            continue;
        }

        if ("role" in v && v.role === "unbound-name") {
            if (
                twinescript.slice(
                    sugaredPosition,
                    sugaredPosition + v.contents.length,
                ) === v.contents
            ) {
                writtenUnboundNames.add(v);
            }
            v.location = createLocationFor(
                v.contents,
                offset + sugaredPosition,
                textDocument,
            );
            continue;
        }

        // A state-root variable's temporary form is located in the desugared text
        if (isVariable(v) && v.temporaryForm) {
            const { start, end } = v.temporaryForm;
            v.temporaryForm.start =
                offset +
                getSugaredPositionAndNewText(start, positionMapping)
                    .sugaredPosition;
            v.temporaryForm.end =
                offset +
                getSugaredPositionAndNewText(end, positionMapping)
                    .sugaredPosition;
        }

        // Variable sigils need to replace the first part of the existing string
        if (sugaredText === "$" || sugaredText === "_") {
            // Save the unsugared variable name and its replacement in seenVars
            const unsugaredVar = v.contents;
            v.contents = sugaredText + v.contents.slice(1);
            seenUnsugaredVars[unsugaredVar] = v.contents;
            // A `$` name's temporary form swaps its sigil
            if (sugaredText === "$" && isVariable(v)) {
                const at = offset + sugaredPosition;
                v.temporaryForm = { start: at, end: at + 1, newText: "_" };
            }
        } else if (sugaredText !== undefined) {
            v.contents = sugaredText;
        }

        // If we have a property, we need to replace the desugared variable
        // with its sugared value
        if (JSPropertyLabel.is(v) && v.prefix !== undefined) {
            const rootVar = v.prefix.split(".")[0];
            const sugaredVar = seenUnsugaredVars[rootVar];
            if (sugaredVar !== undefined) {
                v.prefix = v.prefix.replace(rootVar, sugaredVar);
            }
        }

        v.location = createLocationFor(
            "sigilOutsideRange" in v && v.sigilOutsideRange
                ? v.contents.slice(1)
                : v.contents,
            offset + sugaredPosition,
            textDocument,
        );
    }

    resugarShapePaths(jsTokens, desugared, positionMapping);

    // Other bare names are plain JavaScript, not story variables
    // Keep 'em to check against script-local declarations
    jsTokens.variables = jsTokens.variables.filter((v) =>
        v.role === "unbound-name"
            ? writtenUnboundNames.has(v)
            : v.role === "object-assign-target" ||
              startIsVarRegexp.test(v.contents),
    );
    jsTokens.properties = jsTokens.properties.filter(
        (p) =>
            p.prefix !== undefined &&
            startIsVarRegexp.test(`${p.prefix}.${p.contents}`),
    );

    // Adjust diagnostic location and message
    if (jsTokens.error) {
        // Quote what the author wrote instead of what it was desugared to
        requoteError(jsTokens.error, twinescript, offset, (start, end) =>
            getSugaredSpan(start, end, positionMapping),
        );

        const span = getSugaredSpan(
            jsTokens.error.start,
            jsTokens.error.end,
            positionMapping,
        );
        jsTokens.error.start = offset + span.start;
        jsTokens.error.end = offset + span.end;
    }
    const sugared = (position: number) =>
        offset +
        getSugaredPositionAndNewText(position, positionMapping).sugaredPosition;
    // Diagnostics cover names that desugaring doesn't change, so only their
    // start needs mapping; fixes, however, can cover a whole member path, so
    // have to have both endpoints massaged
    for (const diagnostic of jsTokens.diagnostics ?? []) {
        const start = sugared(diagnostic.start);
        diagnostic.end = start + diagnostic.end - diagnostic.start;
        diagnostic.start = start;
        if (diagnostic.preferredFix) {
            diagnostic.preferredFix.start = sugared(
                diagnostic.preferredFix.start,
            );
            diagnostic.preferredFix.end = sugared(diagnostic.preferredFix.end);
        }
    }

    return jsTokens;
}

/**
 * Tokenize TwineScript in an HTML attribute's value whose HTML entities the
 * browser decodes before SugarCube evaluates it.
 *
 * Everything in the result is located in the source with its entities.
 *
 * @param source Text of the value, without its quotes.
 * @param offset Offset into the document where the text occurs.
 * @param textDocument Document containing the text.
 * @param storyFormatState Passage state object that will collect tokens.
 * @param options Tokenizing options.
 * @returns Tokenized variables and properties, and any parsing error.
 */
export function tokenizeTwineScriptAttribute(
    source: string,
    offset: number,
    textDocument: TextDocument,
    storyFormatState: StoryFormatParsingState,
    options?: TwineScriptOptions,
): TokenizedJS {
    const decoded = decodeHtmlEntitiesWithPositions(source);
    if (decoded.text === source) {
        return tokenizeTwineScript(
            source,
            offset,
            textDocument,
            storyFormatState,
            options,
        );
    }

    // Tokenize the decoded text as its own document, then map every position
    // to the source. This is separate from undoing the desugaring, which has
    // happened by then.
    const decodedDocument = TextDocument.create(
        "fake-uri",
        "twinescript",
        1,
        decoded.text,
    );
    const relocate = (span: { start: number; end: number }): void => {
        const { start, end } = decoded.sourceSpan(span.start, span.end);
        span.start = offset + start;
        span.end = offset + end;
    };

    const tokens = tokenizeWithScratchState(
        storyFormatState,
        (decodedState) =>
            tokenizeTwineScript(
                decoded.text,
                0,
                decodedDocument,
                decodedState,
                options,
            ),
        (t) => {
            const { start, end } = decoded.sourceSpan(
                t.at,
                t.at + t.text.length,
            );
            return { text: source.slice(start, end), at: offset + start };
        },
    );

    for (const label of [...tokens.variables, ...tokens.properties]) {
        const { range } = label.location;
        const span = {
            start: decodedDocument.offsetAt(range.start),
            end: decodedDocument.offsetAt(range.end),
        };
        relocate(span);
        label.location = {
            uri: textDocument.uri,
            range: rangeOf(span.start, span.end, textDocument),
        };
        if ("temporaryForm" in label && label.temporaryForm)
            relocate(label.temporaryForm);
    }
    if (tokens.error) {
        // Quote the source, entities and all
        requoteError(tokens.error, source, offset, decoded.sourceSpan);
        relocate(tokens.error);
    }
    for (const diagnostic of tokens.diagnostics ?? []) {
        relocate(diagnostic);
        if (diagnostic.preferredFix) relocate(diagnostic.preferredFix);
    }

    return tokens;
}
