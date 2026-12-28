import { DiagnosticCodes, passageHeaderRegex } from "@tt3/shared";
import { createDiagnosticFromRange } from "../../diagnostics";
import { ScriptOccurrenceRole, TokenizedJS } from "../../js-parser";
import { logDiagnostic, logRawDiagnostic } from "../../parser";
import {
    calleeFlag,
    shapeFlags,
    shorthandFlag,
    sigilFlag,
} from "../../project-index";
import { eraseMatches, positionInRange } from "../../utilities";
import { ParsingState } from "../types";
import { builtinVars, builtInVarsAndProperties } from "./sugarcube-api";
import { audioRoleSymbols } from "./sugarcube-audio";
import {
    findWidgetSpecialVariable,
    isDeprecated,
} from "./sugarcube-special-names";
import {
    OSugarCubeSymbolKind,
    scriptLocalKinds,
    SugarCubeParsingState,
    SugarCubeSymbol,
    SugarCubeSymbolKind,
    WidgetArgsReference,
} from "./types";

function isInScriptMacro(sugarcubeState: SugarCubeParsingState): boolean {
    return sugarcubeState.unclosedMacros.some((p) => p.name === "script");
}

/**
 * Get the symbol kind for a use of a macro.
 *
 * @param name Name of the macro.
 * @param sugarcubeState SugarCube-specific parsing state.
 */
export function macroUseKind(
    name: string,
    sugarcubeState: SugarCubeParsingState,
): SugarCubeSymbolKind {
    return sugarcubeState.isBuiltInMacro(name)
        ? OSugarCubeSymbolKind.KnownMacro
        : OSugarCubeSymbolKind.StoryMacro;
}

// Symbol kinds for occurrences in code that aren't story variables themselves
const roleKinds: Partial<Record<ScriptOccurrenceRole, number>> = {
    ...scriptLocalKinds,
    "object-assign-target": OSugarCubeSymbolKind.ObjectAssignTarget,
};

// The symbol each template, audio or story macro script occurrence role
// stands for (which can depend on the name), whether the occurrence defines
// it, and any flags its symbol has
const roleSymbols: Partial<
    Record<
        ScriptOccurrenceRole,
        {
            kind: number | typeof macroUseKind;
            defines: boolean;
            flags?: Pick<
                SugarCubeSymbol,
                "container" | "childTag" | "isAliasTarget"
            >;
        }
    >
> = {
    "template-definition": {
        kind: OSugarCubeSymbolKind.Template,
        defines: true,
    },
    "template-reference": {
        kind: OSugarCubeSymbolKind.Template,
        defines: false,
    },
    ...audioRoleSymbols,
    "macro-definition": {
        kind: OSugarCubeSymbolKind.StoryMacro,
        defines: true,
    },
    "container-macro-definition": {
        kind: OSugarCubeSymbolKind.StoryMacro,
        defines: true,
        flags: { container: true },
    },
    "macro-alias-definition": {
        kind: OSugarCubeSymbolKind.StoryMacro,
        defines: true,
    },
    "macro-alias-target": {
        kind: macroUseKind,
        defines: false,
        flags: { isAliasTarget: true },
    },
    "macro-child-tag-definition": {
        kind: OSugarCubeSymbolKind.StoryMacro,
        defines: true,
        flags: { childTag: true },
    },
};

/**
 * Create symbol references for tokenized variables and properties, and log
 * any tokenizing error and diagnostics the script extractor found.
 *
 * `isSet` overrides the individual label's assignment information.
 *
 * @param jsTokens Tokenized JavaScript variables and properties, as well as any parsing error.
 * @param state Parsing state.
 * @param isSet True if the variables and properties are being set (assigned to).
 */
