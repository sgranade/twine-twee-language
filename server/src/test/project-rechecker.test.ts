import "mocha";
import { expect } from "chai";
import * as sinon from "sinon";
import { TextDocument } from "vscode-languageserver-textdocument";

import { DiagnosticCodes } from "@tt3/shared";
import { rethrowException } from "../exceptions";
import { updateProjectIndex, updateScriptFileIndex } from "../indexer";
import { ParseLevel } from "../parser-types";
import { Index } from "../project-index";
import { TweeDiagnosticsPublisher } from "../twee-diagnostics-publisher";

import { buildDocument } from "./builders";
import * as uut from "../project-rechecker";

const formatUri = "file:///format.tw";
const passagesUri = "file:///passages.tw";
const linkUri = "file:///link.tw";
const scriptUri = "file:///s.js";

const { MissingPassage, VariableNeverSet } = DiagnosticCodes;

let clock: sinon.SinonFakeTimers;

/**
 * A rechecker wired to a real index and publisher over a fake disk, just after
 * a workspace index.
 */
async function harness(
    disk: Record<string, string>,
    {
        open = [],
        format = "SugarCube",
        formatVersion = "2.36.1",
    }: { open?: string[]; format?: string; formatVersion?: string } = {},
) {
    const files = new Map(Object.entries(disk));
    const openDocs = new Map<string, TextDocument>();
    const index = new Index();
    index.setStoryData(
        { ifid: "x", storyFormat: { format, formatVersion } },
        formatUri,
    );
    /** The codes of the problems showing in each file. */
    const showing = new Map<string, unknown[]>();
    const h = {
        files,
        openDocs,
        index,
        /** Files sent diagnostics, in order. */
        sent: [] as string[],
        /** Closed files that rechecks have read, in order. */
        reads: [] as string[],
        /** Files that can't be read. */
        unreadable: new Set<string>(),
        held: false,
        indexPending: false,
        /** Lets a test act while a recheck reads a file, before the read ends. */
        duringRead: async (_uri: string) => {},
        /** Lets a test act when a recheck lets the server handle other messages. */
        duringYield: () => {},
        rechecker: undefined as unknown as uut.ProjectRechecker,
        problems: (uri: string) => showing.get(uri) ?? [],
        /** Index and validate a file, as the server does when it changes. */
        async update(doc: TextDocument) {
            if (doc.uri.endsWith(".js")) {
                updateScriptFileIndex(
                    doc,
                    "story-script",
                    ParseLevel.Full,
                    index,
                );
                h.rechecker.fileIndexed(doc.uri);
            } else {
                updateProjectIndex(doc, ParseLevel.Full, index);
                h.rechecker.fileIndexed(doc.uri);
                await publisher.validate(doc);
            }
        },
        /** Edit a document, opening it if it isn't open. */
        edit(uri: string, content: string) {
            const doc = openDocs.get(uri) ?? buildDocument({ uri });
            TextDocument.update(doc, [{ text: content }], doc.version + 1);
            openDocs.set(uri, doc);
            return h.update(doc);
        },
        /** Change or create a closed file. */
        async write(uri: string, content: string) {
            files.set(uri, content);
            await h.update(buildDocument({ uri, content }));
        },
        /** Delete a closed file. */
        remove(uri: string) {
            files.delete(uri);
            index.removeDocument(uri);
            h.rechecker.fileRemoved(uri);
        },
        /** Validate a file without it changing. */
        async validate(uri: string) {
            await publisher.validate(
                openDocs.get(uri) ??
                    buildDocument({ uri, content: files.get(uri) }),
            );
        },
        /** Wait long enough for a recheck to start and finish. */
        wait: () => clock.tickAsync(uut.recheckDelayMs),
    };
    const publisher = new TweeDiagnosticsPublisher({
        index,
        getOpenDocument: (uri) => openDocs.get(uri),
        mayBeInProject: (uri) => files.has(uri),
        isHeld: () => h.held,
        sendDiagnostics: (uri, diagnostics) => {
            showing.set(
                uri,
                diagnostics.map((d) => d.code),
            );
            h.sent.push(uri);
        },
        fileValidated: (uri, changed) =>
            h.rechecker.fileValidated(uri, changed),
        reportException: rethrowException,
    });
    h.rechecker = new uut.ProjectRechecker({
        index,
        isWorkspaceIndexPending: () => h.indexPending,
        isHeld: () => h.held,
        getOpenDocument: (uri) => openDocs.get(uri),
        getOpenTweeDocuments: () =>
            [...openDocs.values()].filter((d) => d.uri.endsWith(".tw")),
        getTweeFiles: () =>
            [...files.keys()].filter((uri) => uri.endsWith(".tw")),
        readDocument: async (uri) => {
            h.reads.push(uri);
            const content = files.get(uri);
            await h.duringRead(uri);
            if (h.unreadable.has(uri)) throw new Error("boom");
            return content === undefined
                ? undefined
                : (openDocs.get(uri) ?? buildDocument({ uri, content }));
        },
        validateDocument: (doc) => publisher.validate(doc),
        startTimer: (callback, ms) => {
            const timer = setTimeout(callback, ms);
            return () => clearTimeout(timer);
        },
        letOthersRun: async () => h.duringYield(),
    });

    for (const [uri, content] of files) {
        if (open.includes(uri)) await h.edit(uri, content);
        else await h.write(uri, content);
    }
    h.rechecker.indexReplaced();
    for (const uri of files.keys()) {
        if (uri.endsWith(".tw")) await h.validate(uri);
    }
    h.rechecker.workspaceIndexFinished(true);
    h.sent.length = 0;
    return h;
}

