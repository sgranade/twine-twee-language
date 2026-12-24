import "mocha";
import { expect } from "chai";
import * as sinon from "sinon";
import { Diagnostic, WorkspaceEdit } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { DiagnosticCodes, ProjectFiles } from "@tt3/shared";
import { generateHover } from "../hover";
import { updateProjectIndex, updateScriptFileIndex } from "../indexer";
import { IndexingQueue } from "../indexing-queue";
import { MacroConfigLoader } from "../macro-config-loader";
import { ParseLevel } from "../parser-types";
import { getSugarCubeMacroInfo } from "../passage-text-parsers/sugarcube";
import { removeCustomMacroDocument } from "../passage-text-parsers/sugarcube/macros";
import { Index } from "../project-index";
import { generateRenames } from "../renames";
import { generateDiagnostics } from "../validator";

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
        },
        findProjectFiles: async () => ({
            tweeFiles: [storyUri, otherUri, "file:///new.tw"],
            storyScriptFiles: [],
            includedScripts: [],
        }),
        isOpen: () => false,
        openTweeUris: () => [],
        updateMacroConfigs: async (changed, deleted) =>
            void calls.push(`macros:${changed}:${deleted}`),
        logError: (message) => void calls.push(`error:${message}`),
        indexScriptFile: (doc) => void calls.push(`script:${doc.uri}`),
        readDocument: async (uri) => twee(uri, ""),
        scriptFilesChanged: (uris) => void calls.push(`files:${uris}`),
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
        });
    }
    return { tracker, calls, queued, index };
}

/**
 * A tracker wired to a real indexing queue and index over a fake disk so's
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
    const diagnostics = new Map<string, Diagnostic[]>();
    const counts = { resolves: 0, workspaceIndexes: 0, revalidations: 0 };
    const missingPassageHistory: number[] = [];
    const errors: string[] = [];
    /** Names in each macro list sent to the client. */
    const macroLists: string[][] = [];
    /** Files parsed in full, in order. */
    const parsed: string[] = [];
    /** On-disk sizes that override the length of a file's text. */
    const sizes = new Map<string, number>();
    const logs: string[] = [];
    const warnings: string[] = [];
    const exists = (uris: string[]) => uris.filter((u) => files.has(u));
    const resolve =
        findProjectFiles ??
        (async () => ({
            tweeFiles: [...files.keys()].filter((uri) => uri.endsWith(".tw")),
            storyScriptFiles: exists(scripts.story),
            includedScripts: exists(scripts.included),
        }));
    const countedResolve = () => {
        counts.resolves++;
        return resolve();
    };
    const validate = async (doc: TextDocument) =>
        void diagnostics.set(doc.uri, await generateDiagnostics(doc, index));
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
    const readDocument = async (uri: string) => {
        const text = files.get(uri);
        return (
            openDocs.get(uri) ??
            (text === undefined ? undefined : twee(uri, text))
        );
    };
    const configLoader = new MacroConfigLoader({
        readFile: async (uri) => {
            const text = files.get(uri);
            return text === undefined ? undefined : twee(uri, text);
        },
        sendDiagnostics: (uri, sent) => void diagnostics.set(uri, sent),
        macrosChanged: () =>
            void macroLists.push(getSugarCubeMacroInfo().map((m) => m.name)),
        logError: (message) => void errors.push(message),
    });
    const updateMacroConfigs = (changed: string[], deleted?: string[]) =>
        configLoader.update(changed, deleted);
    let tracker: uut.WorkspaceFileTracker;
    const queue: IndexingQueue = new IndexingQueue({
        index,
        getOpenDocument: (uri) => openDocs.get(uri),
        getAllOpenDocuments: () => [...openDocs.values()],
        readDocument,
        findProjectFiles: () => tracker.fetchScannableFileSets(),
        findFiles: async () =>
            [...files.keys()].filter((uri) => uri.includes(".twee-config.")),
        indexStoryData: (doc) =>
            updateProjectIndex(doc, ParseLevel.StoryData, index),
        indexScriptFile: (doc, role) =>
            updateScriptFileIndex(doc, role, ParseLevel.Full, index),
        parseDocument: async (doc, level) => {
            parsed.push(doc.uri);
            updateProjectIndex(doc, level, index);
        },
        validateDocument: validate,
        sendDecorationRanges: noop,
        onStoryFormatChange: ({ format }) => {
            if (format === "SugarCube") queue.indexSugarCubeMacros();
        },
        reindexTweeFiles: () => tracker.reindexTweeFiles(),
        updateMacroConfigs,
        fileSetsResolved: (sets) => tracker.setFileSets(sets),
        refreshDiagnostics,
        indexingStarted: () => void counts.workspaceIndexes++,
        indexingComplete: noop,
        logError: noop,
    });
    tracker = new uut.WorkspaceFileTracker({
        index,
        queue,
        findProjectFiles: countedResolve,
        isOpen: (uri) => openDocs.has(uri),
        openTweeUris: () =>
            [...openDocs.keys()].filter((uri) => !index.isScriptFile(uri)),
        updateMacroConfigs,
        logError: (message) => void errors.push(message),
        indexScriptFile: (doc, role) =>
            updateScriptFileIndex(doc, role, ParseLevel.Full, index),
        readDocument,
        scriptFilesChanged: (uris) => void registrations.push(uris),
        refreshDiagnostics,
        stat: async (uri) => ({
            size: sizes.get(uri) ?? files.get(uri)?.length ?? 0,
        }),
        log: (message) => void logs.push(message),
        showWarning: (message) => void warnings.push(message),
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
        counts.workspaceIndexes = 0;
        counts.revalidations = 0;
        missingPassageHistory.length = 0;
        macroLists.length = 0;
        parsed.length = 0;
    };
    /** Send watched-file events, then wait out the debounce and the queue. */
    const change = async (...changes: uut.WatchedFileChange[]) => {
        await tracker.handleWatchedFileChanges(changes);
        await fakeClock.tickAsync(uut.fileEventDebounceMs);
        await drain();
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
        messages,
        macroLists,
        parsed,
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

const storyText =
    ':: StoryData\n{"ifid": "x", "format": "SugarCube", "format-version": "2.36.1"}\n\n:: Start\n[[Next]]\n';
const nextText = ":: Next\nHello\n";
const goldStoryText =
    ':: StoryData\n{"ifid": "x", "format": "SugarCube", "format-version": "2.36.1"}\n\n:: Start\n<<print $gold>>\n';
const scriptUri = "file:///s.js";
const setsGold = "State.variables.gold = 1;\n";

describe("Workspace File Tracker", () => {
    beforeEach(() => {
        fakeClock = sinon.useFakeTimers();
    });

    afterEach(() => {
        fakeClock.restore();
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
                updateMacroConfigs: async (changed, deleted) => {
                    await Promise.resolve();
                    calls.push(
                        `macros:${changed}:${deleted}, ${queued.length} queued`,
                    );
                },
            });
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
                expect(h.parsed).to.eql([storyUri, otherUri]);
                h.queue.indexSugarCubeMacros();
                alsoRequest(h.queue);
                await h.drain();

                expect(h.messages(otherUri).join()).to.include(notANumber);
            });
        }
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

    describe("Open Script File/Buffer Handling", () => {
        const jsDoc = TextDocument.create("file:///a.js", "javascript", 1, "x");
        /** Resolve the buffer's file as a story script file. */
        const resolveAsStoryScript = (tracker: uut.WorkspaceFileTracker) =>
            tracker.setFileSets({
                tweeFiles: [storyUri],
                storyScriptFiles: [jsDoc.uri],
                includedScripts: [],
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
