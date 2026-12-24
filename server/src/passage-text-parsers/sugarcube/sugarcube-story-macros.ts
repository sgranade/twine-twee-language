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
 * Is a story macro definition a child tag named by a `Macro.add` definition's
 * `tags`, rather than a macro?
 *
 * @param definition Story macro definition.
 */
export function isChildTag(definition: ProjSymbol): boolean {
    return (definition as SugarCubeSymbol).childTag === true;
}

/**
 * Is use of a story macro named `endname` really the `<<endname>>` closing tag
 * of a container story macro `name`?
 *
 * @param name Name of the story macro as used.
 * @param index Project index.
 */
export function isStoryMacroEndTag(name: string, index: ProjectIndex): boolean {
    // The parser can't tell, as story macros are defined elsewhere, so it
    // records `<<endname>>` as a use of a story macro `endname`. SugarCube
    // treats it as a closing tag when `name` is a container, unless a story
    // macro `endname` exists.
    if (!name.startsWith("end")) return false;
    const openingName = name.slice(3);
    const defs = index.getProjectDefinitions(
        OSugarCubeSymbolKind.StoryMacro,
    ) as SugarCubeSymbol[];
    return (
        !defs.some((d) => d.contents === name) &&
        defs.some((d) => d.contents === openingName && d.container)
    );
}
