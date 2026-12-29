import {
    DocumentUri,
    OptionalVersionedTextDocumentIdentifier,
    Position,
    Range,
    ResponseError,
    TextDocumentEdit,
    TextEdit,
    WorkspaceEdit,
} from "vscode-languageserver";

import { getStoryFormatParser } from "./passage-text-parsers";
import {
    ConfigFileText,
    refuseRename,
    RenameRefusal,
} from "./passage-text-parsers/types";
import { renamePassage, renameTag } from "./passage-text-parsers/rename-edits";
import { ProjectIndex, TwineSymbolKind } from "./project-index";
import { getReferencesToSymbolAt } from "./references";
import { positionInRange } from "./utilities";

/**
 * Prepare for a rename request by seeing if a renamable symbol is at the location.
 * @param uri Document URI.
 * @param position Cursor position.
 * @param index Project index.
 * @param getParser Function tog et a story-format-specific parser.
 * @returns Range of the symbol being renamed with its name (if the text there may be written differently), or undefined if no rename is possible at the position.
 */
export function prepareRename(
    uri: string,
    position: Position,
    index: ProjectIndex,
    getParser: typeof getStoryFormatParser = getStoryFormatParser,
): Range | { range: Range; placeholder: string } | undefined {
    // Make sure the parser will let us rename the symbol (if any) at this location.
    const parser = getParser(index.getStoryData()?.storyFormat);
    if (parser?.isRenamableAt?.(uri, position, index) === false) {
        return undefined;
    }

    // Look for a definition or reference at the current location
    const symbol = index.getDefinitionAt(uri, position);
    if (symbol !== undefined) {
        // Passage names can be escaped in their headers
        return symbol.kind === TwineSymbolKind.Passage
            ? { range: symbol.location.range, placeholder: symbol.contents }
            : symbol.location.range;
    }

    const refs = index.getAllReferencesAt(uri, position);
    if (refs !== undefined) {
        const match = refs.locations.find((loc) =>
            positionInRange(position, loc.range),
        );
        if (match !== undefined) {
            // Editors offer the text at the range as the name to edit, unless
            // they're given another
            return refs.writtenIn !== undefined ||
                refs.kind === TwineSymbolKind.Tag
                ? { range: match.range, placeholder: refs.contents }
                : match.range;
        }
    }

    return undefined;
}

/**
 * How rename edits are sent to the client.
 */
export interface RenameTransport {
    /**
     * True if the client supports versioned `documentChanges`.
     */
    documentChanges: boolean;
    /**
     * Get the synced version of an open document, or null for a closed one.
     */
    versionOf: (uri: DocumentUri) => number | null;
}

/**
 * What a rename that may change T3LT config files needs from the server.
 */
export interface RenameConfigDeps {
    /** Index any pending changes. */
    refreshIndex(): void;
    /** Get every T3LT config file's current text, including unsaved edits. */
    readConfigs(): Promise<ConfigFileText[]>;
}

/**
 * Turn changes into workspace edits.
 */
function toWorkspaceEdit(
    changes: { [uri: DocumentUri]: TextEdit[] },
    transport: RenameTransport | undefined,
    configs: readonly ConfigFileText[] = [],
): WorkspaceEdit {
    // If the client supports document changes, we'll send versioned
    // document changes so it can reject a stale rename.
    if (!transport?.documentChanges) return { changes };
    // Config files aren't synced, so their versions came with their text
    const versionOf = (uri: DocumentUri) => {
        const config = configs.find((c) => c.uri === uri);
        return config !== undefined ? config.version : transport.versionOf(uri);
    };
    return {
        documentChanges: Object.entries(changes).map(([uri, edits]) =>
            TextDocumentEdit.create(
                OptionalVersionedTextDocumentIdentifier.create(
                    uri,
                    versionOf(uri),
                ),
                edits,
            ),
        ),
    };
}

/**
 * Refuse a new name that a passage or tag can't have, however it's escaped.
 *
 * @param kind Kind of symbol being renamed.
 * @param oldName The symbol's name.
 * @param newName The new name, trimmed.
 * @returns The refusal, or undefined if the new name is fine.
 */
