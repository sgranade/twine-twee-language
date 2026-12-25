import { TextDocument } from "vscode-languageserver-textdocument";

import { isSugarCube, ProjectFiles } from "@tt3/shared";
import { IndexingQueue } from "./indexing-queue";
import {
    Index,
    ScriptFileRole,
    projectFilesToScriptFileRoles,
} from "./project-index";

/** How long to wait after the last `.js` edit before re-parsing. */
export const scriptReparseDebounceMs = 300;

/** How long to wait after the last file creation/deletion event before doing something with it. */
export const fileEventDebounceMs = 300;

/** `.js` file size above which to skip parsing, indexing or registering. */
const maxScriptFileMegs = 5; // For friendly printing
export const maxScriptFileBytes = maxScriptFileMegs * 1024 * 1024;

/**
 * Everything the tracker needs from the outside world.
 */
export interface WorkspaceFileTrackerDeps {
    index: Pick<
        Index,
        | "getIndexedUris"
        | "getScriptFileUris"
        | "getStoryData"
        | "getStoryDataUri"
        | "hasDocument"
        | "removeDocument"
    >;
    queue: Pick<
        IndexingQueue,
        | "getFormatBeingIndexed"
        | "indexFile"
        | "indexWorkspace"
        | "retryFailedWorkspaceIndex"
        | "scriptFileReread"
    >;
    /** Ask the client for the project's resolved file sets. */
    findProjectFiles(): Promise<ProjectFiles>;
    /** Does the editor have the document open? */
    isOpen(uri: string): boolean;
    /** Get the open Twee documents, including ones outside the resolved file sets. */
    openTweeUris(): string[];
    /** Load changed T3LT config files, forget deleted ones, and report the changed macros. */
    updateMacroConfigs(changed: string[], deleted: string[]): Promise<void>;
    /** Get every T3LT config file we've tried to load and that hasn't been deleted since. */
    knownMacroConfigs(): string[];
    /** Ask the client for every T3LT config file in the workspace. */
    findMacroConfigs(): Promise<string[]>;
    /** The file containing StoryData was removed from the index, as it was deleted or was closed and isn't in the project. */
    storyDataDeleted(): void;
    logError(message: string): void;
    indexScriptFile(document: TextDocument, role: ScriptFileRole): void;
    readDocument(uri: string): Promise<TextDocument | undefined>;
    scriptFilesChanged(uris: string[]): void;
    /** A Twee or `.js` file was removed from the index. */
    fileRemoved(uri: string): void;
    /** Clear published diagnostics for closed Twee files that aren't in the project. */
    clearRemovedTweeDiagnostics(): void;
    /** Re-publish diagnostics for open Twee documents and all script files. */
    refreshDiagnostics(): Promise<void>;
    /** Get a file's on-disk metadata. */
    stat(uri: string): Promise<{ size: number }>;
    log(message: string): void;
    /** Show the author a warning notification. */
    showWarning(message: string): void;
}

/**
 * A change to a watched file or folder.
 *
 * A change to a folder may be the only sign that the files in it changed.
 */
export interface WatchedFileChange {
    uri: string;
    kind: "created" | "changed" | "deleted";
}

/**
 * Follow-up work due for files forgotten since we last flushed all file events.
 */
interface PendingForgetWork {
    /** A forgotten file held StoryData (requires re-indexing the whole workspace). */
    storyData: boolean;
    /** A forgotten file was a resolved `.js` file (requires re-registering features). */
    scriptFiles: boolean;
    /** Something was removed from the index (requires re-validation of open Twee docs). */
    any: boolean;
}

/**
 * Is a URI the same as another, or inside it if that's a folder?
 */
function isAtOrIn(uri: string, fileOrFolder: string): boolean {
    return uri === fileOrFolder || uri.startsWith(fileOrFolder + "/");
}

function noPendingForgetWork(): PendingForgetWork {
    return { storyData: false, scriptFiles: false, any: false };
}

/**
 * Handles watched-file events plus open-buffer edits.
 */
