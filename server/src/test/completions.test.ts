import { expect } from "chai";
import "mocha";
import { Worker } from "node:worker_threads";
import * as uuid from "uuid";
import {
    CompletionItem,
    CompletionItemKind,
    CompletionList,
    InsertTextFormat,
    Location,
    Position,
    Range,
    TextEdit,
} from "vscode-languageserver";
import type { TextDocument } from "vscode-languageserver-textdocument";

import { diagnosticCodeSet, DisableDiagnosticTag } from "@tt3/shared";
import type { StoryFormatParser } from "../passage-text-parsers/types";
import { OSugarCubeSymbolKind } from "../passage-text-parsers/sugarcube/types";
import { Index, Passage } from "../project-index";
import { buildDocument, buildPassage, buildTag } from "./builders";
import type { CompletionsWorkerData } from "./completions-worker";
import * as embeddedLanguagesModule from "../embedded-languages";

import * as uut from "../completions";

const workerTimeoutMs = 10000;

/**
 * Call generateCompletions in a worker thread and fail if it doesn't return.
 *
 * @param text Document text, at URI "fake-uri".
 * @param position Position to complete at.
 * @param passages The document's passages.
 * @returns The completions.
 */
function generateCompletionsInWorker(
    text: string,
    position: Position,
    passages: Passage[],
): Promise<CompletionList | null> {
    const workerData: CompletionsWorkerData = {
        uri: "fake-uri",
        text,
        position,
        passages,
    };
    const worker = new Worker(
        new URL("./completions-worker.ts", import.meta.url),
        { workerData, execArgv: ["--require", "tsx"] },
    );
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            void worker.terminate();
            reject(
                new Error(
                    `generateCompletions didn't return within ${workerTimeoutMs} ms`,
                ),
            );
        }, workerTimeoutMs);
        worker.once("message", (result: CompletionList | null) => {
            clearTimeout(timer);
            void worker.terminate();
            resolve(result);
        });
        worker.once("error", (err: any) => {
            clearTimeout(timer);
            void worker.terminate();
            reject(err);
        });
    });
}

