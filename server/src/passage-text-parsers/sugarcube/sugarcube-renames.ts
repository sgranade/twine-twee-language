import {
    DocumentUri,
    Location,
    Position,
    TextEdit,
} from "vscode-languageserver";

import { ProjectIndex } from "../../project-index";
import { isIdentifierName } from "../../script-analysis";
import {
    RenameRefusal,
    refuseInvalidPropertyName,
    refuseRename,
} from "../types";
import {
    audioIdDescriptions,
    audioIdKindOf,
    isAudioId,
} from "./sugarcube-audio";
import { allBuiltInMacros, allMacros } from "./macros";
import { getReferencesToSymbolAt } from "./sugarcube-references";
import { isTemplateName } from "./sugarcube-templates";
import { OSugarCubeSymbolKind } from "./types";

const variableKinds: readonly number[] = [
    OSugarCubeSymbolKind.Variable,
    OSugarCubeSymbolKind.VariableSet,
];
const propertyKinds: readonly number[] = [
    OSugarCubeSymbolKind.Property,
    OSugarCubeSymbolKind.PropertySet,
];

// SugarCube's `Patterns.macroName` w/o the `=` and `-` built-in macros
const widgetNameRegex = /^[A-Za-z][\w-]*$/;

/**
 * Is a widget with this name defined anywhere in the project?
 */
function widgetExists(name: string, index: ProjectIndex): boolean {
    return index
        .getProjectDefinitions(OSugarCubeSymbolKind.Widget)
        .some((d) => d.contents === name);
}

/**
 * Locations of the names in a widget's closing tags.
 *
 * @returns The `<</name>>` and the `<<endname>>` locations.
 */
function closingTagLocations(
    name: string,
    index: ProjectIndex,
): { slash: Location[]; end: Location[] } {
    // `<</name>>` is recorded as its own kind, and `<<endname>>` as a use of
    // a widget `endname`, which is a closing tag unless such a widget exists.
    const locationsOf = (kind: number, name: string) =>
        index
            .getProjectReferences([kind])
            .filter((ref) => ref.contents === name)
            .flatMap((ref) => ref.locations);
    const endName = `end${name}`;
    return {
        slash: locationsOf(OSugarCubeSymbolKind.WidgetClose, name),
        end: widgetExists(endName, index)
            ? []
            : locationsOf(OSugarCubeSymbolKind.Widget, endName),
    };
}

/**
 * Refuse renaming a widget to a name SugarCube's `<<widget>>` wouldn't take,
 * or renaming from an `<<endname>>` closing tag.
 *
 * @param oldName The widget's current name.
 * @param newName New name for the widget.
 * @param index Project index.
 * @returns A refusal, or undefined if the rename can go ahead.
 */
function refuseWidgetRename(
    oldName: string,
    newName: string,
    index: ProjectIndex,
): RenameRefusal | undefined {
    const refuse = (why: string) =>
        refuseRename(`Can't rename \`${oldName}\` to \`${newName}\`: ${why}.`);
    const openingName = oldName.slice(3);
    if (
        oldName.startsWith("end") &&
        !widgetExists(oldName, index) &&
        widgetExists(openingName, index)
    ) {
        return refuse(
            `\`<<${oldName}>>\` closes \`<<${openingName}>>\`; rename \`${openingName}\` instead`,
        );
    }
    if (!widgetNameRegex.test(newName)) {
        return refuse(
            "a widget name starts with a letter and has only letters, digits, `_` and `-`",
        );
    }
    if (allBuiltInMacros()[newName] !== undefined) {
        return refuse(`\`<<${newName}>>\` is a built-in macro`);
    }
    if (allMacros()[newName] !== undefined) {
        return refuse(`\`<<${newName}>>\` is a configured custom macro`);
    }
    if (newName !== oldName && widgetExists(newName, index)) {
        return refuse(`a widget named \`${newName}\` already exists`);
    }
    if (
        closingTagLocations(oldName, index).end.length > 0 &&
        widgetExists(`end${newName}`, index)
    ) {
        return refuse(
            `its \`<<end${oldName}>>\` closing tags would become uses of the widget \`end${newName}\``,
        );
    }
    return undefined;
}

/**
 * Rename a widget's definition, its uses, and the closing tags of its uses
 * as a container (`<</name>>` and `<<endname>>`).
 *
 * @param oldName The widget's current name.
 * @param documentUri Document URI.
 * @param position Cursor position.
 * @param newName New name for the widget.
 * @param index Project index.
 * @returns Generated renames, or undefined if renames aren't possible.
 */
function renameWidget(
    oldName: string,
    documentUri: string,
    position: Position,
    newName: string,
    index: ProjectIndex,
): { [uri: DocumentUri]: TextEdit[] } | undefined {
    const locations = getReferencesToSymbolAt(
        documentUri,
        position,
        index,
        true,
    );
    if (locations === undefined) return undefined;

    const changes: { [uri: DocumentUri]: TextEdit[] } = {};
    const add = (location: Location, replacement: string) => {
        (changes[location.uri] ??= []).push(
            TextEdit.replace(location.range, replacement),
        );
    };
    const closingTags = closingTagLocations(oldName, index);
    for (const location of [...locations, ...closingTags.slash]) {
        add(location, newName);
    }
    for (const location of closingTags.end) add(location, `end${newName}`);

    return changes;
}

