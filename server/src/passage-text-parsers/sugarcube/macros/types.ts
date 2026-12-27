import { ParsingState } from "../../types";
import { isVersionAtLeast, isVersionBefore } from "../../../utilities";
import { createVariableAndPropertyReferences } from "../sugarcube-utils";
import { tokenizeTwineScript } from "../sc2/sc2-twinescript";
import { Parameters } from "../sc2/t3lt-parameters";
import { MacroLocationInfo, SugarCubeParsingState } from "../types";

/**
 * Macros that are parents of another macro.
 */
export interface MacroParent {
    /**
     * Name of the parent macro.
     */
    name: string;
    /**
     * Maximum number of times the child macro can appear in the parent.
     */
    max: number;
}
export namespace MacroParent {
    /**
     * Type guard for MacroParent.
     */
    export function is(val: unknown): val is MacroParent {
        if (typeof val !== "object" || Array.isArray(val) || val === null)
            return false;
        const p = val as MacroParent;
        return p.name !== undefined && p.max !== undefined;
    }
    /**
     * Get the names of a child macro's parents.
     *
     * @param parents The child macro's parents.
     * @returns The parents' names.
     */
    export function namesOf(
        parents: readonly (string | MacroParent)[],
    ): string[] {
        return parents.map((p) => (is(p) ? p.name : p));
    }
}

/**
 * Kind of TwineScript: `"setter"` if it sets state, so that assignments in it
 * are writes (an assignment context), and `"expression"` otherwise.
 */
export type TwineScriptKind = "expression" | "setter";

// Note on macro argument parsing order:
//
// First, if `MacroInfo.parse` is defined, it's called
//   If it returns true, then it's parsed successfully and no more parsing occurs
//   If it returns false, then parsing continues
//
// Second, if `MacroInfo.twineScriptArguments` is defined, the args are parsed as
// TwineScript and parsing ends
//
// Third, if `MacroInfo.arguments` is undefined, parsing ends
//
// Fourth, if `MacroInfo.parsedArguments` is defined, then T3LT-style validation occurs
//
// Fifth, the arguments parsed into T3LT tokens are used to generate references and sematic tokens
//
// Finally, if `MacroInfo.arguments` is true/false, then warnings are generated if there are arguments
// where none are expected (`MacroInfo.arguments = false`) or there are none where there should be some
// (`MacroInfo.arguments = true`).

/**
 * A macro to use in place of a deprecated one.
 */
export interface MacroReplacement {
    /**
     * Name of the replacement macro.
     */
    name: string;
    /**
     * Whether the replacement behaves the same as the deprecated macro, so
     * renaming the deprecated macro's tags to it is a fix.
     */
    dropIn?: boolean;
}

/**
 * Whether authors usually give a macro arguments: `"expected"` if they do,
 * `"optional"` if they may or we can't tell, and `"none"` if they don't. This
 * is so's we can give hints for completions.
 */
export type ArgumentUse = "expected" | "optional" | "none";

/**
 * Information about a specific macro.
 */
export interface MacroInfo {
    /**
     * What to call this macro. (It's also how the macro is invoked)
     */
    name: string;
    /**
     * Is the macro a container? (Example: <<if>>...</if>)
     */
    container?: boolean;
    /**
     * What kind of arguments the macro takes. If undefined, we don't validate
     * any arguments one way or the other. If boolean true, then it
     * requires arguments but we won't validate them. If boolean false,
     * then it doesn't accept arguments. If an array, it's the format of
     * the arguments as per the [twee3-language-tools (T3LT) syntax]
     * (https://github.com/cyrusfirheir/twee3-language-tools/blob/master/docs/parameters.md).
     */
    arguments?: boolean | string[];
    /**
     * Macro arguments parsed into T3LT parameters.
     */
    parsedArguments?: Parameters;
    /**
     * Whether authors usually give the macro arguments. Only set where
     * `arguments` doesn't say or is misleading. It doesn't affect argument
     * validation.
     */
    usualArgumentUse?: ArgumentUse;
    /**
     * Are the macro's arguments a TwineScript expression or a setter?
     */
    twineScriptArguments?: TwineScriptKind;
    /**
     * Macro that is a parent of this macro.
     */
    parents?: (string | MacroParent)[];
    /**
     * Macro's syntax. Shown on hover; supports markdown.
     */
    syntax?: string;
    /**
     * Macro's description. Shown on hover; supports markdown.
     */
    description?: string;
    /**
     * SugarCube version when this macro became available.
     */
    since?: string;
    /**
     * SugarCube version when this macro became deprecated, or `true` if
     * it's deprecated in every version (hi, T3LT custom macros!).
     */
    deprecated?: string | true;
    /**
     * Macros to use in place of this one once it's deprecated, which a
     * deprecation diagnostic names. The first drop-in becomes its fix.
     */
    replacements?: MacroReplacement[];
    /**
     * SugarCube version when this function was removed.
     */
    removed?: string;
    /**
     * Parses the macro's arguments.
     *
     * A macro's custom parse function is called before any other argument parsing
     * occurs, and is called whether or not the `arguments` property is set.
     * If it returns true, then no further parsing occurs. If it returns false,
     * then regular parsing continues.
     *
     * If it stops all further parsing, then the function is solely responsible for
     * setting all semantic tokens and any variable or passage references.
     *
     * @param args Unparsed arguments.
     * @param argsIndex Index of the unparsed arguments in the larger document (zero-based).
     * @param state Parsing state.
     * @param sugarcubeState SugarCube-specific parsing state.
     * @returns True to indicate that parsing is complete, or false to let parsing continue.
     */
    parseArgs?: (
        args: string | undefined,
        argsIndex: number,
        state: ParsingState,
        sugarcubeState: SugarCubeParsingState,
    ) => boolean;
    /**
     * Parses a container macro's child macros.
     *
     * @param children Child macros inside the container.
     * @param state Parsing state.
     * @param sugarcubeState SugarCube-specific parsing state.
     */
    parseChildren?: (
        children: MacroLocationInfo[],
        state: ParsingState,
        sugarcubeState: SugarCubeParsingState,
    ) => void;
}

