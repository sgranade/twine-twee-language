import { TextDocument } from "vscode-languageserver-textdocument";

import {
    isSugarCube,
    ProjectFiles,
    StoryFormat,
    storyFormatsDiffer,
} from "@tt3/shared";
import { stackOf } from "./exceptions";
import { ParseLevel } from "./parser-types";
import {
    Index,
    ScriptFileRole,
    projectFilesToScriptFileRoles,
} from "./project-index";

/**
 * Everything the indexing queue needs from the outside world.
 */
export interface IndexingQueueDeps {
    index: Pick<Index, "getIndexedUris" | "removeDocument" | "getStoryData">;
    /** Get an open (tracked) document (if it exists). */
    getOpenDocument(uri: string): TextDocument | undefined;
    getAllOpenDocuments(): TextDocument[];
    /** Is the file in the resolved file sets, or are those not known yet? */
    mayBeInProject(uri: string): boolean;
    /** Read a document (open buffer or file) via the client. */
    readDocument(uri: string): Promise<TextDocument | undefined>;
    /** Ask the client for the resolved file sets (Twee files, story script files, included scripts). */
    findProjectFiles(): Promise<ProjectFiles>;
    /** Index a story-data-only pass over a document. */
    indexStoryData(document: TextDocument): void;
    /** Index the story variables in a local `.js` file. */
    indexScriptFile(document: TextDocument, role: ScriptFileRole): void;
    parseDocument(
        document: TextDocument,
        parseLevel: ParseLevel,
        reindexOnStoryFormatChange: boolean,
    ): Promise<void>;
    validateDocument(document: TextDocument): Promise<void>;
    sendDecorationRanges(uri: string): void;
    /** A workspace index found a format that's different from the one in the index when it began looking. */
    onStoryFormatChange(format: StoryFormat): void;
    /** A workspace index found the format that was already in the index and is about to parse with it. */
    onStoryFormatUnchanged(): void;
    /** A workspace index found no format. May be called more than once per index. */
    onStoryFormatMissing(): void;
    /** Request indexing of every Twee file, open or not. */
    reindexTweeFiles(): void;
    /**
     * Load every T3LT config file, forget ones that no longer exist and report
     * the changed macros. Returns False if the files couldn't be found, in
     * which case nothing changed.
     */
    loadAllMacroConfigs(): Promise<boolean>;
    /* Callback for resolved file sets from findProjectFiles() */
    fileSetsResolved(files: ProjectFiles): void;
    /** Re-publish diagnostics for open Twee documents and all script files. */
    refreshDiagnostics(): Promise<void>;
    indexingStarted(): Promise<void> | void;
    /**
     * A workspace index finished, even if it failed.
     *
     * @param fileSetsCurrent Whether it resolved the file sets and no other workspace index has been requested since it started.
     */
    indexingComplete(fileSetsCurrent: boolean): void;
    logError(message: string): void;
}

const interval = 200; // Interval between calling the run function, in ms
const minTimeBetween = 50; // Minimum time to wait between runs, in ms

/**
 * Runs potentially long-running indexing tasks that shouldn't run concurrently.
 */
export class IndexingQueue {
    private lastTime = -1; // Last time the queue ran, in ms since epoch
    private timerId: ReturnType<typeof setInterval> | undefined;
    private running = false;

    private requestedFileIndexes: Set<string> = new Set(); // Files to index
    private workspaceIndexRequested = false; // Whether a full project indexing has been requested
    private sugarcubeMacroIndexRequested = false; // Whether we're to index custom SugarCube macro files

    constructor(private readonly deps: IndexingQueueDeps) {}

    /**
     * Start processing the indexing queue.
     */
    start(): void {
        this.timerId = setInterval(() => void this.run(), interval);
    }

    /**
     * Stop processing the indexing queue.
     */
    stop(): void {
        clearInterval(this.timerId);
    }

    /**
     * Add a new Twee file to index.
     * @param uri URI of the file to index.
     */
    indexFile(uri: string): void {
        this.requestedFileIndexes.add(uri);
    }

