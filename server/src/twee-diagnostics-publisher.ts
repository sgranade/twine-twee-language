import { Diagnostic } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { ChangedDiagnosticsSender } from "./changed-diagnostics";
import { ExceptionReporter } from "./exceptions";
import { ProjectIndex } from "./project-index";
import { generateDiagnostics } from "./validator";

/**
 * Everything the publisher needs from the outside world.
 */
export interface TweeDiagnosticsPublisherDeps {
    index: ProjectIndex;
    /** Get a document that the editor has open. */
    getOpenDocument(uri: string): TextDocument | undefined;
    /** Is the file in the project's resolved file sets, or are those not known yet? */
    mayBeInProject(uri: string): boolean;
    /** Are diagnostics being held, as the index doesn't have the whole project yet? */
    isHeld(): boolean;
    sendDiagnostics(uri: string, diagnostics: Diagnostic[]): void;
    /**
     * A file was validated.
     *
     * @param changed Whether its diagnostics changed and so were sent.
     */
    fileValidated(uri: string, changed: boolean): void;
    /** Reporter that's told about exceptions thrown while validating a file. */
    reportException: ExceptionReporter;
}

/**
 * Validates Twee files and publishes their diagnostics.
 */
export class TweeDiagnosticsPublisher {
    private readonly sender: ChangedDiagnosticsSender;
    /** The latest validation of each file that's being validated. */
    private readonly running = new Map<string, symbol>();

    constructor(private readonly deps: TweeDiagnosticsPublisherDeps) {
        this.sender = new ChangedDiagnosticsSender((uri, diagnostics) =>
            deps.sendDiagnostics(uri, diagnostics),
        );
    }

    /**
     * Validate a Twee document and publish its diagnostics.
     *
     * While diagnostics are held, this does nothing. Validate open documents
     * again afterwards.
     *
     * If a file is validated again before this finishes, only the later
     * validation's diagnostics are published.
     *
     * @param doc Document to validate. Ignored if it was read from disk and the file is now open.
     */
    async validate(doc: TextDocument): Promise<void> {
        if (this.deps.isHeld()) return;
        const { uri } = doc;
        if ((this.deps.getOpenDocument(uri) ?? doc) !== doc) return;
        const validation = Symbol();
        this.running.set(uri, validation);
        const diagnostics = await generateDiagnostics(
            doc,
            this.deps.index,
            this.deps.reportException,
        );
        if (this.running.get(uri) !== validation) return;
        this.running.delete(uri);
        // The file may have been deleted, excluded or closed while we were validating
        if (this.hasLeft(uri)) return;
        const changed = this.sender.send(uri, diagnostics);
        this.deps.fileValidated(uri, changed);
    }

    /**
     * Clear published diagnostics for closed Twee files that are no longer in
     * the project.
     */
    clearRemovedTweeDiagnostics(): void {
        this.sender.clearWhere((uri) => this.hasLeft(uri));
    }

    private hasLeft(uri: string): boolean {
        return (
            this.deps.getOpenDocument(uri) === undefined &&
            !this.deps.mayBeInProject(uri)
        );
    }
}