/**
 * Whether a SugarCube version has a macro: `"not-yet"` if the version is
 * before the macro was added, `"removed"` if it's at or after the macro was
 * removed, and `"available"` otherwise.
 */
export type MacroAvailability = "available" | "not-yet" | "removed";

export namespace MacroInfo {
    /**
     * Whether a SugarCube version has a macro.
     *
     * @param info Macro information.
     * @param version SugarCube version.
     * @returns The macro availability.
     */
    export function availability(
        info: MacroInfo,
        version: string | undefined,
    ): MacroAvailability {
        if (info.since !== undefined && isVersionBefore(version, info.since))
            return "not-yet";
        if (
            info.removed !== undefined &&
            isVersionAtLeast(version, info.removed)
        )
            return "removed";
        return "available";
    }

    /**
     * Is a macro deprecated in a SugarCube version?
     *
     * @param info Macro information.
     * @param version SugarCube version.
     * @returns True if the macro is deprecated in every version, or if the
     * version is at or after the macro's `deprecated`. With a missing or
     * unparsable version, only a macro deprecated in every version counts.
     */
    export function isDeprecated(
        info: MacroInfo,
        version: string | undefined,
    ): boolean {
        if (info.deprecated === true) return true;
        return (
            info.deprecated !== undefined &&
            isVersionAtLeast(version, info.deprecated)
        );
    }

    /**
     * Whether authors usually give a macro arguments, as a hint for
     * completions.
     *
     * @param info Macro information.
     * @returns The macro's argument use.
     */
    export function usualArgumentUse(info: MacroInfo): ArgumentUse {
        if (info.usualArgumentUse !== undefined) return info.usualArgumentUse;
        if (info.arguments === true) return "expected";
        if (info.arguments === false) return "none";
        // Without parsed parameters, there were none or they couldn't be read
        if (info.parsedArguments === undefined) return "optional";
        if (info.parsedArguments.isEmpty()) return "none";
        return info.parsedArguments.acceptsNoArguments()
            ? "optional"
            : "expected";
    }
}

/**
 * Parse a macro's arguments as TwineScript.
 *
 * @param args Unparsed arguments.
 * @param argsIndex Index of the unparsed arguments in the larger document (zero-based).
 * @param state Parsing state.
 * @param sugarcubeState SugarCube-specific parsing state.
 * @param options Parsing options.
 * @param options.isSetterContext True if the macro's purpose is to set state (e.g. `<<set>>`, `<<run>>`),
 * so write-shaped syntax counts as assignment.
 * @returns True to indicate that parsing is complete, or false to let parsing continue.
 */
export function parseArgsAsTwineScript(
    args: string | undefined,
    argsIndex: number,
    state: ParsingState,
    sugarcubeState: SugarCubeParsingState,
    options: { isSetterContext?: boolean } = {},
): boolean {
    // SugarCube runs the arguments through a bare `eval`, so they're parsed
    // as a program.
    if (args !== undefined) {
        createVariableAndPropertyReferences(
            tokenizeTwineScript(
                args,
                argsIndex,
                state.textDocument,
                sugarcubeState,
                options,
            ),
            state,
            sugarcubeState,
        );
    }
    return true;
}
