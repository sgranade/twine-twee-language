import { TextDocument } from "vscode-languageserver-textdocument";

/**
 * Everything reading a document needs from the outside world.
 */
export interface DocumentReaderDeps {
    /** Get a document that the editor has open. */
    getOpenDocument(uri: string): TextDocument | undefined;
    /** Ask the client for a file's text on disk. */
    fetchFile(uri: string): Promise<TextDocument | undefined>;
}

/**
 * Make a function that reads a document, whether or not it's open.
 *
 * @returns A function that gets the open document or, if it's not open, the file from disk. It returns undefined if neither is available.
 */
export function createDocumentReader({
    getOpenDocument,
    fetchFile,
}: DocumentReaderDeps): (uri: string) => Promise<TextDocument | undefined> {
    return async (uri) => {
        const open = getOpenDocument(uri);
        if (open !== undefined) return open;
        const onDisk = await fetchFile(uri);
        // It may have been opened while we waited
        return getOpenDocument(uri) ?? onDisk;
    };
}
