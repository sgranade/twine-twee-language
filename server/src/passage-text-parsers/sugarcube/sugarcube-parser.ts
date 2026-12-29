import { DiagnosticCodes } from "@tt3/shared";
import { createDiagnosticFromRange } from "../../diagnostics";
import { EmbeddedDocument } from "../../embedded-languages";
import {
    markTokenAssignmentsOpaque,
    TokenizedJS,
    tokenizeJavaScript,
} from "../../js-parser";
import { parseStringLiteral } from "../../js-strings";
import { tokenize } from "../../js-tokenize";
import {
    createSymbolFor,
    logDiagnostic,
    logDiagnosticFor,
    logRawDiagnostic,
    logSemanticTokenFor,
    parsePassageReference,
} from "../../parser";
import { ParseLevel } from "../../parser-types";
import { ProjectIndex, ProjSymbol } from "../../project-index";
import { ETokenModifier, ETokenType } from "../../semantic-tokens";
import { rangeOf } from "../../utilities";

import {
    capturePreSemanticTokenFor,
    ParsingState,
    tokenizeWithScratchState,
} from "../types";
import {
    allMacros,
    isBuiltInMacro,
    MacroInfo,
    MacroParent,
    parseArgsAsTwineScript,
} from "./macros";
import {
    audioFirstArgument,
    audioIdSymbolKinds,
    audioSelectorIds,
    definesAudioId,
    isAudioId,
    trimAudioId,
} from "./sugarcube-audio";
import {
    ClaimedMarkup,
    htmlAttrRegex,
    MacroWalk,
    scriptMacroLanguage,
} from "./sugarcube-macro-walk";
import {
    decodeHtmlEntities,
    splitAttributeValue,
    trimAttributeText,
} from "./sugarcube-html-entities";
import { createSugarCubeScriptExtractor } from "./sugarcube-script-symbols";
import {
    findSpecialPassage,
    findSpecialTag,
    hasNonMarkupTag,
    isDeprecated,
    isNonMarkupPassage,
    isStoryInterface,
    isSupported,
    storyInterfaceAttributes,
} from "./sugarcube-special-names";
import {
    areTemplatesAvailable,
    bareUrlPattern,
    templateNamePattern,
} from "./sugarcube-templates";
import {
    MacroLocationInfo,
    OSugarCubeSymbolKind,
    SugarCubeParserAPI,
    SugarCubeParsingState,
    SugarCubeSymbolKind,
} from "./types";
import {
    eraseHtmlComments,
    createVariableAndPropertyReferences,
    macroUseKind,
    reportDeprecatedWidgetArgs,
} from "./sugarcube-utils";
import {
    ArgumentToken,
    LinkMarkupData,
    MacroParse,
    parseSquareBracketedMarkup,
    parseSugarCubeImageSource,
    parseSugarCubeTwineLink,
    tokenizeMacroArguments,
} from "./sc2/sc2-lexer-parser";
import * as SC2Patterns from "./sc2/sc2-patterns";
import {
    isTwineScriptExpression,
    startIsVarRegexp,
    sugarCubeExcludedGlobals,
    tokenizeTwineScript,
    tokenizeTwineScriptAttribute,
} from "./sc2/sc2-twinescript";
import {
    Arg as T3LTArg,
    ArgType as T3LTArgType,
    detectArgType,
    macroArgumentTokenToT3LTArg,
    parseMacroParameters,
} from "./sc2/t3lt-parameters";

/**
 * Parse all macro arguments.
 * (Effectively this parses only the built-in macros, as, when this file is loaded,
 * the custom macros aren't available.)
 */
Object.values(allMacros()).map((macro) => {
    if (Array.isArray(macro.arguments)) {
        const parsedArguments = parseMacroParameters(macro.arguments, {}); // Ignore enums since they only apply to custom macros
        if (!(parsedArguments instanceof Error)) {
            macro.parsedArguments = parsedArguments;
        }
    }
});

/**
 * Get SugarCube-specific symbol definitions across all indexed documents.
 *
 * @param kind Kind of SugarCube symbol definitions to return.
 * @param index Project index.
 * @returns List of definitions.
 */
export function getSugarCubeDefinitions(
    kind: SugarCubeSymbolKind,
    index: ProjectIndex,
): ProjSymbol[] {
    return index.getProjectDefinitions(kind);
}

/**
 * Regex to match SugarCube 2 naked variables in passage text.
 * Supported syntax:
 *   $variable
 *   $variable.property
 *   $variable[numericIndex]
 *   $variable["property"]
 *   $variable['property']
 *   $variable[$indexOrPropertyVariable]
 *   as well as chained properties and array accessors
 * In any of the above, the `$` sigil (for global variables) can be
 * replaced by `_` (for temporary variables).
 */
const nakedVariableRegex = new RegExp(
    [
        `(?:(?:(?<!\\w)|(?<=(?<!_)(?:__)+))${SC2Patterns.nakedVariable})`, // variable
        `(?:`,
        [
            `(?:\\.(?:${SC2Patterns.identifier}))`, // property
            `(?:\\[(?:\\d+)\\])`, // numeric accessor
            `(?:\\[(?:("|')(?:\\\\.|(?!\\\\|\\1).)+\\1)\\])`, // string accessor
            `(?:\\[(?:${SC2Patterns.twineScriptVariable})\\])`, // variable accessor
        ].join("|"),
        `)*`,
    ].join(""),
    "g",
);

/**
 * Parse text as a JavaScript script.
 *
 * @param text Text to parse.
 * @param textIndex Index in the document where the text begins (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 * @param scriptLocal Whether to record declarations for Story JavaScript or
 * uses for a passage's `<<script>>` for the script-local declaration check.
 */
function parseAsJavaScript(
    text: string,
    textIndex: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
    scriptLocal: "declarations" | "uses",
): void {
    // We don't have a language server for JS, so we create an embedded document
    // for it that gets passed to our completions and hover functions, but we also
    // separately tokenize it.
    const tokens = tokenizeJavaScript(
        true,
        text,
        textIndex,
        state.textDocument,
        sugarcubeState,
        {
            isAssignmentContext: true,
            extractScriptSymbols: createSugarCubeScriptExtractor({
                formatVersion: sugarcubeState.formatVersion,
                scriptLocal,
            }),
            isWholeFile: state.isWholeFile,
        },
    );
    createVariableAndPropertyReferences(tokens, state, sugarcubeState);
    state.callbacks.onEmbeddedDocument(
        EmbeddedDocument.create(
            "script",
            "javascript",
            text,
            textIndex,
            state.textDocument,
            false,
            true,
        ),
    );
}

/**
 * Parse naked variables (i.e. sigiled variables in passage text).
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 */
function parseNakedVariables(
    passageText: string,
    textIndex: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): void {
    for (const m of passageText.matchAll(nakedVariableRegex)) {
        createVariableAndPropertyReferences(
            tokenizeTwineScript(
                m[0],
                m.index + textIndex,
                state.textDocument,
                sugarcubeState,
            ),
            state,
            sugarcubeState,
        );
    }
}

// SugarCube's template markup (`?name`), w/the name in group 1, and its bare
// URLs, which it matches first
const templateOrUrlRegex = new RegExp(
    `${bareUrlPattern}|\\?(${templateNamePattern})`,
    "g",
);

/**
 * Parse template markup (`?name`) in passage markup.
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 */
function parseTemplates(
    passageText: string,
    textIndex: number,
    state: ParsingState,
): void {
    if (!areTemplatesAvailable(state.storyFormat?.formatVersion)) return;
    for (const m of passageText.matchAll(templateOrUrlRegex)) {
        const name = m[1];
        if (name === undefined) continue;
        state.callbacks.onSymbolReference(
            createSymbolFor(
                name,
                textIndex + m.index + 1,
                OSugarCubeSymbolKind.Template,
                state.textDocument,
            ),
        );
    }
}

