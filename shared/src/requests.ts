// For interfaces and constants that need to be the same on client and server side

import {
    Position,
    RequestType,
    RequestType0,
    TextEdit,
    URI,
} from "vscode-languageserver-protocol";

/**
 * An `includeSourcePaths` entry whose files couldn't be found.
 */
export interface FailedIncludeEntry {
    /** The entry w/o any trailing slash */
    entry: string;
    /** Whether it doesn't exist, as opposed to existing but being unreadable */
    missing: boolean;
    /** Why it failed */
    reason: string;
}

/** The default `includeSourcePaths` entry. Many projects have no such folder. */
export const defaultIncludeEntry = "include";

/**
 * The resolved file sets (per role) that the server indexes plus the paths in
 * the settings that couldn't be resolved.
 *
 * @typeParam U How a file is identified. Defaults to a URI string.
 */
export interface ProjectFiles<U = URI> {
    /** `.tw` and `.twee` */
    tweeFiles: U[];
    /** `.js` files concatenated into the Story JavaScript */
    storyScriptFiles: U[];
    /** `.js` files that are copied beside the built story */
    includedScripts: U[];
    /** `includeSourcePaths` entries that added nothing because they couldn't be resolved */
    failedIncludeEntries: FailedIncludeEntry[];
    /** Fixed paths of `storySourceFiles` patterns that don't exist, each listed once */
    missingSourcePaths: string[];
}

/**
 * Request from the server that the client resolve the project's file sets.
 */
export const FindProjectFilesRequest: RequestType0<ProjectFiles, unknown> =
    new RequestType0("twee3/findProjectFiles");

/**
 * Request from the server that the client find files by a glob.
 */
export const FindFilesRequest: RequestType<string, URI[], unknown> =
    new RequestType("twee3/findFiles");

/**
 * Request from the server that the client read a file.
 */
export const ReadFileRequest: RequestType<
    { uri: URI; encoding?: string },
    string,
    unknown
> = new RequestType("fs/readFile");

/**
 * Request from the server that the client get a document's current text,
 * including any unsaved text (if it's open).
 *
 * The version is the open document's, or null if it's not open.
 */
export const ReadDocumentRequest: RequestType<
    { uri: URI },
    { text: string; version: number | null },
    unknown
> = new RequestType("twee3/readDocument");

/**
 * Request from the client for the edit that puts a closing tag at a position,
 * just after its opening tag, which the author has finished typing.
 *
 * The edit inserts the closing tag at the position, or deletes text between the
 * position and a closing tag that's already there. The version is that of the
 * document the position is in. The result is null if no edit is needed or the
 * server has a different version.
 */
export const ClosingTagEditRequest: RequestType<
    { uri: URI; version: number; position: Position },
    TextEdit | null,
    unknown
> = new RequestType("twee3/closingTagEdit");

/**
 * Request from the server that the client get a file's on-disk size in bytes.
 */
export const StatFileRequest: RequestType<
    { uri: URI },
    { size: number },
    unknown
> = new RequestType("fs/stat");
