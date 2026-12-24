import { hasOwnProperty } from "../../../utilities";
import { EnumRecord } from "../types";
import {
    audioMacro,
    cacheaudioMacro,
    createaudiogroupMacro,
    createplaylistMacro,
    masteraudioMacro,
    playlistMacro,
    removeaudiogroupMacro,
    removeplaylistMacro,
    trackMacro,
    waitforaudioMacro,
} from "./audio";
import {
    breakMacro,
    caseMacro,
    continueMacro,
    defaultMacro,
    elseifMacro,
    elseMacro,
    forMacro,
    ifMacro,
    switchMacro,
} from "./control";
import {
    getAllCustomMacroEnums,
    getAllCustomMacros,
    isYamlMacroConfig,
    removeDocument as removeCustomMacroDocument,
    setCustomMacrosAndEnums,
    tweeConfigFileToMacrosAndEnums,
} from "./custom";
import { type MacroConfigRename, renameInMacroConfig } from "./config-names";
import {
    doMacro,
    equalsMacro,
    includeMacro,
    minusMacro,
    nobrMacro,
    printMacro,
    redoMacro,
    silentlyMacro,
    silentMacro,
    typeMacro,
} from "./display";
import {
    addclassMacro,
    appendMacro,
    copyMacro,
    prependMacro,
    removeclassMacro,
    removeMacro,
    replaceMacro,
    toggleclassMacro,
} from "./dom";
import {
    buttonMacro,
    checkboxMacro,
    cycleMacro,
    linkappendMacro,
    linkMacro,
    linkprependMacro,
    linkreplaceMacro,
    listboxMacro,
    numberboxMacro,
    optionMacro,
    optionsfromMacro,
    radiobuttonMacro,
    textareaMacro,
    textboxMacro,
} from "./interactive";
import { actionsMacro, backMacro, choiceMacro, returnMacro } from "./links";
import {
    doneMacro,
    gotoMacro,
    nextMacro,
    repeatMacro,
    stopMacro,
    timedMacro,
    widgetMacro,
} from "./miscellaneous";
import { runMacro, scriptMacro } from "./scripting";
import { MacroInfo } from "./types";
import { captureMacro, setMacro, unsetMacro } from "./variables";

export * from "./types";

const builtins: MacroInfo[] = [
    captureMacro,
    setMacro,
    unsetMacro,
    runMacro,
    scriptMacro,
    equalsMacro,
    minusMacro,
    doMacro,
    includeMacro,
    nobrMacro,
    printMacro,
    redoMacro,
    silentMacro,
    silentlyMacro,
    typeMacro,
    ifMacro,
    elseifMacro,
    elseMacro,
    forMacro,
    breakMacro,
    continueMacro,
    switchMacro,
    caseMacro,
    defaultMacro,
    buttonMacro,
    checkboxMacro,
    cycleMacro,
    optionMacro,
    optionsfromMacro,
    linkMacro,
    linkappendMacro,
    linkprependMacro,
    linkreplaceMacro,
    listboxMacro,
    numberboxMacro,
    radiobuttonMacro,
    textareaMacro,
    textboxMacro,
    backMacro,
    returnMacro,
    actionsMacro,
    choiceMacro,
    addclassMacro,
    appendMacro,
    copyMacro,
    prependMacro,
    removeMacro,
    removeclassMacro,
    replaceMacro,
    toggleclassMacro,
    audioMacro,
    cacheaudioMacro,
    createaudiogroupMacro,
    trackMacro,
    createplaylistMacro,
    masteraudioMacro,
    playlistMacro,
    removeaudiogroupMacro,
    removeplaylistMacro,
    waitforaudioMacro,
    doneMacro,
    gotoMacro,
    repeatMacro,
    stopMacro,
    timedMacro,
    nextMacro,
    widgetMacro,
];

const macros = Object.fromEntries(builtins.map((el) => [el.name, el]));

// Make custom macro cache functions available via this index file
export {
    isYamlMacroConfig,
    type MacroConfigRename,
    removeCustomMacroDocument,
    renameInMacroConfig,
    setCustomMacrosAndEnums,
    tweeConfigFileToMacrosAndEnums,
};

/**
 * Get all known SugarCube macros.
 *
 * This includes custom macros defined by T3LT macro def files.
 *
 * The result has no prototype, so looking up a name like `constructor`, which
 * a story can use for its own macro, doesn't find an inherited property.
 * Copying it with `{ ...allMacros() }` loses that.
 * @returns Macros.
 */
export function allMacros(): Readonly<Record<string, MacroInfo>> {
    return Object.assign(
        Object.create(null) as Record<string, MacroInfo>,
        macros,
        getAllCustomMacros(),
    );
}

/**
 * Is a macro built in to SugarCube?
 *
 * @param name Macro name.
 */
export function isBuiltInMacro(name: string): boolean {
    return hasOwnProperty(macros, name);
}

/**
 * Is a macro a built-in container, whatever a T3LT config file that redeclares
 * it says?
 *
 * @param name Macro name.
 */
export function isBuiltInContainer(name: string): boolean {
    return isBuiltInMacro(name) && macros[name].container === true;
}

// Built-in macros that have `parents` because they only work inside another
// macro, but that SugarCube defines as macros rather than child tags
const parentedNonChildTags: ReadonlySet<string> = new Set([
    breakMacro.name,
    continueMacro.name,
    stopMacro.name,
]);

/**
 * Is a built-in macro a child tag, which SugarCube defines in its parents'
 * `tags` (like `case`) instead of as a macro of its own?
 *
 * @param name Macro name.
 */
export function isBuiltInChildTag(name: string): boolean {
    return (
        isBuiltInMacro(name) &&
        macros[name].parents !== undefined &&
        !parentedNonChildTags.has(name)
    );
}

/**
 * Is a macro a custom one (declared by a T3LT config file)? A built-in
 * macro that a config file redeclares is still built-in.
 *
 * @param name Macro name.
 */
export function isCustomMacro(name: string): boolean {
    return !isBuiltInMacro(name) && hasOwnProperty(getAllCustomMacros(), name);
}

/**
 * Get the list of built-in SugarCube macro definitions.
 *
 * Unlike {@link allMacros}, two definitions that share a name
 * both appear here.
 *
 * @returns Macro definitions.
 */
export function builtInMacroList(): readonly MacroInfo[] {
    return builtins;
}

/**
 * Get all SugarCube macro enums.
 *
 * These only apply to custom macros.
 * @returns Enums.
 */
export function allMacroEnums(): Readonly<EnumRecord> {
    return getAllCustomMacroEnums();
}