const customStyleRegex = /@@((?:.|\r?\n)*?)@@/gm;
const inlineCssRegex = new RegExp(SC2Patterns.inlineCss, "g");
const singleCssIdOrClass = new RegExp(SC2Patterns.singleCssIdOrClass, "g");

/**
 * Parse custom styles.
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 */
function parseCustomStyles(
    passageText: string,
    textIndex: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): void {
    for (const m of passageText.matchAll(customStyleRegex)) {
        // Capture tokens for the custom style tokens
        capturePreSemanticTokenFor(
            "@@",
            m.index + textIndex,
            ETokenType.decorator,
            [],
            sugarcubeState,
        );
        capturePreSemanticTokenFor(
            "@@",
            m.index + m[0].length - 2 + textIndex,
            ETokenType.decorator,
            [],
            sugarcubeState,
        );
        // Parse the inline CSS, which has to be contiguous
        let nextIndex = 0; // Where the next match should be for it to be contiguous
        inlineCssRegex.lastIndex = 0;
        let cssMatch: RegExpExecArray | null;
        while (
            (cssMatch = inlineCssRegex.exec(m[1])) !== null &&
            cssMatch.index === nextIndex
        ) {
            let curNdx = m.index + 2 + cssMatch.index + textIndex; // +2 for @@
            if (cssMatch[1] !== undefined) {
                curNdx += cssMatch[1].length;
                // Groups 1, 2, 3, 4: [space] style [space:space] value;
                capturePreSemanticTokenFor(
                    cssMatch[2],
                    curNdx,
                    ETokenType.property,
                    [],
                    sugarcubeState,
                );
                // This isn't necessarily a string, but go with that for simplicity
                capturePreSemanticTokenFor(
                    cssMatch[4],
                    curNdx + cssMatch[2].length + cssMatch[3].length,
                    ETokenType.string,
                    [],
                    sugarcubeState,
                );
            } else {
                // Groups 5, 6:       [space] #id.classname.otherClass; <- can have spaces in between IDs and classnames
                curNdx += cssMatch[5].length;
                // Parse each ID or class
                singleCssIdOrClass.lastIndex = 0;
                for (const idOrClassMatch of cssMatch[6].matchAll(
                    singleCssIdOrClass,
                )) {
                    capturePreSemanticTokenFor(
                        idOrClassMatch[0].trimEnd(),
                        curNdx + idOrClassMatch.index,
                        ETokenType.class,
                        [],
                        sugarcubeState,
                    );
                }
            }

            nextIndex = cssMatch.index + cssMatch[0].length;
        }
    }
}

/**
 * Parse Twine links and remove them from the text.
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 * @returns The passage text with Twine links removed.
 */