/**
 * Generate renames for a SugarCube symbol.
 *
 * @param documentUri Document URI.
 * @param position Cursor position.
 * @param newName New name for the symbol.
 * @param index Project index.
 * @returns Generated renames, undefined if renames aren't possible, a refusal if the new name can't be right, or null if we'll let the regular logic handle it.
 */
export function generateRenames(
    documentUri: string,
    position: Position,
    newName: string,
    index: ProjectIndex,
): { [uri: DocumentUri]: TextEdit[] } | RenameRefusal | undefined | null {
    // Here's the deal: SugarCube has $permanent and _temporary variables.
    // In JavaScript, you get access to them using `State.variables.permanent` and
    // `State.temporary.temporary`. We index both of those, which, great, until it
    // comes time to rename them. We'll handle those renames special so that e.g.
    // renaming `$foo` to `$bar` also changes `State.variables.foo` to
    // `State.variables.var`.
    const symbol =
        index.getReferenceAt(documentUri, position) ??
        index.getDefinitionAt(documentUri, position);
    if (symbol === undefined) return null;
    if (symbol.kind === OSugarCubeSymbolKind.Template) {
        // Let regular rename logic take care of it as long as SugarCube
        // would take the new name
        return isTemplateName(newName)
            ? null
            : refuseRename(
                  `Can't rename \`${symbol.contents}\` to \`${newName}\`: a template name starts with a letter and has only letters, digits, \`_\` and \`-\`.`,
              );
    }
    if (symbol.kind === OSugarCubeSymbolKind.KnownMacro) {
        return refuseRename(
            `Can't rename \`${symbol.contents}\` to \`${newName}\`: \`<<${symbol.contents}>>\` is a built-in or configured macro, not a widget.`,
        );
    }
    if (symbol.kind === OSugarCubeSymbolKind.Widget) {
        return (
            refuseWidgetRename(symbol.contents, newName, index) ??
            renameWidget(symbol.contents, documentUri, position, newName, index)
        );
    }
    const audioKind = audioIdKindOf(symbol.kind);
    if (audioKind !== undefined) {
        // Let regular rename logic take care of it as long as SugarCube
        // would take the new ID
        return isAudioId(audioKind, newName)
            ? null
            : refuseRename(
                  `Can't rename \`${symbol.contents}\` to \`${newName}\`: ${audioIdDescriptions[audioKind].rules}.`,
              );
    }
    if (propertyKinds.includes(symbol.kind)) {
        // Let regular rename logic take care of it as long as the new name's valid
        return refuseInvalidPropertyName(symbol.contents, newName) ?? null;
    }
    if (!variableKinds.includes(symbol.kind)) {
        return null; // This isn't a variable, so we don't need to mess w/ it
    }
    const origContents = symbol.contents;

    // If the original contents don't start w/a sigil, we'll go ahead
    // and let the default rename logic handle it.
    if (origContents[0] !== "$" && origContents[0] !== "_") return null;

    // An omitted sigil means the original one
    const sigil = origContents[0];
    let name = newName;
    if (newName[0] === "$" || newName[0] === "_") {
        if (newName[0] !== sigil) {
            return refuseRename(
                `Can't rename \`${origContents}\` to \`${newName}\`: we don't support swapping between \`$\` story variables and \`_\` temporary variables.`,
            );
        }
        name = newName.slice(1);
    }
    if (!isIdentifierName(name)) {
        return refuseRename(
            `Can't rename \`${origContents}\` to \`${sigil}${name}\`: \`${name}\` isn't a valid JavaScript identifier.`,
        );
    }

    // Get locations of symbols to change
    const locationsToChange = getReferencesToSymbolAt(
        documentUri,
        position,
        index,
        true,
    );
    if (locationsToChange === undefined) {
        return undefined;
    }

    const changes: { [uri: DocumentUri]: TextEdit[] } = {};
    const symbolAt = (location: Location) =>
        index.getReferenceAt(location.uri, location.range.start) ??
        index.getDefinitionAt(location.uri, location.range.start);

    for (const location of locationsToChange) {
        const symbol = symbolAt(location);
        let replacement = symbol?.sigilOutsideRange ? name : sigil + name;
        // Keep a shorthand destructuring's local binding (e.g. `{ old }` -> `{ new: old }`)
        if (symbol?.shorthand) replacement += `: ${origContents.slice(1)}`;
        const change = TextEdit.replace(location.range, replacement);
        if (!changes[location.uri]) {
            changes[location.uri] = [];
        }
        changes[location.uri].push(change);
    }

    return changes;
}