export class WorkspaceFileTracker {
    private tweeFiles: Set<string> | undefined;
    private pendingScripts = new Map<string, TextDocument>();
    private scriptRoles: Map<string, ScriptFileRole> | undefined;
    private scriptTimer: ReturnType<typeof setTimeout> | undefined;
    /** The latest read of each `.js` file, until it finishes or the file leaves the project */
    private latestScriptReads = new Map<string, symbol>();
    private pendingCreates = new Set<string>();
    /** T3LT config files that have changed, with the latest kind of change */
    private pendingConfigs = new Map<string, WatchedFileChange["kind"]>();
    /** Closed files that weren't in the project when they closed */
    private pendingCloses = new Set<string>();
    private pendingForgetWork = noPendingForgetWork();
    private fileEventTimer: ReturnType<typeof setTimeout> | undefined;
    /** Files and folders deleted since the running file set resolve began, or undefined if there isn't one */
    private deletedDuringResolve: string[] | undefined;
    private resolveChain: Promise<unknown> = Promise.resolve();
    /** Cache of oversized `.js` files from the previous resolve */
    private oversizedScripts = new Set<string>();
    /** Oversized files already reported in the output channel */
    private loggedOversized = new Set<string>();
    private warnedOversized = false;

    constructor(private readonly deps: WorkspaceFileTrackerDeps) {}

    /**
     * Handle a change to a script file.
     */
    handleScriptFileChange(document: TextDocument): void {
        // Queue the script to be parsed (to debounce rapid edits)
        this.pendingScripts.set(document.uri, document);
        clearTimeout(this.scriptTimer);
        this.scriptTimer = setTimeout(
            () => this.indexPendingScripts(),
            scriptReparseDebounceMs,
        );
    }

    /**
     * Index every pending `.js` buffer.
     */
    indexPendingScripts(): void {
        clearTimeout(this.scriptTimer);
        this.scriptTimer = undefined;
        if (this.pendingScripts.size === 0) return;

        const pending = [...this.pendingScripts.values()];
        this.pendingScripts.clear();
        for (const doc of pending) {
            const role = this.scriptRoles?.get(doc.uri);
            if (role !== undefined) {
                this.deps.indexScriptFile(doc, role);
            }
        }
        // Once we've resolved them all, revalidate open Twee docs since the script might have changed vars
        void this.deps.refreshDiagnostics();
    }

    /**
     * Update our cached resolved file sets.
     */
    setFileSets(files: ProjectFiles): void {
        this.tweeFiles = new Set(files.tweeFiles);
        this.scriptRoles = projectFilesToScriptFileRoles(files);
        // If a file comes back, a read from before it left may be out of date
        for (const uri of this.latestScriptReads.keys()) {
            if (!this.scriptRoles.has(uri)) this.latestScriptReads.delete(uri);
        }
    }

    /**
     * Is a file in the resolved file sets, or are those not known yet?
     */
    mayBeInProject(uri: string): boolean {
        return this.tweeFiles === undefined || this.isInProject(uri);
    }

    /**
     * Get the Twee files in the resolved file sets, or none if those aren't known yet.
     */
    getTweeFiles(): string[] {
        return [...(this.tweeFiles ?? [])];
    }

    /**
     * Get a `.js` file's role in the resolved file sets, if it's in them.
     */
    getScriptFileRole(uri: string): ScriptFileRole | undefined {
        return this.scriptRoles?.get(uri);
    }

    /**
     * Handle a finished workspace index that replaced the index's contents and
     * whose file sets are current.
     */
    handleWorkspaceIndexed(): Promise<void> {
        return this.serializeResolve(async () => {
            // A file that was open when the index started, but has closed since
            // and isn't in the project, is still in the index
            for (const uri of this.deps.index.getIndexedUris()) {
                if (!this.deps.isOpen(uri) && !this.isInProject(uri)) {
                    this.pendingCloses.add(uri);
                    this.scheduleFileEventFlush();
                }
            }
            this.clearDiagnosticsUnlessFlushDue();
        });
    }