function parseAndRemoveTwineLinks(
    passageText: string,
    textIndex: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): string {
    // Twine links in SugarCube can include TwineScript, which can have all
    // kinds of array reference shenanigans, so we can't do a simple regex
    // search. Instead, iterate over all possible link-opening sigils
    for (const m of passageText.matchAll(/\[(?:[<>]?img)?\[[^]/gi)) {
        const markupData = parseSugarCubeTwineLink(
            passageText,
            m.index,
            textIndex,
            state,
            sugarcubeState,
        );
        if (
            markupData.error === undefined &&
            (markupData.isImage ||
                (markupData.isLink && markupData.link !== undefined))
        ) {
            // Blank out the link so any variables in it aren't re-parsed
            passageText =
                passageText.slice(0, m.index) +
                " ".repeat(markupData.endPosition - m.index) +
                passageText.slice(markupData.endPosition);
        }
    }

    return passageText;
}

const macroInASetterRegex = new RegExp(
    `(\\[\\[[^\\]]*\\]\\[.*?)((?:(?:${SC2Patterns.fullMacro}).*?)+)\\]`,
    "gm",
);

/**
 * The warning message for a macro that claimed markup or an SVG block hides.
 *
 * @param markup The claimed markup or SVG block.
 * @returns The message.
 */
function hiddenMacroMessage(markup: ClaimedMarkup): string {
    const partOf = (what: string) =>
        `SugarCube won't run a macro here because it's part of the ${what} before it.`;
    switch (markup.svgBlock !== undefined ? "svg-block" : markup.kind) {
        case "svg-block":
            return "SugarCube won't run a macro inside an `<svg>` element.";
        case "html":
        case "svg":
            return 'SugarCube won\'t run a macro inside an HTML tag. To set an attribute from TwineScript, use an attribute directive, like `@title="$x"`.';
        case "link":
        case "image":
            return "SugarCube won't run a macro inside link markup. Link text is evaluated as TwineScript, not markup. To build a link with macros, use `<<link>>`.";
        case "url":
            return partOf("URL");
        case "variable":
            return partOf("naked variable");
        case "style":
            return partOf("`@@` style");
        case "italics":
            return partOf("`//` italics");
    }
}

/**
 * Tokenize a receiver as the target of an opaque assignment.
 *
 * Only the path the receiver writes is marked written and opaque. Anything
 * else inside it, like an index variable in `$a[_i]`, stays a read.
 *
 * @param receiver Receiver text (w/o the quotes).
 * @param at Index of the receiver in the larger document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 * @param captureSemanticTokens Whether to capture the receiver's semantic tokens.
 * @returns Tokenized receiver, or undefined if it can't be an assignment target.
 */
function tokenizeReceiverTarget(
    receiver: string,
    at: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
    captureSemanticTokens = true,
): TokenizedJS | undefined {
    // Let the parser find the written path by assigning to the receiver.
    // The stand-in value adds no references, and its semantic tokens
    // (like the `=` operator) are dropped as they're outside the receiver.
    const end = at + receiver.length;
    const tokens = tokenizeWithScratchState(
        sugarcubeState,
        (scratchState) =>
            tokenizeTwineScript(
                `${receiver}={}`,
                at,
                state.textDocument,
                scratchState,
                { isSetterContext: true, isProgram: false },
            ),
        (t, tokens) =>
            captureSemanticTokens && tokens.error === undefined && t.at < end
                ? t
                : undefined,
    );
    if (tokens.error !== undefined) return undefined;

    // Receivers are opaque so we don't have to model each macro's value
    markTokenAssignmentsOpaque(tokens);
    return tokens;
}

/**
 * Quote an unquoted receiver argument so it names the variable.
 *
 * SugarCube's receiver macros take only names that start with a sigil
 * and treat it as TwineScript.
 *
 * @param receiver Receiver argument's text.
 * @param at Index where the receiver occurs in the document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 * @returns The text in double quotes, or single quotes if it contains a
 * double quote, or undefined if quoting doesn't make a name or the text
 * contains both kinds of quote.
 */
function quoteReceiver(
    receiver: string,
    at: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): string | undefined {
    if (receiver[0] !== "$" && receiver[0] !== "_") return undefined;
    if (
        tokenizeReceiverTarget(receiver, at, state, sugarcubeState, false) ===
        undefined
    ) {
        return undefined;
    }
    if (!receiver.includes('"')) return `"${receiver}"`;
    if (!receiver.includes("'")) return `'${receiver}'`;
    return undefined;
}

/**
 * A bareword macro argument that SugarCube evaluates rather than treating
 * as a literal (c.f. `parseArgs` in `src/markup/parserlib.js`).
 */
const evaluatedBarewordRegex = new RegExp(
    `^(?:${SC2Patterns.twineScriptVariable}|(?:settings|setup)[.[])`,
);

/**
 * Surround an unquoted receiver argument with back-ticks so that its value
 * names the variable.
 *
 * @param receiver Receiver argument's text.
 * @returns The text in back-ticks, or undefined if back-ticking changes
 * what SugarCube does with it.
 */
function backTickReceiver(receiver: string): string | undefined {
    if (receiver.includes("`")) return undefined;
    // SugarCube evaluates a bareword argument only if it starts with a
    // variable or with `setup` or `settings` property access. Other barewords
    // are literals, so back-ticking them would change their value. A back-tick
    // inside the text would end the back-ticked expression.
    if (!evaluatedBarewordRegex.test(receiver)) return undefined;
    return `\`${receiver}\``;
}

/**
 * Parse the arguments to a macro.
 *
 * @param macroName The name of the macro being parsed.
 * @param macroNameIndex Index of the macro's name in the larger document (zero-based).
 * @param args Unparsed arguments.
 * @param argsIndex Index of the unparsed arguments in the larger document (zero-based).
 * @param macroInfo Information about the macro the arguments belong to, if known.
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 */
function parseMacroArgs(
    macroName: string,
    macroNameIndex: number,
    args: string | undefined,
    argsIndex: number,
    macroInfo: MacroInfo | undefined,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): void {
    if (macroInfo?.parseArgs !== undefined) {
        // If we have information about a macro and it has a custom parser function, call it
        if (macroInfo.parseArgs(args, argsIndex, state, sugarcubeState)) {
            return; // A return of true means we're done parsing
        }
    } else if (macroInfo?.twineScriptArguments !== undefined) {
        // If it parses its args as TwineScript, then do that
        parseArgsAsTwineScript(args, argsIndex, state, sugarcubeState, {
            isSetterContext: macroInfo.twineScriptArguments === "setter",
        });
        return;
    }

    // If we have information about a macro and its arguments
    // are undefined (which means: don't do anything!), bail
    if (macroInfo !== undefined && macroInfo.arguments === undefined) {
        return;
    }

    // Note that we're going to have to do some mental disambiguation, as there are two
    // sets of arguments/tokens flying around: SC2 and T3LT (which are parsed from the SC2 ones).
    // On top of that, we deal with argument _format_ types, which are combined T3LT ArgTypes and
    // macro parameter types.

    // SugarCube 2 argument tokens
    const sc2ArgumentTokens =
        args !== undefined ? tokenizeMacroArguments(args, argsIndex) : [];

    // If we have macro arguments to parse against, do that first, as we'll use its
    // parsing information to produce semantic tokens and references
    if (macroInfo?.parsedArguments !== undefined) {
        // We got arguments definitions we can validate against
        const t3ltArgsAndErrors = sc2ArgumentTokens.map((t) =>
            macroArgumentTokenToT3LTArg(t, state, sugarcubeState),
        );

        // Since `macroArgumentTokenToT3LTArg()` can produce undefined values if
        // a lexed token doesn't convert to a T3LT macro argument, we need
        // to remove the undefined values and map T3LT macro argument indices
        // to original lexed token indices.
        const t3ltArgs: T3LTArg[] = [];
        const t3ltArgToSC2Token: Record<number, number> = {};
        let argCount = 0;
        for (const [ndx, t3ltArg] of t3ltArgsAndErrors.entries()) {
            if (t3ltArg !== undefined) {
                t3ltArgToSC2Token[argCount++] = ndx;
                t3ltArgs.push(t3ltArg);
            }
        }

        // Validate arguments, capture references and semantic tokens, and log errors
        const validationInfo = macroInfo.parsedArguments.validate(t3ltArgs);

        for (let [t3ltArgNdxStr, t3ltArgFormatType] of Object.entries(
            validationInfo.info.argFormatTypes,
        )) {
            const t3ltArgNdx = Number(t3ltArgNdxStr);
            const t3ltArg = t3ltArgs[t3ltArgNdx];
            const sc2Token = sc2ArgumentTokens[t3ltArgToSC2Token[t3ltArgNdx]];
            // t3ltArgFormatType is one of either the T3LT macro ArgType enum values or
            // the macro parameter types, all of which are defined in `t3lt-parameters.ts`

            // If the format type is "text", see if we can figure out what it is and transform it
            if (t3ltArgFormatType === "text") {
                t3ltArgFormatType = detectArgType(sc2Token.text);
            }
            if (
                t3ltArgFormatType === "null" ||
                t3ltArgFormatType === "undefined" ||
                t3ltArgFormatType === "true" ||
                t3ltArgFormatType === "false" ||
                t3ltArgFormatType === "NaN" ||
                t3ltArgFormatType === "bool"
            ) {
                // keyword
                capturePreSemanticTokenFor(
                    sc2Token.text,
                    sc2Token.at,
                    ETokenType.keyword,
                    [],
                    sugarcubeState,
                );
            } else if (t3ltArgFormatType === "number") {
                // number
                capturePreSemanticTokenFor(
                    sc2Token.text,
                    sc2Token.at,
                    ETokenType.number,
                    [],
                    sugarcubeState,
                );
            } else if (t3ltArgFormatType === "string") {
                // string
                capturePreSemanticTokenFor(
                    sc2Token.text,
                    sc2Token.at,
                    ETokenType.string,
                    [],
                    sugarcubeState,
                );
            } else if (t3ltArgFormatType === "var") {
                // variable
                state.callbacks.onSymbolReference(
                    createSymbolFor(
                        sc2Token.text,
                        sc2Token.at,
                        OSugarCubeSymbolKind.Variable,
                        state.textDocument,
                    ),
                );
                capturePreSemanticTokenFor(
                    sc2Token.text,
                    sc2Token.at,
                    ETokenType.variable,
                    [],
                    sugarcubeState,
                );
            } else if (
                t3ltArgFormatType === "link" ||
                t3ltArgFormatType === "linkNoSetter"
            ) {
                // Twine wiki link. We've already captured all semantic tokens and
                // passage refs above in the call to macroArgumentTokenToT3LTArg()
            } else if (t3ltArgFormatType === "receiver") {
                // A "$var" in quotes
                if (t3ltArg.type === T3LTArgType.String) {
                    const varName = sc2Token.text.slice(1, -1);
                    const varAt = sc2Token.at + 1;
                    const tokens = tokenizeReceiverTarget(
                        varName,
                        varAt,
                        state,
                        sugarcubeState,
                    );
                    // A receiver that can't be an assignment target
                    // doesn't have anything we can track
                    if (tokens !== undefined) {
                        createVariableAndPropertyReferences(
                            tokens,
                            state,
                            sugarcubeState,
                        );
                    }
                } else {
                    // Non-string receivers are okay, but often are a mistake
                    // (see https://github.com/cyrusfirheir/twee3-language-tools/issues/65).
                    // We'll suggest that they should be in back-ticks if they're not.
                    let receiver = sc2Token.text;
                    let receiverAt = sc2Token.at;
                    if (
                        receiver[0] === "`" &&
                        receiver[receiver.length - 1] === "`"
                    ) {
                        receiver = receiver.slice(1, -1);
                        receiverAt++;
                    } else {
                        const quoted = quoteReceiver(
                            sc2Token.text,
                            sc2Token.at,
                            state,
                            sugarcubeState,
                        );
                        const backTicked = backTickReceiver(sc2Token.text);
                        const end = sc2Token.at + sc2Token.text.length;
                        const asFix = (title: string, newText: string) => ({
                            title,
                            start: sc2Token.at,
                            end,
                            newText,
                        });
                        // Suggest only the fixes we offer
                        logDiagnostic(
                            DiagnosticCodes.SugarCubeUnquotedReceiver,
                            sc2Token.at,
                            end,
                            state,
                            `Receivers take a variable's name as a quoted string` +
                                (quoted === undefined
                                    ? ""
                                    : `, like ${quoted}`) +
                                (backTicked === undefined
                                    ? ""
                                    : `. If you mean for ${sc2Token.text}'s value to be the variable's name, ` +
                                      `surround it with back-ticks: ${backTicked}`),
                            {
                                preferredFix:
                                    quoted === undefined
                                        ? undefined
                                        : asFix(
                                              `Quote as \`${quoted}\``,
                                              quoted,
                                          ),
                                otherFixes:
                                    backTicked === undefined
                                        ? undefined
                                        : [
                                              asFix(
                                                  `Wrap \`${sc2Token.text}\` in back-ticks`,
                                                  backTicked,
                                              ),
                                          ],
                            },
                        );
                    }
                    // The expression's value names the receiver at runtime,
                    // so everything in it is a read
                    const tokens = tokenizeTwineScript(
                        receiver,
                        receiverAt,
                        state.textDocument,
                        sugarcubeState,
                    );
                    createVariableAndPropertyReferences(
                        tokens,
                        state,
                        sugarcubeState,
                    );
                }
            } else if (
                t3ltArgFormatType === "passage" &&
                t3ltArg.type !== T3LTArgType.Expression
            ) {
                // A bareword, string (the passage name is in the string), NaN, or number (sure),
                // or a variable, setup property or setting that names the passage at runtime
                // Name of the passage if the argument is a bareword
                let barewordName: string | undefined;
                if (t3ltArg.type === T3LTArgType.Bareword) {
                    barewordName = t3ltArg.value;
                } else if (t3ltArg.type === T3LTArgType.String) {
                    // SugarCube can't read an invalid string, so it isn't a
                    // passage reference
                    const literal = parseStringLiteral(sc2Token.text);
                    if (literal !== undefined) {
                        parsePassageReference(
                            literal.contents,
                            sc2Token.at + 1, // To skip the leading quote
                            state,
                            sugarcubeState,
                            literal,
                        );
                    }
                } else if (t3ltArg.type === T3LTArgType.NaN) {
                    barewordName = String(NaN);
                } else if (t3ltArg.type === T3LTArgType.Number) {
                    barewordName = String(t3ltArg.value);
                } else if (
                    t3ltArg.type === T3LTArgType.Variable ||
                    t3ltArg.type === T3LTArgType.SettingsSetupAccess
                ) {
                    // The passage name is only known at runtime so
                    // there's no passage reference
                    createVariableAndPropertyReferences(
                        tokenizeTwineScript(
                            sc2Token.text,
                            sc2Token.at,
                            state.textDocument,
                            sugarcubeState,
                        ),
                        state,
                        sugarcubeState,
                    );
                }
                if (barewordName !== undefined) {
                    parsePassageReference(
                        barewordName,
                        sc2Token.at,
                        state,
                        sugarcubeState,
                        {
                            text: sc2Token.text,
                            writtenIn: "sugarcube-bareword",
                        },
                    );
                }
            } else if (t3ltArg.type === T3LTArgType.Expression) {
                // We got a `backtick expression` (which we parse regardless of what kind of T3LT arg type it mapped to)
                createVariableAndPropertyReferences(
                    tokenizeTwineScript(
                        sc2Token.text.slice(1, -1), // Remove the backticks
                        sc2Token.at + 1,
                        state.textDocument,
                        sugarcubeState,
                    ),
                    state,
                    sugarcubeState,
                );
            }
        }

        for (const error of validationInfo.info.errors) {
            const errorToken =
                sc2ArgumentTokens[t3ltArgToSC2Token[error.index] ?? 0];
            if (errorToken === undefined) {
                logDiagnosticFor(
                    DiagnosticCodes.SugarCubeInvalidMacroArguments,
                    args ?? "",
                    argsIndex,
                    state,
                    error.error,
                );
            } else {
                logDiagnosticFor(
                    DiagnosticCodes.SugarCubeInvalidMacroArguments,
                    errorToken.text,
                    errorToken.at,
                    state,
                    error.error,
                );
            }
        }
        for (const warning of validationInfo.info.warnings) {
            const warningToken =
                sc2ArgumentTokens[t3ltArgToSC2Token[warning.index] ?? 0];
            if (warningToken === undefined) {
                logDiagnosticFor(
                    DiagnosticCodes.SugarCubeMacroArgumentWarning,
                    args ?? "",
                    argsIndex,
                    state,
                    warning.warning,
                );
            } else {
                logDiagnosticFor(
                    DiagnosticCodes.SugarCubeMacroArgumentWarning,
                    warningToken.text,
                    warningToken.at,
                    state,
                    warning.warning,
                );
            }
        }

        return;
    }

    for (const arg of sc2ArgumentTokens) {
        if (arg.type === MacroParse.Item.Error) {
            logDiagnosticFor(
                DiagnosticCodes.SugarCubeMacroArgumentParsingError,
                arg.text,
                arg.at,
                state,
                arg.message,
            );
        } else if (arg.type === MacroParse.Item.Bareword) {
            let jsTokens = tokenizeTwineScript(
                arg.text,
                arg.at,
                state.textDocument,
                sugarcubeState,
            );

            // Discard any variables that don't start with `$` or `_` (or `settings` or `setup`) and properties whose
            // scope doesn't start with the same. If it's not a variable, also get rid of the associated semantic token
            jsTokens.variables = jsTokens.variables.filter((v) => {
                const isVar = startIsVarRegexp.test(v.contents);
                if (!isVar) {
                    delete sugarcubeState.passageTokens[arg.at];
                }
                return isVar;
            });
            jsTokens.properties = jsTokens.properties.filter(
                (p) => p.prefix && startIsVarRegexp.test(p.prefix),
            );
            jsTokens.error = undefined; // Get rid of any errors

            createVariableAndPropertyReferences(
                jsTokens,
                state,
                sugarcubeState,
            );
        } else if (arg.type === MacroParse.Item.Expression) {
            // TwineScript code inside backticks
            createVariableAndPropertyReferences(
                tokenizeTwineScript(
                    arg.text.slice(1, -1),
                    arg.at + 1,
                    state.textDocument,
                    sugarcubeState,
                ),
                state,
                sugarcubeState,
            );
        } else if (arg.type === MacroParse.Item.String) {
            capturePreSemanticTokenFor(
                arg.text,
                arg.at,
                ETokenType.string,
                [],
                sugarcubeState,
            );
        } else if (arg.type === MacroParse.Item.SquareBracket) {
            // If the macro arguments won't later be parsed to be compared to the
            // macro's possible parameters, then we parse the square bracket items
            // to capture their semantic tokens and passage references.
            parseSugarCubeTwineLink(arg.text, 0, arg.at, state, sugarcubeState);
        } else if (arg.type === MacroParse.Item.Container) {
            // Array or object
            createVariableAndPropertyReferences(
                tokenizeTwineScript(
                    arg.text,
                    arg.at,
                    state.textDocument,
                    sugarcubeState,
                    { isProgram: false },
                ),
                state,
                sugarcubeState,
            );
        }
    }

    if (macroInfo?.arguments === true) {
        if (args === undefined || !args.trim()) {
            logDiagnosticFor(
                DiagnosticCodes.SugarCubeExpectedArguments,
                macroName,
                macroNameIndex,
                state,
            );
        }
    } else if (macroInfo?.arguments === false) {
        if (args !== undefined && args.trim()) {
            logDiagnosticFor(
                DiagnosticCodes.SugarCubeExpectedNoArguments,
                args,
                argsIndex,
                state,
            );
        }
    }
}

// Barewords SugarCube reads as something other than a string: variables,
// `settings`/`setup` accesses, and literals
const nonStringBarewordRegex =
    /^(?:[$_]|(?:settings|setup)[.[]|(?:null|undefined|true|false|NaN|Infinity)$|[-+]?(?:\d|\.\d))/;

/**
 * Get the text SugarCube reads as a string from a macro argument.
 *
 * @param token The argument.
 * @returns The text and its offset in the document, or undefined if the
 * argument isn't a literal string, or has escapes.
 */
function literalStringArgument(
    token: ArgumentToken,
): { text: string; at: number } | undefined {
    // SugarCube reads a quoted string's contents or a bareword's text as a string
    let text: string;
    let at = token.at;
    if (token.type === MacroParse.Item.Bareword) {
        if (nonStringBarewordRegex.test(token.text)) return undefined;
        text = token.text;
    } else if (token.type === MacroParse.Item.String) {
        const quote = token.text[0];
        if (token.text.length < 2 || !token.text.endsWith(quote))
            return undefined;
        text = token.text.slice(1, -1);
        at++;
        if (text.includes("\\")) return undefined;
    } else return undefined;
    return { text, at };
}

/**
 * Parse the audio IDs in a macro's first argument as `audioFirstArgument`
 * gives them: a definition, a reference, or the IDs in an audio selector.
 *
 * @param macroName The macro's name.
 * @param args Unparsed arguments.
 * @param argsIndex Index of the unparsed arguments in the document.
 * @param state Parsing state.
 */
function parseAudioIds(
    macroName: string,
    args: string | undefined,
    argsIndex: number,
    state: ParsingState,
): void {
    const audio = audioFirstArgument(macroName);
    if (args === undefined || audio === undefined) return;
    const token = tokenizeMacroArguments(args, argsIndex).at(0);
    const literal =
        token !== undefined ? literalStringArgument(token) : undefined;
    if (literal === undefined) return;
    const trimmed = trimAudioId(literal.text);
    // Selector IDs follow the ID rules, except for reserved groups, which
    // `audioSelectorIds` leaves out
    const ids =
        audio.kind === "selector"
            ? audioSelectorIds(literal.text)
            : isAudioId(audio.kind, trimmed.id)
              ? [{ id: trimmed.id, kind: audio.kind, at: trimmed.at }]
              : [];
    for (const { id, kind, at } of ids) {
        const symbol = createSymbolFor(
            id,
            literal.at + at,
            audioIdSymbolKinds[kind],
            state.textDocument,
        );
        if (definesAudioId(audio)) state.callbacks.onSymbolDefinition(symbol);
        else state.callbacks.onSymbolReference(symbol);
    }
}

/**
 * Log a diagnostic if a macro is deprecated in the story format version.
 *
 * @param name Name of the macro.
 * @param macroInfo Information about the macro.
 * @param at Index of the macro's name in the document.
 * @param state Parsing state.
 */
function logMacroDeprecation(
    name: string,
    macroInfo: MacroInfo,
    at: number,
    state: ParsingState,
): void {
    if (!MacroInfo.isDeprecated(macroInfo, state.storyFormat?.formatVersion))
        return;
    const asOf =
        macroInfo.deprecated === true
            ? ""
            : ` as of SugarCube version ${macroInfo.deprecated}`;
    const replacements = macroInfo.replacements ?? [];
    const advice =
        replacements.length > 0
            ? `; use ${replacements.map((r) => `\`<<${r.name}>>\``).join(" or ")} instead`
            : "";
    const end = at + name.length;
    const dropIn = replacements.find((r) => r.dropIn === true);
    logDiagnostic(
        DiagnosticCodes.Deprecated,
        at,
        end,
        state,
        `\`<<${name}>>\` is deprecated${asOf}${advice}`,
        dropIn === undefined
            ? undefined
            : {
                  preferredFix: {
                      title: `Replace \`<<${name}>>\` with \`<<${dropIn.name}>>\``,
                      start: at,
                      end,
                      newText: dropIn.name,
                  },
              },
    );
}

