import "mocha";
import { expect } from "chai";
import * as sinon from "sinon";
import { Diagnostic, WorkspaceEdit } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { DiagnosticCodes, ProjectFiles, StoryFormat } from "@tt3/shared";
import { createDocumentReader } from "../document-reader";
import { rethrowException } from "../exceptions";
import { generateHover } from "../hover";
import { updateProjectIndex, updateScriptFileIndex } from "../indexer";
import { IndexingQueue } from "../indexing-queue";
import { MacroConfigLoader } from "../macro-config-loader";
import { ParseLevel } from "../parser-types";
import { OChapbookSymbolKind } from "../passage-text-parsers/chapbook/types";
import { getSugarCubeMacroInfo } from "../passage-text-parsers/sugarcube";
import { removeCustomMacroDocument } from "../passage-text-parsers/sugarcube/macros";
import { OSugarCubeSymbolKind } from "../passage-text-parsers/sugarcube/types";
import { Index } from "../project-index";
import { ProjectRechecker, recheckDelayMs } from "../project-rechecker";
import { generateRenames } from "../renames";
import {
    StoryFormatAnnouncer,
    storyFormatEditDebounceMs,
} from "../story-format-announcer";
import { TweeDiagnosticsPublisher } from "../twee-diagnostics-publisher";
import {
    generateDiagnostics,
    generateScriptFileDiagnostics,
} from "../validator";

import * as uut from "../workspace-file-tracker";

const storyUri = "file:///story.tw";
const otherUri = "file:///other.tw";

let fakeClock: sinon.SinonFakeTimers;

function twee(uri: string, text: string) {
    return TextDocument.create(uri, "twee3", 1, text);
}

function build(
    overrides: Partial<uut.WorkspaceFileTrackerDeps> = {},
    setsKnown = true,
) {
    const calls: string[] = [];
    const queued: string[] = [];
    const index = new Index();
    const deps: uut.WorkspaceFileTrackerDeps = {
        index,
        queue: {
            indexFile: (uri) => void queued.push(uri),
            indexWorkspace: () => void calls.push("indexWorkspace"),
            retryFailedWorkspaceIndex: () => {},
            getFormatBeingIndexed: () => undefined,
            scriptFileReread: () => {},
        },
        findProjectFiles: async () => ({
            tweeFiles: [storyUri, otherUri, "file:///new.tw"],
            storyScriptFiles: [],
            includedScripts: [],
            failedIncludeEntries: [],
            missingSourcePaths: [],
        }),
        isOpen: () => false,
        openTweeUris: () => [],
        updateMacroConfigs: async (changed, deleted) =>
            void calls.push(`macros:${changed}:${deleted}`),
        knownMacroConfigs: () => [],
        findMacroConfigs: async () => [],
        storyDataDeleted: () => {},
        logError: (message) => void calls.push(`error:${message}`),
        indexScriptFile: (doc) => void calls.push(`script:${doc.uri}`),
        readDocument: async (uri) => twee(uri, ""),
        scriptFilesChanged: (uris) => void calls.push(`files:${uris}`),
        fileRemoved: () => {},
        clearRemovedTweeDiagnostics: () => {},
        refreshDiagnostics: async () => void calls.push("revalidate"),
        stat: async () => ({ size: 0 }),
        log: () => {},
        showWarning: () => {},
        ...overrides,
    };
    const tracker = new uut.WorkspaceFileTracker(deps);
    if (setsKnown) {
        tracker.setFileSets({
            tweeFiles: [storyUri, otherUri],
            storyScriptFiles: [],
            includedScripts: [],
            failedIncludeEntries: [],
            missingSourcePaths: [],
        });
    }
    return { tracker, calls, queued, index };
}

/**
 * A tracker wired to a real indexing queue, format announcer and index over a fake disk so's
 * tests can assert what ends up in the index and in diagnostics.
 */
function harness(
    disk: Record<string, string>,
    {
        open = {},
        findProjectFiles,
    }: {
        open?: Record<string, string>;
        findProjectFiles?: () => Promise<ProjectFiles>;
    } = {},
) {
    const files = new Map(Object.entries(disk));
    const scripts = { story: [] as string[], included: [] as string[] };
    const registrations: string[][] = [];
    const openDocs = new Map(
        Object.entries(open).map(([uri, text]) => [uri, twee(uri, text)]),
    );
    const index = new Index();
    /** The diagnostics last sent for each file. */
    const diagnostics = new Map<string, Diagnostic[]>();
    /** How many diagnostics each message to the client had, keyed by file. */
    const sent: [string, number][] = [];
    const counts = {
        resolves: 0,
        configSearches: 0,
        workspaceIndexes: 0,
        revalidations: 0,
    };
    const missingPassageHistory: number[] = [];
    const errors: string[] = [];
    /** Names in each macro list sent to the client. */
    const macroLists: string[][] = [];
    /** Files parsed in full, in order. */
    const parsed: string[] = [];
    /** Lets a test act partway through indexing. */
    const hooks = {
        afterParse: (_uri: string) => {},
        /** Called while a file is being read from disk, after its text is taken. */
        duringRead: async (_uri: string) => {},
        /** Called once, after a workspace index indexes a `.js` file. */
        afterScriptIndexed: undefined as (() => unknown) | undefined,
    };
    /** On-disk sizes that override the length of a file's text. */
    const sizes = new Map<string, number>();
    const logs: string[] = [];
    const warnings: string[] = [];
    /** Story formats sent to the client. */
    const announced: StoryFormat[] = [];
    const exists = (uris: string[]) => uris.filter((u) => files.has(u));
    const resolve =
        findProjectFiles ??
        (async () => ({
            tweeFiles: [...files.keys()].filter((uri) => uri.endsWith(".tw")),
            storyScriptFiles: exists(scripts.story),
            includedScripts: exists(scripts.included),
            failedIncludeEntries: [],
            missingSourcePaths: [],
        }));
    const countedResolve = () => {
        counts.resolves++;
        return resolve();
    };
    const publisher = new TweeDiagnosticsPublisher({
        index,
        getOpenDocument: (uri) => openDocs.get(uri),
        mayBeInProject: (uri) => tracker.mayBeInProject(uri),
        isHeld: () => false,
        sendDiagnostics: (uri, found) => {
            diagnostics.set(uri, found);
            sent.push([uri, found.length]);
        },
        fileValidated: (uri, changed) => rechecker.fileValidated(uri, changed),
        reportException: rethrowException,
    });
    const validate = (doc: TextDocument) => publisher.validate(doc);
    const refreshDiagnostics = async () => {
        for (const doc of openDocs.values()) await validate(doc);
        counts.revalidations++;
        missingPassageHistory.push(
            [...openDocs.keys()].reduce(
                (n, uri) => n + missingPassages(uri),
                0,
            ),
        );
    };
    const noop = () => {};
    const readDocument = createDocumentReader({
        getOpenDocument: (uri) => openDocs.get(uri),
        fetchFile: async (uri) => {
            // Get the text first, so that it's out of date if the hook changes it
            const text = files.get(uri);
            await hooks.duringRead(uri);
            return text === undefined ? undefined : twee(uri, text);
        },
    });
    const findMacroConfigs = async () => {
        counts.configSearches++;
        return [...files.keys()].filter((uri) => uri.includes(".twee-config."));
    };
    const configLoader = new MacroConfigLoader({
        findMacroConfigs,
        readFile: async (uri) => {
            const text = files.get(uri);
            return text === undefined ? undefined : twee(uri, text);
        },
        sendDiagnostics: (uri, sent) => void diagnostics.set(uri, sent),
        macrosChanged: () =>
            void macroLists.push(getSugarCubeMacroInfo().map((m) => m.name)),
        logError: (message) => void errors.push(message),
    });
    let tracker: uut.WorkspaceFileTracker;
    const announcer = new StoryFormatAnnouncer({
        getStoryFormat: () => index.getStoryData()?.storyFormat,
        getStoryDataUri: () => index.getStoryData() && index.getStoryDataUri(),
        announce: (format) => {
            announced.push(format);
            if (format.format === "SugarCube") queue.indexSugarCubeMacros();
        },
        reindexWorkspace: () => queue.indexWorkspace(),
    });
    const parseDocument = (doc: TextDocument) => {
        const previous = index.getStoryData()?.storyFormat;
        updateProjectIndex(doc, ParseLevel.Full, index);
        rechecker.fileIndexed(doc.uri);
        announcer.documentParsed(doc.uri, previous);
    };
    const queue: IndexingQueue = new IndexingQueue({
        index,
        getOpenDocument: (uri) => openDocs.get(uri),
        getAllOpenDocuments: () => [...openDocs.values()],
        mayBeInProject: (uri) => tracker.mayBeInProject(uri),
        getScriptFileRole: (uri) => tracker.getScriptFileRole(uri),
        readDocument,
        findProjectFiles: () => tracker.fetchScannableFileSets(),
        indexStoryData: (doc, target) =>
            updateProjectIndex(doc, ParseLevel.StoryData, target),
        indexTweeFile: (doc, target) => {
            parsed.push(doc.uri);
            updateProjectIndex(doc, ParseLevel.Full, target);
            hooks.afterParse(doc.uri);
        },
        indexScriptFile: (doc, role, target) => {
            updateScriptFileIndex(doc, role, ParseLevel.Full, target);
            const { afterScriptIndexed } = hooks;
            hooks.afterScriptIndexed = undefined;
            afterScriptIndexed?.();
        },
        parseDocument: async (doc) => {
            parsed.push(doc.uri);
            parseDocument(doc);
            hooks.afterParse(doc.uri);
        },
        validateDocument: validate,
        sendDecorationRanges: noop,
        indexReplaced: (_title, parsedWith) => {
            rechecker.indexReplaced();
            announcer.indexReplaced(parsedWith);
        },
        onStoryFormatMissing: () => announcer.formatMissingFromIndex(),
        reindexTweeFiles: () => tracker.reindexTweeFiles(),
        loadAllMacroConfigs: () => configLoader.loadAll(),
        fileSetsResolved: (sets) => tracker.setFileSets(sets),
        refreshDiagnostics,
        indexingStarted: () => void counts.workspaceIndexes++,
        indexingComplete: (current, replaced, validated) => {
            rechecker.workspaceIndexFinished(validated);
            if (current && replaced) void tracker.handleWorkspaceIndexed();
        },
        authorReindexFailed: noop,
        warnOfMissingPaths: noop,
        log: noop,
        logError: noop,
    });
    tracker = new uut.WorkspaceFileTracker({
        index,
        queue,
        findProjectFiles: countedResolve,
        isOpen: (uri) => openDocs.has(uri),
        openTweeUris: () =>
            [...openDocs.keys()].filter((uri) => !index.isScriptFile(uri)),
        updateMacroConfigs: (changed, deleted) =>
            configLoader.update(changed, deleted),
        knownMacroConfigs: () => configLoader.getKnownUris(),
        findMacroConfigs,
        storyDataDeleted: () => announcer.formatMayHaveChanged(),
        logError: (message) => void errors.push(message),
        indexScriptFile: (doc, role) => {
            updateScriptFileIndex(doc, role, ParseLevel.Full, index);
            rechecker.fileIndexed(doc.uri);
        },
        readDocument,
        scriptFilesChanged: (uris) => void registrations.push(uris),
        fileRemoved: (uri) => rechecker.fileRemoved(uri),
        clearRemovedTweeDiagnostics: () =>
            publisher.clearRemovedTweeDiagnostics(),
        refreshDiagnostics,
        stat: async (uri) => ({
            size: sizes.get(uri) ?? files.get(uri)?.length ?? 0,
        }),
        log: (message) => void logs.push(message),
        showWarning: (message) => void warnings.push(message),
    });
    const rechecker = new ProjectRechecker({
        index,
        isWorkspaceIndexPending: () => queue.isWorkspaceIndexPending(),
        isHeld: () => false,
        getOpenDocument: (uri) => openDocs.get(uri),
        getOpenTweeDocuments: () =>
            [...openDocs.values()].filter((d) => !index.isScriptFile(d.uri)),
        getTweeFiles: () => tracker.getTweeFiles(),
        readDocument,
        validateDocument: validate,
        startTimer: (callback, ms) => {
            const timer = setTimeout(callback, ms);
            return () => clearTimeout(timer);
        },
        letOthersRun: async () => {},
    });
    /** Run the queue until it has nothing left to do. */
    const drain = async () => {
        for (let i = 0; i < 5; i++) {
            fakeClock.setSystemTime(Date.now() + 1000);
            await queue.run();
        }
    };
    /** Index the workspace as the server does on startup, then reset the counts. */
    const start = async () => {
        queue.indexWorkspace();
        await drain();
        await refreshDiagnostics();
        counts.resolves = 0;
        counts.configSearches = 0;
        counts.workspaceIndexes = 0;
        counts.revalidations = 0;
        missingPassageHistory.length = 0;
        macroLists.length = 0;
        parsed.length = 0;
        announced.length = 0;
        sent.length = 0;
    };
    /** Edit an open document as the server does. */
    const edit = (uri: string, text: string) => {
        const doc = twee(uri, text);
        openDocs.set(uri, doc);
        if (index.isScriptFile(uri)) tracker.handleScriptFileChange(doc);
        else parseDocument(doc);
    };
    /** Open a document as the server does. */
    const openDoc = async (uri: string, text: string) => {
        edit(uri, text);
        await validate(openDocs.get(uri)!);
    };
    /** Close a document as the server does. */
    const closeDoc = (uri: string) => {
        openDocs.delete(uri);
        return tracker.handleDocumentClosed(uri);
    };
    /** Wait out the file event debounce and the queue. */
    const settle = async () => {
        await fakeClock.tickAsync(uut.fileEventDebounceMs);
        await drain();
    };
    /** Send watched-file events, then wait out the debounce and the queue. */
    const change = async (...changes: uut.WatchedFileChange[]) => {
        await tracker.handleWatchedFileChanges(changes);
        await settle();
    };
    const messages = (uri: string) =>
        (diagnostics.get(uri) ?? []).map((d) => d.message);
    const neverSet = (uri: string) =>
        (diagnostics.get(uri) ?? []).filter(
            (d) => d.code === DiagnosticCodes.VariableNeverSet,
        ).length;
    const missingPassages = (uri: string) =>
        (diagnostics.get(uri) ?? []).filter(
            (d) => d.code === DiagnosticCodes.MissingPassage,
        ).length;
    return {
        tracker,
        queue,
        index,
        files,
        change,
        settle,
        edit,
        openDoc,
        closeDoc,
        validate,
        sent,
        announced,
        messages,
        macroLists,
        parsed,
        hooks,
        openDocs,
        counts,
        errors,
        drain,
        start,
        missingPassages,
        missingPassageHistory,
        neverSet,
        refreshDiagnostics,
        scripts,
        registrations,
        sizes,
        logs,
        warnings,
    };
}