    /**
     * Handle watched-file change events.
     */
    async handleWatchedFileChanges(
        changes: WatchedFileChange[],
    ): Promise<void> {
        const tweeChanges: WatchedFileChange[] = [];
        const scriptChanges: WatchedFileChange[] = [];
        // Finding the known files is slow enough to do only once per burst of deletions
        let knownFiles: Set<string> | undefined;
        for (const change of changes) {
            if (change.kind === "deleted") {
                knownFiles ??= this.knownTweeAndScriptFiles();
                this.handleDeleted(change.uri, knownFiles);
            } else if (/\.twee-config\.(json|ya?ml)$/.test(change.uri)) {
                this.pendingConfigs.set(change.uri, change.kind);
                this.scheduleFileEventFlush();
            } else if (change.kind === "created") {
                this.pendingCreates.add(change.uri);
                this.scheduleFileEventFlush();
            } else if (change.uri.endsWith(".js")) {
                scriptChanges.push(change);
            } else {
                tweeChanges.push(change);
            }
        }

        if (tweeChanges.length === 0 && scriptChanges.length === 0) return;
        if (!(await this.ensureFileSets())) return;

        // Reindex scripts first since they affect Twine files
        const scripts = await this.withoutSizeChanges(
            scriptChanges.map((c) => c.uri),
        );
        await this.reindexScriptsFromDisk(
            scripts.filter((uri) => !this.deps.isOpen(uri)),
        );
        for (const change of tweeChanges) {
            if (
                this.isTrackedTweeFile(change.uri) &&
                !this.deps.isOpen(change.uri)
            ) {
                this.deps.queue.indexFile(change.uri);
            }
        }
    }

    /**
     * Queue every Twee file to be indexed, open or not.
     *
     * If the file sets haven't been resolved yet, only open documents are queued,
     * as the first workspace index has yet to parse the rest. Open documents
     * that aren't indexed are skipped, since their files were deleted.
     *
     * @returns Whether any files were queued.
     */
    reindexTweeFiles(): boolean {
        const uris = new Set([
            ...(this.tweeFiles ?? []),
            ...this.deps
                .openTweeUris()
                .filter((uri) => this.deps.index.hasDocument(uri)),
        ]);
        for (const uri of uris) this.deps.queue.indexFile(uri);
        return uris.size > 0;
    }

    /**
     * Handle a closed document.
     */
    async handleDocumentClosed(uri: string): Promise<void> {
        if (!(await this.ensureFileSets())) return;
        // Re-read a closed file from disk to get rid of unsaved edits
        if (this.isTrackedTweeFile(uri)) {
            this.deps.queue.indexFile(uri);
            return;
        }
        const scripts = await this.withoutSizeChanges([uri]);
        if (this.isInProject(uri)) {
            await this.reindexScriptsFromDisk(scripts);
        } else {
            // Wait before forgetting it, since VS Code closes and reopens a
            // document to change its language
            this.pendingCloses.add(uri);
            this.scheduleFileEventFlush();
        }
    }

    /**
     * Remove `.js` files that have joined or left the index-able list due to
     * them changing size above or below the threshold.
     *
     * @returns The files that didn't cross the limit.
     */
    private async withoutSizeChanges(uris: string[]): Promise<string[]> {
        const oversizedFlags = await Promise.all(
            uris.map(async (uri) =>
                this.scriptRoles?.has(uri) || this.oversizedScripts.has(uri)
                    ? await this.scriptFileIsOversized(uri)
                    : undefined,
            ),
        );
        return uris.filter((uri, i) => {
            const isOversized = oversizedFlags[i];
            if (
                isOversized === undefined ||
                isOversized === this.oversizedScripts.has(uri)
            ) {
                // It hasn't crossed the size threshold
                return true;
            }
            this.pendingCreates.add(uri);
            this.scheduleFileEventFlush();
            return false;
        });
    }

    /**
     * Get the project's file sets from the client minus too-large
     * script files.
     */
    fetchScannableFileSets(): Promise<ProjectFiles> {
        // This is the public interface so we can make sure previously-running
        // resolves finish before this one.
        return this.serializeResolve(() => this.findScannableProjectFiles());
    }

    private async findScannableProjectFiles(): Promise<ProjectFiles> {
        const deleted: string[] = [];
        this.deletedDuringResolve = deleted;
        try {
            return await this.findExistingScannableFiles(deleted);
        } finally {
            this.deletedDuringResolve = undefined;
        }
    }

