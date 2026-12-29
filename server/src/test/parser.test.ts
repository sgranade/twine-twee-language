import "mocha";
import { expect } from "chai";

import { Range, Location } from "vscode-languageserver";

import { DiagnosticCodes, StoryFormat } from "@tt3/shared";
import { ParseLevel } from "../parser-types";
import { StoryFormatParser } from "../passage-text-parsers/types";
import { TwineSymbolKind } from "../project-index";
import { MockCallbacks, buildDocument, buildParsingState } from "./builders";
import {
    describeError,
    describePassageTokens,
    describeRange,
    describeReference,
} from "./passage-text-parsers/describe-results";

import * as uut from "../parser";

/**
 * Describe the results that callbacks received.
 *
 * @returns The callbacks and some of their results: references and errors as
 * the strings that `describe-results.ts` documents, and embedded documents as
 * `[language, text, range]`.
 */
function describeResults(callbacks: MockCallbacks) {
    return {
        callbacks,
        references: callbacks.references.map((r) => describeReference(r, {})),
        errors: callbacks.errors.map(describeError),
        embedded: callbacks.embeddedDocuments.map(({ document, range }) => [
            document.languageId,
            document.getText(),
            describeRange(range),
        ]),
    };
}

/**
 * Parse a Twee document.
 *
 * @param content The document's text.
 * @param options.storyFormat Story format from before the parse.
 * @param options.getParser Gets the story format's parser. By default, there is none.
 */
function parseTwee(
    content: string,
    {
        parseLevel = ParseLevel.Full,
        storyFormat,
        getParser = () => undefined,
    }: {
        parseLevel?: ParseLevel;
        storyFormat?: StoryFormat;
        getParser?: (
            format: StoryFormat | undefined,
        ) => StoryFormatParser | undefined;
    } = {},
) {
    const callbacks = new MockCallbacks();
    uut.parse(
        buildDocument({ uri: "fake-uri", content }),
        callbacks,
        parseLevel,
        storyFormat,
        getParser,
    );
    return describeResults(callbacks);
}

/**
 * Build a story format's parser that has only the given functions.
 */
function mockFormatParser(
    functions: Partial<StoryFormatParser>,
): StoryFormatParser {
    return { id: "FakeFormat", ...functions } as StoryFormatParser;
}

