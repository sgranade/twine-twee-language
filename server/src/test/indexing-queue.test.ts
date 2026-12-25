import "mocha";
import { expect } from "chai";
import * as sinon from "sinon";

import { DiagnosticCodes } from "@tt3/shared";
import { updateProjectIndex } from "../indexer";
import { ParseLevel } from "../parser-types";
import { getStoryFormatParser } from "../passage-text-parsers";
import { StoryFormatParser } from "../passage-text-parsers/types";
import { Index } from "../project-index";
import { generateDiagnostics } from "../validator";

import { buildDocument } from "./builders";
import * as uut from "../indexing-queue";

function build(overrides: Partial<uut.IndexingQueueDeps> = {}) {
    const calls: string[] = [];
    const index = new Index();
    const deps: uut.IndexingQueueDeps = {
        index,
        getOpenDocument: () => undefined,
        getAllOpenDocuments: () => [],
        mayBeInProject: () => true,
        getScriptFileRole: () => undefined,
        readDocument: async (uri) => buildDocument({ uri }),
        findProjectFiles: async () => ({
            tweeFiles: ["file:///a.tw", "file:///b.tw"],
            storyScriptFiles: [],
            includedScripts: [],
            failedIncludeEntries: [],
            missingSourcePaths: [],
        }),
        indexStoryData: (d) => void calls.push(`story:${d.uri}`),
        indexScriptFile: (d, role) =>
            void calls.push(`script:${role}:${d.uri}`),
        indexTweeFile: (d) => void calls.push(`build:${d.uri}`),
        parseDocument: async (d) => void calls.push(`parse:${d.uri}`),
        validateDocument: async (d) => void calls.push(`validate:${d.uri}`),
        sendDecorationRanges: (uri) => void calls.push(`decor:${uri}`),
        indexReplaced: () => {},
        onStoryFormatMissing: () => {},
        reindexTweeFiles: () => void calls.push("reindexTwee"),
        loadAllMacroConfigs: async () => {
            calls.push("macros");
            return true;
        },
        fileSetsResolved: () => {},
        refreshDiagnostics: async () => {},
        indexingStarted: () => void calls.push("started"),
        indexingComplete: (current) =>
            void calls.push(current ? "complete" : "complete:stale sets"),
        authorReindexFailed: () => void calls.push("tell author"),
        warnOfMissingPaths: (paths) => void calls.push(`warn author:${paths}`),
        log: (m) => void calls.push(`log:${m}`),
        logError: (m) => void calls.push(`error:${m}`),
        ...overrides,
    };
    return {
        queue: new uut.IndexingQueue(deps),
        calls,
        index,
    };
}

/** Make a `findProjectFiles` where some include entries failed. */
function failIncludes(
    ...failed: [entry: string, missing: boolean][]
): uut.IndexingQueueDeps["findProjectFiles"] {
    return failPaths([], ...failed);
}

/** Make a `findProjectFiles` where some source paths are missing and some include entries failed. */
function failPaths(
    missingSourcePaths: string[],
    ...failed: [entry: string, missing: boolean][]
): uut.IndexingQueueDeps["findProjectFiles"] {
    return async () => ({
        missingSourcePaths,
        tweeFiles: ["file:///a.tw"],
        storyScriptFiles: [],
        includedScripts: [],
        failedIncludeEntries: failed.map(([entry, missing]) => ({
            entry,
            missing,
            reason: "boom",
        })),
    });
}

/** Make an `indexStoryData` that finds a story format in every document. */
function useFormat(format: string): uut.IndexingQueueDeps["indexStoryData"] {
    return (doc, target) =>
        target.setStoryData(
            { ifid: "x", storyFormat: { format, formatVersion: "2.0.0" } },
            doc.uri,
        );
}

