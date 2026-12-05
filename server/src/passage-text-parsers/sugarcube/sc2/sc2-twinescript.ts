import { TextDocument } from "vscode-languageserver-textdocument";

import {
    isEveryIdentifierAVariable,
    JSPropertyLabel,
    JSVariableLabel,
    parseJSStrict,
    TokenizedJS,
    tokenizeJavaScript,
} from "../../../js-parser";
import { createLocationFor } from "../../../parser";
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
const desugarMap: { [key: string]: string } = {
    // We replace variable sigils with a letter so that later tokenizing works
    // properly
    // Story $variable sigil-prefix.
    $: "X",
    // Temporary _variable sigil-prefix.
    _: "Y",
    // Assignment operator.
    to: "=",
    // Equality operators.
    eq: "==",
    neq: "!=",
    is: "===",
    isnot: "!==",
    // Relational operators.
    gt: ">",
    gte: ">=",
    lt: "<",
    lte: "<=",
    // Logical operators.
    and: "&&",
    or: "||",
    // Unary operators.
    not: "!",
    // `def` and `ndef` expand to multi-element expressions like `"undefined" !== typeof`.
    // Since we're only desugaring TwineScript to create semantic tokens, we'll fake the
    // funk and swap them out with a single unary operator so we get the right semantic token
    def: "!",
    ndef: "!",
};
/**
 * A character that can be part of a TwineScript bareword.
 */
const barewordChar = "[^\\s\"'=+\\-*/%<>&|^~!?:,;()[\\]{}]";
/**
 * RegExp to find keys in the desugarMap
 */
const desugarRegExp = new RegExp(
    [
        // Variable sigils. A bareword that matches SugarCube's
        // `Patterns.variable` has only its first character desugared, so
        // `$$x` is the story variable `$x`. SugarCube splits spread syntax
        // (`...`) off before barewords, so `...$x` desugars too
        `(?:(?<!${barewordChar})|(?<=(?<!${barewordChar})\\.{3}))(?=${twineScriptVariable})[$_]`,
        // Word operators when they're a whole bareword
        `(?<!${barewordChar})(?:to|n?eq|is(?:not)?|gte?|lte?|and|or|not|n?def)(?!${barewordChar})`,
        '(?:"(?:\\\\.|[^"\\\\])+")', // Double quoted string
        "(?:'(?:\\\\.|[^'\\\\])+')", // Single quoted string
    ].join("|"),
    "g",
);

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
    desugarRegExp.lastIndex = 0;
    for (const m of str.matchAll(desugarRegExp)) {
        const foundString =
            (m[0].startsWith('"') && m[0].endsWith('"')) ||
            (m[0].startsWith("'") && m[0].endsWith("'"));
        let replacement = m[0];
        if (!foundString) {
            replacement = desugarMap[m[0]] || "";
            result.positionMapping.push({
                originalStart: m.index,
                originalString: m[0],
                newStart: m.index + runningDelta,
                newEnd: m.index + runningDelta + replacement.length,
            });
            runningDelta += replacement.length - m[0].length;
        }
        desugaredSubstrs.push(str.slice(sliceStart, m.index), replacement);
        sliceStart = m.index + m[0].length;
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
 * Restore the sigils in tokenized labels' shape sources from the the
 * desugared expression.
 *
 * @param jsTokens Tokenized labels to update in place.
 * @param desugared Desugared expression.
 * @param positionMapping Mapping from the desugared expression to the original one.
 */
function resugarShapeSources(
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

    for (const label of [...jsTokens.variables, ...jsTokens.properties]) {
        if (label.shapeSources === undefined) continue;
        const sources: string[] = [];
        for (const source of label.shapeSources) {
            const [root, ...rest] = source.split(".");
            // A state root's path is already sigiled, since desugaring
            // leaves no sigil at the start of a name; the setup and
            // settings objects need no de-sugaring
            if (
                root.startsWith("$") ||
                root.startsWith("_") ||
                isStoryDataObject(root)
            ) {
                sources.push(source);
                continue;
            }
            const sugaredRoot = sugaredNames.get(root);
            // A shape source whose root had no sigil isn't story state
            if (sugaredRoot === undefined) {
                label.opaque = true;
                delete label.shapeSources;
                break;
            }
            sources.push([sugaredRoot, ...rest].join("."));
        }
        if (label.shapeSources !== undefined) label.shapeSources = sources;
    }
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
 * @param options.isSetterContext True if the expression comes from a state-setting context (`<<set>>`,
 * `<<run>>`, setter links, `data-setter`), so write-shaped syntax counts as assignment.
 * @param options.isProgram True to parse as a full JS program; false to parse as an expression.
 * @returns Tokenized variables and properties, and any parsing error.
 */
export function tokenizeTwineScript(
    twinescript: string,
    offset: number,
    textDocument: TextDocument,
    storyFormatState: StoryFormatParsingState,
    {
        isSetterContext = false,
        isProgram = true,
    }: { isSetterContext?: boolean; isProgram?: boolean } = {},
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
    for (const v of [...jsTokens.variables, ...jsTokens.properties]) {
        const desugaredOffset = desugaredDocument.offsetAt(
            v.location.range.start,
        );

        const { sugaredPosition, sugaredText } = getSugaredPositionAndNewText(
            desugaredOffset,
            positionMapping,
        );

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

        // Variable sigils need to replace the first part of the existing string
        if (sugaredText === "$" || sugaredText === "_") {
            // Save the unsugared variable name and its replacement in seenVars
            const unsugaredVar = v.contents;
            v.contents = sugaredText + v.contents.slice(1);
            seenUnsugaredVars[unsugaredVar] = v.contents;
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

    resugarShapeSources(jsTokens, desugared, positionMapping);

    // Other bare names are plain JavaScript, not story variables
    // Keep 'em to check against script-local declarations
    jsTokens.variables = jsTokens.variables.filter((v) =>
        v.role === "unbound-name"
            ? writtenUnboundNames.has(v)
            : startIsVarRegexp.test(v.contents),
    );
    jsTokens.properties = jsTokens.properties.filter(
        (p) =>
            p.prefix !== undefined &&
            startIsVarRegexp.test(`${p.prefix}.${p.contents}`),
    );

    // Adjust diagnostic location
    if (jsTokens.error) {
        // Both endpoints are mapped on their own, since the desugared-to-sugared
        // delta at the end of a span can differ from the delta at its start.
        const { sugaredPosition: sugaredStart } = getSugaredPositionAndNewText(
            jsTokens.error.start,
            positionMapping,
        );
        const { sugaredPosition: sugaredEnd } = getSugaredPositionAndNewText(
            jsTokens.error.end,
            positionMapping,
        );
        jsTokens.error.start = offset + sugaredStart;
        jsTokens.error.end = offset + sugaredEnd;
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
        if (diagnostic.fix) {
            diagnostic.fix.start = sugared(diagnostic.fix.start);
            diagnostic.fix.end = sugared(diagnostic.fix.end);
        }
    }

    return jsTokens;
}
