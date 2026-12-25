import { Location, Position } from "vscode-languageserver";

import { ProjectIndex } from "../../project-index";
import { isCustomMacro } from "./macros";
import { storyMacroExists } from "./sugarcube-story-macros";
import { OSugarCubeSymbolKind, scriptLocalKinds } from "./types";

const linkedTypes = {
    [OSugarCubeSymbolKind.Variable]: OSugarCubeSymbolKind.VariableSet,
    [OSugarCubeSymbolKind.VariableSet]: OSugarCubeSymbolKind.Variable,
    [OSugarCubeSymbolKind.Property]: OSugarCubeSymbolKind.PropertySet,
    [OSugarCubeSymbolKind.PropertySet]: OSugarCubeSymbolKind.Property,
};

// Kinds that can't be navigated from or renamed: ones recorded only for the
// script-local declaration check, story macro closing tags, and the shapes of
// `Object.assign` targets
const nonNavigableKinds: readonly number[] = [
    ...Object.values(scriptLocalKinds),
    OSugarCubeSymbolKind.StoryMacroClose,
    OSugarCubeSymbolKind.ObjectAssignTarget,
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
    const refs = index.getAllReferencesAt(documentUri, position);
    if (refs === undefined) return true;
    // Built-in macros aren't defined in the story, and custom macros may not
    // be. One that the story also defines is renamed in its config, too.
    if (refs.kind === OSugarCubeSymbolKind.StoryMacro) {
        return (
            !isCustomMacro(refs.contents) ||
            storyMacroExists(refs.contents, index)
        );
    }
    return (
        !nonNavigableKinds.includes(refs.kind) &&
        refs.kind !== OSugarCubeSymbolKind.KnownMacro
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
