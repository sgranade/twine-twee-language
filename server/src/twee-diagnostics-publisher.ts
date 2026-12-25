import { Diagnostic } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { ExceptionReporter } from "./exceptions";
import { ProjectIndex } from "./project-index";
import { generateDiagnostics } from "./validator";

/**
 * Everything the publisher needs from the outside world.
 */
export interface TweeDiagnosticsPublisherDeps {
    index: ProjectIndex;
    /** Does the editor have the document open? */
    isOpen(uri: string): boolean;
    /** Is the file in the project's resolved file sets, or are those not known yet? */
    mayBeInProject(uri: string): boolean;
    /** Are diagnostics being held, as the index doesn't have the whole project yet? */
    isHeld(): boolean;
    sendDiagnostics(uri: string, diagnostics: Diagnostic[]): void;
    /** Reporter that's told about exceptions thrown while validating a file. */
    reportException: ExceptionReporter;
}

/**
 * Validates Twee files and publishes their diagnostics.
 */
export class TweeDiagnosticsPublisher {
    /** Files whose last-sent diagnostics weren't empty. */
    private readonly showing = new Set<string>();

    constructor(private readonly deps: TweeDiagnosticsPublisherDeps) {}

    /**
     * Validate a Twee document and publish its diagnostics.
     *
     * While diagnostics are held, this does nothing. Validate open documents
     * again afterwards.
     *
     * @param doc Document to validate.
     */
    async validate(doc: TextDocument): Promise<void> {
        if (this.deps.isHeld()) return;
        const diagnostics = await generateDiagnostics(
            doc,
            this.deps.index,
            this.deps.reportException,
        );
        // The file may have been deleted, excluded or closed while we were validating
        if (this.hasLeft(doc.uri)) return;
        this.send(doc.uri, diagnostics);
    }

    /**
     * Clear published diagnostics for closed Twee files that are no longer in
     * the project.
     */
    clearRemovedTweeDiagnostics(): void {
        for (const uri of this.showing) {
            if (this.hasLeft(uri)) this.send(uri, []);
        }
    }

    private hasLeft(uri: string): boolean {
        return !this.deps.isOpen(uri) && !this.deps.mayBeInProject(uri);
    }

    private send(uri: string, diagnostics: Diagnostic[]): void {
        this.deps.sendDiagnostics(uri, diagnostics);
        if (diagnostics.length > 0) this.showing.add(uri);
        else this.showing.delete(uri);
    }
}