/**
 * Capture a reference to and semantic tokens for a macro.
 *
 * @param makeMacroRef Whether to make a macro reference.
 * @param macroName Name of the macro.
 * @param macroNameWithEnd Name of the macro in the text (which can include "end").
 * @param macroIndex Index of the macro's location in the document.
 * @param macroInfo Information about the macro, if known.
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 */
function captureMacroRefAndTokens(
    makeMacroRef: boolean,
    macroName: string,
    macroNameWithEnd: string,
    macroIndex: number,
    macroInfo: MacroInfo | undefined,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
) {
    if (makeMacroRef) {
        state.callbacks.onSymbolReference(
            createSymbolFor(
                macroName,
                macroIndex,
                macroUseKind(macroName, sugarcubeState),
                state.textDocument,
            ),
        );
    } else if (!isBuiltInMacro(macroName) && macroNameWithEnd.startsWith("/")) {
        // Record a (possible) story macro's `<</name>>` so's renaming it
        // can rewrite it
        state.callbacks.onSymbolReference(
            createSymbolFor(
                macroName,
                macroIndex + 1,
                OSugarCubeSymbolKind.StoryMacroClose,
                state.textDocument,
            ),
        );
    }

    // Capture semantic tokens for the macro itself
    const deprecated =
        macroInfo !== undefined &&
        MacroInfo.isDeprecated(macroInfo, state.storyFormat?.formatVersion);
    if (!deprecated) {
        capturePreSemanticTokenFor(
            macroNameWithEnd,
            macroIndex,
            ETokenType.function,
            [],
            sugarcubeState,
        );
        return;
    }
    // Strike through only the name as coverd by the deprecation diagnostic,
    // so a closing tag's "/" gets its own token
    let nameIndex = macroIndex;
    let name = macroNameWithEnd;
    if (name.startsWith("/")) {
        capturePreSemanticTokenFor(
            "/",
            macroIndex,
            ETokenType.function,
            [],
            sugarcubeState,
        );
        nameIndex++;
        name = name.slice(1);
    }
    capturePreSemanticTokenFor(
        name,
        nameIndex,
        ETokenType.function,
        [ETokenModifier.deprecated],
        sugarcubeState,
    );
}

