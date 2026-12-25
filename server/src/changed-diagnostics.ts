import { isDeepStrictEqual } from "node:util";
import { Diagnostic } from "vscode-languageserver";

/**
 * Sends files' diagnostics to the client only when they've changed.
 */
export class ChangedDiagnosticsSender {
    /** Diagnostics last sent for each file, if not empty. */
    private readonly lastSent = new Map<string, Diagnostic[]>();

    constructor(
        private readonly sendDiagnostics: (
            uri: string,
            diagnostics: Diagnostic[],
        ) => void,
    ) {}

    /**
     * Send a file's diagnostics if they differ from the ones last sent.
     *
     * @returns Whether they were sent.
     */
    send(uri: string, diagnostics: Diagnostic[]): boolean {
        if (isDeepStrictEqual(diagnostics, this.lastSent.get(uri) ?? [])) {
            return false;
        }
        this.sendDiagnostics(uri, diagnostics);
        if (diagnostics.length > 0) this.lastSent.set(uri, diagnostics);
        else this.lastSent.delete(uri);
        return true;
    }

    /**
     * Clear the diagnostics of files that have some and match a condition.
     */
    clearWhere(condition: (uri: string) => boolean): void {
        for (const uri of [...this.lastSent.keys()].filter(condition)) {
            this.send(uri, []);
        }
    }
}
