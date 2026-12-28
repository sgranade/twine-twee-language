import { TextDocument } from "vscode-languageserver-textdocument";

import { Index } from "./project-index";

/** How long to wait after the last name change before rechecking the project. */
export const recheckDelayMs = 1000;

/**
 * Everything the rechecker needs from the outside world.
 */
export interface ProjectRecheckerDeps {
    index: Pick<
        Index,
        | "getDefinitions"
        | "getIndexedUris"
        | "getPassages"
        | "getReferences"
        | "getScriptFileRole"
        | "getSymbolKinds"
    >;
    /** Is a workspace index requested or running? */
    isWorkspaceIndexPending(): boolean;
    /** Are diagnostics being held, as the index doesn't have the whole project yet? */
    isHeld(): boolean;
    /** Get a document that the editor has open. */
    getOpenDocument(uri: string): TextDocument | undefined;
    /** Get the open Twee documents, including ones outside the resolved file sets. */
    getOpenTweeDocuments(): TextDocument[];
    /** Get the Twee files in the resolved file sets, open or not. */
    getTweeFiles(): string[];
    /** Read a document (open buffer or file) via the client. */
    readDocument(uri: string): Promise<TextDocument | undefined>;
    /** Validate a Twee document and publish its diagnostics if they've changed. */
    validateDocument(document: TextDocument): Promise<void>;
    /**
     * Call a function after a delay.
     *
     * @returns A function that cancels the call.
     */
    startTimer(callback: () => void, delayMs: number): () => void;
    /** Let the server handle any messages that are waiting. */
    letOthersRun(): Promise<void>;
}

/** A file's names, each with its kind and the details that matter to other files. */
type Names = ReadonlySet<string>;

const noNames: Names = new Set();

/** Details of a definition or reference that never affect another file's problems. */
const ownDetails: ReadonlySet<string> = new Set([
    // Where it is
    "location",
    "locations",
    // How this occurrence of the name is used
    "isAliasTarget",
    "isCallee",
    "shorthand",
    "sigilOutsideRange",
    "writtenIn",
    // What hovers and completions show
    "completions",
    "description",
    "syntax",
]);

/**
 * Make a string that's the same for two definitions or references if other
 * files can't tell them apart.
 */
function describeSymbol(symbol: object): string {
    const details = Object.entries(symbol).filter(([k]) => !ownDetails.has(k));
    // JSON has no regular expressions, which Chapbook's custom inserts have
    return JSON.stringify(details, (_key, value) =>
        value instanceof RegExp ? String(value) : value,
    );
}

function areSame(a: Names, b: Names): boolean {
    return a.size === b.size && [...a].every((name) => b.has(name));
}

/**
 * Validates all the project's Twee files again, after a pause, when the names
 * in a file change, since that can cause or fix problems in other files.
 *
 * A file's names are its passage names, definitions and references.
 */
export class ProjectRechecker {
    /**
     * The names in each indexed file. A file gets a new set each time it's
     * indexed, even if its names are the same.
     */
    private names = new Map<string, Names>();
    /**
     * For each file whose names differ from when the whole project was last
     * validated, its names then.
     */
    private readonly namesAtLastValidation = new Map<string, Names>();
    /**
     * Files whose latest diagnostics were sent while any file's names differed.
     * They may be wrong even if the names have since changed back.
     */
    private readonly provisional = new Set<string>();
    /** Whether a workspace index replaced the index but hasn't validated every file. */
    private unvalidated = false;
    private cancelTimer: (() => void) | undefined;
    /** The running recheck, if there is one. */
    private running: symbol | undefined;

    constructor(private readonly deps: ProjectRecheckerDeps) {}

    /**
     * A Twee or `.js` file was indexed.
     *
     * Call this before validating the file.
     */
    fileIndexed(uri: string): void {
        this.setNames(uri, this.findNames(uri));
    }

    /**
     * A Twee or `.js` file was removed from the index.
     */
    fileRemoved(uri: string): void {
        this.provisional.delete(uri);
        this.setNames(uri, undefined);
    }

    /**
     * A Twee file was validated.
     *
     * @param changed Whether its diagnostics changed and so were sent.
     */
    fileValidated(uri: string, changed: boolean): void {
        // If they didn't change, they're as provisional as they were
        if (this.namesAtLastValidation.size === 0) this.provisional.delete(uri);
        else if (changed) this.provisional.add(uri);
    }