describe("Completions", () => {
    describe("Embedded Documents", () => {
        it("should let embedded documents create their own completions", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "0123456789\n123456789\n123456789",
            });
            const position = Position.create(1, 9);
            const index = new Index();
            index.setEmbeddedDocuments("fake-uri", [
                embeddedLanguagesModule.EmbeddedDocument.create(
                    "inner-uri",
                    "",
                    "embedded doc",
                    17,
                    doc,
                ),
            ]);
            const mockApi: uut.CompletionGenerationAPI = {
                embeddedDocumentDoComplete: async (
                    parentDoc: TextDocument,
                    embeddedDoc: embeddedLanguagesModule.EmbeddedDocument,
                ) => {
                    if (embeddedDoc.document.uri === "inner-uri") {
                        return CompletionList.create([
                            CompletionItem.create("my completion!"),
                        ]);
                    }
                    return null;
                },
                getStoryFormatParser: () => undefined,
            };

            const result = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
                mockApi,
            );

            expect(result?.items).to.eql([{ label: "my completion!" }]);
        });

        it("should adjust embedded document completions' edit range to be relative to the enclosing document", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "0123456789\n123456789\n123456789",
            });
            const position = Position.create(1, 9);
            const index = new Index();
            index.setEmbeddedDocuments("fake-uri", [
                embeddedLanguagesModule.EmbeddedDocument.create(
                    "inner-uri",
                    "",
                    "embedded doc",
                    17,
                    doc,
                ),
            ]);
            const mockApi: uut.CompletionGenerationAPI = {
                embeddedDocumentDoComplete: async (
                    parentDoc: TextDocument,
                    embeddedDoc: embeddedLanguagesModule.EmbeddedDocument,
                ) => {
                    if (embeddedDoc.document.uri === "inner-uri") {
                        const item = CompletionItem.create("my completion!");
                        item.textEdit = TextEdit.replace(
                            Range.create(0, 1, 0, 5),
                            "changeit!",
                        );
                        return CompletionList.create([item]);
                    }
                    return null;
                },
                getStoryFormatParser: () => undefined,
            };

            const result = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
                mockApi,
            );

            expect(result?.items[0].textEdit).to.eql({
                newText: "changeit!",
                range: Range.create(1, 7, 2, 1),
            });
        });

        it("should not let deferred-to-story-format documents create their own completions", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "0123456789\n123456789\n123456789",
            });
            const position = Position.create(1, 9);
            const index = new Index();
            index.setEmbeddedDocuments("fake-uri", [
                embeddedLanguagesModule.EmbeddedDocument.create(
                    "inner-uri",
                    "javascript",
                    "embedded doc",
                    17,
                    doc,
                    undefined,
                    true,
                ),
            ]);
            const mockApi: uut.CompletionGenerationAPI = {
                embeddedDocumentDoComplete: async (
                    parentDoc: TextDocument,
                    embeddedDoc: embeddedLanguagesModule.EmbeddedDocument,
                ) => {
                    if (embeddedDoc.document.uri === "inner-uri") {
                        return CompletionList.create([
                            CompletionItem.create("my completion!"),
                        ]);
                    }
                    return null;
                },
                getStoryFormatParser: () => undefined,
            };

            const result = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
                mockApi,
            );

            expect(result).to.be.null;
        });

        describe("StoryData JSON", () => {
            it("should add an IFID value when completing the ifid property", async () => {
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: "0123456789\n123456789\n123456789\n123456789",
                });
                const position = Position.create(1, 3);
                const index = new Index();
                index.setEmbeddedDocuments("fake-uri", [
                    embeddedLanguagesModule.EmbeddedDocument.create(
                        embeddedLanguagesModule.storyDataJSONUri,
                        "json",
                        '{\n""\n}',
                        11,
                        doc,
                    ),
                ]);

                const completions = await uut.generateCompletions(
                    doc,
                    position,
                    index,
                    true,
                );
                const ifidItem = completions?.items.find((item) =>
                    item.insertText?.includes("ifid"),
                );
                const result = ifidItem?.insertText?.slice(-39, -3) ?? "nope";

                // Slice the result to pull the end IFID out
                expect(uuid.validate(result)).to.be.true;
                expect(uuid.version(result)).to.equal(4);
            });

            it("should generate and suggest an IFID value", async () => {
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: "0123456789\n123456789\n123456789\n123456789",
                });
                const position = Position.create(2, 7);
                const index = new Index();
                index.setEmbeddedDocuments("fake-uri", [
                    embeddedLanguagesModule.EmbeddedDocument.create(
                        embeddedLanguagesModule.storyDataJSONUri,
                        "",
                        '{\n"ifid": ""\n}',
                        17,
                        doc,
                    ),
                ]);

                const result = await uut.generateCompletions(
                    doc,
                    position,
                    index,
                    true,
                    {
                        embeddedDocumentDoComplete: async () => null,
                        getStoryFormatParser: () => undefined,
                    },
                );

                // Slice the result to remove the quote marks
                expect(
                    uuid.validate(
                        result?.items[0].label.slice(1, -1) ?? "nope",
                    ),
                ).to.be.true;
                expect(
                    uuid.version(result?.items[0].label.slice(1, -1) ?? "nope"),
                ).to.equal(4);
            });

            it("should suggest story formats", async () => {
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: "0123456789\n123456789\n123456789\n123456789",
                });
                const position = Position.create(2, 9);
                const index = new Index();
                index.setEmbeddedDocuments("fake-uri", [
                    embeddedLanguagesModule.EmbeddedDocument.create(
                        embeddedLanguagesModule.storyDataJSONUri,
                        "",
                        '{\n"format": ""\n}',
                        17,
                        doc,
                    ),
                ]);

                const result = await uut.generateCompletions(
                    doc,
                    position,
                    index,
                    true,
                    {
                        embeddedDocumentDoComplete: async () => null,
                        getStoryFormatParser: () => undefined,
                    },
                );

                expect(result?.items.length).to.equal(3);
                expect(result?.items[0].label).to.eql('"Chapbook"');
                expect(result?.items[1].label).to.eql('"Harlowe"');
                expect(result?.items[2].label).to.eql('"SugarCube"');
            });

            it("should suggest passage names for the starting passage", async () => {
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: "0123456789\n123456789\n123456789\n123456789",
                });
                const position = Position.create(2, 8);
                const index = new Index();
                index.setPassages("fake-uri", [
                    buildPassage({ label: "Testy" }),
                ]);
                index.setEmbeddedDocuments("fake-uri", [
                    embeddedLanguagesModule.EmbeddedDocument.create(
                        embeddedLanguagesModule.storyDataJSONUri,
                        "",
                        '{\n"start": ""\n}',
                        17,
                        doc,
                    ),
                ]);

                const result = await uut.generateCompletions(
                    doc,
                    position,
                    index,
                    true,
                    {
                        embeddedDocumentDoComplete: async () => null,
                        getStoryFormatParser: () => undefined,
                    },
                );

                expect(result?.items.length).to.equal(1);
                expect(result?.items[0].label).to.eql('"Testy"');
            });

            it("should suggest color names for tag-colors", async () => {
                const doc = buildDocument({
                    uri: "fake-uri",
                    content:
                        "0123456789\n123456789\n12345678901234567890123456789\n123456789",
                });
                const position = Position.create(2, 23);
                const index = new Index();
                index.setEmbeddedDocuments("fake-uri", [
                    embeddedLanguagesModule.EmbeddedDocument.create(
                        embeddedLanguagesModule.storyDataJSONUri,
                        "",
                        '{\n"tag-colors": { "test": "" }\n}',
                        17,
                        doc,
                    ),
                ]);

                const result = await uut.generateCompletions(
                    doc,
                    position,
                    index,
                    true,
                    {
                        embeddedDocumentDoComplete: async () => null,
                        getStoryFormatParser: () => undefined,
                    },
                );

                expect(result?.items.length).to.equal(7);
                expect(result?.items[0].label).to.eql('"gray"');
                expect(result?.items[1].label).to.eql('"red"');
                expect(result?.items[2].label).to.eql('"orange"');
                expect(result?.items[3].label).to.eql('"yellow"');
                expect(result?.items[4].label).to.eql('"green"');
                expect(result?.items[5].label).to.eql('"blue"');
                expect(result?.items[6].label).to.eql('"purple"');
            });
        });
    });

    describe("Links", () => {
        it("should suggest a passage just after a [[", async () => {
            const doc = buildDocument({ uri: "fake-uri", content: " [[ " });
            const position = Position.create(0, 4);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0].label).to.eql("Testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 3, 0, 4),
            );
        });

        it("should suggest a passage just after a [[ (without item defaults)", async () => {
            const doc = buildDocument({ uri: "fake-uri", content: " [[ " });
            const position = Position.create(0, 4);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                false, // Return without CompletionList.itemDefaults
            );

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0].textEdit).to.eql({
                range: Range.create(0, 3, 0, 4),
                newText: "Testy",
            });
        });

        it("should suggest a replacement passage just after a [[", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: " [[ toupe",
            });
            const position = Position.create(0, 5);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0].label).to.eql("Testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 3, 0, 9),
            );
        });

        it("should not suggest a passage within a [[ ... |", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: " [[ toupe |",
            });
            const position = Position.create(0, 5);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results).to.be.null;
        });

        it("should suggest a replacement passage just after a [[...|", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: " [[ toupe | other passage \nother",
            });
            const position = Position.create(0, 19);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0].label).to.eql("Testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 11, 0, 26),
            );
        });

        it("should not suggest a passage within a [[ ... ->", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: " [[ toupe ->",
            });
            const position = Position.create(0, 5);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results).to.be.null;
        });

        it("should suggest a replacement passage just after a [[...->", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: " [[ toupe -> other passage \nother",
            });
            const position = Position.create(0, 19);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0].label).to.eql("Testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 12, 0, 27),
            );
        });

        it("should suggest a passage replacement within the limits of [[ ... ]]", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: " [[ replace all of this ]] but not this",
            });
            const position = Position.create(0, 4);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0].label).to.eql("Testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 3, 0, 24),
            );
        });

        it("should suggest a replacement passage within [[...| here ]]", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: " [[ toupe | replace this ]] but not this",
            });
            const position = Position.create(0, 19);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0].label).to.eql("Testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 11, 0, 25),
            );
        });

        it("should suggest a replacement passage within [[...-> here ]]", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: " [[ toupe -> other passage ]] not here",
            });
            const position = Position.create(0, 19);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0].label).to.eql("Testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 12, 0, 27),
            );
        });

        it("should end a passage replacement at a setter's ][", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: " [[ toupe | replace this ][$x to 1]]",
            });
            const position = Position.create(0, 19);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.map((i) => i.label)).to.eql(["Testy"]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 11, 0, 25),
            );
        });

        for (const text of [
            " [[ go | Testy ][ Te",
            " [[ go -> Testy ][ Te",
            " [[ go | Testy]",
        ]) {
            it(`should not suggest a passage in a link's setter at ${JSON.stringify(text)}`, async () => {
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: `${text}[$x]]`,
                });
                const position = Position.create(0, text.length);
                const index = new Index();
                index.setPassages("fake-uri", [
                    buildPassage({ label: "Testy" }),
                ]);

                const results = await uut.generateCompletions(
                    doc,
                    position,
                    index,
                    true,
                );

                expect(results).to.be.null;
            });
        }

        // In [[target<-display]], a `|` or `->` anywhere in the link wins
        // over `<-`. The text before and after the cursor and the range
        // the passage name replaces, or null for no passage names.
        for (const [before, after, range] of [
            [" [[ Testy <- di", "]]", null],
            [" [[ Te", " <- display]]", Range.create(0, 3, 0, 7)],
            [" [[ a <- b | Te", "]]", Range.create(0, 12, 0, 15)],
            [" [[ a", " <- b | c]]", null],
            [" [[ a", " <- b -> c]]", null],
        ] as const) {
            it(`should ${range === null ? "not suggest a passage" : "suggest a passage"} at ${JSON.stringify(before + "|" + after)}`, async () => {
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: before + after,
                });
                const position = Position.create(0, before.length);
                const index = new Index();
                index.setPassages("fake-uri", [
                    buildPassage({ label: "Testy" }),
                ]);

                const results = await uut.generateCompletions(
                    doc,
                    position,
                    index,
                    true,
                );

                if (range === null) {
                    expect(results).to.be.null;
                } else {
                    expect(results?.items.map((i) => i.label)).to.eql([
                        "Testy",
                    ]);
                    expect(results?.itemDefaults?.editRange).to.eql(range);
                }
            });
        }
    });

    describe("Tags", () => {
        it("should suggest tags from across all passages as well as the diagnostic disabling tag", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: ":: Testy []\nContents",
            });
            const passage1 = buildPassage({
                label: "Testy",
                location: {
                    uri: "fake-uri",
                    range: Range.create(0, 3, 0, 8),
                },
                scope: Range.create(0, 0, 1, 8),
            });
            const passage2 = buildPassage({
                label: "Other",
                scope: Range.create(3, 0, 4, 10),
            });
            const passage3 = buildPassage({
                label: "Separate",
                scope: Range.create(6, 0, 7, 14),
            });
            passage2.tags = [
                buildTag(
                    "other-tag",
                    Location.create("fake-uri", Range.create(1, 11, 1, 16)),
                ),
            ];
            passage3.tags = [
                buildTag(
                    "separate-tag",
                    Location.create(
                        "another-fake-uri",
                        Range.create(1, 11, 1, 16),
                    ),
                ),
            ];
            const position = Position.create(0, 10);
            const index = new Index();
            index.setPassages("fake-uri", [passage1, passage2]);
            index.setPassages("another-fake-uri", [passage3]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.map((i) => i.label)).to.eql([
                "other-tag",
                "separate-tag",
                DisableDiagnosticTag,
            ]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 10, 0, 10),
            );
        });

        it("should suggest tags after an existing tag other than ones already existing", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: ":: Testy [tag ]\nContents",
            });
            const passage1 = buildPassage({
                label: "Testy",
                location: {
                    uri: "fake-uri",
                    range: Range.create(0, 3, 0, 8),
                },
                scope: Range.create(0, 0, 1, 8),
            });
            const passage2 = buildPassage({
                label: "Other",
                scope: Range.create(3, 0, 4, 10),
            });
            passage1.tags = [
                buildTag(
                    "tag",
                    Location.create(
                        "another-fake-uri",
                        Range.create(1, 10, 1, 16),
                    ),
                ),
            ];
            passage2.tags = [
                buildTag(
                    "other-tag",
                    Location.create("fake-uri", Range.create(1, 11, 1, 16)),
                ),
                buildTag(
                    "tag",
                    Location.create("fake-uri", Range.create(1, 18, 1, 21)),
                ),
            ];
            const position = Position.create(0, 14);
            const index = new Index();
            index.setPassages("fake-uri", [passage1, passage2]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.map((i) => i.label)).to.eql([
                "other-tag",
                DisableDiagnosticTag,
            ]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 14, 0, 14),
            );
        });

        it("should suggest diagnostic codes after a diagnostic-disabling tag", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: ":: Testy [tt3-disable ]\nContents",
            });
            const position = Position.create(0, 22);
            const passage1 = buildPassage({
                label: "Testy",
                location: {
                    uri: "fake-uri",
                    range: Range.create(0, 3, 0, 8),
                },
                scope: Range.create(0, 0, 1, 8),
            });
            passage1.tags = [
                buildTag(
                    "tag",
                    Location.create("tt3-disable", Range.create(0, 10, 0, 21)),
                ),
            ];
            const index = new Index();
            index.setPassages("fake-uri", [passage1]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.map((i) => i.label)).to.eql([
                ...diagnosticCodeSet,
            ]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 22, 0, 22),
            );
        });

        it("should suggest diagnostic codes other than existing ones after a diagnostic-disabling tag", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: ":: Testy [tt3-disable missing-passage,]\nContents",
            });
            const position = Position.create(0, 38);
            const passage1 = buildPassage({
                label: "Testy",
                location: {
                    uri: "fake-uri",
                    range: Range.create(0, 3, 0, 8),
                },
                scope: Range.create(0, 0, 1, 8),
            });
            passage1.tags = [
                buildTag(
                    "tag",
                    Location.create("tt3-disable", Range.create(0, 10, 0, 21)),
                ),
            ];
            const index = new Index();
            index.setPassages("fake-uri", [passage1]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.map((i) => i.label)).to.eql(
                [...diagnosticCodeSet].filter((c) => c !== "missing-passage"),
            );
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 38, 0, 38),
            );
        });

        it("should keep suggesting the diagnostic code being typed after a comma", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content:
                    ":: Testy [tt3-disable missing-passage,missing-close-paren]\nContents",
            });
            const position = Position.create(0, 57);
            const passage1 = buildPassage({
                label: "Testy",
                location: {
                    uri: "fake-uri",
                    range: Range.create(0, 3, 0, 8),
                },
                scope: Range.create(0, 0, 1, 8),
            });
            const index = new Index();
            index.setPassages("fake-uri", [passage1]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.map((i) => i.label)).to.eql(
                [...diagnosticCodeSet].filter((c) => c !== "missing-passage"),
            );
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 38, 0, 57),
            );
        });

        it("should set the edit range to cover a tag typed before a space", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: ":: Testy [ta other]\nContents",
            });
            const passage1 = buildPassage({
                label: "Testy",
                location: {
                    uri: "fake-uri",
                    range: Range.create(0, 3, 0, 8),
                },
                scope: Range.create(0, 0, 1, 8),
            });
            const position = Position.create(0, 12);
            const index = new Index();
            index.setPassages("fake-uri", [passage1]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 10, 0, 12),
            );
        });

        it("should set the edit range to cover a partly typed tag", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: ":: Testy [ta]\nContents",
            });
            const passage1 = buildPassage({
                label: "Testy",
                location: {
                    uri: "fake-uri",
                    range: Range.create(0, 3, 0, 8),
                },
                scope: Range.create(0, 0, 1, 8),
            });
            const passage2 = buildPassage({
                label: "Other",
                scope: Range.create(3, 0, 4, 10),
            });
            passage2.tags = [
                buildTag(
                    "tag",
                    Location.create("fake-uri", Range.create(3, 10, 3, 13)),
                ),
            ];
            const position = Position.create(0, 12);
            const index = new Index();
            index.setPassages("fake-uri", [passage1, passage2]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results?.items.map((i) => i.label)).to.eql([
                "tag",
                DisableDiagnosticTag,
            ]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 10, 0, 12),
            );
        });

        it("should not suggest tags in the metadata after the tags", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: ':: Testy [tag] {"position":"1,1"}\nContents',
            });
            const passage1 = buildPassage({
                label: "Testy",
                location: {
                    uri: "fake-uri",
                    range: Range.create(0, 3, 0, 8),
                },
                scope: Range.create(0, 0, 1, 8),
            });
            const position = Position.create(0, 16);
            const index = new Index();
            index.setPassages("fake-uri", [passage1]);

            const results = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
            );

            expect(results).to.be.null;
        });

        describe("in a header with metadata", () => {
            /**
             * Complete in passage P's header with another passage tagged
             * `wide`.
             *
             * @param header Header line.
             * @param character Character on the header line to complete at.
             * @returns The completions.
             */
            const completeInHeader = (header: string, character: number) => {
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: `${header}\nContents`,
                });
                const passage = buildPassage({
                    label: "P",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(0, 3, 0, 4),
                    },
                    scope: Range.create(0, 0, 1, 8),
                });
                const other = buildPassage({
                    label: "Other",
                    scope: Range.create(3, 0, 4, 10),
                });
                other.tags = [
                    buildTag(
                        "wide",
                        Location.create("fake-uri", Range.create(3, 10, 3, 14)),
                    ),
                ];
                const index = new Index();
                index.setPassages("fake-uri", [passage, other]);
                return uut.generateCompletions(
                    doc,
                    Position.create(0, character),
                    index,
                    true,
                );
            };

            it("should not suggest tags after a [ in metadata", async () => {
                const results = await completeInHeader(':: P {"p":"["}', 12);

                expect(results).to.be.null;
            });

            it("should not suggest tags after a [ and a space in metadata", async () => {
                const results = await completeInHeader(':: P {"p":"[a b"}', 15);

                expect(results).to.be.null;
            });

            it("should not suggest tags after a [ in metadata that follows the tags", async () => {
                const results = await completeInHeader(
                    ':: P [tag] {"p":"["}',
                    18,
                );

                expect(results).to.be.null;
            });

            it("should suggest tags in a tag list followed by metadata", async () => {
                const results = await completeInHeader(':: P [t] {"p":1}', 7);

                expect(results?.items.map((i) => i.label)).to.have.members([
                    "wide",
                    DisableDiagnosticTag,
                ]);
                expect(results?.itemDefaults?.editRange).to.eql(
                    Range.create(0, 6, 0, 7),
                );
            });

            it("should suggest tags for a tag that contains a {", async () => {
                const results = await completeInHeader(":: P [a{b]", 9);

                expect(results?.items.map((i) => i.label)).to.have.members([
                    "wide",
                    DisableDiagnosticTag,
                ]);
                expect(results?.itemDefaults?.editRange).to.eql(
                    Range.create(0, 6, 0, 9),
                );
            });

            it("should not end the tag list at an escaped ]", async () => {
                const results = await completeInHeader(":: P [a\\]b]", 10);

                expect(results?.itemDefaults?.editRange).to.eql(
                    Range.create(0, 6, 0, 10),
                );
            });

            it("should end an unclosed tag list at a CRLF line ending", async () => {
                const results = await completeInHeader(":: P [w\r", 7);

                expect(results?.itemDefaults?.editRange).to.eql(
                    Range.create(0, 6, 0, 7),
                );
            });

            it("should cover the whole tag when the cursor is before a { in it", async () => {
                const results = await completeInHeader(":: P [a{b]", 7);

                expect(results?.itemDefaults?.editRange).to.eql(
                    Range.create(0, 6, 0, 9),
                );
            });
        });

        describe("At the end of the document", function () {
            // A hang here blocks the event loop, so mocha's timeout can't
            // fire. The calls run in a worker that the helper terminates.
            this.timeout(workerTimeoutMs + 1000);

            const otherPassage = () => {
                const passage = buildPassage({
                    label: "Other",
                    scope: Range.create(10, 0, 11, 1),
                });
                passage.tags = [
                    buildTag(
                        "wide",
                        Location.create(
                            "fake-uri",
                            Range.create(10, 10, 10, 14),
                        ),
                    ),
                    buildTag(
                        "narrow",
                        Location.create(
                            "fake-uri",
                            Range.create(10, 15, 10, 21),
                        ),
                    ),
                ];
                return passage;
            };

            /**
             * Complete in a one-line document holding passage P's header.
             */
            const completeInWorker = (text: string, position: Position) => {
                const passage = buildPassage({
                    label: "P",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(0, 3, 0, 4),
                    },
                    scope: Range.create(0, 0, 0, text.length),
                });
                return generateCompletionsInWorker(text, position, [
                    passage,
                    otherPassage(),
                ]);
            };

            it("should suggest tags in an unclosed tag list", async () => {
                const results = await completeInWorker(
                    ":: P [w",
                    Position.create(0, 7),
                );

                expect(results?.items.map((i) => i.label)).to.have.members([
                    "wide",
                    "narrow",
                    DisableDiagnosticTag,
                ]);
                expect(results?.itemDefaults?.editRange).to.eql(
                    Range.create(0, 6, 0, 7),
                );
            });

            it("should not suggest tags after the closing bracket", async () => {
                const results = await completeInWorker(
                    ":: P [w]",
                    Position.create(0, 8),
                );

                expect(results).to.be.null;
            });
        });
    });

    describe("SugarCube", () => {
        /**
         * Complete in a SugarCube project whose document starts with the
         * header of a passage named `name`.
         *
         * @param text Document text.
         * @param name The header passage's name, as indexed.
         * @param position Position to complete at.
         * @param options Story format version, the project's other passages,
         * and story variables set by another document,a nd whether the client
         * supports completion list item defaults.
         * @returns The completions.
         */
        const completeInSugarCube = (
            text: string,
            name: string,
            position: Position,
            {
                formatVersion = "2.37.3",
                otherPassages = [] as Passage[],
                tags = undefined as Passage["tags"],
                variables = [] as string[],
                itemDefaults = true,
            } = {},
        ) => {
            const doc = buildDocument({ uri: "fake-uri", content: text });
            const passage = buildPassage({
                label: name,
                location: {
                    uri: "fake-uri",
                    range: Range.create(0, 3, 0, 3 + name.length),
                },
                scope: Range.create(0, 0, 1, 0),
            });
            passage.tags = tags;
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "mock-ifid",
                    storyFormat: {
                        format: "SugarCube",
                        formatVersion: formatVersion,
                    },
                },
                "fake-uri",
            );
            index.setPassages("fake-uri", [passage, ...otherPassages]);
            index.setReferences(
                "other-uri",
                variables.map((contents) => ({
                    contents,
                    locations: [
                        Location.create("other-uri", Range.create(0, 0, 0, 1)),
                    ],
                    kind: OSugarCubeSymbolKind.VariableSet,
                })),
            );
            return uut.generateCompletions(doc, position, index, itemDefaults);
        };

        it("should put the edit range on each item for clients without item defaults", async () => {
            const results = await completeInSugarCube(
                ":: P\n<<= Sa",
                "P",
                Position.create(1, 6),
                { itemDefaults: false },
            );

            expect(results?.itemDefaults).to.be.undefined;
            expect(
                results?.items.find((i) => i.label === "Save")?.textEdit,
            ).to.eql({
                range: Range.create(1, 4, 1, 6),
                newText: "Save",
            });
        });

        it("should suggest special passages in a passage header's name", async () => {
            const results = await completeInSugarCube(
                ":: Story\nContents",
                "Story",
                Position.create(0, 8),
            );

            expect(
                results?.items
                    .map((i) => i.label)
                    .filter((l) => l.startsWith("Story")),
            ).to.have.members([
                "StoryAuthor",
                "StoryBanner",
                "StoryCaption",
                "StoryDisplayTitle",
                "StoryInit",
                "StoryInterface",
                "StoryMenu",
                "StorySubtitle",
                "StoryTitle",
            ]);
            expect(
                results?.items.every(
                    (i) => i.kind === CompletionItemKind.Class,
                ),
            ).to.be.true;
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 3, 0, 8),
            );
        });

        it("should suggest the Passage special passages in a passage header's name", async () => {
            const results = await completeInSugarCube(
                ":: Passage\nContents",
                "Passage",
                Position.create(0, 10),
            );

            expect(
                results?.items
                    .map((i) => i.label)
                    .filter((l) => l.startsWith("Passage")),
            ).to.have.members([
                "PassageReady",
                "PassageDone",
                "PassageHeader",
                "PassageFooter",
            ]);
        });

        it("should not suggest special passages from a later SugarCube version", async () => {
            const results = await completeInSugarCube(
                ":: Story\nContents",
                "Story",
                Position.create(0, 8),
                { formatVersion: "2.17.0" },
            );

            const labels = results?.items.map((i) => i.label);
            expect(labels).to.include("StoryInit");
            expect(labels).not.to.include("StoryInterface");
        });

        it("should not suggest deprecated special passages", async () => {
            const results = await completeInSugarCube(
                ":: Story\nContents",
                "Story",
                Position.create(0, 8),
            );

            const labels = results?.items.map((i) => i.label);
            expect(labels).to.include("StoryInit");
            expect(labels).not.to.include("StoryShare");
        });

        it("should not suggest special passages that already exist in the project", async () => {
            const results = await completeInSugarCube(
                ":: Story\nContents",
                "Story",
                Position.create(0, 8),
                {
                    otherPassages: [
                        buildPassage({
                            label: "StoryInit",
                            scope: Range.create(3, 0, 4, 10),
                        }),
                    ],
                },
            );

            const labels = results?.items.map((i) => i.label);
            expect(labels).to.include("StoryCaption");
            expect(labels).not.to.include("StoryInit");
        });

        it("should still suggest the special passage a header already names", async () => {
            const results = await completeInSugarCube(
                ":: StoryInit\nContents",
                "StoryInit",
                Position.create(0, 12),
            );

            expect(results?.items.map((i) => i.label)).to.include("StoryInit");
        });

        it("should suggest special tags along with the project's tags", async () => {
            const other = buildPassage({
                label: "Other",
                scope: Range.create(3, 0, 4, 10),
            });
            other.tags = [
                buildTag(
                    "project-tag",
                    Location.create("fake-uri", Range.create(3, 10, 3, 21)),
                ),
            ];

            const results = await completeInSugarCube(
                ":: P []\nContents",
                "P",
                Position.create(0, 6),
                { otherPassages: [other] },
            );

            expect(results?.items.map((i) => i.label)).to.have.members([
                "project-tag",
                DisableDiagnosticTag,
                "init",
                "nobr",
                "script",
                "stylesheet",
                "Twine.audio",
                "Twine.image",
                "Twine.video",
                "Twine.vtt",
                "widget",
            ]);
        });

        it("should suggest the media tags after Twine. at the end of the document", async () => {
            const results = await completeInSugarCube(
                ":: P [Twine.",
                "P",
                Position.create(0, 12),
            );

            expect(
                results?.items
                    .map((i) => i.label)
                    .filter((l) => l.startsWith("Twine.")),
            ).to.have.members([
                "Twine.audio",
                "Twine.image",
                "Twine.video",
                "Twine.vtt",
            ]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 6, 0, 12),
            );
        });

        it("should not suggest special tags the passage already has", async () => {
            const results = await completeInSugarCube(
                ":: P [nobr ]\nContents",
                "P",
                Position.create(0, 11),
                {
                    tags: [
                        buildTag(
                            "nobr",
                            Location.create(
                                "fake-uri",
                                Range.create(0, 6, 0, 10),
                            ),
                        ),
                    ],
                },
            );

            const labels = results?.items.map((i) => i.label);
            expect(labels).to.include("widget");
            expect(labels).not.to.include("nobr");
        });

        // Whether the APIs (Save) or the passage names (P and Next) or the
        // variables ($dest) complete at the last `|`. `"` is a trigger
        // character, so completions pop up on an argument's opening quote.
        for (const [text, suggests] of [
            ["<<= Sa|", "apis"],
            // Closed and unclosed strings
            ['<<goto "|">>', "passages"],
            ['<<goto "Ne|', "passages"],
            ['<<link "go" "|">><</link>>', "passages"],
            ["<<goto Ne|", "passages"],
            ['<<actions "A" "Ne|', "passages"],
            ['<<choice "Ne|', "passages"],
            ['<a data-passage="Ne|', "passages"],
            ["[img[x.png][Ne|", "passages"],
            ["<<link [img[x.png][Ne|", "passages"],
            // Passage spots SugarCube evaluates as TwineScript, where a sigil
            // starts a variable, not a passage name
            ["[[go|$d|]]", "variables"],
            ["[[go->$d|]]", "variables"],
            ["[[go -> $d|]]", "variables"],
            ["[[$d|]]", "variables"],
            ['<a data-passage="$d|">go</a>', "variables"],
            ["[img[x.png][$d|]]", "variables"],
            ["[img[$d|]]", "variables"],
            ["<<link [img[x.png][$d|", "variables"],
            ["[[go|Ne|]]", "passages"],
            // Link text
            ['<<link "Ne|', "neither"],
            ['<<choice "Next" "te|', "neither"],
            ["Sa|", "neither"],
            // TwineScript in link setters and attributes
            ["[[go|Next][$x to Sa|]]", "apis"],
            ["[[go->Next][$x to Sa|]]", "apis"],
            ["[[go|Ne|][$x to 1]]", "passages"],
            ['<a data-passage="Next" data-setter="$x to Sa|">go</a>', "apis"],
            ['<span @title="Sa|">x</span>', "apis"],
            ['<span title="Sa|">x</span>', "neither"],
            // The browser lowercases attribute names, so SugarCube honors any case
            ['<a DATA-PASSAGE="Ne|">go</a>', "passages"],
            ['<a data-passage="Next" DATA-SETTER="$x to Sa|">go</a>', "apis"],
            ['<span @TITLE="Sa|">x</span>', "apis"],
        ] as const) {
            const suggestion = {
                apis: "APIs",
                passages: "passage names",
                variables: "only variables",
                neither: "neither APIs nor passage names",
            }[suggests];
            it(`should suggest ${suggestion} at ${JSON.stringify(text)}`, async () => {
                const fullText = `:: P\n${text}`;
                const offset = fullText.lastIndexOf("|");
                const doc = buildDocument({
                    content:
                        fullText.slice(0, offset) + fullText.slice(offset + 1),
                });

                const results = await completeInSugarCube(
                    doc.getText(),
                    "P",
                    doc.positionAt(offset),
                    {
                        otherPassages: [
                            buildPassage({
                                label: "Next",
                                scope: Range.create(5, 0, 6, 0),
                            }),
                        ],
                        variables: ["$dest"],
                    },
                );

                const labels = results?.items.map((i) => i.label) ?? [];
                expect(labels.includes("Save")).to.equal(suggests === "apis");
                if (suggests === "passages")
                    expect(labels).to.have.members(["P", "Next"]);
                else if (suggests === "variables")
                    expect(labels).to.have.members(["$dest"]);
                else expect(labels).not.to.include("Next");
            });
        }

        const binaryOperators = [
            "and",
            "eq",
            "gt",
            "gte",
            "is",
            "isnot",
            "lt",
            "lte",
            "neq",
            "or",
            "to",
        ];
        const unaryOperators = ["def", "ndef", "not"];
        // The keywords that complete at the last `|` in sorted order, &
        // whether other completions follow them
        for (const [text, keywords, othersFollow] of [
            // Macro keyword arguments
            ["<<timed 2s t|", ["t8n", "transition"], true],
            ['<<timed 2s "t|', ["t8n", "transition"], false],
            [
                "<<type 40ms |",
                ["class", "element", "id", "keep", "none", "skipkey", "start"],
                true,
            ],
            // TwineScript operators after an operand
            ["<<set $gold t|", ["to"], true],
            ["<<if $gold g|", ["gt", "gte"], false],
            ["<<set $gold |", binaryOperators, true],
            ["<<if $x /* c */ |", binaryOperators, true],
            ["<<set $x++ |", binaryOperators, true],
            ['<<if $x is "and" |', binaryOperators, true],
            // Unary TwineScript operators where an operand goes
            ["<<if $gold and n|", ["ndef", "not"], false],
            ["<<for _v range |", unaryOperators, true],
            ["<<if |", unaryOperators, true],
            ["<<set $a to setup.f($b, |", unaryOperators, true],
            ["<<print ++ |", unaryOperators, true],
            // A closing macro's name is longer than the macro it closes
            ["<<endif n|", ["ndef", "not"], false],
            ["<</if n|", ["ndef", "not"], false],
            // Positions that don't take a keyword
            ["<<set |", [], true],
            ["<<set $a to 1, |", [], true],
            ["<<if $x @ |", [], true],
            ["<<timed t|", [], true],
            ["<<type 40ms class |", [], true],
            ["<<set t|", [], true],
            ["<<if $gold.t|", [], false],
            ["<<goto $gold t|", [], true],
            // TwineScript operators in markup: link setters and data-setter
            // values are setters, and attribute directives are expressions
            ["[[go|Next][$x t|]]", ["to"], true],
            ["[[go|Next][n|]]", [], false],
            [
                '<a data-passage="Next" data-setter="$x to 1, |">go</a>',
                [],
                true,
            ],
            [
                '<a data-passage="Next" data-setter="$x to n|">go</a>',
                ["ndef", "not"],
                false,
            ],
            ['<span @title="$x |">x</span>', binaryOperators, true],
            ['<span @title="n|">x</span>', ["ndef", "not"], false],
            ["<span @title=\"'a |'\">x</span>", [], false],
        ] as const) {
            it(`should suggest the keywords ${JSON.stringify(keywords)} at ${JSON.stringify(text)}`, async () => {
                const fullText = `:: P\n${text}`;
                const offset = fullText.lastIndexOf("|");
                const doc = buildDocument({
                    content:
                        fullText.slice(0, offset) + fullText.slice(offset + 1),
                });

                const results = await completeInSugarCube(
                    doc.getText(),
                    "P",
                    doc.positionAt(offset),
                );

                // Editors sort by sortText, or else the label
                const sortKey = (i: CompletionItem) => i.sortText ?? i.label;
                const sorted = (results?.items ?? []).toSorted((a, b) =>
                    sortKey(a) < sortKey(b) ? -1 : 1,
                );
                const isKeyword = (i: CompletionItem) =>
                    i.kind === CompletionItemKind.Keyword;
                expect(
                    sorted.slice(0, keywords.length).map((i) => i.label),
                ).to.eql(keywords);
                expect(sorted.slice(keywords.length).some(isKeyword)).to.be
                    .false;
                expect(sorted.length > keywords.length).to.equal(othersFollow);
            });
        }
    });

    describe("Story Formats", () => {
        it("should call story formats' generateCompletions method", async () => {
            const doc = buildDocument({ uri: "fake-uri", content: "words" });
            const position = Position.create(0, 4);
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "mock-ifid",
                    storyFormat: { format: "FakeFormat" },
                },
                "fake-uri",
            );
            const completionList = CompletionList.create([
                { label: "story completion" },
            ]);
            const mockApi: uut.CompletionGenerationAPI = {
                embeddedDocumentDoComplete: async () => null,
                getStoryFormatParser: () => {
                    return {
                        id: "FakeFormat",
                        generateCompletions: () => completionList,
                    } as unknown as StoryFormatParser;
                },
            };

            const result = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
                mockApi,
            );

            expect(result).to.eql(completionList);
        });

        it("should pass deferred embedded documents to story formats' generateCompletions method", async () => {
            const doc = buildDocument({ uri: "fake-uri", content: "words" });
            const position = Position.create(0, 4);
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "mock-ifid",
                    storyFormat: { format: "FakeFormat" },
                },
                "fake-uri",
            );
            index.setEmbeddedDocuments("fake-uri", [
                embeddedLanguagesModule.EmbeddedDocument.create(
                    "inner-uri",
                    "javascript",
                    "words",
                    0,
                    doc,
                    false,
                    true,
                ),
            ]);
            const completionList = CompletionList.create([
                { label: "story completion" },
            ]);
            const mockApi: uut.CompletionGenerationAPI = {
                embeddedDocumentDoComplete: async () => null,
                getStoryFormatParser: () => {
                    return {
                        id: "FakeFormat",
                        generateCompletions: (
                            doc: TextDocument,
                            pos: Position,
                            deferred: embeddedLanguagesModule.EmbeddedDocument[],
                            index: Index,
                        ) => {
                            if (
                                deferred.length !== 1 ||
                                deferred[0].deferToStoryFormat !== true
                            ) {
                                return null;
                            }
                            return completionList;
                        },
                    } as unknown as StoryFormatParser;
                },
            };

            const result = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
                mockApi,
            );

            expect(result).to.eql(completionList);
        });
    });

    describe("Passage-wide Embedded Documents vs Other Completions", () => {
        it("should complete links before passage-wide embedded documents", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Passage [[ ",
            });
            const position = Position.create(0, 10);
            const index = new Index();
            index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);
            index.setEmbeddedDocuments("fake-uri", [
                embeddedLanguagesModule.EmbeddedDocument.create(
                    "inner-uri",
                    "html",
                    "ePassage [[ ",
                    0,
                    doc,
                    true,
                ),
            ]);
            const mockApi: uut.CompletionGenerationAPI = {
                embeddedDocumentDoComplete: async (
                    parentDoc: TextDocument,
                    embeddedDoc: embeddedLanguagesModule.EmbeddedDocument,
                ) => {
                    if (embeddedDoc.document.uri === "inner-uri") {
                        return CompletionList.create([
                            CompletionItem.create("Embedded completion"),
                        ]);
                    }
                    return null;
                },
                getStoryFormatParser: () => undefined,
            };

            const result = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
                mockApi,
            );

            expect(result?.items[0].label).to.eql("Testy");
        });

        it("should complete story format-specific items before passage-wide embedded documents", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Passage cont",
            });
            const position = Position.create(0, 10);
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "mock-ifid",
                    storyFormat: { format: "FakeFormat" },
                },
                "fake-uri",
            );
            const completionList = CompletionList.create([
                { label: "story completion" },
            ]);
            index.setEmbeddedDocuments("fake-uri", [
                embeddedLanguagesModule.EmbeddedDocument.create(
                    "inner-uri",
                    "html",
                    "ePassage cont",
                    0,
                    doc,
                    true,
                ),
            ]);
            const mockApi: uut.CompletionGenerationAPI = {
                embeddedDocumentDoComplete: async (
                    parentDoc: TextDocument,
                    embeddedDoc: embeddedLanguagesModule.EmbeddedDocument,
                ) => {
                    if (embeddedDoc.document.uri === "inner-uri") {
                        return CompletionList.create([
                            CompletionItem.create("Embedded completion"),
                        ]);
                    }
                    return null;
                },
                getStoryFormatParser: () => {
                    return {
                        id: "FakeFormat",
                        generateCompletions: () => completionList,
                    } as unknown as StoryFormatParser;
                },
            };

            const result = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
                mockApi,
            );

            expect(result).to.eql(completionList);
        });

        it("should complete passage-wide embedded documents", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Passage cont",
            });
            const position = Position.create(0, 10);
            const index = new Index();
            index.setEmbeddedDocuments("fake-uri", [
                embeddedLanguagesModule.EmbeddedDocument.create(
                    "inner-uri",
                    "html",
                    "Passage cont",
                    0,
                    doc,
                    true,
                ),
            ]);
            const mockApi: uut.CompletionGenerationAPI = {
                embeddedDocumentDoComplete: async (
                    parentDoc: TextDocument,
                    embeddedDoc: embeddedLanguagesModule.EmbeddedDocument,
                ) => {
                    if (embeddedDoc.document.uri === "inner-uri") {
                        return CompletionList.create([
                            CompletionItem.create("Embedded completion"),
                        ]);
                    }
                    return null;
                },
                getStoryFormatParser: () => undefined,
            };

            const result = await uut.generateCompletions(
                doc,
                position,
                index,
                true,
                mockApi,
            );

            expect(result?.items).to.eql([{ label: "Embedded completion" }]);
        });
    });
});
