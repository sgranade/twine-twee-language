import { TextDocument } from "vscode-languageserver-textdocument";

import {
    defaultIncludeEntry,
    FailedIncludeEntry,
    isSugarCube,
    ProjectFiles,
    StoryFormat,
} from "@tt3/shared";
import { stackOf } from "./exceptions";
import {
    Index,
    ScriptFileRole,
    projectFilesToScriptFileRoles,
} from "./project-index";

/**
 * Everything the indexing queue needs from the outside world.
 */
export interface IndexingQueueDeps {
    /** The live index, which everyone else reads. */
    index: Pick<Index, "getStoryData" | "getStoryTitle" | "replaceContents">;
    /** Get an open (tracked) document (if it exists). */
    getOpenDocument(uri: string): TextDocument | undefined;
    getAllOpenDocuments(): TextDocument[];
    /** Is the file in the resolved file sets, or are those not known yet? */
    mayBeInProject(uri: string): boolean;
    /** Get a `.js` file's role in the resolved file sets, if it's in them. */
    getScriptFileRole(uri: string): ScriptFileRole | undefined;
    /** Read a document (open buffer or file) via the client. */
    readDocument(uri: string): Promise<TextDocument | undefined>;
    /** Ask the client for the resolved file sets (Twee files, story script files, included scripts). */
    findProjectFiles(): Promise<ProjectFiles>;
    /** Add a story-data-only pass over a document to an index. */
    indexStoryData(document: TextDocument, index: Index): void;
    /** Parse a Twee document in full into an index w/o telling anyone. */
    indexTweeFile(document: TextDocument, index: Index): void;
    /** Add the story variables in a local `.js` file to an index. */
    indexScriptFile(
        document: TextDocument,
        role: ScriptFileRole,
        index: Index,
    ): void;
    /** Parse a Twee document in full into the live index and react to a changed story title or format. */
    parseDocument(document: TextDocument): Promise<void>;
    validateDocument(document: TextDocument): Promise<void>;
    sendDecorationRanges(uri: string): void;
    /**
     * A workspace index replaced the live index's contents.
     *
     * @param previousTitle The story title before then.
     * @param parsedWith The story format that closed files were parsed with.
     */
    indexReplaced(
        previousTitle: string | undefined,
        parsedWith: StoryFormat | undefined,
    ): void;
    /** A workspace index failed and the live index has no story format. */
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
     * @param fileSetsCurrent Whether it resolved the file sets, and no other workspace index has been requested since it started.
     * @param indexReplaced Whether it replaced the live index's contents. If not, they're as they were.
     * @param validated Whether it then validated every Twee file.
     */
    indexingComplete(
        fileSetsCurrent: boolean,
        indexReplaced: boolean,
        validated: boolean,
    ): void;
    /** A workspace index that the author asked for failed, at least in part. */
    authorReindexFailed(): void;
    /**
     * A workspace index that the author asked for worked, but these paths from
     * `storySourceFiles` and `includeSourcePaths` don't exist.
     */
    warnOfMissingPaths(paths: string[]): void;
    log(message: string): void;
    logError(message: string): void;
}

const interval = 200; // Interval between calling the run function, in ms
const minTimeBetween = 50; // Minimum time to wait between runs, in ms

/**
 * A workspace index that's reading files.
 */
interface WorkspaceBuild {
    /** The index being built. No one else can see it. */
    index: Index;
    /** The story format that closed files are parsed with. */
    storyFormat: StoryFormat | undefined;
    /** Files read so far, other than ones that need rereading. */
    read: Set<string>;
    /** Closed `.js` files that someone else reread meanwhile, as we may have read older versions. */
    rereadScripts: Map<string, TextDocument>;
}

/**
 * Runs potentially long-running indexing tasks that shouldn't run concurrently.
 */
export class IndexingQueue {
    private lastTime = -1; // Last time the queue ran, in ms since epoch
    private timerId: ReturnType<typeof setInterval> | undefined;
    private running = false;

