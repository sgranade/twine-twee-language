import { DocumentUri, Location, TextEdit } from "vscode-languageserver";

import { escapeHeaderName, escapeHeaderTag } from "@tt3/shared";
import {
    ProjectIndex,
    References,
    Shorthand,
    TwineSymbolKind,
    WrittenIn,
} from "../project-index";
import { buildLink } from "../twine-links";
import { RenameRefusal, refuseRename } from "./types";

/**
 * Find the reference to a symbol at one of its locations.
 *
 * It matches by name and start, since `getReferenceAt()` can return an adjacent
 * symbol that ends where this one starts, or another at the same position (like
 * the property in `{ gold }`).
 *
 * @param contents Indexed name of the symbol.
 * @param location Location of the symbol.
 * @param index Project index.
 * @param kinds Kinds of reference to look for.
 * @returns The reference, or undefined if there's none of those kinds there.
 */
export function findReferenceAt(
    contents: string,
    { uri, range: { start } }: Location,
    index: ProjectIndex,
    kinds: readonly number[],
): References | undefined {
    return kinds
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
}

/**
 * Rename every occurrence of a symbol.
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
    const changes: { [uri: DocumentUri]: TextEdit[] } = {};
    for (const location of locations) {
        (changes[location.uri] ??= []).push(
            TextEdit.replace(
                location.range,
                replacementFor(
                    findReferenceAt(contents, location, index, kinds),
                ),
            ),
        );
    }
    return changes;
}

/**
 * Refuse renaming a passage to a name that would break a link to it.
 *
 * @param contents Passage's indexed name.
 * @param index Project index.
 * @param newName New name for the passage.
 * @param readLink Reads the name of the passage that a link leads to, as the story format does.
 * @returns A refusal, or undefined if every link could take the name.
 */
export function refuseBrokenLinks(
    contents: string,
    index: ProjectIndex,
    newName: string,
    readLink: (link: string) => string | undefined,
): RenameRefusal | undefined {
    for (const ref of index.getProjectReferences([TwineSymbolKind.Passage])) {
        if (ref.contents !== contents) continue;
        const link = buildLink(newName, ref.writtenIn);
        if (link !== undefined && readLink(link) !== newName) {
            return refuseRename(
                `Can't rename \`${contents}\` to \`${newName}\`: \`${link}\` wouldn't link to \`${newName}\`.`,
            );
        }
    }
    return undefined;
}

/**
 * How a reference in a passage's text is written, which depends on the story
 * format. It leaves out references in `StoryData`, which every format shares.
 */
export type PassageTextWrittenIn = Exclude<
    WrittenIn["writtenIn"],
    "json-string"
>;

/**
 * Escape text to go inside a JSON string.
 */
function escapeJSONText(text: string): string {
    return JSON.stringify(text).slice(1, -1);
}

/**
 * Rename every occurrence of a passage, escaping its name in its header and in
 * `StoryData`.
 *
 * @param contents Passage's indexed name.
 * @param locations Every location of the passage, including its header.
 * @param index Project index.
 * @param newName New name for the passage.
 * @param renamedReferenceText Gets the new text of a reference outside `StoryData`, given how it's written (defaults to the new name as is).
 * @returns Generated renames.
 */
export function renamePassage(
    contents: string,
    locations: readonly Location[],
    index: ProjectIndex,
    newName: string,
    renamedReferenceText: (
        name: string,
        writtenIn: PassageTextWrittenIn,
    ) => string = (name) => name,
): { [uri: DocumentUri]: TextEdit[] } {
    return renameOccurrences(
        contents,
        locations,
        index,
        [TwineSymbolKind.Passage],
        // A passage's own header isn't a reference to it
        (ref) => {
            if (ref === undefined) return escapeHeaderName(newName);
            return ref.writtenIn === "json-string"
                ? escapeJSONText(newName)
                : renamedReferenceText(newName, ref.writtenIn);
        },
    );
}

/**
 * Rename every occurrence of a tag, escaping it in headers and in `StoryData`.
 *
 * @param contents Tag's indexed name.
 * @param locations Every location of the tag.
 * @param index Project index.
 * @param newName New name for the tag.
 * @returns Generated renames.
 */
export function renameTag(
    contents: string,
    locations: readonly Location[],
    index: ProjectIndex,
    newName: string,
): { [uri: DocumentUri]: TextEdit[] } {
    return renameOccurrences(
        contents,
        locations,
        index,
        [TwineSymbolKind.Tag],
        (ref) =>
            ref?.writtenIn === "json-string"
                ? escapeJSONText(newName)
                : escapeHeaderTag(newName),
    );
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

/**
 * Rename every occurrence of a property, keeping the values of shorthand keys.
 *
 * @param contents Property's indexed name, including its path (`inv.sword`).
 * @param locations Every location of the property.
 * @param index Project index.
 * @param kinds Kinds of the property's references.
 * @param newName New name for the path's last segment.
 * @returns Generated renames.
 */
export function renameProperty(
    contents: string,
    locations: readonly Location[],
    index: ProjectIndex,
    kinds: readonly number[],
    newName: string,
): { [uri: DocumentUri]: TextEdit[] } {
    const oldName = contents.slice(contents.lastIndexOf(".") + 1);
    return renameOccurrences(contents, locations, index, kinds, (ref) =>
        renamedText(oldName, newName, ref),
    );
}