describe("Server Twine Parser", () => {
    describe("Passages", () => {
        describe("General", () => {
            it("should create a folding range on a passage", () => {
                const { callbacks } = parseTwee(
                    ":: Passage 1\nP1 contents\n\n:: Passage 2\nP2 contents",
                );

                expect(callbacks.foldingRanges.map(describeRange)).to.eql([
                    "0:0-2:0",
                    "3:0-4:11",
                ]);
            });

            // Each row is [header, the passage's name, its tags, any problems]
            for (const [header, name, tags, codes] of [
                [String.raw`:: \[Passage\] \1 `, "[Passage] 1", undefined, []],
                // A backslash that's escaped itself doesn't escape a bracket
                [String.raw`::a\\[t]`, "a\\", ["t"], []],
                [String.raw`::a\\\[t\]`, String.raw`a\[t]`, undefined, []],
                [String.raw`::a\\{"size":"1,1"}`, "a\\", undefined, []],
                [String.raw`:: P [z a\\]`, "P", ["z", "a\\"], []],
                [String.raw`:: P [z a\\\]]`, "P", ["z", String.raw`a\]`], []],
                [
                    String.raw`:: a\\]`,
                    String.raw`a\]`,
                    undefined,
                    [DiagnosticCodes.PassageNameWithClosingCharacter],
                ],
                [
                    String.raw`:: a {"size":"1,1"} \\[t\\]`,
                    "a",
                    undefined,
                    [DiagnosticCodes.PassageTagsAfterMetadata],
                ],
            ] as const) {
                it(`should properly decode escaped characters in ${header}`, () => {
                    const { callbacks } = parseTwee(`${header}\nP1 contents`);
                    const [passage] = callbacks.passages;

                    expect(passage.name.contents).to.equal(name);
                    expect(passage.tags?.map((t) => t.contents)).to.eql(tags);
                    expect(callbacks.errors.map((e) => e.code)).to.eql(codes);
                });
            }

            it("should call back with the passage's name and its location", () => {
                const { callbacks } = parseTwee(":: Passage 1 \nP1 contents");

                expect(callbacks.passages[0].name).to.eql({
                    contents: "Passage 1",
                    location: Location.create(
                        "fake-uri",
                        Range.create(0, 3, 0, 12),
                    ),
                });
            });

            // Each row is [header, its tags, each use of a tag if that differs]
            for (const [header, tags, uses = tags] of [
                [
                    ":: Passage 1 [tag-1  tag_2]",
                    ["tag-1@0:14-19", "tag_2@0:21-26"],
                ],
                [
                    String.raw`:: Passage 1 [tag-1 \[tag_2\]]`,
                    ["tag-1@0:14-19", "[tag_2]@0:20-29"],
                ],
                // A tag that's part of an earlier tag
                [":: P [ab a]", ["ab@0:6-8", "a@0:9-10"]],
                // A repeated tag has one tag and a reference at each use
                [
                    ":: P [a b a]",
                    ["a@0:6-7", "b@0:8-9"],
                    ["a@0:6-7", "b@0:8-9", "a@0:10-11"],
                ],
                // Whitespace at the list's ends makes no empty tag
                [":: P [ a ]", ["a@0:7-8"]],
                [":: P []", []],
            ] as [string, string[], string[]?][]) {
                it(`should locate the tags in ${JSON.stringify(header)}`, () => {
                    const { callbacks, references } = parseTwee(
                        `${header}\nP1 contents`,
                    );

                    expect(
                        callbacks.passages[0].tags?.map((tag) =>
                            describeReference(
                                { ...tag, kind: TwineSymbolKind.Tag },
                                {},
                            ),
                        ),
                    ).to.eql(tags.map((t) => `${t} Tag`));
                    expect(references).to.eql(uses.map((t) => `${t} Tag`));
                });
            }

            for (const [tag, isScript, isStylesheet] of [
                ["script", true, false],
                ["not-a-script", false, false],
                ["stylesheet", false, true],
                ["not-a-stylesheet", false, false],
            ] as const) {
                it(`should set isScript to ${isScript} and isStylesheet to ${isStylesheet} for the tag ${tag}`, () => {
                    const { callbacks } = parseTwee(
                        `:: Passage 1 [${tag}]\nP1 contents`,
                    );

                    expect(callbacks.passages[0]).to.include({
                        isScript,
                        isStylesheet,
                    });
                });
            }

            for (const [description, hasFormat] of [
                ["the story format has no stylesheet hook", true],
                ["there's no story format", false],
            ] as const) {
                it(`should embed a stylesheet passage, with image markup left raw, if ${description}`, () => {
                    const received: string[] = [];

                    const { embedded } = parseTwee(
                        ":: Passage 1 [stylesheet]\nbody{background:[img[bg.png]]}",
                        {
                            getParser: () =>
                                hasFormat
                                    ? mockFormatParser({
                                          parsePassageText: (text) => {
                                              received.push(text);
                                          },
                                      })
                                    : undefined,
                        },
                    );

                    expect(embedded).to.eql([
                        ["css", "body{background:[img[bg.png]]}", "1:0-30"],
                    ]);
                    expect(received).to.eql([]);
                });
            }

            // Which of the story format's functions get the passage's text.
            // Each row is [header, function called]
            for (const [header, expected] of [
                ["P [Twine.private]", undefined],
                ["P [Twine.private script]", undefined],
                ["P [stylesheet Twine.private]", undefined],
                ["P [script stylesheet]", "passage"],
                ["P [stylesheet]", "stylesheet"],
                // Only SugarCube skips these
                ["P [annotation]", "passage"],
            ] as const) {
                it(`should send the text of ":: ${header}" to ${expected ?? "no"} parser`, () => {
                    const headerLine = `:: ${header}\n`;
                    const calls: [string, string, number][] = [];

                    const { callbacks } = parseTwee(
                        `${headerLine}P1 contents`,
                        {
                            getParser: () =>
                                mockFormatParser({
                                    parsePassageText: (text, index) => {
                                        calls.push(["passage", text, index]);
                                    },
                                    parseStylesheetPassage: (text, index) => {
                                        calls.push(["stylesheet", text, index]);
                                    },
                                }),
                        },
                    );

                    expect(calls).to.eql(
                        expected
                            ? [[expected, "P1 contents", headerLine.length]]
                            : [],
                    );
                    expect(callbacks.embeddedDocuments).to.eql([]);
                    expect(
                        callbacks.passages.map((p) => p.name.contents),
                    ).to.eql(["P"]);
                    expect(callbacks.references).to.not.be.empty; // The tags
                });
            }

            it("should still read a private StoryTitle and StoryData", () => {
                const { callbacks } = parseTwee(
                    ":: StoryTitle [Twine.private]\nA Title\n\n" +
                        ':: StoryData [Twine.private]\n{"ifid": "mock-ifid"}',
                );

                expect(callbacks.storyTitle).to.equal("A Title");
                expect(callbacks.storyData?.ifid).to.equal("mock-ifid");
            });

            it("should capture the passage's metadata and embed it as JSON", () => {
                const contents = '{"position":"600,400", "size":"100,200"}';

                const { callbacks, embedded } = parseTwee(
                    `:: Passage 1 ${contents}\nP1 contents`,
                );

                expect(callbacks.passages[0].metadata).to.eql({
                    raw: {
                        contents,
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 13, 0, 53),
                        ),
                    },
                    position: "600,400",
                    size: "100,200",
                });
                expect(embedded).to.eql([["json", contents, "0:13-53"]]);
            });

            it("should call back with both the passage's tags and metadata", () => {
                const { callbacks } = parseTwee(
                    ':: Passage 1 [tag-1] {"position":"600,400"}\nP1 contents',
                );
                const [result] = callbacks.passages;

                expect(result.tags).to.eql([
                    {
                        contents: "tag-1",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 14, 0, 19),
                        ),
                    },
                ]);
                expect(result.metadata).to.eql({
                    raw: {
                        contents: '{"position":"600,400"}',
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 21, 0, 43),
                        ),
                    },
                    position: "600,400",
                });
            });

            // Each row is [description, document, each passage's name and scope,
            // parse level]
            for (const [description, content, expected, parseLevel] of [
                [
                    "to the end of the file",
                    ":: Passage 1 \nP1 contents",
                    ["Passage 1@0:0-1:11"],
                    ParseLevel.Full,
                ],
                [
                    "to before the next passage",
                    ":: Passage 1 \nP1 contents\n:: Passage 2",
                    ["Passage 1@0:0-1:11", "Passage 2@2:0-12"],
                    ParseLevel.Full,
                ],
                [
                    "to before the next passage on Windows",
                    ":: Passage 1 \r\nP1 contents\r\n:: Passage 2",
                    ["Passage 1@0:0-1:11", "Passage 2@2:0-12"],
                    ParseLevel.Full,
                ],
                [
                    "when told to parse passage names only",
                    ":: Passage 1\nP1 contents\n",
                    ["Passage 1@0:0-1:11"],
                    ParseLevel.PassageNames,
                ],
            ] as const) {
                it(`should set a passage's scope ${description}`, () => {
                    const { callbacks } = parseTwee(content, { parseLevel });

                    expect(
                        callbacks.passages.map(
                            ({ name, scope }) =>
                                `${name.contents}@${describeRange(scope)}`,
                        ),
                    ).to.eql(expected);
                });
            }

            it("should not call back on a passage when told to parse StoryData only", () => {
                const { callbacks } = parseTwee(":: Passage 1\nP1 contents", {
                    parseLevel: ParseLevel.StoryData,
                });

                expect(callbacks.passages).to.be.empty;
            });
        });

        describe("Special Passages", () => {
            for (const [description, content, parseLevel] of [
                [
                    "with a newline after it",
                    ":: StoryTitle\nSweet title!\n",
                    ParseLevel.Full,
                ],
                [
                    "at the end of the file",
                    ":: StoryTitle\nSweet title!",
                    ParseLevel.Full,
                ],
                [
                    "on Windows",
                    ":: StoryTitle\r\nSweet title!",
                    ParseLevel.Full,
                ],
                [
                    "when told to parse passage names only",
                    ":: StoryTitle\r\nSweet title!",
                    ParseLevel.PassageNames,
                ],
            ] as const) {
                it(`should call back on StoryTitle with the title and its range ${description}`, () => {
                    const { callbacks } = parseTwee(content, { parseLevel });

                    expect(callbacks.storyTitle).to.equal("Sweet title!");
                    expect(callbacks.storyTitleRange).to.eql(
                        Range.create(1, 0, 1, 12),
                    );
                });
            }

            it("should not call back on StoryTitle if told to parse only StoryData passages", () => {
                const { callbacks } = parseTwee(
                    ":: StoryTitle\r\nSweet title!",
                    { parseLevel: ParseLevel.StoryData },
                );

                expect(callbacks.storyTitleRange).to.be.undefined;
            });

            const multilineStoryData =
                "{\n" +
                '\t"ifid": "62891577-8D8E-496F-B46C-9FF0194C0EAC"\n' +
                "}\n";

            it("should call back on StoryData with an embedded passage", () => {
                const { embedded } = parseTwee(
                    `:: StoryData\n${multilineStoryData}\n:: NextPassage\nContent`,
                );

                expect(embedded).to.eql([
                    ["json", multilineStoryData, "1:0-4:0"],
                ]);
            });

            for (const [description, eol, parseLevel] of [
                ["", "\n", ParseLevel.Full],
                [" on Windows", "\r\n", ParseLevel.Full],
                [
                    " when told to parse passage names only",
                    "\n",
                    ParseLevel.PassageNames,
                ],
                [
                    " when told to parse StoryData only",
                    "\n",
                    ParseLevel.StoryData,
                ],
            ] as const) {
                it(`should call back on StoryData with the data's range${description}`, () => {
                    const { callbacks } = parseTwee(
                        `:: StoryData\n${multilineStoryData}`.replace(
                            /\n/g,
                            eol,
                        ),
                        { parseLevel },
                    );

                    expect(callbacks.storyDataRange).to.eql(
                        Range.create(1, 0, 3, 1),
                    );
                });
            }

            // Each row is [description, StoryData's JSON besides the IFID, the
            // properties read besides the IFID]
            for (const [description, json, expected] of [
                ["the IFID", {}, {}],
                [
                    "the format",
                    { format: "MySuperSweetFormat" },
                    { storyFormat: { format: "MySuperSweetFormat" } },
                ],
                [
                    "the format version",
                    { format: "MySuperSweetFormat", "format-version": "17.2" },
                    {
                        storyFormat: {
                            format: "MySuperSweetFormat",
                            formatVersion: "17.2",
                        },
                    },
                ],
                [
                    "no format version if there's no format",
                    { "format-version": "17.2" },
                    {},
                ],
                ["the start passage", { start: "17.2" }, { start: "17.2" }],
                [
                    "the tag colors",
                    { "tag-colors": { "tag-1": "black" } },
                    { tagColors: { "tag-1": "black" } },
                ],
                ["the zoom level", { zoom: 0.83 }, { zoom: 0.83 }],
            ] as const) {
                it(`should read from StoryData ${description}`, () => {
                    const ifid = "62891577-8D8E-496F-B46C-9FF0194C0EAC";

                    const { callbacks } = parseTwee(
                        ":: StoryData\n" +
                            JSON.stringify({ ifid, ...json }, null, "\t"),
                    );

                    expect(callbacks.storyData).to.eql({ ifid, ...expected });
                });
            }

            // Each row is [description, StoryData's JSON, each reference's
            // [name, source text, kind]]
            for (const [description, json, expected] of [
                [
                    "the start passage and tag colors as references",
                    '{"start": "Menu", "tag-colors": {"foo": "red", "bar": "blue"}}',
                    [
                        ["Menu", "Menu", TwineSymbolKind.Passage],
                        ["foo", "foo", TwineSymbolKind.Tag],
                        ["bar", "bar", TwineSymbolKind.Tag],
                    ],
                ],
                [
                    "decoded names at their source text",
                    String.raw`{"start": "Say \"hi\"", "tag-colors": {"caf\u00e9\\": "red"}}`,
                    [
                        [
                            'Say "hi"',
                            String.raw`Say \"hi\"`,
                            TwineSymbolKind.Passage,
                        ],
                        [
                            "caf\u00e9\\",
                            String.raw`caf\u00e9\\`,
                            TwineSymbolKind.Tag,
                        ],
                    ],
                ],
                [
                    "a tag whose color isn't a string",
                    '{"tag-colors": {"foo": 3}}',
                    [["foo", "foo", TwineSymbolKind.Tag]],
                ],
                ["no empty start", '{"start": ""}', []],
                ["no empty tag", '{"tag-colors": {"": "red"}}', []],
                ["no start that isn't a string", '{"start": 17}', []],
                ["no unclosed start", '{"start": "Menu\n}', []],
                [
                    "no tag colors that aren't an object",
                    '{"tag-colors": "foo"}',
                    [],
                ],
            ] as [string, string, [string, string, TwineSymbolKind][]][]) {
                it(`should capture ${description} in StoryData`, () => {
                    const content = `:: StoryData\n${json}\n\n:: Other\nText`;
                    const doc = buildDocument({ content });

                    const { callbacks } = parseTwee(content);

                    expect(callbacks.references).to.eql(
                        expected.map(([contents, source, kind]) => {
                            const start = content.indexOf(source);
                            return {
                                contents,
                                location: Location.create(
                                    "fake-uri",
                                    Range.create(
                                        doc.positionAt(start),
                                        doc.positionAt(start + source.length),
                                    ),
                                ),
                                kind,
                                writtenIn: "json-string",
                            };
                        }),
                    );
                });
            }

            const storyDataJson = '{"ifid": "real", "format": "RealFormat"}';

            // Each row is [header as written, whether it's StoryData's]
            for (const [header, isStoryData] of [
                [":: StoryData", true],
                ["::StoryData", true],
                [":: StoryData [tag]", true],
                [':: StoryData {"position":"1,1"}', true],
                [":: Story\\Data", true],
                [":: StoryData old", false],
                [":: StoryData-old", false],
                [":: StoryData.old", false],
                [":: StoryData \\[x\\]", false],
                [":: StoryData]", false],
                ["::\nStoryData", false],
            ] as [string, boolean][]) {
                it(`should ${isStoryData ? "" : "not "}read ${JSON.stringify(header)} as StoryData`, () => {
                    for (const eol of ["\n", "\r\n"]) {
                        for (const level of [
                            ParseLevel.StoryData,
                            ParseLevel.Full,
                        ]) {
                            let format: string | undefined = "Initial";
                            const content = `${header}\n${storyDataJson}\n\n:: Other\nText`;

                            const { callbacks } = parseTwee(
                                content.replace(/\n/g, eol),
                                {
                                    parseLevel: level,
                                    storyFormat: { format },
                                    getParser: (f) => {
                                        format = f?.format;
                                        return undefined;
                                    },
                                },
                            );

                            expect(callbacks.storyData?.ifid).to.equal(
                                isStoryData ? "real" : undefined,
                            );
                            expect(callbacks.storyDataRange).to.eql(
                                isStoryData
                                    ? Range.create(1, 0, 1, 40)
                                    : undefined,
                            );
                            expect(format).to.equal(
                                isStoryData && level === ParseLevel.Full
                                    ? "RealFormat"
                                    : "Initial",
                            );
                        }
                    }
                });
            }

            it("should read StoryData with no contents at the end of the file", () => {
                const { callbacks } = parseTwee(":: Other\n:: StoryData", {
                    parseLevel: ParseLevel.StoryData,
                });

                expect(callbacks.storyData).to.eql({ ifid: "" });
                expect(callbacks.storyDataRange).to.eql(
                    Range.create(1, 12, 1, 12),
                );
            });

            it("should report a StoryData header's tags and diagnostics once", () => {
                const { callbacks } = parseTwee(
                    `:: StoryData [tag] junk\n${storyDataJson}`,
                );

                expect(callbacks.storyData?.ifid).to.equal("real");
                expect(callbacks.references.map((r) => r.contents)).to.eql([
                    "tag",
                ]);
                expect(callbacks.errors.map((e) => e.code)).to.eql([
                    DiagnosticCodes.PassageHeaderTextAfterTags,
                ]);
            });
        });

        describe("Passage Text Parsing", () => {
            // Each row is [description, initial format, document, each parsed
            // passage's [name, text]]
            for (const [description, format, content, expected] of [
                [
                    "initial story format",
                    "FakeFormat",
                    ":: Passage\nI am the passage contents!\n",
                    [["Passage", "I am the passage contents!\n"]],
                ],
                [
                    "story format in the StoryData passage",
                    "OtherFormat",
                    ":: Passage\nI am the passage contents!\n\n" +
                        ":: StoryData\n" +
                        "{\n" +
                        '\t"ifid": "62891577-8D8E-496F-B46C-9FF0194C0EAC",\n' +
                        '\t"format": "FakeFormat"\n' +
                        "}\n\n" +
                        ":: Other Passage\nMe? Also contents!\n\n",
                    [
                        ["Passage", "I am the passage contents!\n\n"],
                        ["Other Passage", "Me? Also contents!\n\n"],
                    ],
                ],
            ] as const) {
                it(`should parse passage text, with the current passage set, based on the ${description}`, () => {
                    const received: [string | undefined, string][] = [];

                    parseTwee(content, {
                        storyFormat: { format },
                        getParser: (f) =>
                            f?.format === "FakeFormat"
                                ? mockFormatParser({
                                      parsePassageText: (text, _, state) => {
                                          received.push([
                                              state.currentPassage?.name
                                                  .contents,
                                              text,
                                          ]);
                                      },
                                  })
                                : undefined,
                    });

                    expect(received).to.eql(expected);
                });
            }
        });

        describe("Links", () => {
            /**
             * Parse a link that starts at 2:12, which is index 51.
             */
            function parseLink(link: string) {
                const header = ":: Passage\n";
                const passage = `We shall introduce: a link!\nHere it is: ${link}\n`;
                const callbacks = new MockCallbacks();
                const formatState = { passageTokens: {} };
                uut.findAndParseLinks(
                    passage,
                    header.length,
                    buildParsingState({ content: header + passage, callbacks }),
                    formatState,
                );
                return {
                    ...describeResults(callbacks),
                    tokens: describePassageTokens(formatState.passageTokens),
                };
            }

            it("should produce no semantic tokens for an empty [[]] link", () => {
                expect(parseLink("[[]]").tokens).to.be.empty;
            });

            // Each row is [description, link, tokens, references]
            for (const [description, link, tokens, references] of [
                [
                    "[[target]] link",
                    "[[ target passage ]]",
                    ["target passage@54 class"],
                    [
                        "target passage@2:15-29 Passage writtenIn=link-target-only",
                    ],
                ],
                [
                    "[[target]] link that's a URL",
                    "[[ https://herewe.go/ ]]",
                    [],
                    [],
                ],
                [
                    "[[display|target]] link",
                    "[[display w a string | target passage ]]",
                    [
                        "display w a string@53 string",
                        "|@72 keyword",
                        "target passage@74 class",
                    ],
                    ["target passage@2:35-49 Passage writtenIn=link-after-bar"],
                ],
                [
                    "[[display->target]] link",
                    "[[display w a string -> target passage ]]",
                    [
                        "display w a string@53 string",
                        "->@72 keyword",
                        "target passage@75 class",
                    ],
                    [
                        "target passage@2:36-50 Passage writtenIn=link-after-arrow",
                    ],
                ],
                [
                    "[[target<-display]] link",
                    "[[ target passage <- display w a string ]]",
                    [
                        "target passage@54 class",
                        "<-@69 keyword",
                        "display w a string@72 string",
                    ],
                    [
                        "target passage@2:15-29 Passage writtenIn=link-before-arrow",
                    ],
                ],
            ] as const) {
                it(`should capture the semantic tokens and passage reference for a ${description}`, () => {
                    const result = parseLink(link);

                    expect(result.tokens).to.eql(tokens);
                    expect(result.references).to.eql(references);
                });
            }
        });

        describe("Html", () => {
            it("should embed an HTML style tag's contents and blank out the tag", () => {
                const header = ":: Passage\n";
                const passage =
                    "Some content.\n" +
                    "More content<style>\n" +
                    "  html {\n" +
                    "    margin: 1px;\n" +
                    "  }\n" +
                    "</style> And final content";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks,
                });

                const result = uut.findAndParseHtml(
                    passage,
                    header.length,
                    state,
                );

                expect(describeResults(callbacks).embedded).to.eql([
                    ["css", "\n  html {\n    margin: 1px;\n  }\n", "2:19-6:0"],
                ]);
                expect(result).to.eql(
                    "Some content.\n" +
                        "More content        " +
                        "         " +
                        "                 " +
                        "    " +
                        "         And final content",
                );
            });
        });
    });

    describe("Errors", () => {
        describe("Diagnostic Generation", () => {
            it("should not log a diagnostic that the current passage disables", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "fake content",
                    callbacks,
                });
                state.currentPassageDisabledDiagnostics = new Set([
                    DiagnosticCodes.IncorrectJavaScript,
                ]);

                uut.logDiagnostic(
                    DiagnosticCodes.IncorrectJavaScript,
                    1,
                    4,
                    state,
                );

                expect(callbacks.errors).to.be.empty;
            });
        });

        describe("Passages", () => {
            describe("General", () => {
                for (const [description, header, expected] of [
                    [
                        "flag passages with metadata before tags",
                        ':: Passage 1 {"position":"600,400"} [tag]',
                        [
                            "Error@0:36-41 passage-tags-after-metadata: Tags need to come before metadata",
                        ],
                    ],
                    [
                        "flag passages with text after metadata",
                        ':: Passage 1 {"position":"600,400"} Bad!',
                        [
                            "Error@0:36-40 passage-header-text-after-metadata: Passage headers can't have text after metadata",
                        ],
                    ],
                    [
                        "flag passages with text after tags when there is no metadata",
                        ":: Passage 1 [tag1] Bad!",
                        [
                            "Error@0:20-24 passage-header-text-after-tags: Passage headers can't have text after tags",
                        ],
                    ],
                    [
                        "flag passages with names containing unescaped link markup metacharacters",
                        ":: Passage ] 1 } Bad!",
                        [
                            "Error@0:11-12 passage-name-with-closing-character: Passage names can't include } or ] without a \\ in front of it",
                            "Error@0:15-16 passage-name-with-closing-character: Passage names can't include } or ] without a \\ in front of it",
                        ],
                    ],
                    [
                        "flag passages with badly-formatted tags",
                        ":: Passage 1 [nopers",
                        [
                            "Error@0:13-20 incorrect-passage-tag-format: Tags aren't formatted correctly; are you missing a ']'?",
                        ],
                    ],
                    [
                        "warn when trying to disable non-existent diagnostics",
                        ":: Passage 1 [tt3-disable missing-passage,nope,incorrect-javascript]",
                        [
                            "Warning@0:42-46 unrecognized-diagnostic-code: Unrecognized diagnostic code",
                        ],
                    ],
                ] as const) {
                    it(`should ${description}`, () => {
                        const { errors } = parseTwee(`${header}\nP1 contents`);

                        expect(errors).to.eql(expected);
                    });
                }
            });
        });
    });
});