    private requestedFileIndexes: Set<string> = new Set(); // Files to index
    private workspaceIndexRequested = false; // Whether a full project indexing has been requested
    private authorRequestedIndex = false; // Whether the author asked for the requested full project indexing
    private workspaceIndexRunning = false; // Whether a full project indexing is running
    private workspaceIndexFailed = false; // Whether the latest full project indexing left the live index as it was
    private sugarcubeMacroIndexRequested = false; // Whether we're to index custom SugarCube macro files
    private build: WorkspaceBuild | undefined; // The running workspace index, once it's resolved the file sets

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
        // If a workspace index has read it already, that may be out of date
        this.build?.read.delete(uri);
    }

    /**
     * Index the Twee 3 files in the workspace.
     *
     * @param byAuthor Whether the author asked for this, and so should be told if it fails.
     */
    indexWorkspace({ byAuthor = false } = {}): void {
        this.workspaceIndexRequested = true;
        // An automatic request doesn't cancel the author's
        if (byAuthor) this.authorRequestedIndex = true;
    }

    /**
     * Index the workspace again if the latest workspace index failed and none
     * is requested or running.
     */
    retryFailedWorkspaceIndex(): void {
        if (this.workspaceIndexFailed && !this.isWorkspaceIndexPending()) {
            this.indexWorkspace();
        }
    }

    /**
     * Index the SugarCube custom macro files in the workspace.
     */
    indexSugarCubeMacros(): void {
        this.sugarcubeMacroIndexRequested = true;
    }

    /**
     * Note that a closed `.js` file was reread and added to the live index.
     *
     * A running workspace index uses this version instead of the one it read.
     */
    scriptFileReread(document: TextDocument): void {
        this.build?.rereadScripts.set(document.uri, document);
    }

    /**
     * Is a workspace index requested or running?
     */
    isWorkspaceIndexPending(): boolean {
        return this.workspaceIndexRequested || this.workspaceIndexRunning;
    }

    /**
     * Get the story format that a running workspace index is parsing with, if
     * there is one.
     */
    getFormatBeingIndexed(): StoryFormat | undefined {
        return this.build?.storyFormat;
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
                this.workspaceIndexRunning = true;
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
            this.workspaceIndexRunning = false;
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
                await deps.parseDocument(doc);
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
     *
     * The live index is left alone until every file's been parsed.
     */
    private async indexAllTweeFiles(): Promise<void> {
        const { deps } = this;
        // Clear this now so a request made while we're indexing isn't lost
        this.workspaceIndexRequested = false;
        const byAuthor = this.authorRequestedIndex;
        this.authorRequestedIndex = false;
        await deps.indexingStarted();

        let resolved = false;
        let replaced = false;
        let validated = false;
        let succeeded = false; // Whether every step worked, including ones after the index was replaced
        let missingPaths: string[] = []; // Missing paths to warn the author of
        try {
            const projectFiles = await this.resolveFileSets();
            if (projectFiles !== undefined) {
                resolved = true;
                const failedIncludes = projectFiles.failedIncludeEntries;
                const { missingSourcePaths } = projectFiles;
                for (const path of missingSourcePaths) {
                    deps.log(
                        `The storySourceFiles path \`${path}\` doesn't exist`,
                    );
                }
                this.logFailedIncludes(failedIncludes);
                missingPaths = [
                    ...missingSourcePaths,
                    ...failedIncludes
                        .filter(
                            (f) => f.missing && f.entry !== defaultIncludeEntry,
                        )
                        .map((f) => f.entry),
                ];
                deps.fileSetsResolved(projectFiles); // Let folks know we're done
                const macrosLoaded = await this.replaceIndex(projectFiles);
                replaced = true;
                await this.validateAll(projectFiles);
                validated = true;
                succeeded =
                    macrosLoaded && failedIncludes.every((f) => f.missing);
            }
        } catch (err) {
            deps.logError(`Workspace indexing stopped early: ${stackOf(err)}`);
        }
        this.workspaceIndexFailed = !replaced;
        if (!replaced && deps.index.getStoryData()?.storyFormat === undefined) {
            deps.onStoryFormatMissing();
        }

        deps.indexingComplete(
            resolved && !this.workspaceIndexRequested,
            replaced,
            validated,
        );
        // If the author's asked again meanwhile, report only that one's result
        if (byAuthor && !this.authorRequestedIndex) {
            if (!succeeded) deps.authorReindexFailed();
            else if (missingPaths.length > 0) {
                deps.warnOfMissingPaths([...new Set(missingPaths)]);
            }
        }
    }

    /**
     * Log the `includeSourcePaths` entries that couldn't be resolved.
     */
    private logFailedIncludes(failed: FailedIncludeEntry[]): void {
        for (const { entry, missing, reason } of failed) {
            if (missing) {
                // Not an error, as the default entry is often missing
                this.deps.log(
                    `The includeSourcePaths entry \`${entry}\` doesn't exist`,
                );
            } else {
                this.deps.logError(
                    `Couldn't read the includeSourcePaths entry \`${entry}\`: ${reason}`,
                );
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
     * Index the resolved file sets and any other open documents separately,
     * then replace the live index's contents.
     *
     * If this throws, the live index is as it was.
     *
     * @returns False if the search for T3LT config files failed, in which case
     * the index was replaced but the custom macros are as they were.
     */
    private async replaceIndex(projectFiles: ProjectFiles): Promise<boolean> {
        // These are covered by this index, but only if it works. Ones requested
        // from now on aren't, as we may have already read those files.
        const covered = this.requestedFileIndexes;
        this.requestedFileIndexes = new Set();
        const build: WorkspaceBuild = {
            index: new Index(),
            storyFormat: undefined,
            read: new Set(),
            rereadScripts: new Map(),
        };
        this.build = build;
        try {
            await this.findStoryFormat(build, projectFiles);

            // Parsing depends on the custom macros, so load them first, even if no
            // one's requested them so's to catch up with any file events we missed.
            const loadMacros =
                this.sugarcubeMacroIndexRequested ||
                isSugarCube(build.storyFormat);
            const macrosLoaded =
                !loadMacros || (await this.indexT3LTMacroFiles());

            await this.indexClosedFiles(build, projectFiles);
            // Don't await anything between those two, or files could change
            this.swapIn(build);

            // If a story format was announced and so requested the macros
            // again, we've already loaded them
            if (loadMacros) this.sugarcubeMacroIndexRequested = false;
            return macrosLoaded;
        } catch (err) {
            this.requestedFileIndexes = new Set([
                ...covered,
                ...this.requestedFileIndexes,
            ]);
            throw err;
        } finally {
            this.build = undefined;
        }
    }

    /**
     * Look for a story format, first in open documents and then in the
     * resolved Twee files, stopping at the first one.
     */
    private async findStoryFormat(
        build: WorkspaceBuild,
        projectFiles: ProjectFiles,
    ): Promise<void> {
        const { deps } = this;
        /** Index a document's StoryData and say whether we have a format. */
        const findIn = (doc: TextDocument): boolean => {
            deps.indexStoryData(doc, build.index);
            build.storyFormat = build.index.getStoryData()?.storyFormat;
            return build.storyFormat !== undefined;
        };

        const searched = new Set<string>();
        for (const doc of deps.getAllOpenDocuments()) {
            if (deps.getScriptFileRole(doc.uri) !== undefined) continue;
            searched.add(doc.uri);
            if (findIn(doc)) return;
        }
        // Right now we don't cache the file fetch results so as not to have to
        // potentially hold every file in a project in memory.
        for (const uri of new Set(projectFiles.tweeFiles)) {
            if (searched.has(uri)) continue;
            const doc = await deps.readDocument(uri);
            if (doc !== undefined && findIn(doc)) return;
        }
    }

    /**
     * Read and parse every file in the resolved file sets that isn't open.
     *
     * When this returns, any file that hasn't been parsed is open, can't be read
     * or has left the project.
     */
    private async indexClosedFiles(
        { index, read }: WorkspaceBuild,
        projectFiles: ProjectFiles,
    ): Promise<void> {
        const { deps } = this;
        const roles = projectFilesToScriptFileRoles(projectFiles);
        // Index script files after parsing Twee files
        const uris = new Set([...projectFiles.tweeFiles, ...roles.keys()]);
        const findUnread = () =>
            [...uris].filter(
                (uri) =>
                    !read.has(uri) &&
                    deps.getOpenDocument(uri) === undefined &&
                    deps.mayBeInProject(uri),
            );
        // Files may close or change while we're reading others, so keep checking
        for (
            let unread = findUnread();
            unread.length > 0;
            unread = findUnread()
        ) {
            for (const uri of unread) {
                read.add(uri);
                const doc = await deps.readDocument(uri);
                const role = roles.get(uri);
                if (doc === undefined) {
                    // We may have read it earlier, when looking for StoryData
                    index.removeDocument(uri);
                } else if (role !== undefined) {
                    deps.indexScriptFile(doc, role, index);
                } else {
                    deps.indexTweeFile(doc, index);
                }
            }
        }
    }

    /**
     * Bring a newly-built index up to date with what's changed since it was
     * begun, then replace the live index's contents with it.
     *
     * This has to be synchronous so that nothing changes meanwhile.
     */
    private swapIn({ index, storyFormat, rereadScripts }: WorkspaceBuild) {
        const { deps } = this;
        for (const uri of index.getIndexedUris()) {
            if (
                deps.getOpenDocument(uri) === undefined &&
                !deps.mayBeInProject(uri)
            ) {
                // Another file's StoryData or StoryTitle may have been ignored
                // in favor of this one's, so look for them again
                if (
                    uri === index.getStoryDataUri() ||
                    uri === index.getStoryTitleUri()
                ) {
                    this.workspaceIndexRequested = true;
                }
                index.removeDocument(uri);
            }
        }
        // The file sets may have changed since we resolved them, so look up
        // the latest roles
        for (const [uri, doc] of rereadScripts) {
            const role = deps.getScriptFileRole(uri);
            if (role !== undefined) deps.indexScriptFile(doc, role, index);
        }
        // This includes documents outside the project, such as a `.txt` file
        // that the user has selected as being a Twine file
        for (const doc of deps.getAllOpenDocuments()) {
            const role = deps.getScriptFileRole(doc.uri);
            if (role !== undefined) deps.indexScriptFile(doc, role, index);
            else deps.indexTweeFile(doc, index);
        }

        const previousTitle = deps.index.getStoryTitle();
        deps.index.replaceContents(index);
        deps.indexReplaced(previousTitle, storyFormat);
    }

    /**
     * Validate the project's Twee files and any other open Twee documents.
     */
    private async validateAll(projectFiles: ProjectFiles): Promise<void> {
        const { deps } = this;
        const tweeFileUris = new Set(projectFiles.tweeFiles);
        for (const uri of tweeFileUris) {
            const doc = await deps.readDocument(uri);
            if (doc !== undefined) await deps.validateDocument(doc);
        }
        for (const doc of deps.getAllOpenDocuments()) {
            if (
                !tweeFileUris.has(doc.uri) &&
                deps.getScriptFileRole(doc.uri) === undefined
            ) {
                await deps.validateDocument(doc);
            }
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