/**
 * Parse the contents of a <<script>> macro.
 *
 * @param contents Contents of the script macro.
 * @param contentsIndex Index of the contents in the document (zero-based).
 * @param isTwinescript True if it's a TwineScript macro; false if it's JavaScript.
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 * @returns
 */
function parseScriptMacro(
    contents: string,
    contentsIndex: number,
    isTwinescript: boolean,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): void {
    // The macro walk leaves a script body's comments in place
    tokenize(contents, (isBlock, start, end) => {
        if (isBlock) {
            capturePreSemanticTokenFor(
                contents.slice(start, end),
                start + contentsIndex,
                ETokenType.comment,
                [],
                sugarcubeState,
            );
        }
    });

    if (isTwinescript) {
        createVariableAndPropertyReferences(
            tokenizeTwineScript(
                contents,
                contentsIndex,
                state.textDocument,
                sugarcubeState,
            ),
            state,
            sugarcubeState,
        );
    } else {
        // Tokenize as a JavaScript program
        parseAsJavaScript(
            contents,
            contentsIndex,
            state,
            sugarcubeState,
            "uses",
        );
    }
}

/**
 * Determine if a macro is available given the SugarCube version.
 *
 * @param macroText The macro's name.
 * @param macroIndex The macro's index in the larger document.
 * @param macroInfo Information about the macro.
 * @param state Parsing state.
 */
function checkMacroAvailability(
    macroText: string,
    macroIndex: number,
    macroInfo: MacroInfo,
    state: ParsingState,
): void {
    // A missing or broken story format version reports nothing
    const storyFormatVersion = state.storyFormat?.formatVersion;
    const availability = MacroInfo.availability(macroInfo, storyFormatVersion);
    if (availability === "not-yet") {
        logDiagnosticFor(
            DiagnosticCodes.NotAvailableYet,
            macroText,
            macroIndex,
            state,
            `\`${macroInfo.name}\` isn't available until SugarCube version ${macroInfo.since} but your StoryFormat version is ${storyFormatVersion}`,
        );
    } else if (availability === "removed") {
        logDiagnosticFor(
            DiagnosticCodes.Removed,
            macroText,
            macroIndex,
            state,
            `\`${macroInfo.name}\` was removed in SugarCube version ${macroInfo.removed} and your StoryFormat version is ${storyFormatVersion}`,
        );
    }
}

/**
 * Parse SugarCube macros.
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 * @returns The passage text with macros and unparsed text removed.
 */