    /**
     * Find the project's files (minus too-large script files and deleted files).
     *
     * @param deleted Files and folders deleted so far. May grow while we're searching.
     */
    private async findExistingScannableFiles(
        deleted: readonly string[],
    ): Promise<ProjectFiles> {
        const files = await this.deps.findProjectFiles();
        const scripts = [...files.storyScriptFiles, ...files.includedScripts];
        const oversized = new Set<string>();
        await Promise.all(
            scripts.map(async (uri) => {
                if (await this.scriptFileIsOversized(uri)) oversized.add(uri);
            }),
        );
        this.oversizedScripts = oversized;
        for (const uri of scripts.filter((u) => oversized.has(u))) {
            this.reportOversized(uri);
        }
        // The search may have found files before they were deleted
        const exists = (uri: string) => !deleted.some((d) => isAtOrIn(uri, d));
        const isScannable = (uri: string) => !oversized.has(uri) && exists(uri);
        return {
            tweeFiles: files.tweeFiles.filter(exists),
            storyScriptFiles: files.storyScriptFiles.filter(isScannable),
            includedScripts: files.includedScripts.filter(isScannable),
            failedIncludeEntries: files.failedIncludeEntries,
            missingSourcePaths: files.missingSourcePaths,
        };
    }

    /**
     * Whether a file is over the size limit on disk.
     */
    private async scriptFileIsOversized(uri: string): Promise<boolean> {
        try {
            return (await this.deps.stat(uri)).size > maxScriptFileBytes;
        } catch {
            return false;
        }
    }

    /**
     * Tell the author we skipped a file.
     */
    private reportOversized(uri: string): void {
        if (this.loggedOversized.has(uri)) return;
        this.loggedOversized.add(uri);
        const reason = `it's over ${maxScriptFileMegs} MB. Rename and reference finding won't find story variables (if any) in the file`;
        this.deps.log(`Skipped ${uri}: ${reason}.`);
        if (this.warnedOversized) return;
        this.warnedOversized = true;
        this.deps.showWarning(
            `${uri} wasn't scanned because ${reason}. Add it to "ignores" in tt3.config.json to silence this warning.`,
        );
    }

    /**
     * Get every Twee and `.js` file we know about.
     *
     * The index isn't enough, as it's missing new files until a workspace index finishes.
     */
    private knownTweeAndScriptFiles(): Set<string> {
        return new Set([
            ...this.deps.index.getIndexedUris(),
            ...this.deps.index.getScriptFileUris(),
            ...(this.tweeFiles ?? []),
            ...(this.scriptRoles?.keys() ?? []),
        ]);
    }

    /**
     * Handle a deleted file or folder.
     *
     * @param deletedUri URI of the file or folder.
     * @param knownFiles Known Twee and `.js` files. Deleted ones are removed from it.
     */
    private handleDeleted(deletedUri: string, knownFiles: Set<string>): void {
        this.deletedDuringResolve?.push(deletedUri);
        const configs = [
            ...this.deps.knownMacroConfigs(),
            ...this.pendingConfigs.keys(),
        ];
        for (const uri of configs) {
            if (isAtOrIn(uri, deletedUri)) {
                this.pendingConfigs.set(uri, "deleted");
                this.scheduleFileEventFlush();
            }
        }
        for (const uri of knownFiles) {
            if (isAtOrIn(uri, deletedUri)) {
                knownFiles.delete(uri);
                this.forgetFile(uri, this.pendingForgetWork);
                this.scheduleFileEventFlush();
            }
        }
    }

    /**
     * Forget a Twee or `.js` file that was deleted, or was closed and isn't in
     * the project.
     *
     * @param uri URI of the file.
     * @param pending Follow-up work to add to.
     */
    private forgetFile(uri: string, pending: PendingForgetWork): void {
        const hadStoryData = this.deps.index.getStoryDataUri() === uri;
        if (hadStoryData) pending.storyData = true;
        if (this.scriptRoles?.delete(uri)) pending.scriptFiles = true;
        // Remove it from the index immediately (so it can't be found by
        // e.g. variable location requests) and leave follow-up work for later.
        this.tweeFiles?.delete(uri);
        this.latestScriptReads.delete(uri);
        this.removeFromIndex(uri);
        if (hadStoryData) this.deps.storyDataDeleted();
        pending.any = true;
    }

    private removeFromIndex(uri: string): void {
        this.deps.index.removeDocument(uri);
        this.deps.fileRemoved(uri);
    }

    /**
     * Clear the diagnostics of closed Twee files that have left the project.
     *
     * If a flush is due, leave it to clear them, in case a deleted file is
     * recreated or a closed one reopened before then.
     */
    private clearDiagnosticsUnlessFlushDue(): void {
        if (this.fileEventTimer === undefined) {
            this.deps.clearRemovedTweeDiagnostics();
        }
    }