    /**
     * A workspace index replaced the index's contents, and is about to validate
     * every file.
     */
    indexReplaced(): void {
        this.stop();
        this.namesAtLastValidation.clear();
        this.provisional.clear();
        this.unvalidated = true;
        this.names = new Map(
            this.deps.index
                .getIndexedUris()
                .map((uri) => [uri, this.findNames(uri)]),
        );
    }

    /**
     * A workspace index finished, even if it failed.
     *
     * @param validated Whether it replaced the index's contents and validated every file.
     */
    workspaceIndexFinished(validated: boolean): void {
        if (validated) this.unvalidated = false;
        // A recheck that came due meanwhile was dropped. The index still counts
        // as running here, so it can't start yet.
        if (this.isNeeded() && this.cancelTimer === undefined) {
            this.startWait();
        }
    }

    /**
     * Stop any recheck that's running or due.
     */
    stop(): void {
        this.cancelTimer?.();
        this.cancelTimer = undefined;
        this.running = undefined;
    }

    private findNames(uri: string): Names {
        const { index } = this.deps;
        const names = new Set<string>();
        for (const passage of index.getPassages(uri) ?? []) {
            names.add(JSON.stringify(["passage", passage.name.contents]));
        }
        // A declaration's effect depends on the kind of script it's in
        const role = index.getScriptFileRole(uri) ?? "twee";
        for (const kind of index.getSymbolKinds(uri)) {
            for (const definition of index.getDefinitions(uri, kind) ?? []) {
                names.add(`${role} definition ${describeSymbol(definition)}`);
            }
            for (const reference of index.getReferences(uri, kind) ?? []) {
                names.add(`${role} reference ${describeSymbol(reference)}`);
            }
        }
        return names;
    }

    /**
     * Record a file's names, and restart the wait for a recheck if they've changed.
     *
     * @param uri URI of the file.
     * @param names Its names, or undefined if it's not in the index.
     */
    private setNames(uri: string, names: Names | undefined): void {
        const previous = this.names.get(uri) ?? noNames;
        if (names === undefined) this.names.delete(uri);
        else this.names.set(uri, names);
        const current = names ?? noNames;
        if (areSame(previous, current)) return;

        const original = this.namesAtLastValidation.get(uri) ?? previous;
        if (areSame(original, current)) this.namesAtLastValidation.delete(uri);
        else this.namesAtLastValidation.set(uri, original);
        this.startWait();
    }

    private startWait(): void {
        this.stop();
        this.cancelTimer = this.deps.startTimer(() => {
            this.cancelTimer = undefined;
            if (this.canRun() && this.isNeeded()) void this.recheck();
        }, recheckDelayMs);
    }

    /**
     * Could any file's published diagnostics be out of date?
     */
    private isNeeded(): boolean {
        return (
            this.unvalidated ||
            this.namesAtLastValidation.size > 0 ||
            this.provisional.size > 0
        );
    }

    /**
     * Whether nothing else is going to validate the whole project.
     */
    private canRun(): boolean {
        return !this.deps.isHeld() && !this.deps.isWorkspaceIndexPending();
    }

    /**
     * Validate every Twee file, open ones first.
     */
    private async recheck(): Promise<void> {
        const { deps } = this;
        const recheck = Symbol();
        this.running = recheck;
        const isStopped = () => this.running !== recheck || !this.canRun();

        for (const doc of deps.getOpenTweeDocuments()) {
            // If it's closed since, it'll be indexed and validated again
            if (deps.getOpenDocument(doc.uri) !== doc) continue;
            await deps.validateDocument(doc);
            await deps.letOthersRun();
            if (isStopped()) return;
        }
        for (const uri of deps.getTweeFiles()) {
            const names = this.names.get(uri);
            // A file that isn't indexed yet will be validated when it is
            if (names === undefined || deps.getOpenDocument(uri) !== undefined)
                continue;
            const doc = await this.read(uri);
            if (isStopped()) return;
            // If it was indexed again meanwhile, we may have read an older
            // version. Whatever indexed it validates it too.
            if (doc === undefined || this.names.get(uri) !== names) continue;
            await deps.validateDocument(doc);
            await deps.letOthersRun();
            if (isStopped()) return;
        }

        this.running = undefined;
        this.namesAtLastValidation.clear();
        this.provisional.clear();
        this.unvalidated = false;
    }

    /**
     * Read a closed file.
     *
     * @returns The document, or undefined if it can't be read.
     */
    private async read(uri: string): Promise<TextDocument | undefined> {
        try {
            return await this.deps.readDocument(uri);
        } catch {
            return undefined;
        }
    }
}
