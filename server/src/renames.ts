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
import { ProjectIndex } from "./project-index";
import { getReferencesToSymbolAt } from "./references";
import { positionInRange } from "./utilities";

/**
 * Prepare for a rename request by seeing if a renamable symbol is at the location.
 * @param uri Document URI.
 * @param position Cursor position.
 * @param index Project index.
 * @param getParser Function tog et a story-format-specific parser.
 * @returns Range of the symbol being renamed with its name if the text there may have HTML entities in it, or undefined if no rename is possible at the position.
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
        return symbol.location.range;
    }

    const refs = index.getAllReferencesAt(uri, position);
    if (refs !== undefined) {
        const match = refs.locations.find((loc) =>
            positionInRange(position, loc.range),
        );
        if (match !== undefined) {
            // Editors offer the text at the range as the name to edit, unless
            // they're given another
            return refs.writtenIn !== undefined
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
    if (locationsToChange === undefined) {
        return null;
    }

    const changes: { [uri: DocumentUri]: TextEdit[] } = {};

    for (const location of locationsToChange) {
        const change = TextEdit.replace(location.range, newName);
        if (!changes[location.uri]) {
            changes[location.uri] = [];
        }
        changes[location.uri].push(change);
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
