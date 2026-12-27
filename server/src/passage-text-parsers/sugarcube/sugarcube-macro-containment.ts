import { ProjectIndex } from "../../project-index";
import { isBuiltInContainer, MacroInfo } from "./macros";
import { isChildTag } from "./sugarcube-story-macros";
import { OSugarCubeSymbolKind, SugarCubeSymbol } from "./types";

/**
 * Get every story macro definition in the project that isn't a child tag.
 *
 * @param index Project index.
 * @returns The definitions.
 */
export function storyMacroDefinitions(index: ProjectIndex): SugarCubeSymbol[] {
    return index
        .getProjectDefinitions(OSugarCubeSymbolKind.StoryMacro)
        .filter((d) => !isChildTag(d));
}

/**
 * Whether a macro is a container, or unknown if we can't tell.
 */
export type MacroContainment = "container" | "not-container" | "unknown";

/**
 * Work out whether a macro is a container.
 *
 * @param name Macro name.
 * @param index Project index.
 * @param macros Known macros.
 */
export function macroContainment(
    name: string,
    index: ProjectIndex,
    macros: Readonly<Record<string, MacroInfo>>,
): MacroContainment {
    // It's a container if any of its story definitions or its known macro
    // information says so. An alias is one if the macro it copies is. The
    // answer is unknown if nothing says it's a container and the macro isn't
    // defined, or it copies a macro that's unreadable, unknown, or the alias
    // itself.
    const defs = storyMacroDefinitions(index);

    // `path` holds the aliases followed to reach the macro
    const lookUp = (
        macro: string | undefined,
        path: readonly string[],
    ): MacroContainment => {
        if (macro === undefined || path.includes(macro)) return "unknown";
        const info = macros[macro];
        if (info?.container || isBuiltInContainer(macro)) return "container";
        const answers = defs
            .filter((d) => d.contents === macro)
            .map((d): MacroContainment => {
                if (d.alias) return lookUp(d.alias.target, [...path, macro]);
                return d.container ? "container" : "not-container";
            });
        if (info !== undefined) answers.push("not-container");
        if (answers.includes("container")) return "container";
        return answers.length === 0 || answers.includes("unknown")
            ? "unknown"
            : "not-container";
    };
    return lookUp(name, []);
}

/**
 * Is a story macro use named `endname` really the `<<endname>>` closing tag
 * of a container story macro `name`?
 *
 * @param name Name of the story macro use.
 * @param index Project index.
 * @param macros Known macros (`SugarCubeParserAPI.allMacros()`).
 */
export function isStoryMacroEndTag(
    name: string,
    index: ProjectIndex,
    macros: Readonly<Record<string, MacroInfo>>,
): boolean {
    // The parser can't tell, as story macros are defined elsewhere, so it
    // records `<<endname>>` as a use of a story macro `endname`. SugarCube
    // treats it as a closing tag when `name` is a container, unless a story
    // macro `endname` exists. A child tag `endname` doesn't count, since
    // SugarCube shares the tag bet. the macros. A story macro `name` that
    // may be a container counts as one.
    if (!name.startsWith("end")) return false;
    const openingName = name.slice(3);
    const defs = storyMacroDefinitions(index);
    return (
        !defs.some((d) => d.contents === name) &&
        defs.some((d) => d.contents === openingName) &&
        macroContainment(openingName, index, macros) !== "not-container"
    );
}
