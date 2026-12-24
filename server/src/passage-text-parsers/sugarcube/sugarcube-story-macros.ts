import { ProjectIndex, ProjSymbol } from "../../project-index";
import { OSugarCubeSymbolKind, SugarCubeSymbol } from "./types";

// SugarCube's `Patterns.macroName` w/o the `=` and `-` built-in macros
const macroNameRegex = /^[A-Za-z][\w-]*$/;

/**
 * Is a name one SugarCube accepts for a new macro? `Macro.add` throws on any
 * other name.
 *
 * @param name Name to check.
 * @returns True if it's a valid macro name.
 */
export function isMacroName(name: string): boolean {
    return macroNameRegex.test(name);
}

/**
 * Is a story macro (a widget or a `Macro.add` macro) with this name defined
 * anywhere in the project?
 *
 * @param name Story macro name.
 * @param index Project index.
 */
export function storyMacroExists(name: string, index: ProjectIndex): boolean {
    return index
        .getProjectDefinitions(OSugarCubeSymbolKind.StoryMacro)
        .some((d) => d.contents === name);
}

/**
 * Is a name that `storyMacroExists` finds only a child tag's?
 *
 * @param name Story macro name.
 * @param index Project index.
 */
export function isOnlyChildTag(name: string, index: ProjectIndex): boolean {
    const defs = index
        .getProjectDefinitions(OSugarCubeSymbolKind.StoryMacro)
        .filter((d) => d.contents === name);
    return defs.length > 0 && defs.every(isChildTag);
}

/**
 * Is a story macro definition a child tag a `Macro.add` definition's `tags`
 * names, rather than a macro?
 *
 * @param definition Story macro definition.
 */
export function isChildTag(definition: ProjSymbol): boolean {
    return (definition as SugarCubeSymbol).childTag === true;
}
