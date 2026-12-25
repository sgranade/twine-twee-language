import "mocha";
import { expect } from "chai";
import { Diagnostic } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { DiagnosticCodes } from "@tt3/shared";
import { rethrowException } from "../exceptions";
import { updateProjectIndex } from "../indexer";
import { ParseLevel } from "../parser-types";
import { Index } from "../project-index";

import { buildDocument } from "./builders";
import * as uut from "../twee-diagnostics-publisher";

const uri = "file:///t.tw";
const broken = ":: Start\n[[Missing]]\n";
const fixed = ":: Start\nHello\n";

function harness() {
    const h = {
        index: new Index(),
        open: new Map<string, TextDocument>(),
        project: new Set([uri]),
        held: false,
        published: [] as { uri: string; diagnostics: Diagnostic[] }[],
        publisher: undefined as unknown as uut.TweeDiagnosticsPublisher,
        /** Index a file and start validating it. */
        validate(content: string, open = false) {
            const doc = buildDocument({ uri, content });
            if (open) h.open.set(uri, doc);
            updateProjectIndex(doc, ParseLevel.Full, h.index);
            return h.publisher.validate(doc);
        },
    };
    // Links are only checked when there's a story format
    h.index.setStoryData(
        {
            ifid: "x",
            storyFormat: { format: "Chapbook", formatVersion: "2.0.0" },
        },
        "story-data-uri",
    );
    h.publisher = new uut.TweeDiagnosticsPublisher({
        index: h.index,
        getOpenDocument: (uri) => h.open.get(uri),
        mayBeInProject: (uri) => h.project.has(uri),
        isHeld: () => h.held,
        sendDiagnostics: (uri, diagnostics) =>
            h.published.push({ uri, diagnostics }),
        fileValidated: () => {},
        reportException: rethrowException,
    });
    return h;
}

describe("Twee Diagnostics Publisher", () => {
    it("should publish a file's diagnostics", async () => {
        const h = harness();

        await h.validate(broken);
        const result = h.published.map((p) => [
            p.uri,
            p.diagnostics.map((d) => d.code),
        ]);

        expect(result).to.eql([[uri, [DiagnosticCodes.MissingPassage]]]);
    });

    it("should clear a closed file's diagnostics once when it leaves the project", async () => {
        const h = harness();
        await h.validate(broken);
        h.published = [];
        h.project.clear();

        h.publisher.clearRemovedTweeDiagnostics();
        h.publisher.clearRemovedTweeDiagnostics();
        const result = h.published;

        expect(result).to.eql([{ uri, diagnostics: [] }]);
    });

    it("should send nothing when clearing a file whose problems were fixed", async () => {
        const h = harness();
        await h.validate(broken);
        await h.validate(fixed);
        h.published = [];
        h.project.clear();

        h.publisher.clearRemovedTweeDiagnostics();
        const result = h.published;

        expect(result).to.be.empty;
    });

    for (const [where, open, inProject] of [
        ["open but not in the project", true, false],
        ["closed but in the project", false, true],
    ] as const) {
        it(`should publish and keep diagnostics for a file that's ${where}`, async () => {
            const h = harness();
            if (!inProject) h.project.clear();

            await h.validate(broken, open);
            h.publisher.clearRemovedTweeDiagnostics();
            const result = h.published.map((p) => p.diagnostics.length);

            expect(result).to.eql([1]);
        });
    }

    it("should drop a running validation's results if its file leaves the project", async () => {
        const h = harness();

        const validation = h.validate(broken);
        h.project.clear();
        await validation;
        const result = h.published;

        expect(result).to.be.empty;
    });

    it("should send a file's diagnostics only when they've changed", async () => {
        const h = harness();

        await h.validate(fixed);
        await h.validate(broken);
        await h.validate(broken);
        await h.validate(fixed);
        await h.validate(fixed);
        const result = h.published.map((p) => p.diagnostics.length);

        expect(result).to.eql([1, 0]);
    });

    it("should drop an older validation that finishes after a newer one", async () => {
        const h = harness();

        // Embedded documents, such as this JSON, are slow to validate
        const slow = h.validate(
            `${broken}\n:: StoryData\n{"ifid": 1, "format": "Chapbook"}\n`,
        );
        const fast = h.validate(fixed);
        await Promise.all([slow, fast]);
        const result = h.published;

        expect(result).to.be.empty;
    });

    it("should ignore a closed file's text once the file is open", async () => {
        const h = harness();
        const fromDisk = buildDocument({ uri, content: fixed });
        await h.validate(broken, true);
        h.published = [];

        await h.publisher.validate(fromDisk);
        const result = h.published;

        expect(result).to.be.empty;
    });

    it("should publish nothing while held, then publish as usual", async () => {
        const h = harness();
        h.held = true;

        await h.validate(broken);
        const whileHeld = [...h.published];
        h.held = false;
        await h.validate(broken);
        const afterwards = h.published.map((p) => p.diagnostics.length);

        expect(whileHeld).to.be.empty;
        expect(afterwards).to.eql([1]);
    });
});