function parseAndRemoveMacros(
    passageText: string,
    textIndex: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): string {
    // To erase the macros from the passage text, we'll carve it into substrings
    // that we concatenate at the end for speed
    const macrolessStrings: string[] = [];
    let lastIndex = 0;
    const knownMacros = sugarcubeState.api.allMacros();

    // If we ever go away from linear parsing and add recursion, we'll need
    // to revisit how we're tracking unclosed macros.
    sugarcubeState.unclosedMacros = [];
    const walk = new MacroWalk(knownMacros, sugarcubeState.unclosedMacros);
    const macroChildren: Record<number, MacroLocationInfo[]> = {}; // Map of parent macro ID to list of child macros
    for (const walked of walk.macros(passageText)) {
        // A tag SugarCube never runs only counts for nesting
        if (walked.inert) {
            walk.update(walked);
            continue;
        }

        const m = walked.match;
        const macroIndex = m.index + 2; // Index of the start of the macro (inside the <<)

        // macroEnd: "end" or "/" at the start of the macro (e.g. <</if>>) (group 1)
        // macroName: name of the macro (group 2)
        // macroBody: the body of the macro (e.g. its arguments) (group 4)
        const [, macroEnd, macroName, , macroBody] = m;
        const macroBodyIndex = walked.bodyIndex;
        const isOpenMacro = walked.isOpen; // whether the macro is an opening one (i.e. not a close or self-closing one)
        const name = walked.name;
        const macroInfo = walked.info;

        // If we're inside a <<script>> macro and the new macro isn't a
        // <</script>>, then don't actually capture the macro
        if (walked.inScriptBody) continue;

        // The macro's name as written w/any "/" or "end" prefix
        const nameAsWritten = (macroEnd ?? "") + macroName;
        // Mention that e.g. "<<endif>>" alternate ending macros are deprecated
        if (walked.endVariant) {
            logDiagnosticFor(
                DiagnosticCodes.Deprecated,
                nameAsWritten,
                textIndex + macroIndex,
                state,
                `<<end${macroName}>> is deprecated; use <</${macroName}>> instead`,
            );
        } else if (macroInfo !== undefined) {
            // The resolved name can include an "end" prefix so it's the
            // tail of the name as written
            const nameAsWritten = (macroEnd ?? "") + macroName;
            logMacroDeprecation(
                name,
                macroInfo,
                textIndex + macroIndex + nameAsWritten.length - name.length,
                state,
            );
        }

        captureMacroRefAndTokens(
            isOpenMacro,
            name,
            nameAsWritten,
            textIndex + macroIndex,
            macroInfo,
            state,
            sugarcubeState,
        );

        if (macroInfo !== undefined) {
            // Special case <</script>> to handle its contents
            if (walked.closesScript !== undefined) {
                const isTwinescript =
                    scriptMacroLanguage(walked.closesScript.fullText) ===
                    "twinescript";
                // lastIndex points at the text right after the opening <<script>> macro
                const scriptContents = passageText.slice(lastIndex, m.index);

                parseScriptMacro(
                    scriptContents,
                    lastIndex + textIndex,
                    isTwinescript,
                    state,
                    sugarcubeState,
                );

                // Erase its inner contents now that we've handled it
                macrolessStrings.push(" ".repeat(scriptContents.length));
                lastIndex = m.index;
            }

            // Check the availability (only for opening/self-closing macros)
            if (isOpenMacro)
                checkMacroAvailability(
                    m[0],
                    m.index + textIndex,
                    macroInfo,
                    state,
                );

            // Handle open/close macros
            if (macroInfo.container) {
                const opening = walk.update(walked, (closing) => {
                    // If the macro has a container parser, pass it the kids.
                    if (macroInfo.parseChildren !== undefined) {
                        const children = macroChildren[closing.id] ?? [];

                        // Shift the kids' locations to be relative to
                        // the document instead of the passage text
                        for (const child of children) {
                            child.at += textIndex;
                        }
                        macroInfo.parseChildren(
                            children,
                            state,
                            sugarcubeState,
                        );
                    }
                    delete macroChildren[closing.id];
                });
                if (!isOpenMacro) {
                    const openingMacroAt = opening?.at;
                    if (openingMacroAt === undefined) {
                        logDiagnosticFor(
                            DiagnosticCodes.SugarCubeMissingOpenMacro,
                            m[0],
                            m.index + textIndex,
                            state,
                            `Opening macro <<${macroInfo.name}>> not found`,
                        );
                    }
                    // If this is a <<widget>> macro, capture its range
                    else if (
                        macroInfo.name ===
                        (knownMacros["widget"]?.name || "widget")
                    ) {
                        sugarcubeState.widgetMacroRanges.push(
                            rangeOf(
                                openingMacroAt + textIndex,
                                m.index + textIndex,
                                state.textDocument,
                            ),
                        );
                    }
                }
            } else if (!isOpenMacro) {
                // If a macro isn't a container, it can't have a closing macro
                logDiagnosticFor(
                    DiagnosticCodes.SugarCubeMacroHasNoClosingMacro,
                    m[0],
                    m.index + textIndex,
                    state,
                    `<<${macroInfo.name}>> macro isn't a container and so doesn't have a closing macro`,
                );
            }

            // Handle child macros
            if (macroInfo.parents) {
                // Make sure we're within our parent
                const parentNames = MacroParent.namesOf(macroInfo.parents);
                const parentMacroInfo = walk.liveOpenMacros.findLast((m) =>
                    parentNames.includes(m.name),
                );
                if (parentMacroInfo !== undefined) {
                    // Record the child and check the number of times it's appeared (if there's a limit)
                    if (macroChildren[parentMacroInfo.id] === undefined) {
                        macroChildren[parentMacroInfo.id] = [];
                    }
                    macroChildren[parentMacroInfo.id].push({
                        name: macroInfo.name,
                        at: m.index,
                        fullText: m[0],
                        id: walk.newMacroId(),
                    });
                    const macroParent = macroInfo.parents.find(
                        (p) =>
                            MacroParent.is(p) &&
                            p.name === parentMacroInfo.name,
                    );
                    if (MacroParent.is(macroParent)) {
                        // Make sure we don't have too many of the same kind of child macro
                        const childCount = macroChildren[
                            parentMacroInfo.id
                        ].filter((info) => info.name === macroInfo.name).length;
                        if (childCount > macroParent.max) {
                            logDiagnosticFor(
                                DiagnosticCodes.SugarCubeTooManyChildMacros,
                                m[0],
                                m.index + textIndex,
                                state,
                                `Child macro <<${macroName}>> can be used at most ${macroParent.max} time${macroParent.max > 1 ? "s" : ""}`,
                            );
                        }
                    }
                } else {
                    let errorMessage = `Must be inside <<${parentNames[0]}>> macro`;
                    if (parentNames.length > 1) {
                        errorMessage =
                            "Must be inside one of the following macros: " +
                            parentNames.map((name) => `<<${name}>>`).join(", ");
                    }
                    logDiagnosticFor(
                        DiagnosticCodes.SugarCubeMissingParentMacro,
                        m[0],
                        m.index + textIndex,
                        state,
                        errorMessage,
                    );
                }
            }
        }

        // Handle arguments, if any. (We call this even if there are no
        // arguments b/c the macro may expect arguments)
        if (isOpenMacro) {
            parseAudioIds(
                macroName,
                macroBody,
                macroBodyIndex + textIndex,
                state,
            );
            parseMacroArgs(
                (macroEnd ?? "") + macroName,
                macroIndex + textIndex,
                macroBody,
                macroBodyIndex + textIndex,
                macroInfo,
                state,
                sugarcubeState,
            );
        } else if (macroBody.trim()) {
            logDiagnosticFor(
                DiagnosticCodes.SugarCubeExpectedNoArguments,
                macroBody,
                macroBodyIndex + textIndex,
                state,
                "Closing macros don't take arguments",
            );
        }

        // Collect substrings with the macro erased so we don't double-parse its contents
        macrolessStrings.push(
            walk.erasedText.slice(lastIndex, m.index),
            " ".repeat(m[0].length),
        );
        lastIndex = m.index + m[0].length;
    }
    const erasedText = walk.erasedText;

    // Comments get semantic tokens, and <style> blocks get CSS documents
    for (const span of walk.unparsedSpans) {
        if (span.kind === "comment") {
            capturePreSemanticTokenFor(
                span.text,
                span.at + textIndex,
                ETokenType.comment,
                [],
                sugarcubeState,
            );
        } else if (span.kind === "style") {
            // The opening tag ends at the first `>`; the span ends with `</style>`
            const cssAt = span.text.indexOf(">") + 1;
            const css = parseStyleBlockImages(
                span.text.slice(cssAt, -"</style>".length),
                span.at + cssAt + textIndex,
                state,
                sugarcubeState,
            );
            state.callbacks.onEmbeddedDocument(
                EmbeddedDocument.create(
                    "stylesheet",
                    "css",
                    css,
                    span.at + cssAt + textIndex,
                    state.textDocument,
                ),
            );
        }
    }

    // Warn on any macro that's inside of the setter portion of a link
    const setterMacros: { at: number; end: number }[] = [];
    for (const m of erasedText.matchAll(macroInASetterRegex)) {
        const at = m.index + m[1].length;
        setterMacros.push({ at, end: at + m[2].length });
        logDiagnosticFor(
            DiagnosticCodes.SugarCubeLinkSetterIgnoresMacros,
            m[2],
            at + textIndex,
            state,
        );
    }

    // Warn on macros that markup or an SVG block hides, unless the setter
    // warning already covers them
    for (const { match, markup } of walk.hiddenMacros()) {
        if (
            setterMacros.some((s) => s.at <= match.index && match.index < s.end)
        )
            continue;
        logDiagnosticFor(
            DiagnosticCodes.SugarCubeHiddenMacro,
            match[0],
            match.index + textIndex,
            state,
            hiddenMacroMessage(markup),
        );
    }

    // If we have any lingering open tags, they're missing their close tags
    for (const openTag of walk.liveOpenMacros) {
        // If it's a widget, capture the range as being from its opening to the passage's end
        if (openTag.name === (knownMacros["widget"]?.name || "widget")) {
            sugarcubeState.widgetMacroRanges.push(
                rangeOf(
                    openTag.at + textIndex,
                    passageText.length + textIndex,
                    state.textDocument,
                ),
            );
        }
        logDiagnosticFor(
            DiagnosticCodes.SugarCubeMissingCloseMacro,
            openTag.fullText,
            openTag.at + textIndex,
            state,
            `Closing macro <</${openTag.name}>> not found`,
        );
    }
    sugarcubeState.unclosedMacros = [];

    // Include all text after the last macro
    macrolessStrings.push(erasedText.slice(lastIndex));

    return macrolessStrings.join("");
}