    /**
     * Index the Twee 3 files in the workspace.
     */
    indexWorkspace(): void {
        this.workspaceIndexRequested = true;
    }

    /**
     * Index the SugarCube custom macro files in the workspace.
     */
    indexSugarCubeMacros(): void {
        this.sugarcubeMacroIndexRequested = true;
    }

    /**
     * Run one pass of the indexing queue.
     */
    async run(): Promise<void> {
        if (this.running || Date.now() < this.lastTime + minTimeBetween) {
            return;
        }
        try {
            this.running = true;
            // Only do one of the following things during a single pass
            if (this.workspaceIndexRequested) {
                await this.indexAllTweeFiles();
            } else if (this.requestedFileIndexes.size > 0) {
                await this.indexRequestedFiles();
            } else if (this.sugarcubeMacroIndexRequested) {
                if (await this.indexT3LTMacroFiles()) {
                    this.deps.reindexTweeFiles();
                }
            }
        } finally {
            this.lastTime = Date.now();
            this.running = false;
        }
    }

    /**
     * Index the individually-requested files.
     */
    private async indexRequestedFiles(): Promise<void> {
        const { deps } = this;
        // Take the whole batch now so that a file requested again while we're
        // working through it gets indexed again
        const uris = [...this.requestedFileIndexes];
        this.requestedFileIndexes.clear();

        // Parse everything before validating, since validation can depend on
        // the other files. Files are re-read so as not to hold them in memory.
        for (const uri of uris) {
            const doc = await this.readRequestedFile(uri);
            if (doc !== undefined) {
                await deps.parseDocument(
                    doc,
                    ParseLevel.Full,
                    true, // Re-index on story format changes
                );
            }
        }
        for (const uri of uris) {
            const doc = await this.readRequestedFile(uri);
            if (doc !== undefined) {
                await deps.validateDocument(doc);
                deps.sendDecorationRanges(doc.uri);
            }
        }
        await deps.refreshDiagnostics();
    }

    /**
     * Read an individually-requested file.
     *
     * @returns The document, or undefined if it couldn't be read or was closed and isn't in the project.
     */
    private async readRequestedFile(
        uri: string,
    ): Promise<TextDocument | undefined> {
        const { deps } = this;
        const doc = await deps.readDocument(uri);
        const isWanted =
            deps.getOpenDocument(uri) !== undefined || deps.mayBeInProject(uri);
        return isWanted ? doc : undefined;
    }

    /**
     * Index all Twee files in an opened project, as reported by the client.
     */
    private async indexAllTweeFiles(): Promise<void> {
        const { deps } = this;
        // Clear this now so a request made while we're indexing isn't lost
        this.workspaceIndexRequested = false;
        await deps.indexingStarted();

        let resolved = false;
        try {
            const projectFiles = await this.resolveFileSets();
            if (projectFiles !== undefined) {
                resolved = true;
                // We only do these now so that a failed search leaves the index
                // as it was and doesn't lose requests to update it
                this.requestedFileIndexes.clear(); // since we're indexing everything
                this.removeClosedFiles();
                await this.indexFileSets(projectFiles);
            }
        } catch (err) {
            deps.logError(`Workspace indexing stopped early: ${stackOf(err)}`);
        }
        // Indexing may have failed before it could look for a format
        if (deps.index.getStoryData()?.storyFormat === undefined) {
            deps.onStoryFormatMissing();
        }

        deps.indexingComplete(resolved && !this.workspaceIndexRequested);
    }

    /**
     * Remove every file that isn't open from the index, so that ones that have
     * left the project don't stay in it.
     */
    private removeClosedFiles(): void {
        const { deps } = this;
        for (const uri of deps.index.getIndexedUris()) {
            if (deps.getOpenDocument(uri) === undefined) {
                deps.index.removeDocument(uri);
            }
        }
    }

