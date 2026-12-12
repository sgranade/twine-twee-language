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

/**
 * Take the cursor out of a text.
 *
 * @param textWithCursor Text with `|` at the cursor. The cursor is the last
 * `|`, since a link's text can hold one.
 * @returns The text without the cursor, and the cursor's offset.
 */
function splitAtCursor(textWithCursor: string): {
    text: string;
    offset: number;
} {
    const offset = textWithCursor.lastIndexOf("|");
    if (offset === -1) {
        throw new Error(`No | cursor in ${JSON.stringify(textWithCursor)}`);
    }
    return {
        text:
            textWithCursor.slice(0, offset) + textWithCursor.slice(offset + 1),
        offset,
    };
}

/**
 * A completion API whose embedded documents at "inner-uri" complete to
 * `embedded`, and whose story format, if `storyFormat` is given, is
 * "FakeFormat" with that `generateCompletions`.
 *
 * @param options Embedded documents' items and the story format's
 * completion function.
 * @returns The API.
 */
function mockApi({
    embedded,
    storyFormat,
}: {
    embedded?: CompletionItem[];
    storyFormat?: StoryFormatParser["generateCompletions"];
} = {}): uut.CompletionGenerationAPI {
    return {
        embeddedDocumentDoComplete: async (_parent, embeddedDoc) =>
            embedded !== undefined && embeddedDoc.document.uri === "inner-uri"
                ? CompletionList.create(embedded)
                : null,
        getStoryFormatParser: () =>
            storyFormat === undefined
                ? undefined
                : ({
                      id: "FakeFormat",
                      generateCompletions: storyFormat,
                  } as unknown as StoryFormatParser),
    };
}

/**
 * An index whose story data names the story format "FakeFormat".
 *
 * @returns The index.
 */
function fakeFormatIndex(): Index {
    const index = new Index();
    index.setStoryData(
        { ifid: "mock-ifid", storyFormat: { format: "FakeFormat" } },
        "fake-uri",
    );
    return index;
}

/**
 * Complete in a StoryData passage's JSON.
 *
 * @param jsonWithCursor The JSON, with `|` at the cursor.
 * @param options Names of passages in another file, and whether the JSON
 * language service completes too (otherwise only the StoryData
 * completions do).
 * @returns The completions.
 */
function storyDataCompletionsAt(
    jsonWithCursor: string,
    { passages = [] as string[], jsonService = false } = {},
) {
    const { text: json, offset } = splitAtCursor(jsonWithCursor);
    const header = ":: StoryData\n";
    const doc = buildDocument({
        uri: "fake-uri",
        content: `${header}${json}\n`,
    });
    const index = new Index();
    index.setPassages(
        "other-uri",
        passages.map((label) => buildPassage({ label })),
    );
    index.setEmbeddedDocuments("fake-uri", [
        embeddedLanguagesModule.EmbeddedDocument.create(
            embeddedLanguagesModule.storyDataJSONUri,
            "json",
            json,
            header.length,
            doc,
        ),
    ]);
    return uut.generateCompletions(
        doc,
        doc.positionAt(header.length + offset),
        index,
        true,
        jsonService ? undefined : mockApi(),
    );
}

/**
 * Complete in a one-line document in a project with one passage, `Testy`.
 *
 * The cursor is given as the text around it, since a link's text holds `|`.
 *
 * @param before Text before the cursor.
 * @param after Text after the cursor.
 * @param options Whether the client supports completion list item defaults.
 * @returns The completions.
 */
function linkCompletionsAt(
    before: string,
    after = "",
    { itemDefaults = true } = {},
) {
    const doc = buildDocument({ uri: "fake-uri", content: before + after });
    const index = new Index();
    index.setPassages("fake-uri", [buildPassage({ label: "Testy" })]);
    return uut.generateCompletions(
        doc,
        doc.positionAt(before.length),
        index,
        itemDefaults,
    );
}

/**
 * What the project around a passage's completion holds.
 */
