import { isDeepStrictEqual } from "node:util";
import { Diagnostic } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { ExceptionReporter } from "./exceptions";
import { updateScriptFileIndex } from "./indexer";
import { ParseLevel } from "./parser-types";
import { ProjectIndex, ScriptFileRole } from "./project-index";
import { generateScriptFileDiagnostics } from "./validator";

/**
 * Everything the publisher needs from the outside world.
 */
export interface ScriptDiagnosticsPublisherDeps {
    index: ProjectIndex;
    sendDiagnostics(uri: string, diagnostics: Diagnostic[]): void;
    reportException: ExceptionReporter;
}

/**
 * Indexes `.js` script files and publishes their diagnostics.
 */
export class ScriptDiagnosticsPublisher {
    /** Diagnostics last sent for each `.js` file, if not empty. */
    private readonly lastSent = new Map<string, Diagnostic[]>();

    constructor(private readonly deps: ScriptDiagnosticsPublisherDeps) {}

    /**
     * Index a `.js` file and publish its diagnostics.
     *
     * @param doc Script file to index.
     * @param role Role the script file plays in the project.
     */
    indexScriptFile(doc: TextDocument, role: ScriptFileRole): void {
        updateScriptFileIndex(
            doc,
            role,
            ParseLevel.Full,
            this.deps.index,
            undefined,
            this.deps.reportException,
        );
        this.publish(doc.uri);
    }

    /**
     * Publish every script file's diagnostics, since they can change when
     * other files do.
     */
    publishAll(): void {
        for (const uri of this.deps.index.getScriptFileUris()) {
            this.publish(uri);
        }
    }

    /**
     * Clear published diagnostics for `.js` files that are no longer script
     * files.
     */
    clearRemovedScriptDiagnostics(): void {
        const current = new Set(this.deps.index.getScriptFileUris());
        for (const uri of this.lastSent.keys()) {
            if (!current.has(uri)) this.send(uri, []);
        }
    }

    private publish(uri: string): void {
        this.send(
            uri,
            generateScriptFileDiagnostics(
                uri,
                this.deps.index,
                this.deps.reportException,
            ),
        );
    }

    /**
     * Send a file's diagnostics if they differ from the ones last sent.
     */
    private send(uri: string, diagnostics: Diagnostic[]): void {
        if (isDeepStrictEqual(diagnostics, this.lastSent.get(uri) ?? [])) {
            return;
        }
        this.deps.sendDiagnostics(uri, diagnostics);
        if (diagnostics.length > 0) this.lastSent.set(uri, diagnostics);
        else this.lastSent.delete(uri);
    }
}
