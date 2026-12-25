import { Range } from "vscode-languageserver";

import { ProjSymbol, TwineSymbolKind } from "../../project-index";
import type { DiagnosticFix } from "../../types";
import type { StoryFormatParsingState } from "../types";
import type { MacroInfo } from "./macros/types";

/**
 * Kind of a SugarCube symbol.
 */
export const OSugarCubeSymbolKind = {
    KnownMacro: TwineSymbolKind._end + 1, // Built-in macro
    // Story macro definition (`<<widget>>` or `Macro.add`), or use of any
    // macro that isn't built-in, including a custom macro that a T3LT config
    // file declares (one w/no definition or declaration is an unknown macro)
    StoryMacro: TwineSymbolKind._end + 2,
    Variable: TwineSymbolKind._end + 3,
    // Additional symbol for a variable being set (the
    // regular variable symbol will also be captured)
    VariableSet: TwineSymbolKind._end + 4,
    Property: TwineSymbolKind._end + 5,
    PropertySet: TwineSymbolKind._end + 6,
    ScriptRootDeclaration: TwineSymbolKind._end + 7, // Recorded for the script-local declaration check
    GlobalExport: TwineSymbolKind._end + 8, // e.g. `window.<name>` writes in JavaScript
    UnboundName: TwineSymbolKind._end + 9, // Bare name unbound by TwineScript or `<<script>>`
    Template: TwineSymbolKind._end + 10, // `Template.add` name or `?name` markup
    AudioTrack: TwineSymbolKind._end + 11, // `<<cacheaudio>>` or `SimpleAudio.tracks.add` ID
    AudioGroup: TwineSymbolKind._end + 12, // `<<createaudiogroup>>` or `SimpleAudio.groups.add` ID
    Playlist: TwineSymbolKind._end + 13, // `<<createplaylist>>` or `SimpleAudio.lists.add` ID
    // `<</name>>` closing a macro that isn't built-in.
    StoryMacroClose: TwineSymbolKind._end + 14,
    // Path that `Object.assign` copies sources into, recorded for the shape
    // they give it.
    ObjectAssignTarget: TwineSymbolKind._end + 15,
};
export type SugarCubeSymbolKind =
    (typeof OSugarCubeSymbolKind)[keyof typeof OSugarCubeSymbolKind];

/**
 * Kinds recorded only for the script-local declaration check.
 */
export const scriptLocalKinds = {
    "root-declaration": OSugarCubeSymbolKind.ScriptRootDeclaration,
    "global-export": OSugarCubeSymbolKind.GlobalExport,
    "unbound-name": OSugarCubeSymbolKind.UnboundName,
} as const;

/**
 * A SugarCube symbol, which corresponds to a modifier, insert, or variable.
 */
export interface SugarCubeSymbol extends ProjSymbol {
    /**
     * Whether the symbol corresponds to a container macro, or to a story
     * macro that may be one. An alias's symbol doesn't say; look it up with
     * `macroContainment`.
     */
    container?: boolean;
    /**
     * What the symbol copies if it's an alias (`Macro.add("b", "a")`).
     */
    alias?: {
        /**
         * Name of the macro it copies, or undefined if it's unreadable.
         */
        target: string | undefined;
    };
    /**
     * Whether the symbol is a child tag a `Macro.add` definition's `tags`
     * names, which macros can share.
     */
    childTag?: boolean;
}

/**
 * Location information about a macro
 */
export interface MacroLocationInfo {
    /**
     * The macro's name (ex: "if")
     */
    name: string;
    /**
     * The full text of a macro (ex: "<<if $v > 1>>")
     */
    fullText: string;
    /**
     * Index where the full text occurs.
     */
    at: number;
    /**
     * Macro ID, to disambiguate macros with the same name
     */
    id: number;
}

/**
 * SugarCube-specific parsing state information.
 */
export interface SugarCubeParsingState extends StoryFormatParsingState {
    /**
     * Container macros that are open (i.e. no close macro has been encountered).
     */
    unclosedMacros: MacroLocationInfo[];
    /**
     * Ranges of <<widget>> macros in the document, since they create variables.
     */
    widgetMacroRanges: Range[];
    /**
     * References to the deprecated `$args` inside <<widget>> bodies, reported
     * once the whole passage is parsed.
     */
    widgetArgsReferences: WidgetArgsReference[];
    api: SugarCubeParserAPI;
    /**
     * Is a macro built in to SugarCube? Unlike `api.allMacros()`, this leaves
     * out custom macros. It's here because the macros' own parsing code needs
     * it and can't import the macro list without a dependency cycle.
     */
    isBuiltInMacro: (name: string) => boolean;
}

/**
 * A reference to the deprecated `$args` widget variable inside a <<widget>> body.
 */
export interface WidgetArgsReference {
    /**
     * Location of the reference.
     */
    range: Range;
    /**
     * Whether the reference assigns `$args` a new value or removes it.
     */
    replacesValue: boolean;
    /**
     * Fix that rewrites the reference to use `_args`, if its form has one.
     */
    fix?: DiagnosticFix;
}

/**
 * A record mapping SugarCube macro enum names ("colors") to enumerated values
 * separated by pipes ('"red"|"green"|"blue"|"pink"').
 */
export type EnumRecord = Record<string, string>;

/**
 * Macro and macro-enum lookups that the SugarCube parser uses.
 */
export interface SugarCubeParserAPI {
    allMacros: () => Readonly<Record<string, MacroInfo>>;
    allMacroEnums: () => Readonly<EnumRecord>;
}
