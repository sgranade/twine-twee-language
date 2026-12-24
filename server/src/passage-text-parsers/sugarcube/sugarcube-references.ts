import { Location, Position } from "vscode-languageserver";

import { ProjectIndex } from "../../project-index";
import { OSugarCubeSymbolKind, scriptLocalKinds } from "./types";

const linkedTypes = {
    [OSugarCubeSymbolKind.Variable]: OSugarCubeSymbolKind.VariableSet,
    [OSugarCubeSymbolKind.VariableSet]: OSugarCubeSymbolKind.Variable,
    [OSugarCubeSymbolKind.Property]: OSugarCubeSymbolKind.PropertySet,
    [OSugarCubeSymbolKind.PropertySet]: OSugarCubeSymbolKind.Property,
};

// Kinds that can't be navigated from or renamed: ones recorded only for the
// script-local declaration check, and story macro closing tags
const nonNavigableKinds: readonly number[] = [
    ...Object.values(scriptLocalKinds),
    OSugarCubeSymbolKind.StoryMacroClose,
];

/**
 * Can the symbol at a position be renamed?
 *
 * @param documentUri Document URI.
 * @param position Cursor position.
 * @param index Project index.
 */
export function isRenamableAt(
    documentUri: string,
    position: Position,
    index: ProjectIndex,
): boolean {
    const kind = index.getAllReferencesAt(documentUri, position)?.kind;
    // Built-in and configured macros aren't defined in the story
    return (
        kind === undefined ||
        (!nonNavigableKinds.includes(kind) &&
            kind !== OSugarCubeSymbolKind.KnownMacro)
    );
}

export function getReferencesToSymbolAt(
    documentUri: string,
    position: Position,
    index: ProjectIndex,
    includeDeclaration: boolean,
): Location[] | undefined {
    // Because we track variable references separately from variable-being-set locations,
    // when getting references to one of those (like a variable), we have to add in
    // the locations of the other.
    const refs = index.getReferencesToSymbolAt(
        documentUri,
        position,
        includeDeclaration,
    );
    const kind = refs?.kind;
    // Don't return non-navigable kinds as we can't do anything with them
    if (kind !== undefined && nonNavigableKinds.includes(kind))
        return undefined;
    if (
        refs === undefined ||
        kind === undefined ||
        !Object.keys(linkedTypes).includes(kind.toString())
    )
        return refs?.locations;

    const otherKind = linkedTypes[kind];
    return [
        ...refs.locations,
        ...index
            .getProjectReferences([otherKind])
            .filter((otherRef) => otherRef.contents === refs.contents)
            .flatMap((otherRef) => otherRef.locations),
    ];
}
