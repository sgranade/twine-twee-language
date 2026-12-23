import { ProjectIndex } from "../../project-index";
import { OSugarCubeSymbolKind, SugarCubeSymbol } from "./types";

/**
 * Is a widget with this name defined anywhere in the project?
 *
 * @param name Widget name.
 * @param index Project index.
 */
export function widgetExists(name: string, index: ProjectIndex): boolean {
    return index
        .getProjectDefinitions(OSugarCubeSymbolKind.Widget)
        .some((d) => d.contents === name);
}

/**
 * Is a widget use named `endname` really the `<<endname>>` closing tag of a
 * container widget `name`?
 *
 * @param name Name of the widget use.
 * @param index Project index.
 */
export function isWidgetEndTag(name: string, index: ProjectIndex): boolean {
    // The parser can't tell, as widgets are defined elsewhere, so it records
    // `<<endname>>` as a use of a widget `endname`. SugarCube treats it as a
    // closing tag when `name` is a container, unless a widget `endname` exists.
    if (!name.startsWith("end")) return false;
    const openingName = name.slice(3);
    const defs = index.getProjectDefinitions(
        OSugarCubeSymbolKind.Widget,
    ) as SugarCubeSymbol[];
    return (
        !defs.some((d) => d.contents === name) &&
        defs.some((d) => d.contents === openingName && d.container)
    );
}