/**
 * Image markup in CSS.
 *
 * From `cssImage` in SugarCube's `patterns.js`.
 */
const cssImageRegex = /\[[<>]?[Ii][Mm][Gg]\[(?:\s|\S)*?\]\]+/g;

/**
 * Mask the image markup in CSS.
 *
 * @param css The CSS.
 * @param onImage Called with each image markup that parses fully and its index in the CSS (zero-based).
 * @returns The CSS with each parsed image markup replaced by a same-length `url()`.
 */
function maskCssImages(
    css: string,
    onImage?: (markupData: LinkMarkupData, at: number) => void,
): string {
    // SugarCube rewrites each image markup that parses fully to `url("…")`
    // and leaves the rest alone. It evaluates the source as it does any image's.
    return css.replace(cssImageRegex, (image: string, at: number) => {
        const markupData = parseSquareBracketedMarkup(image, 0);
        if (
            markupData.error !== undefined ||
            markupData.endPosition < image.length
        ) {
            return image;
        }
        onImage?.(markupData, at);
        return `url(${" ".repeat(image.length - "url()".length)})`;
    });
}

/**
 * Parse image markup in a `<style>` block's CSS.
 *
 * SugarCube evaluates each image's source as it does any image's. It drops
 * the link and setter.
 *
 * @param css The block's CSS.
 * @param cssIndex Index of the CSS in the document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 * @returns The CSS with each parsed image markup replaced by a same-length `url()`.
 */
function parseStyleBlockImages(
    css: string,
    cssIndex: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): string {
    return maskCssImages(css, (markupData, at) =>
        parseSugarCubeImageSource(
            markupData,
            cssIndex + at,
            state,
            sugarcubeState,
        ),
    );
}

const htmlTagRegex = new RegExp(SC2Patterns.htmlTag, "gm");
const sc2AttrsAndDirectives = new RegExp(
    `(data-(?:passage|setter)|(@|sc-eval:)${SC2Patterns.htmlAttrName})\\s*=\\s*(${SC2Patterns.htmlAttrValue})`,
    "gi",
);
const hrefAttr = new RegExp(
    `\\bhref(?:\\s*=\\s*${SC2Patterns.htmlAttrValue})?`,
    "i",
);

/**
 * Parse HTML attributes and attribute directives.
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 * @returns The passage text with the attributes and attribute directives removed.
 */
function parseHtmlAttributesAndDirectives(
    passageText: string,
    textIndex: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): string {
    for (const m of passageText.matchAll(htmlTagRegex)) {
        const tag = m[0];
        const tagIndex = m.index;
        for (const m1 of tag.matchAll(sc2AttrsAndDirectives)) {
            const attrIndex = tagIndex + m1.index;
            const attrName = m1[1];
            const lowerAttrName = attrName.toLowerCase();
            const evalDirective = m1[2];
            const attrValue = splitAttributeValue(m1[3]);
            const attrContents = attrValue.text;
            // The value ends the match
            const attrContentsIndex =
                attrIndex + m1[0].length - m1[3].length + attrValue.at;

            // data-passage can be a passage or TwineScript.
            // Everything else gets treated as TwineScript.
            if (lowerAttrName === "data-passage") {
                const decoded = decodeHtmlEntities(attrContents);
                if (!isTwineScriptExpression(decoded)) {
                    parsePassageReference(
                        decoded,
                        textIndex + attrContentsIndex,
                        state,
                        sugarcubeState,
                        attrValue,
                    );
                } else {
                    createVariableAndPropertyReferences(
                        tokenizeTwineScriptAttribute(
                            attrContents,
                            textIndex + attrContentsIndex,
                            state.textDocument,
                            sugarcubeState,
                            { isProgram: false }, // SC2 checks it as an expression
                        ),
                        state,
                        sugarcubeState,
                    );
                }
                // Make sure we don't have an href attribute, too
                if (hrefAttr.test(tag)) {
                    logDiagnosticFor(
                        DiagnosticCodes.SugarCubeEitherDataPassageOrHref,
                        attrName,
                        textIndex + attrIndex,
                        state,
                    );
                }
            } else {
                const isDataSetter = lowerAttrName.endsWith("data-setter");

                createVariableAndPropertyReferences(
                    tokenizeTwineScriptAttribute(
                        attrContents,
                        textIndex + attrContentsIndex,
                        state.textDocument,
                        sugarcubeState,
                    ),
                    state,
                    sugarcubeState,
                    isDataSetter, // data-setter acts like a <<set>> macro: variable assignment is also declaration
                );
                // Make sure we don't have an evaluation directive on a data-setter attribute
                if (evalDirective !== undefined && isDataSetter) {
                    logDiagnosticFor(
                        DiagnosticCodes.SugarCubeNoEvaluationDirective,
                        evalDirective,
                        textIndex + attrIndex,
                        state,
                    );
                }
            }
        }
        // Blank out the tag so we don't accidentally
        // capture apparent variables in non-data attributes
        passageText =
            passageText.slice(0, tagIndex) +
            " ".repeat(tag.length) +
            passageText.slice(tagIndex + tag.length);
    }

    return passageText;
}

