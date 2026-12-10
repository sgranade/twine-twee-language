import {
    DiagnosticRelatedInformation,
    Location,
    Range,
} from "vscode-languageserver";

import { DiagnosticCodes } from "@tt3/shared";
import { createDiagnosticFor } from "../../../diagnostics";
import { markTokensAsAssigned, TokenizedJS } from "../../../js-parser";
import { logDiagnosticFor, logRawDiagnostic } from "../../../parser";
import { skipSpaces } from "../../../utilities";
import { createVariableAndPropertyReferences } from "../sugarcube-utils";
import { forMacroIsRange, forMacroRangeFormat } from "../sc2/sc2-patterns";
import { tokenizeTwineScript } from "../sc2/sc2-twinescript";
import { MacroLocationInfo } from "../types";
import { MacroInfo } from "./types";

export const ifMacro: MacroInfo = {
    name: "if",
    twineScriptArguments: "expression",
    container: true,
    syntax: "<<if conditional>> … [<<elseif conditional>> …] [<<else>> …] <</if>>",
    description:
        "Executes its contents if the given conditional expression evaluates to true. If the condition evaluates to false and an `<<elseif>>` or `<<else>>` exists, then other contents can be executed.",
    since: "2.0.0",
    parseChildren(children, state) {
        // An <<elseif>> after an <<else>> is an error
        let elseifMacro: MacroLocationInfo | undefined;
        let elseifIndex: number | undefined;
        for (const [index, kid] of children.entries()) {
            if (kid.name === "elseif") {
                elseifMacro = kid;
                elseifIndex = index;
            }
        }
        if (elseifMacro !== undefined) {
            for (let i = elseifIndex! - 1; i >= 0; --i) {
                if (children[i].name === "else") {
                    const diagnostic = createDiagnosticFor(
                        DiagnosticCodes.SugarCubeElseIfAfterElse,
                        elseifMacro.fullText,
                        elseifMacro.at,
                        state.textDocument,
                    );
                    diagnostic.relatedInformation = [
                        DiagnosticRelatedInformation.create(
                            Location.create(
                                state.textDocument.uri,
                                Range.create(
                                    state.textDocument.positionAt(
                                        children[i].at,
                                    ),
                                    state.textDocument.positionAt(
                                        children[i].at +
                                            children[i].fullText.length,
                                    ),
                                ),
                            ),
                            "The <<else>> before this <<elseif>>",
                        ),
                    ];
                    logRawDiagnostic(diagnostic, state);
                }
            }
        }
    },
};

export const elseifMacro: MacroInfo = {
    name: "elseif",
    twineScriptArguments: "expression",
    parents: ["if"],
    syntax: "<<elseif conditional>>",
    description:
        "Executes its contents if the given conditional expression evaluates to true.",
    since: "2.0.0",
};

export const elseMacro: MacroInfo = {
    name: "else",
    arguments: false,
    parents: [
        {
            name: "if",
            max: 1,
        },
    ],
    syntax: "<<else>>",
    description:
        "Executes its contents if none of the previous `<<if>>` or `<<elseif>>` macros executed.",
    since: "2.0.0",
};

const forMacroIsRangeRegex = new RegExp(forMacroIsRange);
const forMacroRangeFormatRegex = new RegExp(forMacroRangeFormat, "d");
const forMacroInOfRegex = /^\S+\s+(in|of)\s+\S+/i;