function refuseInvalidHeaderName(
    kind: TwineSymbolKind.Passage | TwineSymbolKind.Tag,
    oldName: string,
    newName: string,
): RenameRefusal | undefined {
    if (newName === "") {
        return refuseRename(
            `Can't rename \`${oldName}\`: ${kind === TwineSymbolKind.Tag ? "a tag can't be empty" : "a passage needs a name"}.`,
        );
    }
    if (kind === TwineSymbolKind.Tag && /\s/.test(newName)) {
        return refuseRename(
            `Can't rename \`${oldName}\` to \`${newName}\`: a tag can't have spaces in it.`,
        );
    }
    return undefined;
}

/**
 * Generate renames for a symbol.
 * @param uri Document URI.
 * @param position Cursor position.
 * @param newName New name for the symbol.
 * @param index Project index.
 * @param getParser Function to get a story-format-specific parser.
 * @param transport How to send the edits (defaults to plain changes if undefined).
 * @param configs T3LT config files, which can name the symbol, too (see `renameWithConfigs`).
 * @returns Generated renames, or null if renames aren't possible.
 */
export function generateRenames(
    uri: string,
    position: Position,
    newName: string,
    index: ProjectIndex,
    getParser: typeof getStoryFormatParser = getStoryFormatParser,
    transport?: RenameTransport,
    configs: readonly ConfigFileText[] = [],
): WorkspaceEdit | RenameRefusal | null {
    const symbol =
        index.getAllReferencesAt(uri, position) ??
        index.getDefinitionAt(uri, position);
    if (
        symbol?.kind === TwineSymbolKind.Passage ||
        symbol?.kind === TwineSymbolKind.Tag
    ) {
        // Headers and links drop spaces around a name, but strings keep them
        newName = newName.trim();
        const refusal = refuseInvalidHeaderName(
            symbol.kind,
            symbol.contents,
            newName,
        );
        if (refusal !== undefined) return refusal;
    }

    // Check the story format's changes, followed by the default index
    // Note that the story parser's function can return changes, undefined (no change
    // possible), or null (not implemented).
    const parser = getParser(index.getStoryData()?.storyFormat);
    if (parser) {
        const changes = parser.generateRenamesAt(
            uri,
            position,
            newName,
            index,
            configs,
        );
        if (changes === undefined) return null;
        if (changes instanceof ResponseError) return changes;
        if (changes !== null)
            return toWorkspaceEdit(changes, transport, configs);
    }

    // Get locations of symbols to change
    const locationsToChange = getReferencesToSymbolAt(
        uri,
        position,
        index,
        true,
    );
    if (symbol === undefined || locationsToChange === undefined) {
        return null;
    }

    if (symbol.kind === TwineSymbolKind.Passage) {
        return toWorkspaceEdit(
            renamePassage(symbol.contents, locationsToChange, index, newName),
            transport,
        );
    }
    if (symbol.kind === TwineSymbolKind.Tag) {
        return toWorkspaceEdit(
            renameTag(symbol.contents, locationsToChange, index, newName),
            transport,
        );
    }
    const changes: { [uri: DocumentUri]: TextEdit[] } = {};
    for (const location of locationsToChange) {
        (changes[location.uri] ??= []).push(
            TextEdit.replace(location.range, newName),
        );
    }
    return toWorkspaceEdit(changes, transport);
}

/**
 * Generate renames for a symbol, first reading the T3LT config files if they can
 * name it.
 *
 * @param uri Document URI.
 * @param position Cursor position.
 * @param newName New name for the symbol.
 * @param index Project index.
 * @param deps How to read the config files.
 * @param transport How to send the edits.
 * @returns Generated renames, an error, or null if renames aren't possible.
 */
export async function renameWithConfigs(
    uri: string,
    position: Position,
    newName: string,
    index: ProjectIndex,
    deps: RenameConfigDeps,
    transport: RenameTransport,
): Promise<WorkspaceEdit | RenameRefusal | null> {
    deps.refreshIndex();
    let configs: ConfigFileText[] = [];
    const parser = getStoryFormatParser(index.getStoryData()?.storyFormat);
    if (parser?.renameNeedsConfigs?.(uri, position, index)) {
        const version = transport.versionOf(uri);
        configs = await deps.readConfigs();
        // If there was an edit in the meantime, the position may be off
        if (transport.versionOf(uri) !== version) {
            // (VS Code's client hides `ContentModified` errors)
            return refuseRename(
                "The file changed during the rename. Try again.",
            );
        }
        // Collect the story's edits from the index as it is now
        deps.refreshIndex();
    }
    return generateRenames(
        uri,
        position,
        newName,
        index,
        undefined,
        transport,
        configs,
    );
}
