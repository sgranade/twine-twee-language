import { TextDocument } from "vscode-languageserver-textdocument";

import { ProjectFiles, StoryFormat, storyFormatsDiffer } from "@tt3/shared";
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
    /** Read a document (open buffer or file) via the client. */
    readDocument(uri: string): Promise<TextDocument | undefined>;
    /** Ask the client for the project's files (Twee, story script files, included script files). */
    findProjectFiles(): Promise<ProjectFiles>;
    /** Ask the client for files matching a glob. */
    findFiles(glob: string): Promise<string[]>;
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
    onStoryFormatChange(format: StoryFormat): void;
    processAllOpenDocuments(): Promise<void>;
    parseMacroFile(uri: string): Promise<void>;
    onMacroChanges(): void;
    /* Callback for resolved file sets from findProjectFiles() */
    fileSetsResolved(files: ProjectFiles): void;
    /** Re-publish diagnostics for open Twee documents and all script files. */
    refreshDiagnostics(): Promise<void>;
    indexingStarted(): Promise<void> | void;
    indexingComplete(): void;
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
                this.requestedFileIndexes.clear(); // since we're indexing everything
                await this.indexAllTweeFiles();
            } else if (this.requestedFileIndexes.size > 0) {
                for (const uri of this.requestedFileIndexes) {
                    const doc = await this.deps.readDocument(uri);
                    if (doc !== undefined) {
                        await this.deps.parseDocument(
                            doc,
                            ParseLevel.Full,
                            true, // Re-index on story format changes
                        );
                        await this.deps.validateDocument(doc);
                        this.deps.sendDecorationRanges(doc.uri);
                    }
                }
                this.requestedFileIndexes.clear();
                await this.deps.refreshDiagnostics();
            } else if (this.sugarcubeMacroIndexRequested) {
                await this.indexT3LTMacroFiles();
            }
        } finally {
            this.lastTime = Date.now();
            this.running = false;
        }
    }

    /**
     * Index all Twee files in an opened project, as reported by the client.
     */
    private async indexAllTweeFiles(): Promise<void> {
        const { deps } = this;
        await deps.indexingStarted();

        // Remove all indexed files that aren't in our document store,
        // as we've not opened them and aren't tracking them, and thus
        // only fast-indexed them
        for (const uri of deps.index.getIndexedUris()) {
            if (deps.getOpenDocument(uri) === undefined) {
                deps.index.removeDocument(uri);
            }
        }

        try {
            const projectFiles = await this.resolveFileSets();
            if (projectFiles !== undefined) {
                await this.indexFileSets(projectFiles);
            }
        } catch (err) {
            deps.logError(`Workspace indexing stopped early: ${stackOf(err)}`);
        }

        deps.indexingComplete();
        this.workspaceIndexRequested = false;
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
        if (
            newStoryFormat !== undefined &&
            storyFormatsDiffer(newStoryFormat, oldStoryFormat)
        ) {
            deps.onStoryFormatChange(newStoryFormat);

            // The story format change may set up other processing
            // we need before we do a full indexing.
            if (this.sugarcubeMacroIndexRequested) {
                await this.indexT3LTMacroFiles();
            }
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
     * Index all T3LT SC2 macro files in a workspace
     */
    private async indexT3LTMacroFiles(): Promise<void> {
        const { deps } = this;
        try {
            const sc2MacroFileUris = await deps.findFiles(
                "**/*.twee-config.{json,yaml,yml}",
            );
            for (const uri of sc2MacroFileUris) {
                await deps.parseMacroFile(uri);
            }

            // Once we're done, we need to re-validate any open documents
            await deps.processAllOpenDocuments();

            deps.onMacroChanges();
        } catch (err) {
            deps.logError(
                `Client couldn't find SugarCube 2 macro files: ${err}`,
            );
        }

        this.sugarcubeMacroIndexRequested = false;
    }
}