    /**
     * Ask the client for the resolved file sets.
     *
     * @returns The file sets, or undefined if the client couldn't find them.
     */
    private async resolveFileSets(): Promise<ProjectFiles | undefined> {
        try {
            return await this.deps.findProjectFiles();
        } catch (err) {
            this.deps.logError(`Client couldn't find Twee files: ${err}`);
            return undefined;
        }
    }

    /**
     * Index and validate the resolved file sets.
     */
    private async indexFileSets(projectFiles: ProjectFiles): Promise<void> {
        const { deps } = this;
        deps.fileSetsResolved(projectFiles); // Let folks know we're done
        const tweeFileUris = new Set(projectFiles.tweeFiles);
        const scriptRoles = projectFilesToScriptFileRoles(projectFiles);

        // We'll loop through the Twee files in stages: first to find a StoryData value,
        // and then to validate.

        // Right now we don't cache the file fetch results so as not to have to
        // potentially hold every file in a project in memory.
        const oldStoryFormat = deps.index.getStoryData()?.storyFormat;
        for (const uri of tweeFileUris) {
            const doc = await deps.readDocument(uri);
            if (doc !== undefined) {
                deps.indexStoryData(doc);
                // If we get a story format that's different than the old one,
                // we can stop looking
                const newStoryFormat = deps.index.getStoryData()?.storyFormat;
                if (storyFormatsDiffer(newStoryFormat, oldStoryFormat)) {
                    break;
                }
            }
        }
        const newStoryFormat = deps.index.getStoryData()?.storyFormat;
        if (newStoryFormat === undefined) {
            // Say so before parsing, in case the format returns partway through
            deps.onStoryFormatMissing();
        } else if (storyFormatsDiffer(newStoryFormat, oldStoryFormat)) {
            deps.onStoryFormatChange(newStoryFormat);
        } else {
            deps.onStoryFormatUnchanged();
        }

        // Parsing depends on the custom macros, so load them first. Do so even if
        // no one's requested them, to catch up with any file events we missed.
        const loadMacros =
            this.sugarcubeMacroIndexRequested || isSugarCube(newStoryFormat);
        if (loadMacros) {
            await this.indexT3LTMacroFiles();
        }

        for (const uri of tweeFileUris) {
            const doc = await deps.readDocument(uri);
            if (doc !== undefined) {
                await deps.parseDocument(
                    doc,
                    ParseLevel.Full,
                    false, // Don't re-index on story format change b/c we're in the middle of re-indexing
                );
            }
        }

        // If parsing announced a story format and so requested the macros again
        // (as when there's more than one StoryData), we've already loaded them
        if (loadMacros) this.sugarcubeMacroIndexRequested = false;

        // Index script files (which aren't validated) after parsing twee files
        for (const [uri, role] of scriptRoles) {
            const doc = await deps.readDocument(uri);
            if (doc !== undefined) {
                deps.indexScriptFile(doc, role);
            }
        }

        // Now validate Twee files
        for (const uri of tweeFileUris) {
            const doc = await deps.readDocument(uri);
            if (doc !== undefined) {
                await deps.validateDocument(doc);
            }
        }

        // Re-process any open documents that we didn't handle above.
        // This could happen if the open document doesn't have an expected extension
        // (like a `.txt` file that the user has selected as being a Twine file).
        const unprocessedOpenDocuments = deps
            .getAllOpenDocuments()
            .filter((d) => !tweeFileUris.has(d.uri) && !scriptRoles.has(d.uri));
        for (const doc of unprocessedOpenDocuments) {
            await deps.parseDocument(
                doc,
                ParseLevel.Full,
                false, // Don't re-index on story format change
            );
        }
        for (const doc of unprocessedOpenDocuments) {
            await deps.validateDocument(doc);
        }
    }

    /**
     * Index all T3LT SC2 macro files in a workspace.
     *
     * This doesn't re-parse any Twee files.
     *
     * @returns Whether the macro files were indexed.
     */
    private async indexT3LTMacroFiles(): Promise<boolean> {
        this.sugarcubeMacroIndexRequested = false;
        return await this.deps.loadAllMacroConfigs();
    }
}