type Harness = ReturnType<typeof harness>;

/** Do something once, while a file is being read from disk. */
function onRead(h: Harness, uri: string, action: () => unknown) {
    h.hooks.duringRead = async (read) => {
        if (read !== uri) return;
        h.hooks.duringRead = async () => {};
        await action();
    };
}

/**
 * A search for the project's files that a test can make slow or fail.
 *
 * @param getUris Gets every file on disk.
 */
function fakeSearch(getUris: () => Iterable<string>, scripts: string[] = []) {
    /** Files the project's configuration excludes. */
    const ignored = new Set<string>();
    const search = {
        fails: false,
        /** Lets one search work even if they're failing. */
        worksOnce: false,
        gate: undefined as Promise<void> | undefined,
    };
    const findProjectFiles = async (): Promise<ProjectFiles> => {
        await search.gate;
        const works = search.worksOnce || !search.fails;
        search.worksOnce = false;
        if (!works) throw new Error("boom");
        return {
            tweeFiles: [...getUris()].filter(
                (uri) => uri.endsWith(".tw") && !ignored.has(uri),
            ),
            storyScriptFiles: scripts,
            includedScripts: [],
            failedIncludeEntries: [],
            missingSourcePaths: [],
        };
    };
    return { ignored, search, findProjectFiles };
}

const storyText =
    ':: StoryData\n{"ifid": "x", "format": "SugarCube", "format-version": "2.36.1"}\n\n:: Start\n[[Next]]\n';
const nextText = ":: Next\nHello\n";
const goldStoryText =
    ':: StoryData\n{"ifid": "x", "format": "SugarCube", "format-version": "2.36.1"}\n\n:: Start\n<<print $gold>>\n';
const scriptUri = "file:///s.js";
const otherScriptUri = "file:///t.js";
const setsGold = "State.variables.gold = 1;\n";
const setsSilver = "State.variables.silver = 1;\n";

/** Get the story variables that a file sets. */
function variablesSet(h: Harness, uri: string) {
    return h.index
        .getReferences(uri, OSugarCubeSymbolKind.VariableSet)
        ?.map((r) => r.contents);
}