describe("Indexing Queue", () => {
    let clock: sinon.SinonFakeTimers;

    /** Run the queue until there's nothing left to do. */
    async function runAll(queue: uut.IndexingQueue) {
        for (let i = 0; i < 4; i++) {
            await queue.run();
            clock.tick(100);
        }
    }

    beforeEach(() => {
        clock = sinon.useFakeTimers({ now: 1000 });
    });

    afterEach(() => {
        clock.restore();
    });

    it("should index every Twee file in stages when the workspace is requested", async () => {
        const { queue, calls } = build();

        queue.indexWorkspace();
        await queue.run();

        expect(calls).to.eql([
            "started",
            "story:file:///a.tw",
            "story:file:///b.tw",
            "build:file:///a.tw",
            "build:file:///b.tw",
            "validate:file:///a.tw",
            "validate:file:///b.tw",
            "complete",
        ]);
    });

    it("should say whether a finished index replaced the index and validated every file", async () => {
        const boom = async () => {
            throw new Error("boom");
        };
        const finished: [boolean, boolean][] = [];
        const indexingComplete: uut.IndexingQueueDeps["indexingComplete"] = (
            _current,
            replaced,
            validated,
        ) => void finished.push([replaced, validated]);

        for (const failure of [
            {},
            { findProjectFiles: boom },
            { validateDocument: boom },
        ]) {
            const { queue } = build({ indexingComplete, ...failure });
            queue.indexWorkspace();
            await queue.run();
        }

        expect(finished).to.eql([
            [true, true],
            [false, false],
            [true, false],
        ]);
    });

    it("should say it couldn't find files only if finding them fails", async () => {
        const fail = async () => {
            throw new Error("boom");
        };
        const finding = build({ findProjectFiles: fail });
        const reading = build({ readDocument: fail });

        for (const { queue } of [finding, reading]) {
            queue.indexWorkspace();
            await queue.run();
        }

        expect(finding.calls).to.eql([
            "started",
            "error:Client couldn't find Twee files: Error: boom",
            "complete:stale sets",
        ]);
        expect(reading.calls).to.have.length(3);
        expect(reading.calls[1]).to.match(
            /^error:Workspace indexing stopped early: Error: boom\n\s+at /,
        );
        expect(reading.calls[2]).to.equal("complete");
    });

    it("should say the file sets are stale if another workspace index was requested meanwhile", async () => {
        const { queue, calls } = build({
            indexingStarted: () => {
                if (calls.length === 0) queue.indexWorkspace();
                calls.push("started");
            },
        });

        queue.indexWorkspace();
        await queue.run();
        clock.tick(1000);
        await queue.run();
        const result = calls.filter((c) => c.startsWith("complete"));

        expect(result).to.eql(["complete:stale sets", "complete"]);
    });

    it("should report a missing story format even if finding files fails", async () => {
        let missing = 0;
        const { queue } = build({
            findProjectFiles: async () => {
                throw new Error("boom");
            },
            onStoryFormatMissing: () => missing++,
        });

        queue.indexWorkspace();
        await queue.run();

        expect(missing).to.equal(1);
    });

    it("should index and validate every other file if one fails to parse", async () => {
        const reported: string[] = [];
        const contents: Record<string, string> = {
            "file:///a.tw": ":: A\nBOOM\n",
            "file:///b.tw": ":: B\n[[A]] [[Missing]]\n",
        };
        const getParser = () => ({
            ...getStoryFormatParser({
                format: "SugarCube",
                formatVersion: "2.37.3",
            })!,
            parsePassageText: (
                ...[text, textIndex, state]: Parameters<
                    StoryFormatParser["parsePassageText"]
                >
            ) => {
                if (text.includes("BOOM")) throw new Error("boom");
                getStoryFormatParser(state.storyFormat)!.parsePassageText(
                    text,
                    textIndex,
                    state,
                );
            },
        });
        const validated: Record<string, unknown[]> = {};
        const { queue, calls, index } = build({
            readDocument: async (uri) =>
                buildDocument({ uri, content: contents[uri] }),
            indexStoryData: (_doc, target) =>
                target.setStoryData(
                    {
                        ifid: "x",
                        storyFormat: {
                            format: "SugarCube",
                            formatVersion: "2.37.3",
                        },
                    },
                    "file:///data.tw",
                ),
            indexTweeFile: (doc, target) =>
                updateProjectIndex(
                    doc,
                    ParseLevel.Full,
                    target,
                    getParser,
                    (_error, { uri, passageName }) =>
                        reported.push(`${passageName} in ${uri}`),
                ),
            validateDocument: async (doc) => {
                validated[doc.uri] = (
                    await generateDiagnostics(doc, index)
                ).map((d) => d.code);
            },
        });
        queue.indexWorkspace();
        await queue.run();

        expect(reported).to.eql(["A in file:///a.tw"]);
        expect(validated).to.eql({
            "file:///a.tw": [],
            // The link to the passage that failed to parse is fine
            "file:///b.tw": [DiagnosticCodes.MissingPassage],
        });
        expect(calls.filter((c) => c.startsWith("error"))).to.be.empty;
        expect(calls.at(-1)).to.equal("complete");
    });

    it("should index script files after every Twee file and never validate them", async () => {
        const { queue, calls } = build({
            findProjectFiles: async () => ({
                tweeFiles: ["file:///a.tw"],
                storyScriptFiles: ["file:///s.js"],
                includedScripts: ["file:///i.js"],
                failedIncludeEntries: [],
                missingSourcePaths: [],
            }),
        });

        queue.indexWorkspace();
        await queue.run();

        expect(calls).to.eql([
            "started",
            "story:file:///a.tw",
            "build:file:///a.tw",
            "script:story-script:file:///s.js",
            "script:included-script:file:///i.js",
            "validate:file:///a.tw",
            "complete",
        ]);
    });

    it("should parse, validate and decorate individually requested files", async () => {
        const { queue, calls } = build();

        queue.indexFile("file:///c.tw");
        await queue.run();

        expect(calls).to.eql([
            "parse:file:///c.tw",
            "validate:file:///c.tw",
            "decor:file:///c.tw",
        ]);
    });

    it("should report the resolved file sets when the workspace is indexed", async () => {
        const resolved: unknown[] = [];
        const { queue } = build({
            fileSetsResolved: (files) => void resolved.push(files),
        });

        queue.indexWorkspace();
        await queue.run();

        expect(resolved).to.eql([
            {
                tweeFiles: ["file:///a.tw", "file:///b.tw"],
                storyScriptFiles: [],
                includedScripts: [],
                failedIncludeEntries: [],
                missingSourcePaths: [],
            },
        ]);
    });

    it("should revalidate open Twee documents once after a batch of requested files", async () => {
        const { queue, calls } = build({
            refreshDiagnostics: async () => void calls.push("revalidate"),
        });

        queue.indexFile("file:///c.tw");
        queue.indexFile("file:///d.tw");
        await queue.run();

        expect(calls).to.eql([
            "parse:file:///c.tw",
            "parse:file:///d.tw",
            "validate:file:///c.tw",
            "decor:file:///c.tw",
            "validate:file:///d.tw",
            "decor:file:///d.tw",
            "revalidate",
        ]);
    });

    it("should index a file again if it's requested again partway through a batch", async () => {
        const { queue, calls } = build({
            validateDocument: async (d) => {
                calls.push(`validate:${d.uri}`);
                // Both files have been parsed by now
                if (calls.length === 3) queue.indexFile("file:///c.tw");
            },
            sendDecorationRanges: () => {},
        });

        queue.indexFile("file:///c.tw");
        queue.indexFile("file:///d.tw");
        await queue.run();
        const firstBatch = calls.splice(0);
        clock.tick(100);
        await queue.run();

        expect(firstBatch).to.eql([
            "parse:file:///c.tw",
            "parse:file:///d.tw",
            "validate:file:///c.tw",
            "validate:file:///d.tw",
        ]);
        expect(calls).to.eql(["parse:file:///c.tw", "validate:file:///c.tw"]);
    });

    it("should index the workspace again if that's requested partway through indexing it", async () => {
        const { queue, calls } = build({
            indexingStarted: () => {
                calls.push("started");
                if (calls.length === 1) queue.indexWorkspace();
            },
        });

        queue.indexWorkspace();
        for (let i = 0; i < 3; i++) {
            await queue.run();
            clock.tick(100);
        }

        expect(calls.filter((c) => c === "started")).to.have.length(2);
    });

    it("should index a file afterwards if it's requested while a workspace index is reading files", async () => {
        const { queue, calls } = build({
            validateDocument: async () => {
                if (!calls.includes("requested")) {
                    calls.push("requested");
                    queue.indexFile("file:///a.tw");
                }
            },
        });

        queue.indexFile("file:///b.tw"); // Covered by the workspace index
        queue.indexWorkspace();
        for (let i = 0; i < 3; i++) {
            await queue.run();
            clock.tick(100);
        }

        expect(calls.slice(calls.indexOf("requested"))).to.eql([
            "requested",
            "complete",
            "parse:file:///a.tw",
            "decor:file:///a.tw",
        ]);
    });

    it("should load macro configs, then reindex Twee files", async () => {
        const { queue, calls } = build();

        queue.indexSugarCubeMacros();
        await queue.run();

        expect(calls).to.eql(["macros", "reindexTwee"]);
    });

    it("should load requested macro configs before a workspace index parses anything", async () => {
        const { queue, calls } = build();

        // The story format doesn't change, as when an open StoryData document
        // was parsed before the queue ran
        queue.indexSugarCubeMacros();
        queue.indexWorkspace();
        for (let i = 0; i < 3; i++) {
            await queue.run();
            clock.tick(100);
        }

        expect(calls).to.eql([
            "started",
            "story:file:///a.tw",
            "story:file:///b.tw",
            "macros",
            "build:file:///a.tw",
            "build:file:///b.tw",
            "validate:file:///a.tw",
            "validate:file:///b.tw",
            "complete",
        ]);
    });

    for (const [format, loads] of [
        ["SugarCube", 1],
        ["Chapbook", 0],
    ] as const) {
        it(`should load macro configs ${loads} times in a workspace index when the format is still ${format}`, async () => {
            const { queue, calls } = build({
                indexStoryData: useFormat(format),
            });

            queue.indexWorkspace();
            await runAll(queue);

            expect(calls.filter((c) => c === "macros")).to.have.length(loads);
            if (loads > 0) {
                expect(calls.indexOf("macros")).to.be.lessThan(
                    calls.indexOf("build:file:///a.tw"),
                );
            }
            expect(calls).not.to.include("reindexTwee");
        });
    }

    for (const byAuthor of [true, false]) {
        it(`should log missing source paths and failed include entries while still replacing the index if the author ${byAuthor ? "asked" : "didn't ask"}`, async () => {
            let replacements = 0;
            const { queue, calls } = build({
                findProjectFiles: failPaths(
                    ["scirpts", "src/mian.tw"],
                    ["include", true],
                    ["locked", false],
                ),
                indexReplaced: () => void replacements++,
            });

            queue.indexWorkspace({ byAuthor });
            await runAll(queue);

            expect(calls.filter((c) => /^(log|error):/.test(c))).to.eql([
                "log:The storySourceFiles path `scirpts` doesn't exist",
                "log:The storySourceFiles path `src/mian.tw` doesn't exist",
                "log:The includeSourcePaths entry `include` doesn't exist",
                "error:Couldn't read the includeSourcePaths entry `locked`: boom",
            ]);
            expect(calls).to.include("build:file:///a.tw");
            expect(replacements).to.eql(1);
        });
    }

    describe("Reindexes the Author Asked For", () => {
        const fail = async () => {
            throw new Error("boom");
        };

        for (const [description, told, overrides] of [
            ["it works", [], {}],
            [
                "the search for files fails",
                ["tell author"],
                { findProjectFiles: fail },
            ],
            ["reading files fails", ["tell author"], { readDocument: fail }],
            [
                "validating files fails",
                ["tell author"],
                { validateDocument: fail },
            ],
            [
                "the search for T3LT configs fails",
                ["tell author"],
                {
                    indexStoryData: useFormat("SugarCube"),
                    loadAllMacroConfigs: async () => false,
                },
            ],
            [
                "T3LT configs aren't searched for",
                [],
                {
                    indexStoryData: useFormat("Chapbook"),
                    loadAllMacroConfigs: async () => false,
                },
            ],
            [
                "an include entry is unreadable",
                ["tell author"],
                { findProjectFiles: failIncludes(["locked", false]) },
            ],
            [
                "include entries are unreadable and missing",
                ["tell author"],
                {
                    findProjectFiles: failIncludes(
                        ["locked", false],
                        ["locked2", false],
                        ["scirpts", true],
                    ),
                },
            ],
            [
                "include entries are missing",
                ["warn author:scirpts,fnots"],
                {
                    findProjectFiles: failIncludes(
                        ["scirpts", true],
                        ["include", true],
                        ["fnots", true],
                        ["scirpts", true],
                    ),
                },
            ],
            [
                "only the default include entry is missing",
                [],
                { findProjectFiles: failIncludes(["include", true]) },
            ],
            [
                "source paths are missing",
                ["warn author:scirpts,include"],
                {
                    findProjectFiles: failPaths(
                        ["scirpts", "include"],
                        ["include", true],
                    ),
                },
            ],
            [
                "source paths and include entries are missing",
                ["warn author:scirpts,both,extrs"],
                {
                    findProjectFiles: failPaths(
                        ["scirpts", "both"],
                        ["extrs", true],
                        ["both", true],
                    ),
                },
            ],
            [
                "a source path is missing and an include entry is unreadable",
                ["tell author"],
                { findProjectFiles: failPaths(["scirpts"], ["locked", false]) },
            ],
            [
                "a source path is missing and reading files fails",
                ["tell author"],
                {
                    findProjectFiles: failPaths(["scirpts"]),
                    readDocument: fail,
                },
            ],
            [
                "an include entry is missing and validating files fails",
                ["tell author"],
                {
                    findProjectFiles: failIncludes(["scirpts", true]),
                    validateDocument: fail,
                },
            ],
        ] as [string, string[], Partial<uut.IndexingQueueDeps>][]) {
            it(`should show ${told.join() || "nothing"}, and nothing for other reindexes, if ${description}`, async () => {
                const asked = build(overrides);
                const automatic = build(overrides);

                asked.queue.indexWorkspace({ byAuthor: true });
                await runAll(asked.queue);
                automatic.queue.indexWorkspace();
                await runAll(automatic.queue);
                const shown = [asked, automatic].map(({ calls }) =>
                    calls.filter((c) => /^(tell|warn) author/.test(c)),
                );

                expect(shown).to.eql([told, []]);
            });
        }

        it("should warn of missing include entries once if asked again meanwhile", async () => {
            const find = failIncludes(["scirpts", true]);
            let searches = 0;
            const { queue, calls } = build({
                findProjectFiles: () => {
                    searches++;
                    if (searches === 1)
                        queue.indexWorkspace({ byAuthor: true });
                    return find();
                },
            });

            queue.indexWorkspace({ byAuthor: true });
            await runAll(queue);

            expect(searches).to.eql(2);
            expect(calls.filter((c) => c.startsWith("warn"))).to.have.length(1);
        });

        for (const [description, first, during, failing, result] of [
            [
                "only the later one's failure if asked during an automatic one",
                false,
                true,
                [1, 2],
                ["started", "started", "tell author"],
            ],
            [
                "nothing if asked during an automatic one that fails and the later one works",
                false,
                true,
                [1],
                ["started", "started"],
            ],
            [
                "nothing if asked again during one that fails and the later one works",
                true,
                true,
                [1],
                ["started", "started"],
            ],
            [
                "a failure even if an automatic one follows",
                true,
                false,
                [1, 2],
                ["started", "tell author", "started"],
            ],
        ] as [string, boolean, boolean, number[], string[]][]) {
            it(`should tell the author ${description}`, async () => {
                let searches = 0;
                const { queue, calls } = build({
                    findProjectFiles: async () => {
                        searches++;
                        if (searches === 1) {
                            queue.indexWorkspace({ byAuthor: during });
                        }
                        if (failing.includes(searches)) return fail();
                        return {
                            tweeFiles: [],
                            storyScriptFiles: [],
                            includedScripts: [],
                            failedIncludeEntries: [],
                            missingSourcePaths: [],
                        };
                    },
                });

                queue.indexWorkspace({ byAuthor: first });
                await runAll(queue);

                expect(
                    calls.filter((c) => ["started", "tell author"].includes(c)),
                ).to.eql(result);
            });
        }

        it("should tell the author of a failure if an automatic reindex is requested before theirs starts", async () => {
            const { queue, calls } = build({ findProjectFiles: fail });

            queue.indexWorkspace({ byAuthor: true });
            queue.indexWorkspace();
            await runAll(queue);

            expect(calls.filter((c) => c === "tell author")).to.have.length(1);
        });
    });

    it("should wait the minimum time between runs", async () => {
        const { queue, calls } = build();

        queue.indexFile("file:///c.tw");
        await queue.run();
        queue.indexFile("file:///d.tw");
        await queue.run();
        const afterFirst = calls.length;
        clock.tick(100);
        await queue.run();

        expect(afterFirst).to.eql(3);
        expect(calls.length).to.eql(6);
    });
});
