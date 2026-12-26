import { DocumentUri, Location, TextEdit } from "vscode-languageserver";

import { ProjectIndex, References, Shorthand } from "../project-index";

/**
 * Rename every occurrence of a variable or property.
 *
 * @param contents Indexed name of the symbol being renamed.
 * @param locations Every location of the symbol.
 * @param index Project index.
 * @param kinds Kinds of the symbol's references.
 * @param replacementFor Gets an occurrence's new text, given its reference (if any).
 * @returns Generated renames.
 */
export function renameOccurrences(
    contents: string,
    locations: readonly Location[],
    index: ProjectIndex,
    kinds: readonly number[],
    replacementFor: (reference: References | undefined) => string,
): { [uri: DocumentUri]: TextEdit[] } {
    // Match by start and not `getReferenceAt()`, which can return an adjacent
    // symbol that ends where this one starts
    const referenceAt = ({ uri, range: { start } }: Location) =>
        kinds
            .flatMap((kind) => index.getReferences(uri, kind) ?? [])
            .find(
                (ref) =>
                    ref.contents === contents &&
                    ref.locations.some(
                        ({ range }) =>
                            range.start.line === start.line &&
                            range.start.character === start.character,
                    ),
            );
    const changes: { [uri: DocumentUri]: TextEdit[] } = {};
    for (const location of locations) {
        (changes[location.uri] ??= []).push(
            TextEdit.replace(
                location.range,
                replacementFor(referenceAt(location)),
            ),
        );
    }
    return changes;
}

/**
 * Get a renamed occurrence's text, spelling out a shorthand property so that
 * only the half being renamed changes: `{ old }` becomes `{ new: old }` when
 * renaming the key, and `{ old: new }` when renaming the value.
 */
export function renamedText(
    oldName: string,
    newName: string,
    reference: Shorthand | undefined,
): string {
    switch (reference?.shorthand) {
        case "key":
            return `${newName}: ${oldName}`;
        case "value":
            return `${oldName}: ${newName}`;
        default:
            return newName;
    }
}