/**
 * Parse the passage names in the attributes of `StoryInterface`'s elements.
 *
 * Every SugarCube version's names are indexed, so renaming a passage never
 * misses one.
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 */
function parseStoryInterface(
    passageText: string,
    textIndex: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): void {
    for (const tag of eraseHtmlComments(passageText).matchAll(htmlTagRegex)) {
        for (const m of tag[0].matchAll(htmlAttrRegex)) {
            const attrName = m[1].toLowerCase();
            if (!storyInterfaceAttributes.some((a) => a.name === attrName))
                continue;
            const value = m[2] ?? "";
            const { text, at, writtenIn } = splitAttributeValue(value);
            // SugarCube trims the name and, unlike in markup, never evaluates
            // it as TwineScript
            const trimmed = trimAttributeText(text);
            if (trimmed.text === "") continue;
            // Rename may put quotes around an unquoted value, so it's
            // covered whole
            const source =
                writtenIn === "unquoted-attribute" ? { text, at: 0 } : trimmed;
            // The value ends the match
            const valueIndex = tag.index + m.index + m[0].length - value.length;
            parsePassageReference(
                decodeHtmlEntities(trimmed.text),
                textIndex + valueIndex + at + source.at,
                state,
                sugarcubeState,
                { text: source.text, writtenIn },
            );
        }
    }
}

/**
 * Check for special passages that are deprecated or unsupported.
 *
 * @param state Parsing state.
 */
function checkForSpecialPassages(state: ParsingState): void {
    const passageName = state.currentPassage?.name;
    const formatVersion = state.storyFormat?.formatVersion;
    const specialPassage = findSpecialPassage(passageName?.contents);
    if (
        passageName !== undefined &&
        specialPassage !== undefined &&
        formatVersion !== undefined
    ) {
        if (!isSupported(specialPassage, formatVersion)) {
            logRawDiagnostic(
                createDiagnosticFromRange(
                    DiagnosticCodes.IgnoredInThisVersion,
                    passageName.location.range,
                    `${specialPassage.name} isn't supported in SugarCube version ${formatVersion}`,
                ),
                state,
            );
        }
        if (isDeprecated(specialPassage, formatVersion)) {
            logRawDiagnostic(
                createDiagnosticFromRange(
                    DiagnosticCodes.Deprecated,
                    passageName.location.range,
                    `${specialPassage.name} is deprecated as of SugarCube version ${specialPassage.deprecated}`,
                ),
                state,
            );
        }
    }
}

/**
 * Check a passage's tags and generate any needed embedded documents
 * for the entire passage.
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 */
function checkPassageTags(
    passageText: string,
    textIndex: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): void {
    const tags = state.currentPassage?.tags ?? [];
    const tagNames = tags.map((t) => t.contents);
    // `StoryInterface` isn't markup, but it's still HTML
    let isHtmlPassage = !hasNonMarkupTag(tagNames);
    const mediaTags = tags.filter((x) => findSpecialTag(x.contents)?.isMedia);
    if (tagNames.includes("script")) {
        // We'll tokenize the contents as a program, but not capture variable and
        // property references
        tokenizeJavaScript(
            true,
            passageText,
            textIndex,
            state.textDocument,
            sugarcubeState,
        );
        isHtmlPassage = false;
    } else if (mediaTags.length === 1) {
        const mediaTag = findSpecialTag(mediaTags[0].contents);
        if (
            mediaTag !== undefined &&
            state.storyFormat?.formatVersion !== undefined &&
            !isSupported(mediaTag, state.storyFormat.formatVersion)
        ) {
            logRawDiagnostic(
                createDiagnosticFromRange(
                    DiagnosticCodes.IgnoredInThisVersion,
                    mediaTags[0].location.range,
                    `${mediaTags[0].contents} isn't supported in SugarCube version ${state.storyFormat.formatVersion}`,
                ),
                state,
            );
        }
    } else if (mediaTags.length > 1) {
        // We only allow one media tag
        for (const tag of mediaTags) {
            logRawDiagnostic(
                createDiagnosticFromRange(
                    DiagnosticCodes.SugarCubeNoMultipleMediaPassageTags,
                    tag.location.range,
                ),
                state,
            );
        }
    } else {
        for (const tag of tags) {
            const specialTag = findSpecialTag(tag.contents);
            if (
                specialTag !== undefined &&
                isDeprecated(specialTag, state.storyFormat?.formatVersion)
            ) {
                logRawDiagnostic(
                    createDiagnosticFromRange(
                        DiagnosticCodes.Deprecated,
                        tag.location.range,
                        `${specialTag.name} is deprecated as of SugarCube version ${specialTag.deprecated}`,
                    ),
                    state,
                );
            }
        }
    }

    // Generate an embedded HTML document for the entire passage if needed
    if (isHtmlPassage)
        state.callbacks.onEmbeddedDocument(
            EmbeddedDocument.create(
                (state.currentPassage?.name.contents ?? "placeholder").replace(
                    " ",
                    "-",
                ),
                "html",
                passageText,
                textIndex,
                state.textDocument,
                true,
            ),
        );
}

/**
 * Parse the text of a SugarCube stylesheet passage.
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 */
export function parseStylesheetPassage(
    passageText: string,
    textIndex: number,
    state: ParsingState,
): void {
    // SugarCube's `StyleWrapper` (`stylewrapper.js`) rewrites image markup to
    // `url()`. It uses the source as literal text, so the image markup has
    // no references.
    state.callbacks.onEmbeddedDocument(
        EmbeddedDocument.create(
            "stylesheet",
            "css",
            maskCssImages(passageText),
            textIndex,
            state.textDocument,
        ),
    );
}

/**
 * Parse the text of a passage that SugarCube reads as markup.
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 */
function parseMarkup(
    passageText: string,
    textIndex: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): void {
    // This parsing order mostly matches that of the SC2 Wikifier Parser (`parserlib.js`)

    // The macro walk erases <script>, <style>, verbatim <html>, no-wiki
    // text, and comments.
    passageText = parseAndRemoveMacros(
        passageText,
        textIndex,
        state,
        sugarcubeState,
    );

    passageText = parseHtmlAttributesAndDirectives(
        passageText,
        textIndex,
        state,
        sugarcubeState,
    );

    passageText = parseAndRemoveTwineLinks(
        passageText,
        textIndex,
        state,
        sugarcubeState,
    );

    parseCustomStyles(passageText, textIndex, state, sugarcubeState);

    parseNakedVariables(passageText, textIndex, state, sugarcubeState);

    parseTemplates(passageText, textIndex, state);

    reportDeprecatedWidgetArgs(state, sugarcubeState);
}

/**
 * Parse the text of a SugarCube passage.
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 * @param api SugarCube parser API.
 */
export function parsePassageText(
    passageText: string,
    textIndex: number,
    state: ParsingState,
    api: SugarCubeParserAPI,
): void {
    // Nothing to do if we're not doing a full parse
    if (state.parseLevel !== ParseLevel.Full) {
        return;
    }

    const sugarcubeState: SugarCubeParsingState = {
        passageTokens: {},
        hostGlobals: sugarCubeExcludedGlobals,
        formatVersion: state.storyFormat?.formatVersion,
        unclosedMacros: [],
        widgetMacroRanges: [],
        widgetArgsReferences: [],
        api: api,
        isBuiltInMacro: isBuiltInMacro,
    };

    if (state.currentPassage?.isScript) {
        // If it's a script passage, parse it as a script instead of Sugarcube
        parseAsJavaScript(
            passageText,
            textIndex,
            state,
            sugarcubeState,
            "declarations",
        );
    } else {
        // Check for special tags and create any needed embedded documents
        checkPassageTags(passageText, textIndex, state, sugarcubeState);

        checkForSpecialPassages(state);

        // Of the passages that aren't markup, only `StoryInterface` has
        // anything to index
        const name = state.currentPassage?.name.contents;
        const tags = (state.currentPassage?.tags ?? []).map((t) => t.contents);
        if (isStoryInterface(name, tags)) {
            parseStoryInterface(passageText, textIndex, state, sugarcubeState);
        } else if (!isNonMarkupPassage(name, tags)) {
            parseMarkup(passageText, textIndex, state, sugarcubeState);
        }
    }

    // Submit semantic tokens in document order
    // (taking advantage of object own key enumeration order)
    for (const t of Object.values(sugarcubeState.passageTokens)) {
        logSemanticTokenFor(t.text, t.at, t.type, t.modifiers, state);
    }
}