export const forMacro: MacroInfo = {
    name: "for",
    twineScriptArguments: "expression",
    container: true,
    syntax: "<<for [conditional]>> … <</for>>\n<<for [init] ; [conditional] ; [post]>> … <</for>>\n<<for [keyVariable ,] valueVariable range collection>> … <</for>>",
    description:
        "Repeatedly executes its contents. There are three forms: a conditional-only form, a 3-part conditional form, and a range form.",
    since: "2.0.0",
    parseArgs(args, argsIndex, state, sugarcubeState) {
        if (args) {
            [args, argsIndex] = skipSpaces(args.trimEnd(), argsIndex);
        }
        if (!args) return true;

        if (forMacroIsRangeRegex.test(args)) {
            // Range form
            const m = args.match(forMacroRangeFormatRegex);
            if (m === null) {
                logDiagnosticFor(
                    DiagnosticCodes.SugarCubeIncorrectRangeSyntax,
                    args,
                    argsIndex,
                    state,
                );
            } else {
                const jsTokens: TokenizedJS = { variables: [], properties: [] };
                // Groups match `[[1], 2] range 3`
                if (m[1]) {
                    // index
                    const indexTokens = tokenizeTwineScript(
                        m[1],
                        argsIndex + (m.indices?.at(1)?.at(0) ?? 0),
                        state.textDocument,
                        sugarcubeState,
                    );
                    // We're creating the index variable
                    markTokensAsAssigned(indexTokens);
                    jsTokens.variables = indexTokens.variables;
                    jsTokens.properties = indexTokens.properties;
                }
                if (m[2]) {
                    // value
                    const valueTokens = tokenizeTwineScript(
                        m[2],
                        argsIndex + (m.indices?.at(2)?.at(0) ?? 0),
                        state.textDocument,
                        sugarcubeState,
                    );
                    // We're creating the value variable, which holds
                    // collection members of unknown shape
                    markTokensAsAssigned(valueTokens, { opaque: true });
                    jsTokens.variables = [
                        ...jsTokens.variables,
                        ...valueTokens.variables,
                    ];
                    jsTokens.properties = [
                        ...jsTokens.properties,
                        ...valueTokens.properties,
                    ];
                }
                createVariableAndPropertyReferences(
                    jsTokens,
                    state,
                    sugarcubeState,
                );

                if (m[3]) {
                    // collection
                    createVariableAndPropertyReferences(
                        tokenizeTwineScript(
                            m[3],
                            argsIndex + (m.indices?.at(3)?.at(0) ?? 0),
                            state.textDocument,
                            sugarcubeState,
                            // SugarCube runs it through a bare `eval` unless it
                            // starts with `{`, which it wraps in parentheses
                            // to make it an object literal
                            { isProgram: !m[3].startsWith("{") },
                        ),
                        state,
                        sugarcubeState,
                    );
                }
            }
        } else {
            // Conditional forms
            if (args.indexOf(";") === -1) {
                // Single condition
                // Make sure they didn't accidentally use "for x in y" or "for x of y" syntax
                const m = args.match(forMacroInOfRegex);
                if (m !== null) {
                    logDiagnosticFor(
                        DiagnosticCodes.SugarCubeNoForInOf,
                        args,
                        argsIndex + (m.index ?? 0),
                        state,
                        `\`for...${m[1]}\` syntax isn't supported; try \`for...range\``,
                    );
                    return true; // Bail out
                }
            } else {
                // Three-part conditional. We'll turn it into a standard for() statement
                // and let the TwineScript parser parse it
                args = `for(${args}){}`;
                argsIndex -= 4;
            }
            createVariableAndPropertyReferences(
                tokenizeTwineScript(
                    args,
                    argsIndex,
                    state.textDocument,
                    sugarcubeState,
                    { isSetterContext: true },
                ),
                state,
                sugarcubeState,
            );
        }
        return true;
    },
};

export const breakMacro: MacroInfo = {
    name: "break",
    arguments: false,
    parents: ["for"],
    syntax: "<<break>>",
    description:
        "Used within `<<for>>` macros. Terminates the execution of the current `<<for>>`.",
    since: "2.0.0",
};

export const continueMacro: MacroInfo = {
    name: "continue",
    arguments: false,
    parents: ["for"],
    syntax: "<<continue>>",
    description:
        "Used within `<<for>>` macros. Terminates the execution of the current iteration of the current `<<for>>` and begins execution of the next iteration.",
    since: "2.0.0",
};

export const switchMacro: MacroInfo = {
    name: "switch",
    twineScriptArguments: "expression",
    container: true,
    syntax: "<<switch expression>>\n\t[<<case valueList>> …]\n\t[<<default>> …]\n<</switch>>",
    description:
        "Evaluates the given expression and compares it to the value(s) within its `<<case>>` children. The value(s) within each case are compared to the result of the expression given to the parent `<<switch>>`. Upon a successful match, the matching case will have its contents executed. If no cases match and an optional `<<default>>` case exists, which must be the final case, then its contents will be executed. At most one case will execute.",
    since: "2.7.2",
};

export const caseMacro: MacroInfo = {
    name: "case",
    parents: ["switch"],
    syntax: "<<case>>",
    description:
        "Executes its contents if the value of the parent `<<switch>>` macro evaluates to one of the `<<case>>` values.",
    since: "2.7.2",
    arguments: ["(text|var|number|undefined) &+ ...text|var|number|undefined"],
};

export const defaultMacro: MacroInfo = {
    name: "default",
    arguments: false,
    parents: [{ name: "switch", max: 1 }],
    syntax: "<<default>>",
    description:
        "Executes its contents if none of the `<<case>>` macros match the value of the parent `<<switch>>` macro.",
    since: "2.7.2",
};