export function createVariableAndPropertyReferences(
    jsTokens: TokenizedJS,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
    isSet = false,
): void {
    for (const v of jsTokens.variables) {
        const named = v.role !== undefined ? roleSymbols[v.role] : undefined;
        if (named !== undefined) {
            const symbol: SugarCubeSymbol = {
                contents: v.contents,
                location: v.location,
                kind:
                    typeof named.kind === "function"
                        ? named.kind(v.contents, sugarcubeState)
                        : named.kind,
                ...named.flags,
                ...(v.role === "macro-alias-definition"
                    ? { alias: { target: v.aliasTarget } }
                    : {}),
            };
            if (named.defines) state.callbacks.onSymbolDefinition(symbol);
            else state.callbacks.onSymbolReference(symbol);
            continue;
        }
        if (v.role !== undefined) {
            const kind = roleKinds[v.role];
            // `output` is a local in a <<script>> macro
            if (
                kind !== undefined &&
                !(v.contents === "output" && isInScriptMacro(sugarcubeState))
            ) {
                state.callbacks.onSymbolReference({
                    contents: v.contents,
                    location: v.location,
                    kind,
                    ...shapeFlags(v),
                });
            }
            continue;
        }
        // Special case the widget special variables (`$args`, `_args`, and
        // `_contents`), which only exist inside of a <<widget>> container
        // macro.
        // The vars can show up in child macros (in which case there will be
        // an open widget macro in the state) or as naked variables (which
        // are parsed later and thus require checking the stored ranges of
        // widget macros)
        const widgetVariable = findWidgetSpecialVariable(v.contents);
        if (widgetVariable !== undefined) {
            const isInWidget =
                sugarcubeState.unclosedMacros.some(
                    (p) => p.name === "widget",
                ) ||
                sugarcubeState.widgetMacroRanges.some((r) =>
                    positionInRange(v.location.range.start, r),
                );
            if (isInWidget) {
                // `$args` is the one deprecated widget variable, and the
                // report names it and its `_args` replacement
                if (
                    widgetVariable.name === "$args" &&
                    isDeprecated(widgetVariable, sugarcubeState.formatVersion)
                ) {
                    sugarcubeState.widgetArgsReferences.push({
                        range: v.location.range,
                        replacesValue:
                            isSet ||
                            (v.assigned ?? false) ||
                            (v.removed ?? false),
                        fix: v.temporaryForm && {
                            title: "Replace `$args` with `_args`",
                            ...v.temporaryForm,
                        },
                    });
                }
            } else {
                logRawDiagnostic(
                    createDiagnosticFromRange(
                        DiagnosticCodes.SugarCubeUnexpectedWidgetVariable,
                        v.location.range,
                        `${v.contents} typically only exists inside <<widget>> macros. If this variable name is correct, consider renaming it.`,
                    ),
                    state,
                );
            }
        }
        // Don't capture the auto-generated variable `output` in a <<script>> macro
        else if (v.contents === "output" && isInScriptMacro(sugarcubeState)) {
            // Do nothing!
        }
        // Don't save any references to SugarCube-specific variables
        else if (!builtinVars.has(v.contents))
            state.callbacks.onSymbolReference({
                contents: v.contents,
                location: v.location,
                kind:
                    isSet || v.assigned
                        ? OSugarCubeSymbolKind.VariableSet
                        : OSugarCubeSymbolKind.Variable,
                ...sigilFlag(v),
                ...shorthandFlag(v),
                ...shapeFlags(v),
            });
    }
    for (const p of jsTokens.properties) {
        // If there's a prefix, add it to the name, b/c we save properties in their
        // full object context (ex: `var.prop.subprop`).
        let contents =
            p.prefix !== undefined ? `${p.prefix}.${p.contents}` : p.contents;

        // Don't capture properties of the auto-generated variable `output` in a <<script>> macro
        if (
            (contents === "output" || contents.startsWith("output.")) &&
            isInScriptMacro(sugarcubeState)
        ) {
            continue;
        }

        // Don't save any references to SugarCube-specific properties
        if (!builtInVarsAndProperties.has(contents))
            state.callbacks.onSymbolReference({
                contents: contents,
                location: p.location,
                kind:
                    isSet || p.assigned
                        ? OSugarCubeSymbolKind.PropertySet
                        : OSugarCubeSymbolKind.Property,
                ...calleeFlag(p),
                ...shorthandFlag(p),
                ...shapeFlags(p),
            });
    }
    if (jsTokens.error) {
        logDiagnostic(
            DiagnosticCodes.IncorrectJavaScript,
            jsTokens.error.start,
            jsTokens.error.end,
            state,
            jsTokens.error.message,
        );
    }
    for (const diagnostic of jsTokens.diagnostics ?? []) {
        logDiagnostic(
            diagnostic.code,
            diagnostic.start,
            diagnostic.end,
            state,
            diagnostic.message,
            { preferredFix: diagnostic.preferredFix },
        );
    }
}

/**
 * Report the references to the deprecated `$args` found inside <<widget>> bodies.
 *
 * Call once the whole passage is parsed.
 *
 * @param state Parsing state.
 * @param sugarcubeState SugarCube parsing state.
 */
export function reportDeprecatedWidgetArgs(
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
): void {
    const since = findWidgetSpecialVariable("$args")?.deprecated;
    // The widget containing a reference: an index into the widget ranges, or
    // -1 if none contains it
    const widgetOf = (reference: WidgetArgsReference) =>
        sugarcubeState.widgetMacroRanges.findIndex((r) =>
            positionInRange(reference.range.start, r),
        );
    // Widgets that assign `$args` a new value or remove it. A fix there could
    // change what the widget's other `$args` references see.
    const replacingWidgets = new Set(
        sugarcubeState.widgetArgsReferences
            .filter((r) => r.replacesValue)
            .map(widgetOf),
    );
    for (const reference of sugarcubeState.widgetArgsReferences) {
        const fix = replacingWidgets.has(widgetOf(reference))
            ? undefined
            : reference.fix;
        logDiagnostic(
            DiagnosticCodes.Deprecated,
            state.textDocument.offsetAt(reference.range.start),
            state.textDocument.offsetAt(reference.range.end),
            state,
            `\`$args\` is deprecated as of SugarCube version ${since}` +
                (fix ? "; use `_args` instead" : ""),
            { preferredFix: fix },
        );
    }
}

/**
 * Erase the HTML comments in the text of `StoryInterface`.
 *
 * @param text Passage text.
 * @returns The text with its comments replaced by spaces.
 */
export function eraseHtmlComments(text: string): string {
    return eraseMatches(text, /<!--[^]*?(?:-->|$)/g);
}

/**
 * Find the passage that holds an offset.
 *
 * @param text Document text.
 * @param offset Document offset.
 * @returns The passage's header (if any), whether the offset is on the
 * header line, and the passage text's start and end offsets.
 */
export function findPassage(
    text: string,
    offset: number,
): {
    header: string | undefined;
    onHeader: boolean;
    start: number;
    end: number;
} {
    let header: RegExpExecArray | undefined;
    let end = text.length;
    for (const m of text.matchAll(passageHeaderRegex)) {
        if (m.index > offset) {
            end = m.index;
            break;
        }
        header = m as RegExpExecArray;
    }
    if (header === undefined) {
        return { header: undefined, onHeader: false, start: 0, end };
    }
    const headerEnd = header.index + header[0].length;
    return {
        header: header[1],
        onHeader: offset <= headerEnd,
        start: Math.min(headerEnd + 1, text.length),
        end,
    };
}