    /**
     * Re-read resolved `.js` files and re-index them.
     */
    private async reindexScriptsFromDisk(uris: string[]): Promise<void> {
        const resolved = uris.filter((uri) => this.scriptRoles?.has(uri));
        if (await this.reindexScripts(resolved)) {
            // If any were re-indexed, revalidate our open Twee docs
            await this.deps.refreshDiagnostics();
        }
    }

    /**
     * Read and re-index `.js` files.
     *
     * A read is ignored if a newer one of the same file has started, even if
     * that one fails, or if the file has left the project since it began.
     *
     * @returns Whether any file was re-indexed.
     */
    private async reindexScripts(uris: string[]): Promise<boolean> {
        let reindexed = false;
        for (const uri of uris) {
            const read = Symbol();
            this.latestScriptReads.set(uri, read);
            const doc = await this.deps.readDocument(uri);
            if (this.latestScriptReads.get(uri) !== read) continue;
            this.latestScriptReads.delete(uri);
            // Its role may have changed while we waited
            const role = this.scriptRoles?.get(uri);
            if (doc === undefined || role === undefined) continue;
            this.deps.indexScriptFile(doc, role);
            this.deps.queue.scriptFileReread(doc);
            reindexed = true;
        }
        return reindexed;
    }

    /**
     * Sync the index to a changed script file set.
     *
     * @param previous The pre-change script files and roles.
     * @returns Whether the set's membership changed, and whether the index changed.
     */
    private async applyScriptSetChange(
        previous: Map<string, ScriptFileRole>,
    ): Promise<{ membershipChanged: boolean; indexChanged: boolean }> {
        const current = this.scriptRoles ?? new Map<string, ScriptFileRole>();
        const removed = [...previous.keys()].filter((uri) => !current.has(uri));
        const changed = [...current.keys()].filter(
            (uri) => previous.get(uri) !== current.get(uri),
        );
        for (const uri of removed) this.removeFromIndex(uri);
        const reindexed = await this.reindexScripts(changed);
        return {
            membershipChanged:
                removed.length > 0 || changed.some((uri) => !previous.has(uri)),
            indexChanged: removed.length > 0 || reindexed,
        };
    }

    private scheduleFileEventFlush(): void {
        clearTimeout(this.fileEventTimer);
        this.fileEventTimer = setTimeout(
            () => void this.flushFileEvents(),
            fileEventDebounceMs,
        );
    }

    /**
     * Find the T3LT config files among created files and folders.
     */
    private async findCreatedConfigs(created: string[]): Promise<string[]> {
        try {
            const configs = await this.deps.findMacroConfigs();
            return configs.filter((config) =>
                created.some((uri) => isAtOrIn(config, uri)),
            );
        } catch (err) {
            this.deps.logError(`Couldn't find T3LT config files: ${err}`);
            return [];
        }
    }

    /**
     * Update the custom macros for changed T3LT config files.
     *
     * @returns Whether Twee files may need reindexing.
     */
    private async applyConfigChanges(
        configs: Map<string, WatchedFileChange["kind"]>,
    ): Promise<boolean> {
        if (configs.size === 0) return false;
        const uris = [...configs.keys()];
        await this.deps.updateMacroConfigs(
            uris.filter((uri) => configs.get(uri) !== "deleted"),
            uris.filter((uri) => configs.get(uri) === "deleted"),
        );
        // Only SugarCube has custom macros. A running workspace index may have
        // parsed files with the old ones.
        return (
            isSugarCube(this.deps.index.getStoryData()?.storyFormat) ||
            isSugarCube(this.deps.queue.getFormatBeingIndexed())
        );
    }