const passages = ":: Next\nHello\n<<set $gold to 1>>\n";
const renamed = ":: Elsewhere\nHello\n<<set $gold to 1>>\n";
const link = ":: Start\n[[Next]]\n$gold\n";

describe("Project Rechecker", () => {
    beforeEach(() => {
        clock = sinon.useFakeTimers({ now: 1000 });
    });

    afterEach(() => {
        clock.restore();
    });

    describe("What It Updates", () => {
        it("should update a closed file's problems when a file it uses is deleted and recreated", async () => {
            const h = await harness({
                [passagesUri]: passages,
                [linkUri]: link,
            });

            h.remove(passagesUri);
            await h.wait();
            const deleted = h.problems(linkUri);
            await h.write(passagesUri, passages);
            await h.wait();
            const recreated = h.problems(linkUri);

            expect(deleted).to.eql([MissingPassage, VariableNeverSet]);
            expect(recreated).to.eql([]);
        });

        it("should update a closed file's problems when a file it uses changes on disk and back", async () => {
            const h = await harness({
                [passagesUri]: passages,
                [linkUri]: link,
            });

            await h.write(passagesUri, renamed);
            await h.wait();
            const changed = h.problems(linkUri);
            await h.write(passagesUri, passages);
            await h.wait();
            const restored = h.problems(linkUri);

            expect(changed).to.eql([MissingPassage]);
            expect(restored).to.eql([]);
        });

        it("should update open and closed files when a passage is renamed in an open file", async () => {
            const openLinkUri = "file:///open-link.tw";
            const h = await harness(
                {
                    [passagesUri]: passages,
                    [linkUri]: link,
                    [openLinkUri]: link.replace("Start", "Other"),
                },
                { open: [passagesUri, openLinkUri] },
            );

            await h.edit(passagesUri, renamed);
            await h.wait();

            expect(h.problems(openLinkUri)).to.eql([MissingPassage]);
            expect(h.problems(linkUri)).to.eql([MissingPassage]);
            expect(h.sent).to.eql([openLinkUri, linkUri]); // Open files first
        });

        it("should update a closed file when a .js file stops setting a variable", async () => {
            const h = await harness({
                [scriptUri]: "State.variables.hp = 1;\n",
                [linkUri]: ":: Start\n$hp\n",
            });

            await h.write(scriptUri, "// Nothing here\n");
            await h.wait();

            expect(h.problems(linkUri)).to.eql([VariableNeverSet]);
        });

        it("should update a closed file when a variable's value becomes a known shape", async () => {
            const h = await harness({
                [passagesUri]: ":: Next\n<<set $p to load()>>\n",
                [linkUri]: ":: Start\n$p.hp\n",
            });

            await h.write(passagesUri, ":: Next\n<<set $p to {mp: 1}>>\n");
            await h.wait();

            expect(h.problems(linkUri)).to.eql([VariableNeverSet]);
        });

        it("should update a closed file when a Chapbook custom insert's arguments change", async () => {
            const insert = (required: boolean) =>
                `:: Next\n[JavaScript]\nengine.extend("2.0.0", () => { engine.template.inserts.add({ name: "icon of", match: /^icon\\s+of/i, arguments: { firstArgument: { required: ${required} } } }); });\n`;
            const h = await harness(
                {
                    [passagesUri]: insert(false),
                    [linkUri]: ":: Start\n{icon of}\n",
                },
                { format: "Chapbook", formatVersion: "2.0.0" },
            );
            const before = h.problems(linkUri);

            await h.write(passagesUri, insert(true));
            await h.wait();
            const after = h.problems(linkUri);

            expect(before).to.eql([]);
            expect(after).to.have.length(1);
        });

        it("should skip a closed file that can't be read, and keep its problems", async () => {
            const brokenUri = "file:///broken.tw";
            const h = await harness({
                [passagesUri]: passages,
                [brokenUri]: ":: Broken\n[[Elsewhere]]\n",
                [linkUri]: link,
            });
            h.unreadable.add(brokenUri);

            await h.write(passagesUri, renamed);
            await h.wait();

            expect(h.problems(brokenUri)).to.eql([MissingPassage]);
            expect(h.problems(linkUri)).to.eql([MissingPassage]);
        });
    });

    describe("What Triggers It", () => {
        for (const [what, content] of [
            [
                "prose changes",
                `${passages.replace("Hello", "Goodbye, all")}\n:: Two\n`,
            ],
            ["a passage moves", `:: Two\n\n${passages}`],
            ["a name is repeated", `${passages}<<set $gold to 1>>\n\n:: Two\n`],
        ]) {
            it(`should read no closed files when only ${what}`, async () => {
                const h = await harness(
                    {
                        [passagesUri]: `${passages}\n:: Two\n`,
                        [linkUri]: link,
                    },
                    { open: [passagesUri] },
                );

                await h.edit(passagesUri, content);
                await h.wait();

                expect(h.reads).to.be.empty;
            });
        }

        it("should read no closed files when a name is changed and changed back", async () => {
            const h = await harness(
                { [passagesUri]: passages, [linkUri]: link },
                { open: [passagesUri] },
            );

            await h.edit(passagesUri, `${renamed}[[Nowhere]]\n`);
            await clock.tickAsync(uut.recheckDelayMs / 2);
            await h.edit(passagesUri, passages);
            await h.wait();

            expect(h.reads).to.be.empty;
        });

        it("should recheck after a change is undone if a file was validated meanwhile", async () => {
            const h = await harness(
                { [passagesUri]: passages, [linkUri]: link },
                { open: [passagesUri, linkUri] },
            );

            await h.edit(passagesUri, renamed);
            await h.validate(linkUri);
            const meanwhile = h.problems(linkUri);
            await h.edit(passagesUri, passages);
            await h.wait();

            expect(meanwhile).to.eql([MissingPassage]);
            expect(h.problems(linkUri)).to.eql([]);
        });

        it("should recheck after a change is undone even if later validations sent nothing new", async () => {
            const h = await harness(
                { [passagesUri]: passages, [linkUri]: link },
                { open: [passagesUri, linkUri] },
            );

            await h.edit(passagesUri, renamed);
            await h.validate(linkUri);
            await h.edit(linkUri, `${link}:: Extra\n`);
            await h.edit(linkUri, link);
            const meanwhile = h.problems(linkUri);
            await h.edit(passagesUri, passages);
            await h.wait();

            expect(meanwhile).to.eql([MissingPassage]);
            expect(h.problems(linkUri)).to.eql([]);
        });

        it("should recheck after a change is undone if an interrupted recheck sent results", async () => {
            const h = await harness(
                {
                    [passagesUri]: passages,
                    [linkUri]: link,
                    "file:///z.tw": ":: Z\n",
                },
                { open: [passagesUri] },
            );
            await h.edit(passagesUri, renamed);
            h.duringRead = async (uri) => {
                if (uri !== "file:///z.tw") return;
                h.duringRead = async () => {};
                await h.edit(passagesUri, passages);
            };
            await h.wait();
            const interrupted = h.problems(linkUri);

            await h.wait();

            expect(interrupted).to.eql([MissingPassage]);
            expect(h.problems(linkUri)).to.eql([]);
        });
    });

    describe("When It Runs", () => {
        it("should recheck once after several name changes", async () => {
            const h = await harness(
                { [passagesUri]: passages, [linkUri]: link },
                { open: [passagesUri] },
            );

            for (const name of ["E", "El", "Else"]) {
                await h.edit(passagesUri, `:: ${name}\n`);
                await clock.tickAsync(uut.recheckDelayMs - 1);
            }
            const whileChanging = [...h.reads];
            await clock.tickAsync(1);
            const afterwards = [...h.reads];
            await h.wait();

            expect(whileChanging).to.be.empty;
            expect(afterwards).to.eql([linkUri]);
            expect(h.reads).to.eql([linkUri]);
        });

        it("should not wait longer because of prose edits", async () => {
            const h = await harness(
                { [passagesUri]: passages, [linkUri]: link },
                { open: [passagesUri] },
            );

            await h.edit(passagesUri, renamed);
            for (let i = 0; i < 4; i++) {
                await clock.tickAsync(uut.recheckDelayMs / 4);
                await h.edit(passagesUri, renamed + "typing ".repeat(i));
            }

            expect(h.reads).to.eql([linkUri]);
        });

        it("should start again with every file if a name changes during a recheck", async () => {
            const z = "file:///z.tw";
            const h = await harness(
                {
                    [passagesUri]: passages,
                    [linkUri]: link,
                    [z]: ":: Z\n[[Next]]\n",
                },
                { open: [passagesUri] },
            );
            await h.edit(passagesUri, renamed);
            h.duringRead = async () => {
                h.duringRead = async () => {};
                await h.edit(passagesUri, ":: Another\n");
            };

            await h.wait();
            const interrupted = [...h.reads];
            h.reads.length = 0;
            await h.wait();

            expect(interrupted).to.eql([linkUri]);
            expect(h.reads).to.eql([linkUri, z]);
            expect(h.problems(linkUri)).to.eql([
                MissingPassage,
                VariableNeverSet,
            ]);
            expect(h.problems(z)).to.eql([MissingPassage]);
        });

        it("should finish if prose changes during a recheck", async () => {
            const h = await harness(
                { [passagesUri]: passages, [linkUri]: link },
                { open: [passagesUri] },
            );
            await h.edit(passagesUri, `${renamed}[[Next]]\n`);
            h.duringRead = () =>
                h.edit(passagesUri, `${renamed}[[Next]] [[Next]]\n`);

            await h.wait();
            const reads = [...h.reads];
            await h.wait();

            expect(h.problems(linkUri)).to.eql([MissingPassage]);
            expect(h.problems(passagesUri)).to.eql([
                MissingPassage,
                MissingPassage,
            ]);
            expect(reads).to.eql([linkUri]);
            expect(h.reads).to.eql(reads);
        });

        for (const [what, act] of [
            [
                "opened and edited",
                (h: Awaited<ReturnType<typeof harness>>) =>
                    h.edit(linkUri, `${link}[[Next]]\n`),
            ],
            [
                "changed on disk",
                (h: Awaited<ReturnType<typeof harness>>) =>
                    h.write(linkUri, `${link}[[Next]]\n`),
            ],
        ] as const) {
            it(`should keep the newer problems of a file that's ${what} while it's being read`, async () => {
                const h = await harness({
                    [passagesUri]: passages,
                    [linkUri]: link,
                });
                h.duringRead = () => act(h);

                await h.write(passagesUri, renamed);
                await h.wait();

                expect(h.problems(linkUri)).to.eql([
                    MissingPassage,
                    MissingPassage,
                ]);
            });
        }

        it("should let the server handle other messages after each file", async () => {
            const h = await harness(
                {
                    [passagesUri]: passages,
                    [linkUri]: link,
                    "file:///z.tw": ":: Z\n[[Next]]\n",
                },
                { open: [passagesUri] },
            );
            const sentByYield: number[] = [];
            h.duringYield = () => void sentByYield.push(h.sent.length);

            await h.edit(passagesUri, renamed);
            await h.wait();

            expect(sentByYield).to.eql([0, 1, 2]);
        });

        it("should send nothing for files whose problems haven't changed", async () => {
            const h = await harness({
                [passagesUri]: passages,
                [linkUri]: ":: Start\n[[Missing]]\n",
            });

            await h.write(passagesUri, renamed);
            await h.wait();

            expect(h.reads).to.include(linkUri);
            expect(h.sent).to.be.empty;
        });
    });

    describe("Workspace Indexes", () => {
        for (const state of ["held", "indexPending"] as const) {
            const why =
                state === "held"
                    ? "diagnostics are held"
                    : "a workspace index is due";
            it(`should not recheck while ${why}, but should if the index fails`, async () => {
                const h = await harness({
                    [passagesUri]: passages,
                    [linkUri]: link,
                });
                h[state] = true;

                await h.write(passagesUri, renamed);
                await h.wait();
                const during = [...h.reads];
                h[state] = false;
                h.rechecker.workspaceIndexFinished(false);
                await h.wait();

                expect(during).to.be.empty;
                expect(h.problems(linkUri)).to.eql([MissingPassage]);
            });
        }

        it("should stop a recheck when a workspace index is requested", async () => {
            const h = await harness({
                [passagesUri]: passages,
                [linkUri]: link,
            });
            h.duringRead = async () => void (h.indexPending = true);

            await h.write(passagesUri, renamed);
            await h.wait();

            expect(h.reads).to.have.length(1);
            expect(h.sent).to.be.empty;
        });

        it("should not recheck for changes that a workspace index covered", async () => {
            const h = await harness({
                [passagesUri]: passages,
                [linkUri]: link,
            });

            await h.write(passagesUri, renamed);
            h.rechecker.indexReplaced();
            h.rechecker.workspaceIndexFinished(true);
            await h.wait();

            expect(h.reads).to.be.empty;
        });

        it("should recheck if a name changes while a workspace index is validating", async () => {
            const h = await harness({
                [passagesUri]: passages,
                [linkUri]: link,
            });

            h.indexPending = true;
            h.rechecker.indexReplaced();
            await h.write(passagesUri, renamed);
            await h.wait();
            h.indexPending = false;
            h.rechecker.workspaceIndexFinished(true);
            await h.wait();

            expect(h.problems(linkUri)).to.eql([MissingPassage]);
        });

        it("should recheck if a workspace index fails after replacing the index", async () => {
            const h = await harness({
                [passagesUri]: passages,
                [linkUri]: link,
            });

            h.rechecker.indexReplaced();
            h.rechecker.workspaceIndexFinished(false);
            await h.wait();

            expect(h.reads).to.eql([passagesUri, linkUri]);
        });
    });
});