interface ProjectOptions {
    /**
     * SugarCube version in the story data. No story data if undefined.
     */
    sugarCube?: string;
    /**
     * Tags on the passage being completed in.
     */
    tags?: readonly string[];
    /**
     * Tags in the project, each on a passage in a file of its own.
     */
    projectTags?: readonly string[];
    /**
     * Names of passages in another file.
     */
    passages?: readonly string[];
    /**
     * Story variables another file sets.
     */
    variables?: readonly string[];
    /**
     * Whether the client supports completion list item defaults. Default
     * true.
     */
    itemDefaults?: boolean;
}

/**
 * Complete at the `|` in a passage whose header starts the document.
 *
 * @param textWithCursor Document text with `|` at the cursor (the last
 * one). A `:: P` header goes before it unless it starts with `::`.
 * @param options What the project holds.
 * @returns The completions.
 */
function completionsAt(
    textWithCursor: string,
    {
        sugarCube,
        tags = [],
        projectTags = [],
        passages = [],
        variables = [],
        itemDefaults = true,
    }: ProjectOptions = {},
) {
    const { text, offset } = splitAtCursor(
        textWithCursor.startsWith("::")
            ? textWithCursor
            : `:: P\n${textWithCursor}`,
    );
    const doc = buildDocument({ uri: "fake-uri", content: text });
    const nameMatch = /^::\s*([^\s[{]+)/.exec(text);
    const name = nameMatch?.[1] ?? "";
    const nameStart = (nameMatch?.[0].length ?? 0) - name.length;
    const passage = buildPassage({
        label: name,
        location: {
            uri: "fake-uri",
            range: Range.create(0, nameStart, 0, nameStart + name.length),
        },
        scope: Range.create(Position.create(0, 0), doc.positionAt(text.length)),
    });
    if (tags.length > 0) {
        passage.tags = tags.map((tag) =>
            buildTag(
                tag,
                Location.create("fake-uri", Range.create(0, 0, 0, 0)),
            ),
        );
    }
    const index = new Index();
    if (sugarCube !== undefined) {
        index.setStoryData(
            {
                ifid: "mock-ifid",
                storyFormat: { format: "SugarCube", formatVersion: sugarCube },
            },
            "fake-uri",
        );
    }
    index.setPassages("fake-uri", [passage]);
    index.setPassages(
        "other-uri",
        passages.map((label) =>
            buildPassage({
                label,
                location: { uri: "other-uri", range: Range.create(0, 0, 0, 0) },
            }),
        ),
    );
    projectTags.forEach((tag, i) => {
        const uri = `tags-uri-${i}`;
        const tagged = buildPassage({
            label: `Tagged${i}`,
            location: { uri, range: Range.create(0, 3, 0, 10) },
        });
        tagged.tags = [
            buildTag(tag, Location.create(uri, Range.create(0, 0, 0, 0))),
        ];
        index.setPassages(uri, [tagged]);
    });
    index.setReferences(
        "other-uri",
        variables.map((contents) => ({
            contents,
            locations: [Location.create("other-uri", Range.create(0, 0, 0, 1))],
            kind: OSugarCubeSymbolKind.VariableSet,
        })),
    );
    return uut.generateCompletions(
        doc,
        doc.positionAt(offset),
        index,
        itemDefaults,
    );
}

/**
 * Complete at the `|` in a passage of a SugarCube 2.37.3 project.
 *
 * @param textWithCursor Document text, as for `completionsAt`.
 * @param options What the project holds.
 * @returns The completions.
 */
function completeInSugarCubeAt(
    textWithCursor: string,
    options: ProjectOptions = {},
) {
    return completionsAt(textWithCursor, { sugarCube: "2.37.3", ...options });
}

describe("Completions", () => {
    describe("Embedded Documents", () => {
        const tenLines = "0123456789\n123456789\n123456789";

        it("should let embedded documents create their own completions", async () => {
            const doc = buildDocument({ uri: "fake-uri", content: tenLines });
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

            const result = await uut.generateCompletions(
                doc,
                Position.create(1, 9),
                index,
                true,
                mockApi({
                    embedded: [CompletionItem.create("my completion!")],
                }),
            );

            expect(result?.items).to.eql([{ label: "my completion!" }]);
        });

        it("should adjust embedded document completions' edit range to be relative to the enclosing document", async () => {
            const doc = buildDocument({ uri: "fake-uri", content: tenLines });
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
            const item = CompletionItem.create("my completion!");
            item.textEdit = TextEdit.replace(
                Range.create(0, 1, 0, 5),
                "changeit!",
            );

            const result = await uut.generateCompletions(
                doc,
                Position.create(1, 9),
                index,
                true,
                mockApi({ embedded: [item] }),
            );

            expect(result?.items[0].textEdit).to.eql({
                newText: "changeit!",
                range: Range.create(1, 7, 2, 1),
            });
        });

        it("should not let deferred-to-story-format documents create their own completions", async () => {
            const doc = buildDocument({ uri: "fake-uri", content: tenLines });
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

            const result = await uut.generateCompletions(
                doc,
                Position.create(1, 9),
                index,
                true,
                mockApi({
                    embedded: [CompletionItem.create("my completion!")],
                }),
            );

            expect(result).to.be.null;
        });

        it("should complete links before passage-wide embedded documents", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Passage [[ ",
            });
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

            const result = await uut.generateCompletions(
                doc,
                Position.create(0, 10),
                index,
                true,
                mockApi({
                    embedded: [CompletionItem.create("Embedded completion")],
                }),
            );

            expect(result?.items[0].label).to.eql("Testy");
        });

        it("should complete story format-specific items before passage-wide embedded documents", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Passage cont",
            });
            const index = fakeFormatIndex();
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

            const result = await uut.generateCompletions(
                doc,
                Position.create(0, 10),
                index,
                true,
                mockApi({
                    embedded: [CompletionItem.create("Embedded completion")],
                    storyFormat: () => completionList,
                }),
            );

            expect(result).to.eql(completionList);
        });

        it("should complete passage-wide embedded documents", async () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Passage cont",
            });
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

            const result = await uut.generateCompletions(
                doc,
                Position.create(0, 10),
                index,
                true,
                mockApi({
                    embedded: [CompletionItem.create("Embedded completion")],
                }),
            );

            expect(result?.items).to.eql([{ label: "Embedded completion" }]);
        });

        describe("StoryData JSON", () => {
            it("should add an IFID value when completing the ifid property", async () => {
                const completions = await storyDataCompletionsAt('{\n"|"\n}', {
                    jsonService: true,
                });
                const ifidItem = completions?.items.find((item) =>
                    item.insertText?.includes("ifid"),
                );

                // Slice the result to pull the end IFID out
                const result = ifidItem?.insertText?.slice(-39, -3) ?? "nope";

                expect(uuid.validate(result)).to.be.true;
                expect(uuid.version(result)).to.equal(4);
            });

            it("should generate and suggest an IFID value", async () => {
                const result =
                    await storyDataCompletionsAt('{\n"ifid": "|"\n}');

                // Slice the result to remove the quote marks
                const ifid = result?.items[0].label.slice(1, -1) ?? "nope";
                expect(uuid.validate(ifid)).to.be.true;
                expect(uuid.version(ifid)).to.equal(4);
            });

            it("should suggest story formats", async () => {
                const result = await storyDataCompletionsAt(
                    '{\n"format": "|"\n}',
                );

                expect(result?.items.map((i) => i.label)).to.eql([
                    '"Chapbook"',
                    '"Harlowe"',
                    '"SugarCube"',
                ]);
            });

            it("should suggest passage names for the starting passage", async () => {
                const result = await storyDataCompletionsAt(
                    '{\n"start": "|"\n}',
                    { passages: ["Testy"] },
                );

                expect(result?.items.map((i) => i.label)).to.eql(['"Testy"']);
            });

            it("should suggest color names for tag-colors", async () => {
                const result = await storyDataCompletionsAt(
                    '{\n"tag-colors": { "test": "|" }\n}',
                );

                expect(result?.items.map((i) => i.label)).to.eql([
                    '"gray"',
                    '"red"',
                    '"orange"',
                    '"yellow"',
                    '"green"',
                    '"blue"',
                    '"purple"',
                ]);
            });
        });
    });

    describe("Links", () => {
        it("should put the edit range on each item for clients without item defaults", async () => {
            const results = await linkCompletionsAt(" [[ ", "", {
                itemDefaults: false,
            });

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0].textEdit).to.eql({
                range: Range.create(0, 3, 0, 4),
                newText: "Testy",
            });
        });

        // The text before and after the cursor (^ in the test names, since
        // link text holds |) and the range the passage name replaces, or
        // null for no passage names.
        for (const [before, after, range] of [
            // The passage part of a link runs to its end or its ]]
            [" [[ ", "", Range.create(0, 3, 0, 4)],
            [" [[ t", "oupe", Range.create(0, 3, 0, 9)],
            [
                " [[ ",
                "replace all of this ]] but not this",
                Range.create(0, 3, 0, 24),
            ],
            // After a | or ->, which come before the passage
            [" [[ t", "oupe |", null],
            [" [[ t", "oupe ->", null],
            [
                " [[ toupe | other p",
                "assage \nother",
                Range.create(0, 11, 0, 26),
            ],
            [
                " [[ toupe -> other ",
                "passage \nother",
                Range.create(0, 12, 0, 27),
            ],
            [
                " [[ toupe | replace",
                " this ]] but not this",
                Range.create(0, 11, 0, 25),
            ],
            [
                " [[ toupe -> other ",
                "passage ]] not here",
                Range.create(0, 12, 0, 27),
            ],
            // A setter's ][ ends the passage and the setter isn't a passage
            [
                " [[ toupe | replace",
                " this ][$x to 1]]",
                Range.create(0, 11, 0, 25),
            ],
            [" [[ go | Testy ][ Te", "[$x]]", null],
            [" [[ go -> Testy ][ Te", "[$x]]", null],
            [" [[ go | Testy]", "[$x]]", null],
            // [[target<-display]]: a `|` or `->` anywhere in the link wins
            // over `<-`
            [" [[ Testy <- di", "]]", null],
            [" [[ Te", " <- display]]", Range.create(0, 3, 0, 7)],
            [" [[ a <- b | Te", "]]", Range.create(0, 12, 0, 15)],
            [" [[ a", " <- b | c]]", null],
            [" [[ a", " <- b -> c]]", null],
        ] as const) {
            it(`should ${range === null ? "not suggest a passage" : "suggest a passage"} at ${JSON.stringify(before + "^" + after)}`, async () => {
                const results = await linkCompletionsAt(before, after);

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
            const results = await completionsAt(":: Testy [|]\nContents", {
                projectTags: ["other-tag", "separate-tag"],
            });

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
            const results = await completionsAt(":: Testy [tag |]\nContents", {
                tags: ["tag"],
                projectTags: ["other-tag", "tag"],
            });

            expect(results?.items.map((i) => i.label)).to.eql([
                "other-tag",
                DisableDiagnosticTag,
            ]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 14, 0, 14),
            );
        });

        it("should suggest diagnostic codes after a diagnostic-disabling tag", async () => {
            const results = await completionsAt(
                ":: Testy [tt3-disable |]\nContents",
            );

            expect(results?.items.map((i) => i.label)).to.eql([
                ...diagnosticCodeSet,
            ]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 22, 0, 22),
            );
        });

        it("should suggest diagnostic codes other than existing ones after a diagnostic-disabling tag", async () => {
            const results = await completionsAt(
                ":: Testy [tt3-disable missing-passage,|]\nContents",
            );

            expect(results?.items.map((i) => i.label)).to.eql(
                [...diagnosticCodeSet].filter((c) => c !== "missing-passage"),
            );
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 38, 0, 38),
            );
        });

        it("should keep suggesting the diagnostic code being typed after a comma", async () => {
            const results = await completionsAt(
                ":: Testy [tt3-disable missing-passage,missing-close-paren|]\nContents",
            );

            expect(results?.items.map((i) => i.label)).to.eql(
                [...diagnosticCodeSet].filter((c) => c !== "missing-passage"),
            );
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 38, 0, 57),
            );
        });

        it("should set the edit range to cover a partly typed tag", async () => {
            const results = await completionsAt(":: Testy [ta|]\nContents", {
                projectTags: ["tag"],
            });

            expect(results?.items.map((i) => i.label)).to.eql([
                "tag",
                DisableDiagnosticTag,
            ]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(0, 10, 0, 12),
            );
        });

        // The tag list follows the parser's header rules. The range the tag
        // being completed covers, or null for no tags.
        for (const [text, range] of [
            [":: Testy [ta| other]\nContents", Range.create(0, 10, 0, 12)],
            [':: Testy [tag] {|"position":"1,1"}\nContents', null],
            // A [ in metadata doesn't start a tag list
            [':: P {"p":"[|"}\nContents', null],
            [':: P {"p":"[a b|"}\nContents', null],
            [':: P [tag] {"p":"[|"}\nContents', null],
            [':: P [t|] {"p":1}\nContents', Range.create(0, 6, 0, 7)],
            // A { in the tag list is part of a tag
            [":: P [a{b|]\nContents", Range.create(0, 6, 0, 9)],
            [":: P [a|{b]\nContents", Range.create(0, 6, 0, 9)],
            // An escaped ] doesn't end the list, and a CRLF line end does
            [":: P [a\\]b|]\nContents", Range.create(0, 6, 0, 10)],
            [":: P [w|\r\nContents", Range.create(0, 6, 0, 7)],
        ] as const) {
            it(`should ${range === null ? "not suggest tags" : "suggest tags"} at ${JSON.stringify(text)}`, async () => {
                const results = await completionsAt(text, {
                    projectTags: ["wide"],
                });

                if (range === null) {
                    expect(results).to.be.null;
                } else {
                    expect(results?.items.map((i) => i.label)).to.have.members([
                        "wide",
                        DisableDiagnosticTag,
                    ]);
                    expect(results?.itemDefaults?.editRange).to.eql(range);
                }
            });
        }

        it("should suggest SugarCube's special tags along with the project's tags", async () => {
            const results = await completeInSugarCubeAt(":: P [|]\nContents", {
                projectTags: ["project-tag"],
            });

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

        it("should suggest SugarCube's media tags after Twine. at the end of the document", async () => {
            const results = await completeInSugarCubeAt(":: P [Twine.|");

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

        it("should not suggest SugarCube's special tags the passage already has", async () => {
            const results = await completeInSugarCubeAt(
                ":: P [nobr |]\nContents",
                { tags: ["nobr"] },
            );

            const labels = results?.items.map((i) => i.label);
            expect(labels).to.include("widget");
            expect(labels).not.to.include("nobr");
        });

        describe("At the end of the document", function () {
            // A hang here blocks the event loop, so mocha's timeout can't
            // fire. The calls run in a worker that the helper terminates.
            this.timeout(workerTimeoutMs + 1000);

            /**
             * Complete in a one-line document holding passage P's header
             * in a project whose other passage has the tags `wide` and
             * `narrow`.
             *
             * @param textWithCursor The header, with `|` at the cursor.
             * @returns The completions.
             */
            const completeInWorker = (textWithCursor: string) => {
                const { text, offset } = splitAtCursor(textWithCursor);
                const passage = buildPassage({
                    label: "P",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(0, 3, 0, 4),
                    },
                    scope: Range.create(0, 0, 0, text.length),
                });
                const other = buildPassage({
                    label: "Other",
                    scope: Range.create(10, 0, 11, 1),
                });
                other.tags = [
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
                return generateCompletionsInWorker(
                    text,
                    Position.create(0, offset),
                    [passage, other],
                );
            };

            it("should suggest tags in an unclosed tag list", async () => {
                const results = await completeInWorker(":: P [w|");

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
                const results = await completeInWorker(":: P [w]|");

                expect(results).to.be.null;
            });
        });
    });

    describe("SugarCube", () => {
        it("should put the edit range on each item for clients without item defaults", async () => {
            const results = await completeInSugarCubeAt("<<= Sa|", {
                itemDefaults: false,
            });

            expect(results?.itemDefaults).to.be.undefined;
            expect(
                results?.items.find((i) => i.label === "Save")?.textEdit,
            ).to.eql({
                range: Range.create(1, 4, 1, 6),
                newText: "Save",
            });
        });

        it("should suggest special passages in a passage header's name", async () => {
            const results = await completeInSugarCubeAt(":: Story|\nContents");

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
            const results = await completeInSugarCubeAt(
                ":: Passage|\nContents",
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
            const results = await completeInSugarCubeAt(":: Story|\nContents", {
                sugarCube: "2.17.0",
            });

            const labels = results?.items.map((i) => i.label);
            expect(labels).to.include("StoryInit");
            expect(labels).not.to.include("StoryInterface");
        });

        it("should not suggest deprecated special passages", async () => {
            const results = await completeInSugarCubeAt(":: Story|\nContents");

            const labels = results?.items.map((i) => i.label);
            expect(labels).to.include("StoryInit");
            expect(labels).not.to.include("StoryShare");
        });

        it("should not suggest special passages that already exist in the project", async () => {
            const results = await completeInSugarCubeAt(":: Story|\nContents", {
                passages: ["StoryInit"],
            });

            const labels = results?.items.map((i) => i.label);
            expect(labels).to.include("StoryCaption");
            expect(labels).not.to.include("StoryInit");
        });

        it("should still suggest the special passage a header already names", async () => {
            const results = await completeInSugarCubeAt(
                ":: StoryInit|\nContents",
            );

            expect(results?.items.map((i) => i.label)).to.include("StoryInit");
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
                const results = await completeInSugarCubeAt(text, {
                    passages: ["Next"],
                    variables: ["$dest"],
                });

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
                const results = await completeInSugarCubeAt(text);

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
            const completionList = CompletionList.create([
                { label: "story completion" },
            ]);

            const result = await uut.generateCompletions(
                doc,
                Position.create(0, 4),
                fakeFormatIndex(),
                true,
                mockApi({ storyFormat: () => completionList }),
            );

            expect(result).to.eql(completionList);
        });

        it("should insert each item's textEditText (keeping its label) for clients without item defaults", async () => {
            const doc = buildDocument({ uri: "fake-uri", content: "[ al" });
            const completionList = CompletionList.create([
                { label: "align", textEditText: "align ${1:center}" },
            ]);
            completionList.itemDefaults = {
                insertTextFormat: InsertTextFormat.Snippet,
                editRange: Range.create(0, 2, 0, 4),
            };

            const result = await uut.generateCompletions(
                doc,
                Position.create(0, 4),
                fakeFormatIndex(),
                false,
                mockApi({ storyFormat: () => completionList }),
            );

            expect(result?.items[0]).to.include({
                label: "align",
                insertTextFormat: InsertTextFormat.Snippet,
            });
            expect(result?.items[0].textEdit).to.eql({
                range: Range.create(0, 2, 0, 4),
                newText: "align ${1:center}",
            });
        });

        it("should keep an item's own edit and format for clients without item defaults", async () => {
            const doc = buildDocument({ uri: "fake-uri", content: "<<i" });
            const ownEdit = TextEdit.replace(
                Range.create(0, 2, 0, 3),
                "if $1>>$0<</if>>",
            );
            const completionList = CompletionList.create([
                {
                    label: "if",
                    textEdit: ownEdit,
                    insertTextFormat: InsertTextFormat.Snippet,
                },
            ]);
            completionList.itemDefaults = {
                insertTextFormat: InsertTextFormat.PlainText,
                editRange: Range.create(0, 0, 0, 3),
            };

            const result = await uut.generateCompletions(
                doc,
                Position.create(0, 3),
                fakeFormatIndex(),
                false,
                mockApi({ storyFormat: () => completionList }),
            );

            expect(result?.items[0].textEdit).to.eql(ownEdit);
            expect(result?.items[0].insertTextFormat).to.equal(
                InsertTextFormat.Snippet,
            );
        });

        it("should pass deferred embedded documents to story formats' generateCompletions method", async () => {
            const doc = buildDocument({ uri: "fake-uri", content: "words" });
            const index = fakeFormatIndex();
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

            const result = await uut.generateCompletions(
                doc,
                Position.create(0, 4),
                index,
                true,
                mockApi({
                    storyFormat: (_doc, _pos, deferred) =>
                        deferred.length === 1 &&
                        deferred[0].deferToStoryFormat === true
                            ? completionList
                            : null,
                }),
            );

            expect(result).to.eql(completionList);
        });
    });
});
