import "mocha";
import { expect } from "chai";
import * as sinon from "sinon";

import { ProjectFiles } from "@tt3/shared";
import { IndexingQueue } from "../indexing-queue";
import { Index } from "../project-index";

import { buildDocument } from "./builders";
import * as uut from "../first-index-gate";

const stillIndexing = "Still indexing the project. Try again in a moment.";
const failed =
    "The project couldn't be indexed so nothing can be renamed. Run the Reindex Project command to try again.";

const files: ProjectFiles = {
    tweeFiles: ["file:///a.tw"],
    storyScriptFiles: [],
    includedScripts: [],
    failedIncludeEntries: [],
    missingSourcePaths: [],
};
const boom = async () => {
    throw new Error("boom");
};

/** A gate driven by a real indexing queue. */
function harness() {
    const h = {
        /** How the next workspace index finds files. */
        findProjectFiles: async () => files,
        /** How the next workspace index reads files. */
        readDocument: async (uri: string) => buildDocument({ uri }),
        /** Whether diagnostics were held at each refresh and validation. */
        events: [] as [string, boolean][],
        queue: undefined as unknown as IndexingQueue,
        gate: undefined as unknown as uut.FirstIndexGate,
        refusal: () => h.gate.getRenameRefusal()?.message,
        async indexWorkspace() {
            h.queue.indexWorkspace();
            clock.tick(1000);
            await h.queue.run();
        },
    };
    h.queue = new IndexingQueue({
        index: new Index(),
        getOpenDocument: () => undefined,
        getAllOpenDocuments: () => [],
        mayBeInProject: () => true,
        getScriptFileRole: () => undefined,
        readDocument: (uri) => h.readDocument(uri),
        findProjectFiles: () => h.findProjectFiles(),
        indexStoryData: () => {},
        indexScriptFile: () => {},
        indexTweeFile: () => {},
        parseDocument: async () => {},
        validateDocument: async () =>
            void h.events.push(["validate", h.gate.isHoldingDiagnostics()]),
        sendDecorationRanges: () => {},
        indexReplaced: () => h.gate.indexReplaced(),
        onStoryFormatMissing: () => {},
        reindexTweeFiles: () => {},
        loadAllMacroConfigs: async () => true,
        fileSetsResolved: () => {},
        refreshDiagnostics: async () => {},
        indexingStarted: () => {},
        indexingComplete: () => h.gate.indexingComplete(),
        authorReindexFailed: () => {},
        warnOfMissingPaths: () => {},
        log: () => {},
        logError: () => {},
    });
    h.gate = new uut.FirstIndexGate({
        isWorkspaceIndexPending: () => h.queue.isWorkspaceIndexPending(),
        refreshDiagnostics: async () =>
            void h.events.push(["refresh", h.gate.isHoldingDiagnostics()]),
    });
    return h;
}

let clock: sinon.SinonFakeTimers;

describe("First Index Gate", () => {
    beforeEach(() => {
        clock = sinon.useFakeTimers({ now: 1000 });
    });

    afterEach(() => {
        clock.restore();
    });

    it("should hold diagnostics and refuse renames until the first index is swapped in", async () => {
        const h = harness();
        let whileReading: unknown;
        h.readDocument = async (uri) => {
            whileReading ??= [h.gate.isHoldingDiagnostics(), h.refusal()];
            return buildDocument({ uri });
        };

        h.queue.indexWorkspace();
        const before = [h.gate.isHoldingDiagnostics(), h.refusal()];
        await h.queue.run();
        const after = [h.gate.isHoldingDiagnostics(), h.refusal()];

        expect(before).to.eql([true, stillIndexing]);
        expect(whileReading).to.eql([true, stillIndexing]);
        expect(after).to.eql([false, undefined]);
        expect(h.events).to.eql([
            ["refresh", false],
            ["validate", false],
        ]);
    });

    for (const [where, failure] of [
        ["in the search", { findProjectFiles: boom }],
        ["partway through", { readDocument: boom }],
    ] as const) {
        it(`should release diagnostics but refuse renames if the first index fails ${where}`, async () => {
            const h = harness();
            Object.assign(h, failure);

            await h.indexWorkspace();
            const result = [h.gate.isHoldingDiagnostics(), h.refusal()];

            expect(result).to.eql([false, failed]);
            expect(h.events).to.eql([["refresh", false]]);
        });
    }

    it("should allow renames once an index succeeds after a failed one", async () => {
        const h = harness();
        h.findProjectFiles = boom;
        await h.indexWorkspace();
        const during: unknown[] = [];
        h.findProjectFiles = async () => {
            during.push([h.gate.isHoldingDiagnostics(), h.refusal()]);
            return files;
        };

        h.queue.indexWorkspace();
        const requested = h.refusal();
        await h.indexWorkspace();
        const result = h.refusal();

        expect(requested).to.equal(stillIndexing);
        expect(during).to.eql([[false, stillIndexing]]);
        expect(result).to.be.undefined;
    });

    it("should hold nothing and refresh only once across later indexes, even failed ones", async () => {
        const h = harness();
        await h.indexWorkspace();
        h.events = [];
        h.findProjectFiles = boom;

        h.queue.indexWorkspace();
        const requested = [h.gate.isHoldingDiagnostics(), h.refusal()];
        await h.indexWorkspace();
        const result = [h.gate.isHoldingDiagnostics(), h.refusal()];

        expect(requested).to.eql([false, undefined]);
        expect(result).to.eql([false, undefined]);
        expect(h.events).to.be.empty;
    });
});