    /**
     * Act on the config changes, creates, closes and deletes since the last flush.
     */
    private flushFileEvents(): Promise<void> {
        this.fileEventTimer = undefined;
        const configs = this.pendingConfigs;
        this.pendingConfigs = new Map();
        const created = [...this.pendingCreates];
        this.pendingCreates.clear();
        const closed = [...this.pendingCloses];
        this.pendingCloses.clear();
        const forgetWork = this.pendingForgetWork;
        this.pendingForgetWork = noPendingForgetWork();
        if (forgetWork.storyData) {
            // A workspace index re-resolves, re-registers and revalidates
            // everything so we don't care if there's other pending work. It
            // first resolves the file sets and so waits its turn behind the
            // config changes.
            const configsApplied = this.serializeResolve(async () => {
                if (await this.applyConfigChanges(configs)) {
                    this.reindexTweeFiles();
                }
                // Created files may be deleted ones that are back, which we
                // won't know until the workspace index resolves the file sets
                if (created.length === 0) this.clearDiagnosticsUnlessFlushDue();
            });
            // It also drops closed files that aren't in the project, but not if
            // it can't resolve the file sets, so check them again next time
            for (const uri of closed) this.pendingCloses.add(uri);
            this.deps.queue.indexWorkspace();
            return configsApplied;
        }
        return this.serializeResolve(async () => {
            let tweeQueued = false;
            const previous = this.scriptRoles;
            const resolved = created.length > 0 && (await this.fetchFileSets());
            if (created.length > 0) {
                // Any of them could be a folder, even one named like a file
                for (const uri of await this.findCreatedConfigs(created)) {
                    configs.set(uri, "created");
                }
            }
            if (created.length > 0 && !resolved) {
                // We can't tell which files have left, so try again next time
                for (const uri of closed) this.pendingCloses.add(uri);
            } else {
                for (const uri of closed) {
                    if (this.deps.isOpen(uri)) continue; // It was reopened
                    if (this.isTrackedTweeFile(uri)) {
                        // It's joined the project since it closed
                        this.deps.queue.indexFile(uri);
                        tweeQueued = true;
                    } else if (!this.isInProject(uri)) {
                        this.forgetFile(uri, forgetWork);
                    }
                }
                this.clearDiagnosticsUnlessFlushDue();
            }
            let reregister = forgetWork.scriptFiles;
            let revalidate = forgetWork.any;
            // Update the macros before anything's parsed
            const reindexAll = await this.applyConfigChanges(configs);
            if (resolved) {
                if (previous !== undefined) {
                    const change = await this.applyScriptSetChange(previous);
                    reregister ||= change.membershipChanged;
                    revalidate ||= change.indexChanged;
                }
                for (const uri of this.tweeFiles ?? []) {
                    if (created.some((c) => isAtOrIn(uri, c))) {
                        this.deps.queue.indexFile(uri);
                        tweeQueued = true;
                    }
                }
            }
            if (reindexAll && this.reindexTweeFiles()) tweeQueued = true;
            if (reregister) {
                this.deps.scriptFilesChanged([
                    ...(this.scriptRoles?.keys() ?? []),
                ]);
            }
            // The queue revalidates after indexing so revalidating now would
            // briefly show diagnostics from a half-applied rename
            if (forgetWork.storyData) {
                // A closed file held StoryData
                this.deps.queue.indexWorkspace();
            } else if (revalidate && !tweeQueued) {
                await this.deps.refreshDiagnostics();
            }
        });
    }

    /**
     * Is a file one of the Twee files we're tracking internally?
     */
    private isTrackedTweeFile(uri: string): boolean {
        return this.tweeFiles?.has(uri) ?? false;
    }

    /**
     * Is a file in the resolved file sets?
     */
    private isInProject(uri: string): boolean {
        return this.isTrackedTweeFile(uri) || !!this.scriptRoles?.has(uri);
    }

    /**
     * Make sure the file sets are known, resolving them if we haven't yet
     * (as when events arrive before the first workspace index).
     */
    private async ensureFileSets(): Promise<boolean> {
        return this.tweeFiles !== undefined || (await this.resolveFileSets());
    }

    /**
     * Ask the client for the file sets once any running resolves are done.
     */
    private resolveFileSets(): Promise<boolean> {
        return this.serializeResolve(() => this.fetchFileSets());
    }

    /**
     * Run a file resolution serially so a slow one can't overwrite a newer but faster one.
     */
    private serializeResolve<T>(task: () => Promise<T>): Promise<T> {
        const result = this.resolveChain.then(task);
        this.resolveChain = result.catch(() => undefined);
        return result;
    }

    /**
     * Ask the client for the file sets after a file event.
     *
     * If that works but the latest workspace index failed, request another, as
     * the event's own files may not be the only ones that need indexing.
     *
     * @returns True if the request worked, false otherwise.
     */
    private async fetchFileSets(): Promise<boolean> {
        try {
            this.setFileSets(await this.findScannableProjectFiles());
            this.deps.queue.retryFailedWorkspaceIndex();
            return true;
        } catch (err) {
            // A re-index would cause the same failing request, so skip it
            this.deps.logError(`Couldn't resolve the file sets: ${err}`);
            return false;
        }
    }
}