describe("Workspace File Tracker", () => {
    beforeEach(() => {
        fakeClock = sinon.useFakeTimers();
    });

    afterEach(() => {
        fakeClock.restore();
    });

    describe("Rechecking Closed Files", () => {
        const recheck = () => fakeClock.tickAsync(recheckDelayMs);

        it("should update a closed file when a Twee file is deleted and recreated", async () => {
            const h = harness({ [storyUri]: storyText, [otherUri]: nextText });
            await h.start();

            h.files.delete(otherUri);
            await h.change({ uri: otherUri, kind: "deleted" });
            await recheck();
            const deleted = h.missingPassages(storyUri);
            h.files.set(otherUri, nextText);
            await h.change({ uri: otherUri, kind: "created" });
            await recheck();
            const recreated = h.missingPassages(storyUri);

            expect(deleted).to.eql(1);
            expect(recreated).to.eql(0);
        });

        it("should update a closed file when a Twee file is closed with unsaved edits", async () => {
            const h = harness({ [storyUri]: storyText, [otherUri]: nextText });
            await h.start();

            await h.openDoc(otherUri, ":: Unsaved\n");
            await recheck();
            const unsaved = h.missingPassages(storyUri);
            await h.closeDoc(otherUri);
            await h.settle();
            await recheck();
            const closed = h.missingPassages(storyUri);

            expect(unsaved).to.eql(1);
            expect(closed).to.eql(0);
        });

        for (const [how, act] of [
            [
                "is deleted",
                async (h: Harness) => {
                    h.files.delete(scriptUri);
                    await h.change({ uri: scriptUri, kind: "deleted" });
                },
            ],
            [
                "leaves the project",
                async (h: Harness) => {
                    h.scripts.story.length = 0;
                    h.files.set("file:///new.tw", ":: New\n");
                    await h.change({ uri: "file:///new.tw", kind: "created" });
                },
            ],
            [
                "stops setting it",
                async (h: Harness) => {
                    h.files.set(scriptUri, "// Nothing here\n");
                    await h.change({ uri: scriptUri, kind: "changed" });
                },
            ],
        ] as const) {
            it(`should update a closed file when the .js file that sets its variable ${how}`, async () => {
                const h = harness({
                    [storyUri]: goldStoryText,
                    [scriptUri]: setsGold,
                });
                h.scripts.story.push(scriptUri);
                await h.start();
                const before = h.neverSet(storyUri);

                await act(h);
                await recheck();
                const after = h.neverSet(storyUri);

                expect(before).to.eql(0);
                expect(after).to.eql(1);
            });
        }

        it("should leave the project to a workspace index that's due", async () => {
            const h = harness({ [storyUri]: storyText, [otherUri]: nextText });
            await h.start();
            const read: string[] = [];

            h.files.set(otherUri, ":: Elsewhere\n");
            await h.change({ uri: otherUri, kind: "changed" });
            h.queue.indexWorkspace();
            h.hooks.duringRead = async (uri) => void read.push(uri);
            await recheck();
            const whileDue = [...read];
            await h.drain();
            read.length = 0;
            await recheck();

            expect(whileDue).to.be.empty;
            expect(read).to.be.empty;
            expect(h.missingPassages(storyUri)).to.eql(1);
        });
    });

    describe("Twee Files on Disk", () => {
        it("should re-index a closed Twee file changed on disk and update diagnostics", async () => {
            const h = harness(
                { [storyUri]: storyText, [otherUri]: nextText },
                { open: { [storyUri]: storyText } },
            );
            await h.start();
            expect(h.missingPassages(storyUri)).to.eql(0);

            h.files.set(otherUri, ":: Elsewhere\n");
            await h.tracker.handleWatchedFileChanges([
                { uri: otherUri, kind: "changed" },
            ]);
            await h.drain();

            expect(h.index.getPassageNames()).to.include("Elsewhere");
            expect(h.index.getPassageNames()).not.to.include("Next");
            expect(h.missingPassages(storyUri)).to.eql(1);
        });

        it("should keep the synced buffer when an open Twee file changes on disk", async () => {
            const h = harness(
                { [storyUri]: storyText, [otherUri]: nextText },
                { open: { [otherUri]: nextText } },
            );
            await h.start();

            h.files.set(otherUri, ":: Elsewhere\n");
            await h.tracker.handleWatchedFileChanges([
                { uri: otherUri, kind: "changed" },
            ]);
            await h.drain();

            expect(h.index.getPassageNames()).to.include("Next");
            expect(h.index.getPassageNames()).not.to.include("Elsewhere");
        });

        it("should ignore changes to files outside the resolved sets", async () => {
            const h = harness({ [storyUri]: storyText });
            await h.start();

            await h.tracker.handleWatchedFileChanges([
                { uri: "file:///stray.txt", kind: "changed" },
                { uri: "file:///atwork.js", kind: "deleted" },
            ]);
            await h.drain();

            expect(h.index.getIndexedUris()).to.eql([storyUri]);
        });

        it("should restore the on-disk contents when an edited buffer closes unsaved", async () => {
            const h = harness(
                { [storyUri]: storyText, [otherUri]: nextText },
                { open: { [otherUri]: ":: Unsaved\n" } },
            );
            await h.start();
            expect(h.index.getPassageNames()).to.include("Unsaved");

            h.openDocs.delete(otherUri);
            await h.tracker.handleDocumentClosed(otherUri);
            await h.drain();

            expect(h.index.getPassageNames()).to.include("Next");
            expect(h.index.getPassageNames()).not.to.include("Unsaved");
        });

        it("should remove a deleted Twee file and revalidate open documents", async () => {
            const h = harness(
                { [storyUri]: storyText, [otherUri]: nextText },
                { open: { [storyUri]: storyText } },
            );
            await h.start();

            h.files.delete(otherUri);
            await h.tracker.handleWatchedFileChanges([
                { uri: otherUri, kind: "deleted" },
            ]);
            expect(h.index.getIndexedUris()).to.eql([storyUri]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            await h.drain();

            expect(h.missingPassages(storyUri)).to.eql(1);
            expect(h.counts.workspaceIndexes).to.eql(0);
        });

        it("should reindex the workspace once and clear the format when the StoryData file is deleted", async () => {
            const h = harness({ [storyUri]: storyText, [otherUri]: nextText });
            await h.start();
            expect(h.index.getStoryData()).not.to.be.undefined;

            h.files.delete(storyUri);
            await h.tracker.handleWatchedFileChanges([
                { uri: storyUri, kind: "deleted" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            await h.drain();

            expect(h.counts.workspaceIndexes).to.eql(1);
            expect(h.index.getStoryData()).to.be.undefined;
        });

        it("should rediscover StoryData when its file is renamed", async () => {
            const movedUri = "file:///moved.tw";
            const h = harness({ [storyUri]: storyText, [otherUri]: nextText });
            await h.start();

            h.files.delete(storyUri);
            h.files.set(movedUri, storyText);
            await h.tracker.handleWatchedFileChanges([
                { uri: storyUri, kind: "deleted" },
                { uri: movedUri, kind: "created" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            await h.drain();

            expect(h.counts.workspaceIndexes).to.eql(1);
            expect(h.counts.resolves).to.eql(1);
            expect(h.index.getStoryDataUri()).to.eql(movedUri);
            expect(h.index.getIndexedUris()).not.to.include(storyUri);
        });

        it("should treat a rename as a delete plus a create", async () => {
            const renamedUri = "file:///renamed.tw";
            const h = harness(
                { [storyUri]: storyText, [otherUri]: nextText },
                { open: { [storyUri]: storyText } },
            );
            await h.start();

            h.files.delete(otherUri);
            h.files.set(renamedUri, nextText);
            await h.tracker.handleWatchedFileChanges([
                { uri: otherUri, kind: "deleted" },
                { uri: renamedUri, kind: "created" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            await h.drain();

            expect(h.index.getIndexedUris()).to.have.members([
                storyUri,
                renamedUri,
            ]);
            expect(h.missingPassages(storyUri)).to.eql(0);
        });

        it("should not show missing-passage diagnostics partway through a rename", async () => {
            const renamedUri = "file:///renamed.tw";
            const h = harness(
                { [storyUri]: storyText, [otherUri]: nextText },
                { open: { [storyUri]: storyText } },
            );
            await h.start();

            h.files.delete(otherUri);
            h.files.set(renamedUri, nextText);
            await h.tracker.handleWatchedFileChanges([
                { uri: otherUri, kind: "deleted" },
                { uri: renamedUri, kind: "created" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            await h.drain();

            expect(h.missingPassageHistory).to.not.be.empty;
            expect(h.missingPassageHistory).to.not.include(1);
        });

        it("should revalidate once for a burst of Twee deletes", async () => {
            const thirdUri = "file:///third.tw";
            const h = harness(
                {
                    [storyUri]: storyText,
                    [otherUri]: nextText,
                    [thirdUri]: ":: Third\n",
                },
                { open: { [storyUri]: storyText } },
            );
            await h.start();

            h.files.delete(otherUri);
            h.files.delete(thirdUri);
            await h.tracker.handleWatchedFileChanges([
                { uri: otherUri, kind: "deleted" },
            ]);
            await h.tracker.handleWatchedFileChanges([
                { uri: thirdUri, kind: "deleted" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            await h.drain();

            expect(h.index.getIndexedUris()).to.eql([storyUri]);
            expect(h.counts.revalidations).to.eql(1);
            expect(h.counts.resolves).to.eql(0);
        });

        it("should combine a burst of creates into one re-resolve after the debounce", async () => {
            const h = harness({ [storyUri]: storyText });
            await h.start();

            for (const name of ["a", "b", "c"]) {
                const uri = `file:///${name}.tw`;
                h.files.set(uri, `:: ${name}\n`);
                await h.tracker.handleWatchedFileChanges([
                    { uri, kind: "created" },
                ]);
                await fakeClock.tickAsync(uut.fileEventDebounceMs - 1);
            }
            expect(h.counts.resolves).to.eql(0);
            await fakeClock.tickAsync(1);
            await h.drain();

            expect(h.counts.resolves).to.eql(1);
            expect(h.index.getPassageNames()).to.include.members([
                "a",
                "b",
                "c",
            ]);
        });

        it("should not index created files outside the resolved sets", async () => {
            const h = harness({ [storyUri]: storyText });
            await h.start();

            h.files.set("file:///stray.txt", ":: Stray\n");
            await h.tracker.handleWatchedFileChanges([
                { uri: "file:///stray.txt", kind: "created" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            await h.drain();

            expect(h.index.getIndexedUris()).to.eql([storyUri]);
        });

        it("should apply re-resolves in order so a slow one can't overwrite a newer one", async () => {
            let gate: Promise<void> | undefined;
            let files: Map<string, string> = new Map();
            const h = harness(
                { [storyUri]: storyText },
                {
                    findProjectFiles: async () => {
                        const tweeFiles = [...files.keys()];
                        await gate;
                        return {
                            tweeFiles,
                            storyScriptFiles: [],
                            includedScripts: [],
                            failedIncludeEntries: [],
                            missingSourcePaths: [],
                        };
                    },
                },
            );
            files = h.files;
            await h.start();
            let release: () => void = () => {};
            gate = new Promise((resolve) => (release = resolve));

            h.files.set("file:///a.tw", ":: A\n");
            await h.tracker.handleWatchedFileChanges([
                { uri: "file:///a.tw", kind: "created" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            gate = undefined;
            h.files.set("file:///b.tw", ":: B\n");
            await h.tracker.handleWatchedFileChanges([
                { uri: "file:///b.tw", kind: "created" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            release();
            await fakeClock.tickAsync(0);
            await h.drain();
            h.files.set("file:///b.tw", ":: B2\n");
            await h.tracker.handleWatchedFileChanges([
                { uri: "file:///b.tw", kind: "changed" },
            ]);
            await h.drain();

            expect(h.index.getPassageNames()).to.include.members(["A", "B2"]);
        });

        it("should resolve the file sets for events arriving before the first index", async () => {
            const h = harness({ [storyUri]: storyText, [otherUri]: nextText });

            await h.tracker.handleWatchedFileChanges([
                { uri: otherUri, kind: "changed" },
            ]);
            await h.drain();

            expect(h.counts.resolves).to.eql(1);
            expect(h.index.getPassageNames()).to.include("Next");
        });

        it("should log and drop the event if resolving the file sets fails", async () => {
            const h = harness(
                { [storyUri]: storyText },
                {
                    findProjectFiles: async () => {
                        throw new Error("boom");
                    },
                },
            );

            await h.tracker.handleWatchedFileChanges([
                { uri: storyUri, kind: "changed" },
            ]);
            await h.drain();

            expect(h.errors).to.have.length(1);
            expect(h.counts.workspaceIndexes).to.eql(0);
            expect(h.index.getIndexedUris()).to.eql([]);
        });
    });

    describe("T3LT Config Files", () => {
        const configUri = "file:///a.twee-config.json";
        const otherConfigUri = "file:///b.twee-config.json";
        const config = (macros: object, enums: object = {}) =>
            JSON.stringify({ "sugarcube-2": { macros, enums } });
        const takes = (parameter: string) =>
            config({ m: { parameters: [parameter] } });
        const story = (body: string, format = "SugarCube") =>
            `:: StoryData\n{"ifid": "9F187C0A-AE64-465A-8B13-B30BCE7FE8D3", "format": "${format}", "format-version": "2.36.1"}\n\n:: Start\n${body}\n`;
        const notANumber = "Argument is not a number";
        const useM = ':: Other\n<<m "a">>\n';

        /** One open and one closed file that both use `<<m "a">>`. */
        const startWith = async (
            configs: Record<string, string>,
            other = useM,
        ) => {
            const text = story('<<m "a">>');
            const h = harness(
                { [storyUri]: text, [otherUri]: other, ...configs },
                { open: { [storyUri]: text } },
            );
            await h.start();
            return h;
        };

        // Custom macros are global
        afterEach(() => {
            removeCustomMacroDocument(configUri);
            removeCustomMacroDocument(otherConfigUri);
        });

        it("should finish updating the macros before reindexing every Twee file", async () => {
            const { tracker, calls, queued, index } = build({
                openTweeUris: () => [storyUri, "file:///open.txt"],
                knownMacroConfigs: () => [configUri, otherConfigUri],
                updateMacroConfigs: async (changed, deleted) => {
                    await Promise.resolve();
                    calls.push(
                        `macros:${changed}:${deleted}, ${queued.length} queued`,
                    );
                },
            });
            updateProjectIndex(
                twee("file:///open.txt", ":: Open\n"),
                ParseLevel.Full,
                index,
            );
            index.setStoryData(
                {
                    ifid: "x",
                    storyFormat: {
                        format: "SugarCube",
                        formatVersion: "2.36.1",
                    },
                },
                storyUri,
            );

            await tracker.handleWatchedFileChanges([
                { uri: configUri, kind: "changed" },
                { uri: otherConfigUri, kind: "deleted" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(calls).to.eql([
                `macros:${configUri}:${otherConfigUri}, 0 queued`,
            ]);
            expect(queued).to.eql([storyUri, otherUri, "file:///open.txt"]);
        });

        it("should update argument diagnostics in open and closed files when a config changes", async () => {
            const h = await startWith({ [configUri]: takes("text") });
            expect(h.messages(storyUri)).to.eql([]);
            expect(h.messages(otherUri)).to.eql([]);

            h.files.set(configUri, takes("number"));
            await h.change({ uri: configUri, kind: "changed" });

            expect(h.messages(storyUri).join()).to.include(notANumber);
            expect(h.messages(otherUri).join()).to.include(notANumber);
        });

        it("should use a renamed macro's config after the config is saved", async () => {
            const widget =
                ':: W [widget]\n<<widget "m">><</widget>>\n<<m "a">>\n';
            const h = await startWith(
                {
                    [configUri]: config({
                        m: { description: "M docs", parameters: ["number"] },
                    }),
                },
                widget,
            );
            const tw = twee(otherUri, widget);

            const edit = generateRenames(
                otherUri,
                tw.positionAt(widget.indexOf('m "a"')),
                "n",
                h.index,
                undefined,
                undefined,
                [
                    {
                        uri: configUri,
                        text: h.files.get(configUri),
                        version: null,
                    },
                ],
            ) as WorkspaceEdit;
            for (const [uri, edits] of Object.entries(edit.changes!)) {
                const text = h.files.get(uri)!;
                h.files.set(
                    uri,
                    TextDocument.applyEdits(twee(uri, text), edits),
                );
            }
            h.openDocs.clear();
            await h.change(
                { uri: configUri, kind: "changed" },
                { uri: storyUri, kind: "changed" },
                { uri: otherUri, kind: "changed" },
            );

            const renamed = twee(otherUri, h.files.get(otherUri)!);
            const diagnostics = await generateDiagnostics(renamed, h.index);
            expect(diagnostics.map((d) => d.message).join()).to.include(
                notANumber,
            );
            const hover = await generateHover(
                renamed,
                renamed.positionAt(renamed.getText().indexOf('n "a"')),
                h.index,
            );
            expect(JSON.stringify(hover)).to.include("M docs");
        });

        it("should update container and <<endname>> handling when a config changes", async () => {
            const h = await startWith(
                { [configUri]: config({ m: {} }) },
                ":: Other\n<<m>>x<<endm>>\n",
            );
            const unknown = "Unrecognized macro";
            expect(h.messages(otherUri)).to.include(unknown);

            h.files.set(configUri, config({ m: { container: true } }));
            await h.change({ uri: configUri, kind: "changed" });

            expect(h.messages(otherUri)).to.eql([
                "<<endm>> is deprecated; use <</m>> instead",
            ]);
            expect(h.messages(storyUri)).to.have.length(1); // Now it's unclosed
        });

        it("should reparse and send the macro list when a config is created or deleted", async () => {
            const h = await startWith({});
            const unknown = h.messages(otherUri);
            expect(unknown).to.eql(["Unrecognized macro"]);

            h.files.set(configUri, takes("text"));
            await h.change({ uri: configUri, kind: "created" });
            expect(h.messages(storyUri)).to.eql([]);
            expect(h.messages(otherUri)).to.eql([]);
            expect(h.macroLists).to.have.length(1);
            expect(h.macroLists[0]).to.include("m");

            h.files.delete(configUri);
            await h.change({ uri: configUri, kind: "deleted" });
            expect(h.messages(storyUri)).to.eql(unknown);
            expect(h.messages(otherUri)).to.eql(unknown);
            expect(h.macroLists).to.have.length(2);
            expect(h.macroLists[1]).not.to.include("m");
        });

        it("should reparse uses of an enum when the config that has it is deleted", async () => {
            const h = await startWith({
                [configUri]: takes("%num%"),
                [otherConfigUri]: config({}, { num: "number" }),
            });
            expect(h.messages(otherUri).join()).to.include(notANumber);

            h.files.delete(otherConfigUri);
            await h.change({ uri: otherConfigUri, kind: "deleted" });

            expect(h.messages(otherUri).join()).not.to.include(notANumber);
        });

        it("should reparse once, with the latest contents, for a burst of config events", async () => {
            const h = await startWith({ [configUri]: takes("text") });

            h.files.set(configUri, "{");
            await h.tracker.handleWatchedFileChanges([
                { uri: configUri, kind: "deleted" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs - 1);
            h.files.set(otherConfigUri, config({}));
            h.files.set(configUri, takes("number"));
            await h.change(
                { uri: configUri, kind: "created" },
                { uri: otherConfigUri, kind: "created" },
            );

            expect(h.macroLists).to.have.length(1);
            expect(h.parsed).to.eql([storyUri, otherUri]);
            expect(h.messages(otherUri).join()).to.include(notANumber);
        });

        it("should reparse nothing in a Chapbook project", async () => {
            const h = harness({
                [storyUri]: story("Hi", "Chapbook"),
                [configUri]: takes("text"),
            });
            await h.start();

            await h.change({ uri: configUri, kind: "changed" });

            expect(h.parsed).to.eql([]);
        });

        for (const storyDataOpen of [true, false]) {
            it(`should catch up with configs on a workspace index, parsing once, with StoryData ${storyDataOpen ? "open" : "closed"}`, async () => {
                const text = story('<<m "a">>');
                const h = harness(
                    {
                        [storyUri]: text,
                        [otherUri]: useM,
                        [configUri]: takes("text"),
                    },
                    { open: storyDataOpen ? { [storyUri]: text } : {} },
                );
                await h.start();

                // No events, as when files.watcherExclude hides them
                h.files.delete(configUri);
                h.queue.indexWorkspace();
                await h.drain();

                expect(h.messages(otherUri)).to.eql(["Unrecognized macro"]);
                // Open files are parsed last
                expect(h.parsed).to.eql(
                    storyDataOpen ? [otherUri, storyUri] : [storyUri, otherUri],
                );
                expect(h.macroLists).to.have.length(1);
            });
        }

        // With StoryData open, the format is known before the queue first runs,
        // so the macros are requested separately from the workspace index
        const startupOrders: [string, (queue: IndexingQueue) => void][] = [
            ["with", (queue) => queue.indexWorkspace()],
            ["without", () => {}],
        ];
        for (const [how, alsoRequest] of startupOrders) {
            it(`should parse closed files with the configs loaded when StoryData is open at startup, ${how} a second workspace index`, async () => {
                const text = story("Hi");
                const h = harness(
                    {
                        [storyUri]: text,
                        [otherUri]: useM,
                        [configUri]: takes("number"),
                    },
                    { open: { [storyUri]: text } },
                );
                updateProjectIndex(
                    h.openDocs.get(storyUri)!,
                    ParseLevel.Full,
                    h.index,
                );

                h.queue.indexWorkspace();
                await h.drain();
                expect(h.parsed).to.eql([otherUri, storyUri]);
                h.queue.indexSugarCubeMacros();
                alsoRequest(h.queue);
                await h.drain();

                expect(h.messages(otherUri).join()).to.include(notANumber);
            });
        }
    });

    describe("Missing Story Formats", () => {
        const configUri = "file:///a.twee-config.json";
        const closedUri = "file:///closed.tw";
        const storyData = (rest: string) =>
            `:: StoryData\n{"ifid": "x", "format-version": "2.36.1"${rest}}\n`;
        const withFormat = storyData(', "format": "SugarCube"');
        const withoutFormat: [string, string][] = [
            ["blank", storyData(', "format": ""')],
            ["removed", storyData("")],
        ];
        const config = (parameter: string) =>
            JSON.stringify({
                "sugarcube-2": {
                    macros: { m: { parameters: [parameter] } },
                },
            });
        const closedText = ':: Closed\n<<print $gold>><<m "a">>\n';
        const notANumber = "Argument is not a number";
        /** Names of the variables and story macros indexed in the closed file. */
        const indexedNames = (h: Harness) =>
            [OSugarCubeSymbolKind.Variable, OSugarCubeSymbolKind.StoryMacro]
                .flatMap((kind) => h.index.getReferences(closedUri, kind) ?? [])
                .map((r) => r.contents);

        /** Start with a closed Twee file and an open or closed StoryData. */
        const startProject = async (storyDataOpen: boolean) => {
            const h = harness(
                {
                    [storyUri]: withFormat,
                    [closedUri]: closedText,
                    [configUri]: config("text"),
                },
                { open: storyDataOpen ? { [storyUri]: withFormat } : {} },
            );
            await h.start();
            expect(indexedNames(h)).to.eql(["$gold", "m"]);
            expect(h.messages(closedUri)).not.to.include(notANumber);
            return h;
        };
        /** Wait out the format debounce and the queue. */
        const settle = async (h: Harness) => {
            await fakeClock.tickAsync(storyFormatEditDebounceMs);
            await h.drain();
        };

        afterEach(() => {
            removeCustomMacroDocument(configUri);
        });

        for (const [how, text] of withoutFormat) {
            it(`should apply a config changed while the format was ${how} once it's restored`, async () => {
                const h = await startProject(true);
                h.edit(storyUri, text);
                await settle(h);
                h.files.set(configUri, config("number"));
                await h.change({ uri: configUri, kind: "changed" });

                h.edit(storyUri, withFormat);
                await settle(h);

                expect(h.messages(closedUri)).to.include(notANumber);
                expect(h.counts.workspaceIndexes).to.eql(1);
                expect(h.announced).to.eql([]);
            });

            it(`should index a closed file changed while the format was ${how} once it's restored`, async () => {
                const h = await startProject(true);
                h.edit(storyUri, text);
                await settle(h);
                h.files.set(closedUri, closedText + "<<print $silver>>\n");
                await h.change({ uri: closedUri, kind: "changed" });
                expect(indexedNames(h)).to.eql([]);

                h.edit(storyUri, withFormat);
                await settle(h);

                expect(indexedNames(h)).to.eql(["$gold", "$silver", "m"]);
                expect(h.counts.workspaceIndexes).to.eql(1);
            });

            it(`should index closed files if the workspace was reindexed while the format was ${how}`, async () => {
                const h = await startProject(true);
                h.edit(storyUri, text);
                h.queue.indexWorkspace();
                await settle(h);
                expect(indexedNames(h)).to.eql([]);

                h.edit(storyUri, withFormat);
                await settle(h);

                expect(indexedNames(h)).to.eql(["$gold", "m"]);
                expect(h.counts.workspaceIndexes).to.eql(2);
            });

            it(`should index closed files when a closed StoryData's format is ${how}, then restored`, async () => {
                const h = await startProject(false);
                h.files.set(storyUri, text);
                h.queue.indexWorkspace();
                await h.drain();
                expect(indexedNames(h)).to.eql([]);

                h.files.set(storyUri, withFormat);
                await h.change({ uri: storyUri, kind: "changed" });
                await settle(h);

                expect(indexedNames(h)).to.eql(["$gold", "m"]);
                expect(h.counts.workspaceIndexes).to.eql(2);
            });
        }

        it("should index closed files when a deleted StoryData file is recreated", async () => {
            const h = await startProject(false);
            h.files.delete(storyUri);
            await h.change({ uri: storyUri, kind: "deleted" });
            expect(indexedNames(h)).to.eql([]);

            h.files.set(storyUri, withFormat);
            await h.change({ uri: storyUri, kind: "created" });
            await settle(h);

            expect(indexedNames(h)).to.eql(["$gold", "m"]);
            expect(h.counts.workspaceIndexes).to.eql(2);
        });

        it("should count a deleted StoryData file's format as missing from the deletion", async () => {
            const h = await startProject(false);
            h.files.delete(storyUri);
            await h.tracker.handleWatchedFileChanges([
                { uri: storyUri, kind: "deleted" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            await h.queue.run();
            expect(indexedNames(h)).to.eql([]);

            // Opened as soon as it's recreated, before the file event arrives
            h.files.set(storyUri, withFormat);
            h.edit(storyUri, withFormat);
            await settle(h);

            expect(indexedNames(h)).to.eql(["$gold", "m"]);
        });

        it("should reindex once when a StoryData file is deleted and recreated in one burst", async () => {
            const h = await startProject(false);

            await h.change(
                { uri: storyUri, kind: "deleted" },
                { uri: storyUri, kind: "created" },
            );
            await settle(h);

            expect(indexedNames(h)).to.eql(["$gold", "m"]);
            expect(h.counts.workspaceIndexes).to.eql(1);
        });

        for (const storyDataOpen of [true, false]) {
            it(`should not reindex again if a workspace index finds the format in ${storyDataOpen ? "an open" : "a closed"} StoryData`, async () => {
                const h = await startProject(storyDataOpen);
                const [, blank] = withoutFormat[0];
                h.files.set(storyUri, blank);
                if (storyDataOpen) h.edit(storyUri, blank);
                h.queue.indexWorkspace();
                await h.drain();
                await settle(h);

                h.files.set(storyUri, withFormat);
                if (storyDataOpen) h.edit(storyUri, withFormat);
                h.queue.indexWorkspace();
                await h.drain();
                await h.change({ uri: storyUri, kind: "changed" });
                await settle(h);

                expect(indexedNames(h)).to.eql(["$gold", "m"]);
                expect(h.counts.workspaceIndexes).to.eql(2);
            });
        }

        it("should index closed files if the format returns within the debounce but a workspace index missed it", async () => {
            const h = await startProject(true);
            await fakeClock.tickAsync(1000); // Let the queue run again
            h.edit(storyUri, withoutFormat[0][1]);
            h.queue.indexWorkspace();
            await h.queue.run();
            await fakeClock.tickAsync(storyFormatEditDebounceMs - 1);
            expect(indexedNames(h)).to.eql([]);

            h.edit(storyUri, withFormat);
            await settle(h);

            expect(indexedNames(h)).to.eql(["$gold", "m"]);
            expect(h.counts.workspaceIndexes).to.eql(2);
            expect(h.announced).to.eql([]);
        });

        it("should index a closed file changed while the format was missing for less than the debounce", async () => {
            const h = await startProject(true);
            await fakeClock.tickAsync(1000); // Let the queue run again
            h.edit(storyUri, withoutFormat[0][1]);
            h.queue.indexFile(closedUri);
            await h.queue.run();
            expect(indexedNames(h)).to.eql([]);

            h.edit(storyUri, withFormat);
            await settle(h);

            expect(indexedNames(h)).to.eql(["$gold", "m"]);
            expect(h.counts.workspaceIndexes).to.eql(1);
            expect(h.announced).to.eql([]);
        });

        it("should index the rest of a file when StoryData moves out of it", async () => {
            const h = await startProject(false);
            h.files.set(closedUri, withFormat + "\n" + closedText);
            h.files.set(storyUri, ":: Other\n");
            await h.change(
                { uri: storyUri, kind: "changed" },
                { uri: closedUri, kind: "changed" },
            );
            await settle(h);
            h.counts.workspaceIndexes = 0;

            h.files.set(closedUri, closedText);
            h.files.set(storyUri, withFormat);
            await h.change(
                { uri: closedUri, kind: "changed" },
                { uri: storyUri, kind: "changed" },
            );
            await settle(h);

            expect(indexedNames(h)).to.eql(["$gold", "m"]);
            expect(h.counts.workspaceIndexes).to.eql(1);
        });

        for (const [how, text] of withoutFormat) {
            it(`should not reindex if only StoryData's file is parsed while the format is briefly ${how}`, async () => {
                for (const storyDataOpen of [true, false]) {
                    const h = await startProject(storyDataOpen);
                    for (const contents of [text, withFormat]) {
                        await fakeClock.tickAsync(100); // Let the queue run again
                        if (storyDataOpen) {
                            h.edit(storyUri, contents);
                        } else {
                            h.files.set(storyUri, contents);
                            h.queue.indexFile(storyUri);
                            await h.queue.run();
                        }
                        expect(
                            h.index.getStoryData()?.storyFormat?.format,
                        ).to.eql(contents === text ? undefined : "SugarCube");
                    }
                    await settle(h);

                    expect(h.counts.workspaceIndexes).to.eql(0);
                    expect(h.announced).to.eql([]);
                }
            });
        }

        // SugarCube reparses every file after loading its macro configs, which
        // would hide files that were parsed without a format
        describe("Found While a Workspace Index Is Parsing", () => {
            const chapbookStory = withFormat.replace("SugarCube", "Chapbook");
            const startChapbook = async (open: Record<string, string>) => {
                const h = harness(
                    {
                        [closedUri]: ":: Closed\n{gold}\n",
                        [storyUri]: chapbookStory,
                    },
                    { open },
                );
                await h.start();
                expect(chapbookNames(h)).to.eql(["gold"]);
                return h;
            };
            const chapbookNames = (h: Harness) =>
                h.index
                    .getReferences(closedUri, OChapbookSymbolKind.Variable)
                    ?.map((r) => r.contents);

            it("should reindex once when StoryData's file is deleted but still open", async () => {
                const h = await startChapbook({ [storyUri]: chapbookStory });

                h.files.delete(storyUri);
                await h.change({ uri: storyUri, kind: "deleted" });
                await settle(h);

                expect(chapbookNames(h)).to.eql(["gold"]);
                expect(h.counts.workspaceIndexes).to.eql(1);
                expect(h.announced).to.eql([]);
            });

            it("should reindex once more when a closed StoryData is restored on disk", async () => {
                const h = await startChapbook({});
                h.files.set(storyUri, withoutFormat[0][1]);
                h.hooks.afterParse = (uri) => {
                    if (uri === closedUri) h.files.set(storyUri, chapbookStory);
                };

                h.queue.indexWorkspace();
                await h.drain();
                await h.change({ uri: storyUri, kind: "changed" });
                await settle(h);

                expect(chapbookNames(h)).to.eql(["gold"]);
                expect(h.counts.workspaceIndexes).to.eql(2);
            });
        });

        it("should reindex if the format returns after a workspace index starts parsing without it", async () => {
            const h = await startProject(true);
            const [, blank] = withoutFormat[0];
            h.edit(storyUri, blank);
            await settle(h);
            h.hooks.afterParse = (uri) => {
                if (uri !== closedUri) return;
                h.hooks.afterParse = () => {};
                h.edit(storyUri, withFormat);
            };
            h.queue.indexWorkspace();
            await h.drain();
            await settle(h);

            expect(indexedNames(h)).to.eql(["$gold", "m"]);
            expect(h.counts.workspaceIndexes).to.eql(2);
        });
    });

    describe("Folders", () => {
        const storyData =
            ':: StoryData\n{"ifid": "9F187C0A-AE64-465A-8B13-B30BCE7FE8D3", "format": "SugarCube", "format-version": "2.36.1"}\n';
        const linksToNext = storyData + "\n:: Start\n[[Next]]\n";
        const usesM = storyData + '\n:: Start\n<<m "a">>\n';
        const config = '{"sugarcube-2": {"macros": {"m": {}}}}';
        const configName = "c.twee-config.json";
        const deleted = (uri: string) => ({ uri, kind: "deleted" as const });
        const created = (uri: string) => ({ uri, kind: "created" as const });

        const startWith = async (
            disk: Record<string, string>,
            scripts: string[] = [],
        ) => {
            const h = harness(disk, {
                open:
                    storyUri in disk
                        ? { [storyUri]: disk[storyUri] }
                        : undefined,
            });
            h.scripts.story.push(...scripts);
            await h.start();
            return h;
        };
        /** Delete a folder's files from disk without sending events. */
        const removeFolder = (h: Harness, folder: string) => {
            for (const uri of [...h.files.keys()]) {
                if (uri.startsWith(folder + "/")) h.files.delete(uri);
            }
        };
        /** Rename a folder on disk without sending events. */
        const renameFolder = (h: Harness, from: string, to: string) => {
            for (const [uri, text] of [...h.files]) {
                if (!uri.startsWith(from + "/")) continue;
                h.files.delete(uri);
                h.files.set(to + uri.slice(from.length), text);
            }
        };

        // Custom macros are global
        afterEach(() => {
            for (const folder of ["a", "a/sub", "b"]) {
                removeCustomMacroDocument(`file:///${folder}/${configName}`);
            }
        });

        it("should forget a deleted folder's Twee and .js files, but not a similarly-named folder's", async () => {
            const story = linksToNext + "<<print $gold>>\n";
            const h = await startWith(
                {
                    [storyUri]: story,
                    "file:///a/sub/next.tw": nextText,
                    "file:///a/s.js": setsGold,
                    "file:///ab/other.tw": ":: Other\n",
                },
                ["file:///a/s.js"],
            );
            expect(h.missingPassages(storyUri)).to.eql(0);
            expect(h.neverSet(storyUri)).to.eql(0);

            removeFolder(h, "file:///a");
            await h.change(deleted("file:///a"));

            expect(h.index.getIndexedUris()).to.have.members([
                storyUri,
                "file:///ab/other.tw",
            ]);
            expect(h.missingPassages(storyUri)).to.eql(1);
            expect(h.neverSet(storyUri)).to.eql(1);
            expect(h.registrations).to.eql([[]]);
            expect(h.counts.revalidations).to.eql(1);
        });

        it("should reindex the workspace once when a folder holding StoryData is deleted", async () => {
            const h = await startWith({
                "file:///a/story.tw": linksToNext,
                "file:///a/more.tw": ":: More\n",
                [otherUri]: nextText,
            });

            removeFolder(h, "file:///a");
            await h.change(deleted("file:///a"));

            expect(h.counts.workspaceIndexes).to.eql(1);
            expect(h.index.getStoryData()).to.be.undefined;
            expect(h.index.getIndexedUris()).to.eql([otherUri]);
        });

        it("should drop a deleted folder's T3LT configs and reparse once", async () => {
            const h = await startWith({
                [storyUri]: usesM,
                [`file:///a/${configName}`]: config,
                [`file:///a/sub/${configName}`]: "{", // Never parses
            });
            expect(h.messages(storyUri)).to.eql([]);
            expect(h.messages(`file:///a/sub/${configName}`)).to.have.length(1);

            removeFolder(h, "file:///a");
            await h.change(deleted("file:///a"));

            expect(h.messages(storyUri)).to.eql(["Unrecognized macro"]);
            expect(h.messages(`file:///a/sub/${configName}`)).to.eql([]);
            expect(h.macroLists).to.have.length(1);
            expect(h.macroLists[0]).not.to.include("m");
            expect(h.parsed).to.eql([storyUri]);
        });

        it("should handle a deletion reported for a folder and its files once", async () => {
            const uris = ["file:///a/next.tw", `file:///a/${configName}`];
            const h = await startWith({
                [storyUri]: linksToNext,
                [uris[0]]: nextText,
                [uris[1]]: config,
            });

            removeFolder(h, "file:///a");
            await h.change(deleted("file:///a"), ...uris.map(deleted));
            await h.change(...uris.map(deleted)); // Late events

            expect(h.missingPassages(storyUri)).to.eql(1);
            expect(h.macroLists).to.have.length(1);
            expect(h.parsed).to.eql([storyUri]);
            expect(h.counts.revalidations).to.eql(1);
        });

        it("should forget a folder deleted during a workspace index", async () => {
            const scriptInFolder = "file:///a/s.js";
            const h = await startWith(
                {
                    [storyUri]: linksToNext,
                    "file:///a/next.tw": nextText,
                    [scriptInFolder]: setsGold,
                },
                [scriptInFolder],
            );
            h.hooks.afterParse = (uri) => {
                if (uri !== "file:///a/next.tw") return;
                h.hooks.afterParse = () => {};
                removeFolder(h, "file:///a");
                void h.tracker.handleWatchedFileChanges([deleted("file:///a")]);
            };

            h.queue.indexWorkspace();
            await h.drain();
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            h.parsed.length = 0;
            h.tracker.reindexTweeFiles();
            await h.drain();

            expect(h.index.getIndexedUris()).to.eql([storyUri]);
            expect(h.registrations).to.eql([[]]);
            expect(h.parsed).to.eql([storyUri]);
            expect(h.missingPassages(storyUri)).to.eql(1);
        });

        it("should forget a folder deleted while its files are being searched for", async () => {
            const nextUri = "file:///a/next.tw";
            const scriptInFolder = "file:///a/s.js";
            let whileSearching = () => {};
            const h = harness(
                {
                    [storyUri]: linksToNext,
                    [nextUri]: nextText,
                    [scriptInFolder]: setsGold,
                },
                {
                    open: { [storyUri]: linksToNext },
                    findProjectFiles: async () => {
                        const found = {
                            tweeFiles: [storyUri, nextUri],
                            storyScriptFiles: [scriptInFolder],
                            includedScripts: [],
                            failedIncludeEntries: [],
                            missingSourcePaths: [],
                        };
                        whileSearching();
                        return found;
                    },
                },
            );
            await h.start();
            whileSearching = () => {
                whileSearching = () => {};
                removeFolder(h, "file:///a");
                void h.tracker.handleWatchedFileChanges([deleted("file:///a")]);
            };

            h.queue.indexWorkspace();
            await h.drain();
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            const queued = sinon.spy(h.queue, "indexFile");
            h.tracker.reindexTweeFiles();

            expect(h.registrations).to.eql([[]]);
            expect(queued.args).to.eql([[storyUri]]);
        });

        it("should not bring back a deleted folder's open file when its config is dropped", async () => {
            const nextUri = "file:///a/next.tw";
            const h = await startWith({
                [storyUri]: linksToNext,
                [nextUri]: nextText,
                [`file:///a/${configName}`]: config,
            });
            h.openDocs.set(nextUri, twee(nextUri, nextText));

            removeFolder(h, "file:///a");
            await h.change(deleted("file:///a"));

            expect(h.index.hasDocument(nextUri)).to.be.false;
            expect(h.missingPassages(storyUri)).to.eql(1);
        });

        it("should do nothing when a deleted path matches no known file", async () => {
            const h = await startWith({ [storyUri]: linksToNext });

            await h.change(
                deleted("file:///elsewhere"),
                deleted("file:///picture.png"),
                deleted("file:///unknown.tw"),
                deleted(`file:///unknown/${configName}`),
            );

            expect(h.counts).to.eql({
                resolves: 0,
                configSearches: 0,
                workspaceIndexes: 0,
                revalidations: 0,
            });
            expect(h.parsed).to.eql([]);
            expect(h.macroLists).to.eql([]);
        });

        // Library folders are often named like scripts
        for (const folder of ["file:///a", "file:///lib.js"]) {
            it(`should index and load a created folder's files when only ${folder} is reported`, async () => {
                const text =
                    storyData +
                    '\n:: Start\n[[Next]]\n<<print $gold>><<m "a">>\n';
                const h = await startWith({ [storyUri]: text });
                expect(h.messages(storyUri)).to.have.length(3);

                h.files.set(`${folder}/sub/next.tw`, nextText);
                h.files.set(`${folder}/s.js`, setsGold);
                h.files.set(`${folder}/${configName}`, config);
                h.scripts.story.push(`${folder}/s.js`);
                await h.change(created(folder));
                removeCustomMacroDocument(`${folder}/${configName}`);

                expect(h.messages(storyUri)).to.eql([]);
                expect(h.registrations).to.eql([[`${folder}/s.js`]]);
                expect(h.macroLists).to.have.length(1);
                expect(h.counts.resolves).to.eql(1);
                expect(h.parsed).to.have.members([
                    storyUri,
                    `${folder}/sub/next.tw`,
                ]);
                expect(h.parsed).to.have.length(2);
            });
        }

        it("should not load configs outside a created folder", async () => {
            const h = await startWith({ [storyUri]: usesM });

            h.files.set(`file:///b/${configName}`, config);
            await h.change(created("file:///a"));

            expect(h.macroLists).to.eql([]);
            expect(h.parsed).to.eql([]);
        });

        it("should still load a created folder's configs if resolving the file sets fails", async () => {
            let fail = false;
            const h = harness(
                { [storyUri]: usesM },
                {
                    findProjectFiles: async () => {
                        if (fail) throw new Error("boom");
                        return {
                            tweeFiles: [storyUri],
                            storyScriptFiles: [],
                            includedScripts: [],
                            failedIncludeEntries: [],
                            missingSourcePaths: [],
                        };
                    },
                },
            );
            await h.start();
            fail = true;

            h.files.set(`file:///a/${configName}`, config);
            await h.change(created("file:///a"));

            expect(h.messages(storyUri)).to.eql([]);
        });

        it("should move a renamed folder's files without showing broken links", async () => {
            const text = storyData + '\n:: Start\n[[Next]]\n<<m "a">>\n';
            const h = await startWith({
                [storyUri]: text,
                "file:///a/next.tw": nextText,
                [`file:///a/${configName}`]: config,
            });

            renameFolder(h, "file:///a", "file:///b");
            await h.change(created("file:///b"), deleted("file:///a"));

            expect(h.index.getPassages("file:///a/next.tw")).to.be.undefined;
            expect(
                h.index
                    .getPassages("file:///b/next.tw")
                    ?.map((p) => p.name.contents),
            ).to.eql(["Next"]);
            expect(h.messages(storyUri)).to.eql([]);
            expect(h.missingPassageHistory).to.eql([0]);
            expect(h.macroLists).to.have.length(1);
            expect(h.parsed).to.have.length(2);

            // The macro is known under the new URI only
            h.files.delete(`file:///b/${configName}`);
            await h.change(deleted(`file:///b/${configName}`));
            expect(h.messages(storyUri)).to.eql(["Unrecognized macro"]);
        });

        it("should reindex once when a folder holding StoryData and a config is renamed", async () => {
            const h = await startWith({
                "file:///a/story.tw": usesM,
                [`file:///a/${configName}`]: config,
            });

            renameFolder(h, "file:///a", "file:///b");
            await h.change(deleted("file:///a"), created("file:///b"));

            expect(h.counts.workspaceIndexes).to.eql(1);
            expect(h.index.getStoryDataUri()).to.eql("file:///b/story.tw");
            expect(h.messages("file:///b/story.tw")).to.eql([]);
            expect(h.parsed).to.eql(["file:///b/story.tw"]);
        });
    });

    describe("Edits and Events During a Workspace Reindex", () => {
        const closedUri = "file:///closed.tw";
        const strayUri = "file:///stray.txt";
        const lastScriptUri = "file:///u.js";
        const configUri = "file:///a.twee-config.json";
        const storyData = storyText.slice(0, storyText.indexOf(":: Start"));
        const startText =
            ":: Start\n[[Next]] <<print $gold>> <<print $silver>>\n";
        const nextUses = ":: Next\n[[Start]]\n";
        const closedText = ":: Closed\n[[Next]]\n";

        /** Start with one open Twee file and one open script. The rest are closed. */
        const startProject = async (more: Record<string, string> = {}) => {
            const h = harness(
                {
                    [storyUri]: storyData,
                    [otherUri]: startText,
                    "file:///next.tw": nextUses,
                    [closedUri]: closedText,
                    [scriptUri]: setsGold,
                    [otherScriptUri]: setsSilver,
                    ...more,
                },
                { open: { [otherUri]: startText, [scriptUri]: setsGold } },
            );
            h.scripts.story.push(scriptUri, otherScriptUri, lastScriptUri);
            await h.start();
            expect(h.messages(otherUri)).to.eql([]);
            return h;
        };
        const reindex = async (h: Harness) => {
            h.queue.indexWorkspace();
            await h.drain();
        };
        /** Reindex without doing any work that's queued meanwhile. */
        const reindexOnly = async (h: Harness) => {
            h.queue.indexWorkspace();
            fakeClock.setSystemTime(Date.now() + 1000);
            await h.queue.run();
        };
        /** Do something once, when a reindex has parsed a file. */
        const onParse = (h: Harness, uri: string, action: () => void) => {
            h.hooks.afterParse = (parsed) => {
                if (parsed !== uri) return;
                h.hooks.afterParse = () => {};
                action();
            };
        };

        afterEach(() => removeCustomMacroDocument(configUri));

        it("should give full diagnostics and renames at every point", async () => {
            const h = await startProject();
            const seen = new Set<string>();
            let probes = 0;
            let probing = false;
            h.hooks.duringRead = async () => {
                if (probing) return;
                probing = true;
                probes++;
                await h.openDoc(otherUri, startText);
                await h.refreshDiagnostics();
                const edit = generateRenames(
                    otherUri,
                    { line: 1, character: 3 },
                    "Renamed",
                    h.index,
                ) as WorkspaceEdit;
                seen.add(
                    JSON.stringify({
                        twee: h.messages(otherUri),
                        script: generateScriptFileDiagnostics(
                            scriptUri,
                            h.index,
                        ),
                        renamed: Object.keys(edit.changes!).sort(),
                    }),
                );
                probing = false;
            };

            await reindex(h);

            expect(probes).to.be.greaterThan(5);
            expect([...seen]).to.eql([
                JSON.stringify({
                    twee: [],
                    script: [],
                    renamed: [closedUri, "file:///next.tw", otherUri],
                }),
            ]);
        });

        it("should use the newer text when a closed .js file changes twice", async () => {
            const h = await startProject();
            const changed = { uri: otherScriptUri, kind: "changed" as const };
            onRead(h, closedUri, async () => {
                h.files.set(otherScriptUri, "State.variables.old = 1;\n");
                onRead(h, otherScriptUri, async () => {
                    h.files.set(otherScriptUri, setsGold);
                    await h.tracker.handleWatchedFileChanges([changed]);
                });
                await h.tracker.handleWatchedFileChanges([changed]);
            });

            await reindex(h);

            expect(variablesSet(h, otherScriptUri)).to.eql(["$gold"]);
        });

        it("should keep edits to open Twee and .js files, and validate them", async () => {
            const h = await startProject();
            onRead(h, closedUri, () => {
                h.edit(otherUri, ":: Start\n[[Nowhere]]\n<<print $gold>>\n");
                h.openDocs.set(
                    scriptUri,
                    twee(scriptUri, "State.variables.copper = 1;\n"),
                );
            });

            await reindex(h);

            expect(h.missingPassages(otherUri)).to.eql(1);
            expect(h.neverSet(otherUri)).to.eql(1);
            expect(h.index.getScriptFileRole(scriptUri)).to.eql("story-script");
            expect(variablesSet(h, scriptUri)).to.eql(["$copper"]);
        });

        for (const uri of [closedUri, otherScriptUri]) {
            it(`should keep out ${uri} if it's deleted after being reread`, async () => {
                const h = await startProject();
                let goneAtOnce = false;
                const remove = () => {
                    h.files.delete(uri);
                    void h.tracker.handleWatchedFileChanges([
                        { uri, kind: "deleted" },
                    ]);
                    goneAtOnce = !h.index.hasDocument(uri);
                };
                // Scripts are read after Twee files
                if (uri === closedUri) onParse(h, uri, remove);
                else h.hooks.afterScriptIndexed = remove;

                await reindex(h);

                expect(goneAtOnce).to.be.true;
                expect(h.index.hasDocument(uri)).to.be.false;
                await h.settle();
                expect(h.index.hasDocument(uri)).to.be.false;
            });
        }

        it("should reread a closed Twee file that changes after being reread", async () => {
            const h = await startProject();
            onParse(h, closedUri, () => {
                h.files.set(closedUri, ":: Changed\n");
                void h.tracker.handleWatchedFileChanges([
                    { uri: closedUri, kind: "changed" },
                ]);
            });

            await reindex(h);

            expect(h.index.getPassageNames()).to.include("Changed");
            expect(h.index.getPassageNames()).not.to.include("Closed");
        });

        it("should keep the latest text of a closed .js file that changes after being reread", async () => {
            const h = await startProject({ [lastScriptUri]: setsGold });
            onRead(h, lastScriptUri, async () => {
                h.files.set(otherScriptUri, "State.variables.tin = 1;\n");
                await h.tracker.handleWatchedFileChanges([
                    { uri: otherScriptUri, kind: "changed" },
                ]);
            });

            await reindex(h);

            expect(variablesSet(h, otherScriptUri)).to.eql(["$tin"]);
            expect(h.index.getScriptFileRole(otherScriptUri)).to.eql(
                "story-script",
            );
        });

        it("should index an open .js file that joins the project as a script", async () => {
            const h = await startProject();
            const newUri = "file:///new.js";
            onRead(h, closedUri, async () => {
                h.files.set(newUri, "State.variables.tin = 1;\n");
                h.scripts.story.push(newUri);
                h.openDocs.set(newUri, twee(newUri, h.files.get(newUri)!));
                await h.tracker.handleWatchedFileChanges([
                    { uri: newUri, kind: "created" },
                ]);
                await fakeClock.tickAsync(uut.fileEventDebounceMs);
            });

            await reindex(h);

            expect(h.index.getScriptFileRole(newUri)).to.eql("story-script");
            expect(variablesSet(h, newUri)).to.eql(["$tin"]);
        });

        it("should read a file from disk if it's closed before the reindex finishes", async () => {
            const h = await startProject();
            h.edit(otherUri, ":: Unsaved\n");
            onRead(h, otherScriptUri, () => h.openDocs.delete(otherUri));

            await reindexOnly(h);

            expect(h.index.getPassageNames()).to.include("Start");
            expect(h.index.getPassageNames()).not.to.include("Unsaved");
        });

        it("should change nothing if a read throws, and still index files requested before", async () => {
            const h = await startProject();
            const before = h.index.getIndexedUris();
            // One file has left the project, one has moved and one has changed
            h.files.delete(storyUri);
            h.files.set("file:///moved.tw", storyData);
            h.files.set(closedUri, ":: Changed\n");
            h.queue.indexFile(closedUri);
            onRead(h, otherScriptUri, () => {
                throw new Error("boom");
            });

            await reindexOnly(h);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.index.getIndexedUris()).to.have.members([...before]);
            expect(h.index.getStoryDataUri()).to.eql(storyUri);
            expect(h.index.getPassageNames()).to.include("Closed");
            await h.settle();
            expect(h.index.getPassageNames()).to.include("Changed");
            expect(h.counts.workspaceIndexes).to.eql(1);
        });

        it("should forget files, a story title and StoryData that have gone without an event", async () => {
            const h = await startProject({
                "file:///title.tw": ":: StoryTitle\nTitle\n",
            });
            expect(h.index.getStoryTitle()).to.eql("Title");

            for (const uri of ["file:///title.tw", storyUri, closedUri]) {
                h.files.delete(uri);
            }
            await reindex(h);

            expect(h.index.getStoryTitle()).to.be.undefined;
            expect(h.index.getStoryData()).to.be.undefined;
            expect(h.index.getIndexedUris()).to.have.members([
                otherUri,
                "file:///next.tw",
                scriptUri,
                otherScriptUri,
            ]);
        });

        it("should find StoryData in an open file outside the project before looking in closed ones", async () => {
            const h = await startProject();
            h.openDocs.set(
                strayUri,
                twee(strayUri, storyData.replace("SugarCube", "Chapbook")),
            );

            await reindex(h);

            expect(h.index.getStoryDataUri()).to.eql(strayUri);
            expect(h.announced.map((f) => f.format)).to.eql(["Chapbook"]);
            expect(h.counts.workspaceIndexes).to.eql(1);
        });

        for (const [when, wait] of [
            ["just before", 0],
            ["well before", uut.fileEventDebounceMs],
        ] as const) {
            it(`should use the project's StoryData and title if a non-project file with its own closes ${when} the swap`, async () => {
                const title = (text: string) => `\n:: StoryTitle\n${text}\n`;
                const h = await startProject({
                    "file:///title.tw": title("Ours"),
                });
                await h.openDoc(strayUri, storyData + title("Stray"));
                onRead(h, otherScriptUri, async () => {
                    await h.closeDoc(strayUri);
                    await fakeClock.tickAsync(wait);
                });

                await reindex(h);
                await h.settle();

                expect(h.index.getStoryDataUri()).to.eql(storyUri);
                expect(h.index.getStoryData()?.storyFormat?.format).to.eql(
                    "SugarCube",
                );
                expect(h.index.getStoryTitle()).to.eql("Ours");
            });
        }

        it("should swap in the saved text of a Twee file that's edited and closed after being reread", async () => {
            const h = await startProject();
            onRead(h, otherScriptUri, async () => {
                const text = closedText + "\n:: Added\n";
                h.edit(closedUri, text);
                h.files.set(closedUri, text);
                await h.closeDoc(closedUri);
            });

            await reindexOnly(h);

            expect(h.index.getPassageNames()).to.include("Added");
        });

        for (const [how, wait] of [
            ["just before it finishes", 0],
            ["well before it finishes", storyFormatEditDebounceMs],
        ]) {
            it(`should reindex once more if the story format is edited ${how}`, async () => {
                const h = await startProject();
                h.edit(storyUri, storyData);
                onRead(h, otherScriptUri, async () => {
                    h.edit(storyUri, storyData.replace("2.36.1", "2.37.0"));
                    await fakeClock.tickAsync(Number(wait));
                });

                await reindexOnly(h);
                await h.settle();

                expect(h.announced.map((f) => f.formatVersion)).to.eql([
                    "2.37.0",
                ]);
                expect(h.counts.workspaceIndexes).to.eql(2);
            });
        }

        it("should notice a changed story format if an earlier reindex that saw it failed", async () => {
            const h = await startProject();
            h.files.set(storyUri, storyData.replace("SugarCube", "Chapbook"));
            onRead(h, otherScriptUri, () => {
                throw new Error("boom");
            });

            await reindex(h);
            const announcedByFailure = h.announced.length;
            await h.change({ uri: storyUri, kind: "changed" });
            await h.settle();

            expect(announcedByFailure).to.eql(0);
            expect(h.announced.map((f) => f.format)).to.eql(["Chapbook"]);
            expect(h.counts.workspaceIndexes).to.eql(2);
        });

        it("should apply a T3LT config that changes during the first index", async () => {
            const config = (parameter: string) =>
                JSON.stringify({
                    "sugarcube-2": {
                        macros: { m: { parameters: [parameter] } },
                    },
                });
            const h = harness({
                [storyUri]: storyData,
                [closedUri]: ':: Closed\n<<m "a">>\n',
                [configUri]: config("text"),
            });
            onParse(h, closedUri, () => {
                h.files.set(configUri, config("number"));
            });
            // Script files are read after Twee files
            onRead(h, scriptUri, async () => {
                await h.tracker.handleWatchedFileChanges([
                    { uri: configUri, kind: "changed" },
                ]);
                await fakeClock.tickAsync(uut.fileEventDebounceMs);
            });
            h.scripts.story.push(scriptUri);
            h.files.set(scriptUri, setsGold);

            h.queue.indexWorkspace();
            await h.drain();

            expect(h.messages(closedUri)).to.include(
                "Argument is not a number",
            );
        });
    });

    describe("Files That Leave the Project", () => {
        const brokenUri = "file:///a/broken.tw";
        const brokenText = ":: Broken\n[[Nowhere]]\n";
        const strayUri = "file:///ignored/stray.tw";
        const linksToStray = storyText.replace("[[Next]]", "[[Stray]]");
        const strayText = ":: Stray\n[[Nowhere]]\n";
        const strayStoryData = storyText + "[[Nowhere]]\n";
        const deleted = (uri: string) => ({ uri, kind: "deleted" as const });
        const created = (uri: string) => ({ uri, kind: "created" as const });

        /** Start with an open story and a closed file that has a problem. */
        const startWithBroken = async (story = storyText) => {
            const { ignored, search, findProjectFiles } = fakeSearch(() =>
                h.files.keys(),
            );
            ignored.add(strayUri);
            const files = {
                [storyUri]: story,
                [otherUri]: nextText,
                [brokenUri]: brokenText,
            };
            const h = harness(files, {
                open: { [storyUri]: story },
                findProjectFiles,
            });
            await h.start();
            expect(h.missingPassages(brokenUri)).to.eql(1);
            return { ...h, ignored, search };
        };

        for (const reported of [brokenUri, "file:///a"]) {
            it(`should clear a deleted file's problems when ${reported} is reported`, async () => {
                const h = await startWithBroken();

                h.files.delete(brokenUri);
                await h.change(deleted(reported));

                expect(h.sent.filter(([uri]) => uri === brokenUri)).to.eql([
                    [brokenUri, 0],
                ]);
            });
        }

        it("should clear a deleted StoryData file's problems", async () => {
            const h = await startWithBroken();
            await h.closeDoc(storyUri);
            h.files.set(storyUri, strayStoryData);
            await h.change({ uri: storyUri, kind: "changed" });
            expect(h.missingPassages(storyUri)).to.eql(1);

            h.files.delete(storyUri);
            await h.change(deleted(storyUri));

            expect(h.messages(storyUri)).to.eql([]);
        });

        it("should leave a renamed folder's problems under the new path only", async () => {
            const h = await startWithBroken();
            const movedUri = "file:///b/broken.tw";

            h.files.delete(brokenUri);
            h.files.set(movedUri, brokenText);
            await h.change(created("file:///b"), deleted("file:///a"));

            expect(h.messages(brokenUri)).to.eql([]);
            expect(h.missingPassages(movedUri)).to.eql(1);
        });

        it("should clear a newly-excluded file's problems after a workspace index", async () => {
            const h = await startWithBroken();

            h.ignored.add(brokenUri);
            h.queue.indexWorkspace();
            await h.drain();

            expect(h.messages(brokenUri)).to.eql([]);
        });

        for (const [when, duringIndex] of [
            ["", false],
            [" while a workspace index finishes", true],
        ] as const) {
            it(`should not clear a file's problems if it's deleted and recreated within the debounce${when}`, async () => {
                const h = await startWithBroken();

                h.files.delete(brokenUri);
                await h.tracker.handleWatchedFileChanges([deleted(brokenUri)]);
                if (duringIndex) {
                    h.queue.indexWorkspace();
                    await fakeClock.tickAsync(100); // Until the queue can run again
                    await h.queue.run();
                    expect(h.counts.workspaceIndexes).to.eql(1);
                }
                await fakeClock.tickAsync(100);
                h.files.set(brokenUri, brokenText);
                await h.change(created(brokenUri));

                const counts = h.sent
                    .filter(([uri]) => uri === brokenUri)
                    .map(([, count]) => count);
                expect(h.missingPassages(brokenUri)).to.eql(1);
                expect(counts).not.to.include(0);
            });
        }

        for (const [when, changes] of [
            ["during a workspace index", []],
            ["after a rename", [deleted("file:///a"), created("file:///b")]],
        ] as const) {
            it(`should clear nothing if resolving the file sets fails ${when}`, async () => {
                const h = await startWithBroken();

                h.ignored.add(brokenUri);
                h.search.fails = true;
                if (changes.length === 0) h.queue.indexWorkspace();
                await h.change(...changes);

                expect(h.missingPassages(brokenUri)).to.eql(1);
            });
        }

        it("should keep closed files, including StoryData's, if a workspace index's search fails", async () => {
            const h = await startWithBroken();
            const linkUri = "file:///link.tw";
            await h.closeDoc(storyUri);
            await h.settle();
            await h.openDoc(linkUri, ":: Link\n[[Next]]\n");
            const format = h.index.getStoryData()?.storyFormat;

            h.search.fails = true;
            h.queue.indexWorkspace();
            await h.drain();
            await h.refreshDiagnostics();

            expect(h.counts.workspaceIndexes).to.eql(1);
            expect(h.index.getPassageNames()).to.include("Next");
            expect(h.missingPassages(linkUri)).to.eql(0);
            expect(format?.format).to.eql("SugarCube");
            expect(h.index.getStoryData()?.storyFormat).to.eql(format);
        });

        it("should still re-read a closed file that changed just before a workspace index whose search fails", async () => {
            const h = await startWithBroken();

            h.files.set(otherUri, ":: Elsewhere\n");
            await h.tracker.handleWatchedFileChanges([
                { uri: otherUri, kind: "changed" },
            ]);
            h.search.fails = true;
            h.queue.indexWorkspace();
            await h.drain();

            expect(h.counts.workspaceIndexes).to.eql(1);
            expect(h.index.getPassageNames()).to.include("Elsewhere");
            expect(h.index.getPassageNames()).not.to.include("Next");
            expect(h.missingPassages(storyUri)).to.eql(1);
        });

        for (const fails of [false, true]) {
            it(`should keep out a file deleted during a workspace index's search that ${fails ? "fails" : "succeeds"}`, async () => {
                const h = await startWithBroken();
                let release = () => {};
                h.search.gate = new Promise((resolve) => (release = resolve));

                h.search.fails = fails;
                h.queue.indexFile(brokenUri);
                h.queue.indexWorkspace();
                await fakeClock.tickAsync(100); // Until the queue can run again
                const indexing = h.queue.run();
                await fakeClock.tickAsync(0); // Let the search start
                h.files.delete(brokenUri);
                await h.tracker.handleWatchedFileChanges([deleted(brokenUri)]);
                release();
                await indexing;
                await h.settle();

                expect(h.index.getIndexedUris()).to.have.members([
                    storyUri,
                    otherUri,
                ]);
                expect(h.messages(brokenUri)).to.eql([]);
            });
        }

        it("should drop closed files that have left and find a moved StoryData in a workspace index", async () => {
            const h = await startWithBroken();
            const movedUri = "file:///moved.tw";
            await h.closeDoc(storyUri);
            await h.settle();

            // As if we got no events for the changes
            h.files.delete(storyUri);
            h.files.set(movedUri, storyText);
            h.ignored.add(brokenUri);
            h.queue.indexWorkspace();
            await h.drain();

            expect(h.index.getIndexedUris()).to.have.members([
                movedUri,
                otherUri,
            ]);
            expect(h.index.getStoryDataUri()).to.eql(movedUri);
        });

        it("should not clear a recreated file's problems if StoryData is deleted during a slow search", async () => {
            const h = await startWithBroken();
            await h.closeDoc(storyUri);
            await h.settle();
            let release = () => {};
            h.search.gate = new Promise((resolve) => (release = resolve));

            await h.tracker.handleWatchedFileChanges([
                deleted(brokenUri),
                created(brokenUri),
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            h.files.delete(storyUri);
            await h.tracker.handleWatchedFileChanges([deleted(storyUri)]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);
            release();
            await fakeClock.tickAsync(0);

            expect(h.sent).not.to.deep.include([brokenUri, 0]);
        });

        it("should keep an open non-project file's problems", async () => {
            const h = await startWithBroken();
            await h.openDoc(strayUri, strayText);

            h.files.delete(brokenUri);
            await h.change(deleted(brokenUri));
            h.queue.indexWorkspace();
            await h.drain();

            expect(h.missingPassages(strayUri)).to.eql(1);
        });

        it("should not bring back a deleted file's problems from a running validation", async () => {
            const h = await startWithBroken();

            const validation = h.validate(twee(brokenUri, brokenText));
            h.files.delete(brokenUri);
            const deletion = h.change(deleted(brokenUri));
            await validation;
            await deletion;

            expect(h.messages(brokenUri)).to.eql([]);
        });

        it("should forget a non-project file when it's closed", async () => {
            const h = await startWithBroken(linksToStray);
            h.files.set(strayUri, strayText);
            await h.openDoc(strayUri, strayText);
            await h.refreshDiagnostics();
            expect(h.missingPassages(storyUri)).to.eql(0);
            expect(h.missingPassages(strayUri)).to.eql(1);

            await h.closeDoc(strayUri);
            await h.settle();

            expect(h.index.hasDocument(strayUri)).to.be.false;
            expect(h.messages(strayUri)).to.eql([]);
            expect(h.missingPassages(storyUri)).to.eql(1);
            expect(h.counts.workspaceIndexes).to.eql(0);
        });

        it("should not bring back a closed non-project file that was queued while open", async () => {
            const h = await startWithBroken();
            h.files.set(strayUri, strayText);
            await h.openDoc(strayUri, strayText);

            h.tracker.reindexTweeFiles();
            await h.closeDoc(strayUri);
            await h.settle();

            expect(h.index.hasDocument(strayUri)).to.be.false;
            expect(h.messages(strayUri)).to.eql([]);
        });

        it("should forget a newly-excluded file that's closed before a workspace index resolves the file sets", async () => {
            const h = await startWithBroken();
            await h.openDoc(brokenUri, brokenText);
            let release = () => {};
            h.search.gate = new Promise((resolve) => (release = resolve));

            h.ignored.add(brokenUri);
            h.queue.indexWorkspace();
            await fakeClock.tickAsync(100); // Until the queue can run again
            const indexing = h.queue.run();
            await h.closeDoc(brokenUri);
            release();
            await indexing;
            await h.settle();
            await h.settle();

            expect(h.counts.workspaceIndexes).to.eql(1);
            expect(h.index.hasDocument(brokenUri)).to.be.false;
            expect(h.messages(brokenUri)).to.eql([]);
        });

        it("should forget a closed non-project file after a failed search once a later one works", async () => {
            const h = await startWithBroken();
            await h.openDoc(strayUri, strayText);

            h.search.fails = true;
            await h.closeDoc(strayUri);
            await h.change(created("file:///new.tw"));
            const afterFailure = h.missingPassages(strayUri);
            h.search.fails = false;
            await h.change(created("file:///newer.tw"));

            expect(afterFailure).to.eql(1);
            expect(h.index.hasDocument(strayUri)).to.be.false;
            expect(h.messages(strayUri)).to.eql([]);
        });

        it("should forget a non-project file closed as StoryData was deleted once a search works", async () => {
            const h = await startWithBroken();
            await h.closeDoc(storyUri);
            await h.settle();
            await h.openDoc(strayUri, strayText);

            h.search.fails = true;
            await h.closeDoc(strayUri);
            h.files.delete(storyUri);
            await h.change(deleted(storyUri));
            const keptAfterFailure = h.index.hasDocument(strayUri);
            h.search.fails = false;
            await h.change(created("file:///new.tw"));

            expect(keptAfterFailure).to.be.true;
            expect(h.index.hasDocument(strayUri)).to.be.false;
        });

        it("should reindex once when a deleted StoryData file is closed", async () => {
            const h = await startWithBroken();
            h.files.delete(storyUri);
            await h.change(deleted(storyUri));
            expect(h.index.getStoryDataUri()).to.eql(storyUri);
            h.counts.workspaceIndexes = 0;

            await h.closeDoc(storyUri);
            await h.settle();
            await h.settle();

            expect(h.counts.workspaceIndexes).to.eql(1);
            expect(h.index.getStoryData()).to.be.undefined;
            expect(h.index.hasDocument(storyUri)).to.be.false;
        });

        for (const [what, text, suppliesStoryData] of [
            ["", strayText, false],
            [" that supplies StoryData", strayStoryData, true],
        ] as const) {
            it(`should leave alone a non-project file${what} that's closed and reopened at once`, async () => {
                const h = await startWithBroken();
                if (suppliesStoryData) {
                    h.openDocs.delete(storyUri);
                    h.files.delete(storyUri);
                    await h.change(deleted(storyUri));
                }
                await h.openDoc(strayUri, text);
                await h.settle();
                await h.settle();
                expect(h.index.getStoryDataUri()).to.eql(
                    suppliesStoryData ? strayUri : storyUri,
                );
                h.counts.workspaceIndexes = 0;
                const problems = h.messages(strayUri);
                expect(problems).not.to.be.empty;

                await h.closeDoc(strayUri);
                await h.openDoc(strayUri, text);
                await h.settle();
                await h.settle();

                expect(h.index.hasDocument(strayUri)).to.be.true;
                expect(h.messages(strayUri)).to.eql(problems);
                expect(h.counts.workspaceIndexes).to.eql(0);
            });
        }

        it("should keep a file that's closed just after joining the project", async () => {
            const h = await startWithBroken();
            const newUri = "file:///new.tw";
            await h.openDoc(newUri, ":: Unsaved\n");
            h.files.set(newUri, ":: Saved\n");

            await h.tracker.handleWatchedFileChanges([created(newUri)]);
            await h.closeDoc(newUri);
            await h.settle();

            expect(h.index.getPassageNames()).to.include("Saved");
            expect(h.index.getPassageNames()).not.to.include("Unsaved");
        });

        it("should re-read a closed file that an unrelated search finds has joined the project", async () => {
            const h = await startWithBroken();
            h.files.set(strayUri, ":: Saved\n");
            await h.openDoc(strayUri, ":: Unsaved\n");

            await h.closeDoc(strayUri);
            h.ignored.delete(strayUri);
            await h.change(created("file:///new.tw"));

            expect(h.index.getPassageNames()).to.include("Saved");
            expect(h.index.getPassageNames()).not.to.include("Unsaved");
        });

        it("should do nothing when a file closes if resolving the file sets fails", async () => {
            const h = harness(
                {},
                {
                    findProjectFiles: async () => {
                        throw new Error("boom");
                    },
                },
            );
            await h.openDoc(strayUri, strayText);

            await h.closeDoc(strayUri);
            await h.settle();

            expect(h.index.hasDocument(strayUri)).to.be.true;
        });
    });

    describe("Searches What Work Again", () => {
        const closedUri = "file:///closed.tw";
        const strayUri = "file:///stray.txt";
        const openUri = "file:///open.tw";
        const openText = ":: Open\n[[Next]] <<print $gold>>\n";
        const created = (uri: string) => ({ uri, kind: "created" as const });
        const changed = (uri: string) => ({ uri, kind: "changed" as const });

        /**
         * Start with one open file and a search that may fail.
         *
         * StoryData is closed, since parsing it in an open file makes the
         * workspace get reindexed anyway.
         */
        const startProject = async (fails: boolean) => {
            const { ignored, search, findProjectFiles } = fakeSearch(
                () => h.files.keys(),
                [scriptUri],
            );
            search.fails = fails;
            const h = harness(
                {
                    [storyUri]: storyText,
                    [openUri]: openText,
                    [otherUri]: nextText,
                    [closedUri]: ":: Closed\n",
                    [scriptUri]: setsGold,
                },
                { findProjectFiles },
            );
            await h.openDoc(openUri, openText);
            await h.start();
            return { ...h, search, ignored };
        };
        type Harness = Awaited<ReturnType<typeof startProject>>;

        const events: [string, (h: Harness) => Promise<void>][] = [
            ["a Twee file is saved", (h) => h.change(changed(otherUri))],
            ["a .js file is saved", (h) => h.change(changed(scriptUri))],
            ["a file is created", (h) => h.change(created("file:///new.tw"))],
            ["a folder is created", (h) => h.change(created("file:///new"))],
            [
                "a document is closed",
                async (h) => {
                    await h.openDoc(strayUri, ":: Stray\n");
                    await h.closeDoc(strayUri);
                    await h.settle();
                },
            ],
        ];
        for (const [event, act] of events) {
            it(`should index the whole project if the first index's search failed, then ${event}`, async () => {
                const h = await startProject(true);
                const before = h.index.getPassageNames();

                h.search.fails = false;
                await act(h);

                expect([...before]).to.eql(["Open"]);
                expect(h.counts.workspaceIndexes).to.eql(1);
                expect(h.index.getPassageNames()).to.include.members([
                    "Open",
                    "Start",
                    "Next",
                    "Closed",
                ]);
                expect(h.messages(openUri)).to.eql([]);
            });
        }

        it("should index every file that joined the project if a later index's search failed, then a file is created", async () => {
            const h = await startProject(false);
            h.ignored.add(closedUri);
            h.queue.indexWorkspace();
            await h.drain();
            const excluded = h.index.hasDocument(closedUri);

            h.ignored.delete(closedUri);
            h.search.fails = true;
            h.queue.indexWorkspace();
            await h.drain();
            const afterFailure = h.index.hasDocument(closedUri);
            h.search.fails = false;
            await h.change(created("file:///new.txt"));

            expect([excluded, afterFailure]).to.eql([false, false]);
            expect(h.index.hasDocument(closedUri)).to.be.true;
        });

        it("should reindex after an index that stopped partway, once a file is created", async () => {
            const h = await startProject(false);
            h.files.set(closedUri, ":: Changed\n");
            onRead(h, closedUri, () => {
                throw new Error("boom");
            });
            h.queue.indexWorkspace();
            await h.drain();
            const afterFailure = h.index.getPassageNames();

            await h.change(created("file:///new.txt"));

            expect(afterFailure).to.include("Closed");
            expect(h.index.getPassageNames()).to.include("Changed");
        });

        it("should not reindex if the event's search fails too", async () => {
            const h = await startProject(true);

            await h.change(changed(otherUri));
            await h.change(created("file:///new.tw"));

            expect(h.counts.resolves).to.eql(2);
            expect(h.counts.workspaceIndexes).to.eql(0);
        });

        it("should reindex once per event that searches if the new index fails too", async () => {
            const h = await startProject(true);

            h.search.worksOnce = true; // For the event, but not the new index
            await h.change(changed(otherUri));
            await h.settle();
            const afterFirst = h.counts.workspaceIndexes;
            await h.change(changed(otherUri)); // This doesn't search
            const afterSave = h.counts.workspaceIndexes;
            h.search.worksOnce = true;
            await h.change(created("file:///new.tw"));

            expect([afterFirst, afterSave]).to.eql([1, 1]);
            expect(h.counts.workspaceIndexes).to.eql(2);
        });

        it("should not reindex again if the event's search ends while an index is running", async () => {
            const h = await startProject(true);
            h.search.fails = false;
            let whileRunning = false;
            onRead(h, storyUri, async () => {
                await h.tracker.handleWatchedFileChanges([
                    created("file:///new.txt"),
                ]);
                await fakeClock.tickAsync(uut.fileEventDebounceMs);
                whileRunning = h.queue.isWorkspaceIndexPending();
            });

            h.queue.indexWorkspace();
            await h.drain();

            expect(whileRunning).to.be.true;
            expect(h.counts.resolves).to.eql(2);
            expect(h.counts.workspaceIndexes).to.eql(1);
        });

        it("should not reindex for a search after an index that worked", async () => {
            const h = await startProject(false);

            await h.change(created("file:///new.tw"));

            expect(h.counts.resolves).to.eql(1);
            expect(h.counts.workspaceIndexes).to.eql(0);
        });
    });

    describe("Script Files on Disk", () => {
        const startWithScript = async (
            role: "story" | "included" = "story",
            open: Record<string, string> = { [storyUri]: goldStoryText },
        ) => {
            const h = harness(
                { [storyUri]: goldStoryText, [scriptUri]: setsGold },
                { open },
            );
            h.scripts[role].push(scriptUri);
            await h.start();
            return h;
        };

        it("should index a created matched .js file and add it to the selector", async () => {
            const h = harness(
                { [storyUri]: goldStoryText },
                { open: { [storyUri]: goldStoryText } },
            );
            await h.start();
            expect(h.neverSet(storyUri)).to.eql(1);

            h.files.set(scriptUri, setsGold);
            h.scripts.story.push(scriptUri);
            await h.tracker.handleWatchedFileChanges([
                { uri: scriptUri, kind: "created" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.index.getScriptFileRole(scriptUri)).to.eql("story-script");
            expect(h.registrations).to.eql([[scriptUri]]);
            expect(h.neverSet(storyUri)).to.eql(0);
        });

        it("should remove a deleted .js file's occurrences and update the selector", async () => {
            const h = await startWithScript();
            expect(h.neverSet(storyUri)).to.eql(0);

            h.files.delete(scriptUri);
            await h.tracker.handleWatchedFileChanges([
                { uri: scriptUri, kind: "deleted" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.index.isScriptFile(scriptUri)).to.be.false;
            expect(h.registrations).to.eql([[]]);
            expect(h.neverSet(storyUri)).to.eql(1);
        });

        it("should drop a deleted .js file's occurrences before the debounce fires", async () => {
            const h = await startWithScript();

            h.files.delete(scriptUri);
            await h.tracker.handleWatchedFileChanges([
                { uri: scriptUri, kind: "deleted" },
            ]);
            const tw = h.openDocs.get(storyUri)!;
            const edit = generateRenames(
                storyUri,
                tw.positionAt(tw.getText().indexOf("gold")),
                "silver",
                h.index,
            ) as { changes: Record<string, unknown[]> };

            expect(edit.changes[scriptUri]).to.be.undefined;
            expect(h.registrations).to.eql([]);
        });

        it("should still update the selector for a deleted .js file if re-resolving fails", async () => {
            let fail = false;
            const files: { tw: string[]; story: string[] } = {
                tw: [storyUri],
                story: [scriptUri],
            };
            const h = harness(
                { [storyUri]: goldStoryText, [scriptUri]: setsGold },
                {
                    open: { [storyUri]: goldStoryText },
                    findProjectFiles: async () => {
                        if (fail) throw new Error("boom");
                        return {
                            tweeFiles: files.tw,
                            storyScriptFiles: files.story,
                            includedScripts: [],
                            failedIncludeEntries: [],
                            missingSourcePaths: [],
                        };
                    },
                },
            );
            await h.start();
            fail = true;

            h.files.delete(scriptUri);
            await h.tracker.handleWatchedFileChanges([
                { uri: scriptUri, kind: "deleted" },
                { uri: "file:///new.tw", kind: "created" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.errors).to.have.length(1);
            expect(h.registrations).to.eql([[]]);
            expect(h.neverSet(storyUri)).to.eql(1);
        });

        it("should re-index a closed .js file changed on disk", async () => {
            const h = await startWithScript();

            h.files.set(scriptUri, "// nothing\n");
            await h.tracker.handleWatchedFileChanges([
                { uri: scriptUri, kind: "changed" },
            ]);

            expect(h.neverSet(storyUri)).to.eql(1);
            expect(h.registrations).to.eql([]);
        });

        it("should re-parse a file that moves from included script to story script", async () => {
            const h = await startWithScript("included");
            expect(h.index.getScriptFileRole(scriptUri)).to.eql(
                "included-script",
            );

            h.scripts.included.length = 0;
            h.scripts.story.push(scriptUri);
            await h.tracker.handleWatchedFileChanges([
                { uri: "file:///other.js", kind: "created" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.index.getScriptFileRole(scriptUri)).to.eql("story-script");
            expect(h.registrations).to.eql([]);
        });

        it("should re-resolve once for a burst of .js creates", async () => {
            const h = await startWithScript();

            for (const name of ["a", "b", "c"]) {
                await h.tracker.handleWatchedFileChanges([
                    { uri: `file:///${name}.js`, kind: "created" },
                ]);
            }
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.counts.resolves).to.eql(1);
        });

        it("should ignore .js files outside the resolved sets", async () => {
            const h = await startWithScript();
            const vendorUri = "file:///vendor.js";
            h.files.set(vendorUri, setsGold);

            await h.tracker.handleWatchedFileChanges([
                { uri: vendorUri, kind: "created" },
                { uri: vendorUri, kind: "changed" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.index.isScriptFile(vendorUri)).to.be.false;
            expect(h.registrations).to.eql([]);
        });

        it("should restore the on-disk contents when an edited but unsaved .js buffer closes", async () => {
            const h = await startWithScript();
            const edited = TextDocument.create(
                scriptUri,
                "javascript",
                2,
                "// nothing\n",
            );
            updateScriptFileIndex(
                edited,
                "story-script",
                ParseLevel.Full,
                h.index,
            );
            await h.refreshDiagnostics();
            expect(h.neverSet(storyUri)).to.eql(1);

            await h.tracker.handleDocumentClosed(scriptUri);

            expect(h.neverSet(storyUri)).to.eql(0);
        });
    });

    it("should pass on the paths that the client couldn't resolve", async () => {
        const failedIncludeEntries = [
            { entry: "scirpts", missing: true, reason: "boom" },
        ];
        const missingSourcePaths = ["srcc"];
        const { tracker } = build({
            findProjectFiles: async () => ({
                tweeFiles: [],
                storyScriptFiles: [],
                includedScripts: [],
                failedIncludeEntries,
                missingSourcePaths,
            }),
        });

        const files = await tracker.fetchScannableFileSets();

        expect(files.failedIncludeEntries).to.eql(failedIncludeEntries);
        expect(files.missingSourcePaths).to.eql(missingSourcePaths);
    });

    describe("Oversized Script Files", () => {
        const bigUri = "file:///big.js";
        const startWithBigScript = async (size: number) => {
            const h = harness(
                { [storyUri]: goldStoryText, [bigUri]: setsGold },
                { open: { [storyUri]: goldStoryText } },
            );
            h.sizes.set(bigUri, size);
            h.scripts.story.push(bigUri);
            await h.start();
            return h;
        };

        it("should skip a file over 5 MB with one output line and one warning", async () => {
            const h = await startWithBigScript(uut.maxScriptFileBytes + 1);

            expect(h.index.isScriptFile(bigUri)).to.be.false;
            expect(h.neverSet(storyUri)).to.eql(1);
            expect(h.logs).to.have.length(1);
            expect(h.logs[0]).to.include("big.js");
            expect(h.warnings).to.have.length(1);
        });

        it("should index a file at the limit", async () => {
            const h = await startWithBigScript(uut.maxScriptFileBytes);

            expect(h.index.getScriptFileRole(bigUri)).to.eql("story-script");
            expect(h.logs).to.eql([]);
            expect(h.warnings).to.eql([]);
        });

        it("should log a second oversized file without a second warning", async () => {
            const h = await startWithBigScript(uut.maxScriptFileBytes + 1);
            const secondUri = "file:///second.js";
            h.files.set(secondUri, setsGold);
            h.sizes.set(secondUri, uut.maxScriptFileBytes + 1);
            h.scripts.story.push(secondUri);

            await h.tracker.handleWatchedFileChanges([
                { uri: secondUri, kind: "created" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.index.isScriptFile(secondUri)).to.be.false;
            expect(h.registrations.flat()).not.to.include(secondUri);
            expect(h.logs).to.have.length(2);
            expect(h.logs[1]).to.include("second.js");
            expect(h.warnings).to.have.length(1);
        });

        it("should explain the skip and how to silence it in the warning", async () => {
            const h = await startWithBigScript(uut.maxScriptFileBytes + 1);

            expect(h.warnings[0]).to.include("wasn't scanned");
            expect(h.warnings[0]).to.include("Rename and reference finding");
            expect(h.warnings[0]).to.include("ignores");
        });

        it("should drop a file that grows past the limit on disk", async () => {
            const h = await startWithBigScript(1);

            h.sizes.set(bigUri, uut.maxScriptFileBytes + 1);
            await h.tracker.handleWatchedFileChanges([
                { uri: bigUri, kind: "changed" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.index.isScriptFile(bigUri)).to.be.false;
            expect(h.registrations).to.eql([[]]);
            expect(h.neverSet(storyUri)).to.eql(1);
            expect(h.warnings).to.have.length(1);
        });

        it("should drop an open file that grows past the limit on disk", async () => {
            const h = await startWithBigScript(1);
            h.openDocs.set(bigUri, twee(bigUri, setsGold));

            h.sizes.set(bigUri, uut.maxScriptFileBytes + 1);
            await h.tracker.handleWatchedFileChanges([
                { uri: bigUri, kind: "changed" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.index.isScriptFile(bigUri)).to.be.false;
            expect(h.registrations).to.eql([[]]);
        });

        it("should not index a file that grew past the limit when its buffer closes", async () => {
            const h = await startWithBigScript(1);

            h.sizes.set(bigUri, uut.maxScriptFileBytes + 1);
            await h.tracker.handleDocumentClosed(bigUri);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.index.isScriptFile(bigUri)).to.be.false;
            expect(h.registrations).to.eql([[]]);
        });

        it("should index a skipped file that shrinks under the limit on disk", async () => {
            const h = await startWithBigScript(uut.maxScriptFileBytes + 1);

            h.sizes.set(bigUri, 1);
            await h.tracker.handleWatchedFileChanges([
                { uri: bigUri, kind: "changed" },
            ]);
            await fakeClock.tickAsync(uut.fileEventDebounceMs);

            expect(h.index.getScriptFileRole(bigUri)).to.eql("story-script");
            expect(h.registrations).to.eql([[bigUri]]);
            expect(h.neverSet(storyUri)).to.eql(0);
        });
    });

    describe("Files That Change While They're Being Read", () => {
        const openText = storyText.replace(
            "[[Next]]",
            "[[New]] <<print $gold>>",
        );
        const editorText = ":: Extra\nhi\n\n:: New\n";
        const setsCopper = "State.variables.copper = 1;\n";
        const changed = (uri: string) => ({ uri, kind: "changed" as const });

        /** Change a closed file on disk, and do something while it's being read. */
        const changeDuringRead = async (
            uri: string,
            onDisk: string,
            action: (h: Harness) => unknown,
        ) => {
            const h = harness(
                {
                    [storyUri]: openText,
                    [otherUri]: ":: Old\n",
                    [scriptUri]: setsCopper,
                    [otherScriptUri]: setsCopper,
                },
                { open: { [storyUri]: openText } },
            );
            h.scripts.story.push(scriptUri, otherScriptUri);
            await h.start();
            h.files.set(uri, onDisk);
            onRead(h, uri, () => action(h));
            await h.change(changed(uri));
            return h;
        };
        const changeScriptDuringRead = (action: (h: Harness) => unknown) =>
            changeDuringRead(scriptUri, setsSilver, action);

        it("should keep the editor's passages when a Twee file is opened", async () => {
            const h = await changeDuringRead(otherUri, ":: Disk\n", (h) =>
                h.openDoc(otherUri, editorText),
            );

            expect(h.index.getPassageNames()).to.have.members([
                "StoryData",
                "Start",
                "Extra",
                "New",
            ]);
            expect(h.missingPassages(storyUri)).to.eql(0);
        });

        it("should rename the right characters when a Twee file is opened", async () => {
            const h = await changeDuringRead(otherUri, ":: New\n", (h) =>
                h.openDoc(otherUri, editorText),
            );

            const story = h.openDocs.get(storyUri)!;
            const edit = generateRenames(
                storyUri,
                story.positionAt(story.getText().indexOf("New")),
                "Cellar",
                h.index,
            ) as WorkspaceEdit;

            expect(
                TextDocument.applyEdits(
                    h.openDocs.get(otherUri)!,
                    edit.changes![otherUri],
                ),
            ).to.eql(":: Extra\nhi\n\n:: Cellar\n");
        });

        for (const [how, saved, expected] of [
            ["saved", true, "New"],
            ["unsaved", false, "Disk"],
        ] as const) {
            it(`should index a Twee file from disk when it's opened, edited and closed ${how}`, async () => {
                const h = await changeDuringRead(
                    otherUri,
                    ":: Disk\n",
                    async (h) => {
                        await h.openDoc(otherUri, ":: Disk\n");
                        h.edit(otherUri, ":: New\n");
                        if (saved) h.files.set(otherUri, ":: New\n");
                        await h.closeDoc(otherUri);
                    },
                );

                expect(h.index.getPassageNames()).to.have.members([
                    "StoryData",
                    "Start",
                    expected,
                ]);
            });
        }

        const scriptCases: [
            how: string,
            action: (h: Harness) => Promise<void>,
            variables?: string[],
        ][] = [
            [
                "use the editor's text when it's opened",
                async (h) => {
                    h.edit(scriptUri, setsGold);
                    // Index the editor's text before the read finishes
                    await fakeClock.tickAsync(uut.scriptReparseDebounceMs);
                },
                ["$gold"],
            ],
            [
                "use the newer text when it changes again",
                async (h) => {
                    h.files.set(scriptUri, setsGold);
                    await h.change(changed(scriptUri));
                },
                ["$gold"],
            ],
            [
                "use the newer text when it's opened, saved and closed",
                async (h) => {
                    h.edit(scriptUri, setsGold);
                    await fakeClock.tickAsync(uut.scriptReparseDebounceMs);
                    h.files.set(scriptUri, setsGold);
                    await h.closeDoc(scriptUri);
                },
                ["$gold"],
            ],
            [
                "use the newer text when it's deleted and recreated before a workspace reindex",
                async (h) => {
                    h.files.set(scriptUri, setsGold);
                    await h.tracker.handleWatchedFileChanges([
                        { uri: scriptUri, kind: "deleted" },
                        { uri: scriptUri, kind: "created" },
                    ]);
                    h.queue.indexWorkspace();
                    await h.drain();
                },
                ["$gold"],
            ],
            [
                "use the newer text when workspace reindexes drop it and add it back",
                async (h) => {
                    h.scripts.story.shift();
                    h.queue.indexWorkspace();
                    await h.drain();
                    h.files.set(scriptUri, setsGold);
                    h.scripts.story.push(scriptUri);
                    h.queue.indexWorkspace();
                    await h.drain();
                },
                ["$gold"],
            ],
            [
                "leave it out when it's deleted",
                async (h) => {
                    h.files.delete(scriptUri);
                    await h.change({ uri: scriptUri, kind: "deleted" });
                },
            ],
            [
                "leave it out when it leaves the project",
                async (h) => {
                    h.scripts.story.shift();
                    h.files.set("file:///new.tw", ":: New\n");
                    await h.change({ uri: "file:///new.tw", kind: "created" });
                },
            ],
        ];
        for (const [how, action, variables] of scriptCases) {
            it(`should ${how} (.js file)`, async () => {
                const h = await changeScriptDuringRead(action);

                expect(variablesSet(h, scriptUri)).to.eql(variables);
                const isIndexed = variables !== undefined;
                expect(h.index.isScriptFile(scriptUri)).to.eql(isIndexed);
                expect(h.neverSet(storyUri)).to.eql(isIndexed ? 0 : 1);
            });
        }

        it("should leave the index alone when a .js file changes again but can't be reread", async () => {
            const h = await changeScriptDuringRead(async (h) => {
                h.files.delete(scriptUri);
                await h.change(changed(scriptUri));
            });

            expect(variablesSet(h, scriptUri)).to.eql(["$copper"]);
            expect(h.counts.revalidations).to.eql(0);
        });

        it("should use a .js file's new role when that changes", async () => {
            const h = await changeScriptDuringRead(async (h) => {
                h.scripts.story.shift();
                h.scripts.included.push(scriptUri);
                h.queue.indexWorkspace();
                await h.drain();
            });

            expect(h.index.getScriptFileRole(scriptUri)).to.eql(
                "included-script",
            );
            expect(variablesSet(h, scriptUri)).to.eql(["$silver"]);
        });

        it("should still use a .js file's text when a different one changes", async () => {
            const h = await changeScriptDuringRead(async (h) => {
                h.files.set(otherScriptUri, setsGold);
                await h.change(changed(otherScriptUri));
            });

            expect(variablesSet(h, scriptUri)).to.eql(["$silver"]);
            expect(variablesSet(h, otherScriptUri)).to.eql(["$gold"]);
        });
    });

    describe("Open Script File/Buffer Handling", () => {
        const jsDoc = TextDocument.create("file:///a.js", "javascript", 1, "x");
        /** Resolve the buffer's file as a story script file. */
        const resolveAsStoryScript = (tracker: uut.WorkspaceFileTracker) =>
            tracker.setFileSets({
                tweeFiles: [storyUri],
                storyScriptFiles: [jsDoc.uri],
                includedScripts: [],
                failedIncludeEntries: [],
                missingSourcePaths: [],
            });

        it("should combine a bunch of script file edits into one re-parse after the debounce", () => {
            const { tracker, calls } = build();
            resolveAsStoryScript(tracker);

            tracker.handleScriptFileChange(jsDoc);
            fakeClock.tick(uut.scriptReparseDebounceMs - 1);
            tracker.handleScriptFileChange(jsDoc);
            fakeClock.tick(uut.scriptReparseDebounceMs - 1);
            tracker.handleScriptFileChange(jsDoc);
            fakeClock.tick(uut.scriptReparseDebounceMs - 1);
            expect(calls).to.eql([]);
            fakeClock.tick(1);

            expect(calls).to.eql(["script:file:///a.js", "revalidate"]);
        });

        it("should flush pending script files synchronously", () => {
            const { tracker, calls } = build();
            resolveAsStoryScript(tracker);

            tracker.handleScriptFileChange(jsDoc);
            tracker.indexPendingScripts();
            fakeClock.runAll();

            expect(calls).to.eql(["script:file:///a.js", "revalidate"]);
        });

        it("should do nothing when indexing with nothing pending", () => {
            const { tracker, calls } = build();

            tracker.indexPendingScripts();

            expect(calls).to.eql([]);
        });

        it("should rename using a buffer edited before the debounce fires", () => {
            const index = new Index();
            const { tracker } = build({
                index,
                indexScriptFile: (d, role) =>
                    updateScriptFileIndex(d, role, ParseLevel.Full, index),
            });
            resolveAsStoryScript(tracker);
            const tw = TextDocument.create(
                "file:///story.tw",
                "twee3",
                1,
                ':: StoryData\n{"ifid": "x", "format": "SugarCube", "format-version": "2.36.1"}\n\n' +
                    ":: Start\n<<print $gold>>\n",
            );
            updateProjectIndex(tw, ParseLevel.Full, index);
            updateScriptFileIndex(
                TextDocument.create(
                    jsDoc.uri,
                    "javascript",
                    1,
                    "State.variables.gold = 1;\n",
                ),
                "story-script",
                ParseLevel.Full,
                index,
            );

            tracker.handleScriptFileChange(
                TextDocument.create(
                    jsDoc.uri,
                    "javascript",
                    2,
                    "State.variables.gold = 1;\nState.variables.gold += 2;\n",
                ),
            );
            // What the server's request handlers do before answering
            tracker.indexPendingScripts();
            const edit = generateRenames(
                tw.uri,
                tw.positionAt(tw.getText().indexOf("gold")),
                "silver",
                index,
            );

            expect(
                (edit as { changes: Record<string, unknown[]> }).changes[
                    jsDoc.uri
                ],
            ).to.have.length(2);
        });
    });
});
