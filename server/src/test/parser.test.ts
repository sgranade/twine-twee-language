import "mocha";
import { expect } from "chai";

import { Range, Position, Location } from "vscode-languageserver";

import { DiagnosticCodes, StoryFormat } from "@tt3/shared";
import { ParseLevel } from "../parser-types";
import { ParsingState, StoryFormatParser } from "../passage-text-parsers/types";
import { TwineSymbolKind } from "../project-index";
import { ETokenType } from "../semantic-tokens";
import { MockCallbacks, buildDocument, buildParsingState } from "./builders";

import * as uut from "../parser";

function buildStoryData({
    ifid = "9F187C0A-AE64-465A-8B13-B30B9DE446E2",
    format = "Chapbook",
    formatVersion = "1.0.0",
    start = "Start",
    tagColors = { bar: "green" },
    zoom = 1.0,
}) {
    return {
        ifid: ifid,
        format: format,
        "format-version": formatVersion,
        start: start,
        "tag-colors": tagColors,
        zoom: zoom,
    };
}

const noStoryFormatParser = () => undefined;

describe("Server Twine Parser", () => {
    describe("Passages", () => {
        describe("General", () => {
            it("should call back on a passage", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: Passage 1\nP1 contents\n\n:: Passage 2\nP2 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.passages.length).to.equal(2);
            });

            it("should create a folding range on a passage", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: Passage 1\nP1 contents\n\n:: Passage 2\nP2 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.foldingRanges).to.eql([
                    Range.create(0, 0, 2, 0),
                    Range.create(3, 0, 4, 11),
                ]);
            });

            it("should call back with the passage's name", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 \nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.passages[0].name.contents).to.equal(
                    "Passage 1",
                );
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
                    const callbacks = new MockCallbacks();
                    const doc = buildDocument({
                        content: `${header}\nP1 contents`,
                    });

                    uut.parse(
                        doc,
                        callbacks,
                        ParseLevel.Full,
                        undefined,
                        noStoryFormatParser,
                    );
                    const [passage] = callbacks.passages;

                    expect(passage.name.contents).to.equal(name);
                    expect(passage.tags?.map((t) => t.contents)).to.eql(tags);
                    expect(callbacks.errors.map((e) => e.code)).to.eql(codes);
                });
            }

            it("should call back with the passage name's location", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 \nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const result = callbacks.passages[0].name.location;
                expect(result.range.start).to.eql(Position.create(0, 3));
                expect(result.range.end).to.eql(Position.create(0, 12));
            });

            it("should call back with the passage's tag names and locations captured", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: ":: Passage 1 [tag-1  tag_2]\nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const result = callbacks.passages[0].tags;

                expect(result).to.eql([
                    {
                        contents: "tag-1",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 14, 0, 19),
                        ),
                    },
                    {
                        contents: "tag_2",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 21, 0, 26),
                        ),
                    },
                ]);
            });

            it("should capture the passage tags as tag references", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: ":: Passage 1 [tag-1  tag_2]\nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "tag-1",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 14, 0, 19),
                        ),
                        kind: TwineSymbolKind.Tag,
                    },
                    {
                        contents: "tag_2",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 21, 0, 26),
                        ),
                        kind: TwineSymbolKind.Tag,
                    },
                ]);
            });

            it("should ignore repeated tags", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 [tag-1 tag_2 tag-1]\nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const result = callbacks.passages[0].tags?.map(
                    (x) => x.contents,
                );

                expect(result).to.eql(["tag-1", "tag_2"]);
            });

            // Tags as [contents, start, end] on the header line
            for (const [header, tags, references] of [
                // A tag that's part of an earlier tag
                [
                    ":: P [ab a]",
                    [
                        ["ab", 6, 8],
                        ["a", 9, 10],
                    ],
                    [
                        ["ab", 6, 8],
                        ["a", 9, 10],
                    ],
                ],
                // A repeated tag has one tag and a reference at each use
                [
                    ":: P [a b a]",
                    [
                        ["a", 6, 7],
                        ["b", 8, 9],
                    ],
                    [
                        ["a", 6, 7],
                        ["b", 8, 9],
                        ["a", 10, 11],
                    ],
                ],
                // Whitespace at the list's ends makes no empty tag
                [":: P [ a ]", [["a", 7, 8]], [["a", 7, 8]]],
                [":: P []", [], []],
            ] as [
                string,
                [string, number, number][],
                [string, number, number][],
            ][]) {
                it(`should locate the tags in ${JSON.stringify(header)}`, () => {
                    const callbacks = new MockCallbacks();
                    const doc = buildDocument({
                        uri: "fake-uri",
                        content: `${header}\nP1 contents`,
                    });

                    uut.parse(
                        doc,
                        callbacks,
                        ParseLevel.Full,
                        undefined,
                        noStoryFormatParser,
                    );

                    const at = ([contents, start, end]: [
                        string,
                        number,
                        number,
                    ]) => ({
                        contents,
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, start, 0, end),
                        ),
                    });
                    expect(callbacks.passages[0].tags).to.eql(tags.map(at));
                    expect(
                        callbacks.references.filter(
                            (r) => r.kind === TwineSymbolKind.Tag,
                        ),
                    ).to.eql(
                        references.map((r) => ({
                            ...at(r),
                            kind: TwineSymbolKind.Tag,
                        })),
                    );
                });
            }

            it("should capture passage tags with escaped metacharacters", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: ":: Passage 1 [tag-1 \\[tag_2\\]]\nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const result = callbacks.passages[0].tags;

                expect(result).to.eql([
                    {
                        contents: "tag-1",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 14, 0, 19),
                        ),
                    },
                    {
                        contents: "[tag_2]",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 20, 0, 29),
                        ),
                    },
                ]);
            });

            it("should call back on passages with the script tag with the passage's isScript set", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 [script]\nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.passages[0].isScript).to.be.true;
            });

            it("should call back on passages without the script tag with the passage's isScript not set", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 [not-a-script]\nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.passages[0].isScript).to.be.false;
            });

            it("should call back on passages with the stylesheet tag with the passage's isStylesheet set", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 [stylesheet]\nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.passages[0].isStylesheet).to.be.true;
            });

            it("should call back on passages without the stylesheet tag with the passage's isStylesheet not set", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 [not-a-stylesheet]\nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.passages[0].isStylesheet).to.be.false;
            });

            it("should call back on stylesheet passages with an embedded passage", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 [stylesheet]\nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const [result] = callbacks.embeddedDocuments;

                expect(result.document.getText()).to.eql("P1 contents");
                expect(result.document.languageId).to.eql("css");
                expect(result.range).to.eql(Range.create(1, 0, 1, 11));
            });

            it("should leave image markup raw in a stylesheet passage if the story format has no stylesheet hook", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: Passage 1 [stylesheet]\nbody{background:[img[bg.png]]}",
                });
                const receivedContents: string[] = [];

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    () =>
                        ({
                            id: "FakeFormat",
                            parsePassageText: (passageText: string) => {
                                receivedContents.push(passageText);
                            },
                        }) as unknown as StoryFormatParser,
                );

                expect({
                    css: callbacks.embeddedDocuments.map((d) =>
                        d.document.getText(),
                    ),
                    receivedContents,
                }).to.eql({
                    css: ["body{background:[img[bg.png]]}"],
                    receivedContents: [],
                });
            });

            it("should leave image markup raw in a stylesheet passage if there's no story format", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: Passage 1 [stylesheet]\nbody{background:[img[bg.png]]}",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(
                    callbacks.embeddedDocuments.map((d) =>
                        d.document.getText(),
                    ),
                ).to.eql(["body{background:[img[bg.png]]}"]);
            });

            it("should send a stylesheet passage to the story format's stylesheet hook", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 [stylesheet]\nP1 contents",
                });
                const received: [string, number][] = [];

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    () =>
                        ({
                            id: "FakeFormat",
                            parsePassageText: () => {},
                            parseStylesheetPassage: (
                                passageText: string,
                                textIndex: number,
                            ) => {
                                received.push([passageText, textIndex]);
                            },
                        }) as unknown as StoryFormatParser,
                );

                expect({
                    css: callbacks.embeddedDocuments.length,
                    received,
                }).to.eql({ css: 0, received: [["P1 contents", 26]] });
            });

            // Which of the story format's functions get the passage's text.
            // Each row is [header, functions called]
            for (const [header, expected] of [
                ["P [Twine.private]", []],
                ["P [Twine.private script]", []],
                ["P [stylesheet Twine.private]", []],
                ["P [script stylesheet]", ["passage"]],
                ["P [stylesheet]", ["stylesheet"]],
                // Only SugarCube skips these
                ["P [annotation]", ["passage"]],
            ] as [string, string[]][]) {
                it(`should send the text of ":: ${header}" to ${expected[0] ?? "no"} parser`, () => {
                    const callbacks = new MockCallbacks();
                    const doc = buildDocument({
                        content: `:: ${header}\nP1 contents`,
                    });
                    const called: string[] = [];

                    uut.parse(
                        doc,
                        callbacks,
                        ParseLevel.Full,
                        undefined,
                        () =>
                            ({
                                id: "FakeFormat",
                                parsePassageText: () => called.push("passage"),
                                parseStylesheetPassage: () =>
                                    called.push("stylesheet"),
                            }) as unknown as StoryFormatParser,
                    );

                    expect(called).to.eql(expected);
                    expect(callbacks.embeddedDocuments).to.eql([]);
                    expect(
                        callbacks.passages.map((p) => p.name.contents),
                    ).to.eql(["P"]);
                    expect(callbacks.references).to.not.be.empty; // The tags
                });
            }

            it("should still read a private StoryTitle and StoryData", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: StoryTitle [Twine.private]\nA Title\n\n" +
                        ':: StoryData [Twine.private]\n{"ifid": "mock-ifid"}',
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyTitle).to.equal("A Title");
                expect(callbacks.storyData?.ifid).to.equal("mock-ifid");
            });

            it("should call back with the passage's metadata captured", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    uri: "fake-uri",
                    content:
                        ':: Passage 1 {"position":"600,400", "size":"100,200"}\nP1 contents',
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const [result] = callbacks.passages;

                expect(result.metadata).to.eql({
                    raw: {
                        contents: '{"position":"600,400", "size":"100,200"}',
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 13, 0, 53),
                        ),
                    },
                    position: "600,400",
                    size: "100,200",
                });
            });

            it("should call back on passage metadata with an embedded passage", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ':: Passage 1 {"position":"600,400", "size":"100,200"}\nP1 contents',
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const [result] = callbacks.embeddedDocuments;

                expect(result.document.getText()).to.eql(
                    '{"position":"600,400", "size":"100,200"}',
                );
                expect(result.document.languageId).to.eql("json");
                expect(result.range).to.eql(Range.create(0, 13, 0, 53));
            });

            it("should call back with both the passage's tags and metadata", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    uri: "fake-uri",
                    content:
                        ':: Passage 1 [tag-1] {"position":"600,400"}\nP1 contents',
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const result = callbacks.passages[0];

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

            it("should call back with the passage's scope", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 \nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const result = callbacks.passages[0].scope;

                expect(result.start).to.eql(Position.create(0, 0));
                expect(result.end).to.eql(Position.create(1, 11));
            });

            it("should set a passage's scope to end before the next one", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 \nP1 contents\n:: Passage 2",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const result = callbacks.passages[0].scope;

                expect(result.start).to.eql(Position.create(0, 0));
                expect(result.end).to.eql(Position.create(1, 11));
            });

            it("should set a passage's scope to end before the next one, even on Windows", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1 \r\nP1 contents\r\n:: Passage 2",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const result = callbacks.passages[0].scope;

                expect(result.start).to.eql(Position.create(0, 0));
                expect(result.end).to.eql(Position.create(1, 11));
            });

            it("should call back on a passage even when told to parse Passage Names only", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1\nP1 contents\n",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.PassageNames,
                    undefined,
                    noStoryFormatParser,
                );
                const [result] = callbacks.passages;

                expect(callbacks.passages.length).to.equal(1);
                expect(result.name.contents).to.eql("Passage 1");
                expect(result.scope).to.eql(Range.create(0, 0, 1, 11));
            });

            it("should not call back on a passage when told to parse StoryData only", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage 1\nP1 contents",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.StoryData,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.passages).to.be.empty;
            });
        });

        describe("Special Passages", () => {
            it("should call back on StoryTitle with the story's title", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: StoryTitle\nSweet title!\n",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyTitle).to.eql("Sweet title!");
            });

            it("should call back on StoryTitle with the title's range", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: StoryTitle\nSweet title!",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyTitleRange?.start).to.eql(
                    Position.create(1, 0),
                );
                expect(callbacks.storyTitleRange?.end).to.eql(
                    Position.create(1, 12),
                );
            });

            it("should call back on StoryTitle with the title's range, even on Windows", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: StoryTitle\r\nSweet title!",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyTitleRange?.start).to.eql(
                    Position.create(1, 0),
                );
                expect(callbacks.storyTitleRange?.end).to.eql(
                    Position.create(1, 12),
                );
            });

            it("should call back on StoryTitle even if told to parse only passage names", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: StoryTitle\r\nSweet title!",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.PassageNames,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyTitleRange?.start).to.eql(
                    Position.create(1, 0),
                );
                expect(callbacks.storyTitleRange?.end).to.eql(
                    Position.create(1, 12),
                );
            });

            it("should not call back on StoryTitle if told to parse only StoryData passages", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: StoryTitle\r\nSweet title!",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.StoryData,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyTitleRange).to.be.undefined;
            });

            it("should call back on StoryData with an embedded passage", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: StoryData\n" +
                        "{\n" +
                        '\t"ifid": "62891577-8D8E-496F-B46C-9FF0194C0EAC"\n' +
                        "}\n\n" +
                        ":: NextPassage\nContent",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );
                const [result] = callbacks.embeddedDocuments;

                expect(result.document.getText()).to.eql(
                    "{\n" +
                        '\t"ifid": "62891577-8D8E-496F-B46C-9FF0194C0EAC"\n' +
                        "}\n",
                );
                expect(result.document.languageId).to.eql("json");
                expect(result.range).to.eql(Range.create(1, 0, 4, 0));
            });

            it("should call back on StoryData with the data's range", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: StoryData\n" +
                        "{\n" +
                        '\t"ifid": "62891577-8D8E-496F-B46C-9FF0194C0EAC"\n' +
                        "}\n",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyDataRange?.start).to.eql(
                    Position.create(1, 0),
                );
                expect(callbacks.storyDataRange?.end).to.eql(
                    Position.create(3, 1),
                );
            });

            it("should call back on StoryData with the data's range, even on Windows", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: StoryData\r\n" +
                        "{\r\n" +
                        '\t"ifid": "62891577-8D8E-496F-B46C-9FF0194C0EAC"\r\n' +
                        "}\r\n",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyDataRange?.start).to.eql(
                    Position.create(1, 0),
                );
                expect(callbacks.storyDataRange?.end).to.eql(
                    Position.create(3, 1),
                );
            });

            it("should call back on StoryData with the IFID included", () => {
                const callbacks = new MockCallbacks();
                const storyData = buildStoryData({
                    ifid: "62891577-8D8E-496F-B46C-9FF0194C0EAC",
                });
                const doc = buildDocument({
                    content:
                        ":: StoryData\n" +
                        JSON.stringify(storyData, null, "\t"),
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyData?.ifid).to.eql(
                    "62891577-8D8E-496F-B46C-9FF0194C0EAC",
                );
            });

            it("should call back on StoryData with the format included", () => {
                const callbacks = new MockCallbacks();
                const storyData = buildStoryData({
                    format: "MySuperSweetFormat",
                });
                const doc = buildDocument({
                    content:
                        ":: StoryData\n" +
                        JSON.stringify(storyData, null, "\t"),
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyData?.storyFormat?.format).to.eql(
                    "MySuperSweetFormat",
                );
            });

            it("should call back on StoryData with the format version included", () => {
                const callbacks = new MockCallbacks();
                const storyData = buildStoryData({
                    format: "MySuperSweetFormat",
                    formatVersion: "17.2",
                });
                const doc = buildDocument({
                    content:
                        ":: StoryData\n" +
                        JSON.stringify(storyData, null, "\t"),
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(
                    callbacks.storyData?.storyFormat?.formatVersion,
                ).to.equal("17.2");
            });

            it("should not call back on StoryData with the format version if there is no story format", () => {
                const callbacks = new MockCallbacks();
                const storyData = {
                    ifid: "9F187C0A-AE64-465A-8B13-B30B9DE446E2",
                    "format-version": "17.2",
                };
                const doc = buildDocument({
                    content:
                        ":: StoryData\n" +
                        JSON.stringify(storyData, null, "\t"),
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyData?.storyFormat).to.be.undefined;
            });

            it("should call back on StoryData with the start passage included", () => {
                const callbacks = new MockCallbacks();
                const storyData = buildStoryData({
                    start: "17.2",
                });
                const doc = buildDocument({
                    content:
                        ":: StoryData\n" +
                        JSON.stringify(storyData, null, "\t"),
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyData?.start).to.eql("17.2");
            });

            it("should call back on StoryData with the tag colors included", () => {
                const callbacks = new MockCallbacks();
                const storyData = {
                    ifid: "9F187C0A-AE64-465A-8B13-B30B9DE446E2",
                    "tag-colors": {
                        "tag-1": "black",
                    },
                };
                const doc = buildDocument({
                    content:
                        ":: StoryData\n" +
                        JSON.stringify(storyData, null, "\t"),
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyData?.tagColors).to.eql({
                    "tag-1": "black",
                });
            });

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
                    const callbacks = new MockCallbacks();
                    const doc = buildDocument({
                        uri: "fake-uri",
                        content: `:: StoryData\n${json}\n\n:: Other\nText`,
                    });

                    uut.parse(
                        doc,
                        callbacks,
                        ParseLevel.Full,
                        undefined,
                        noStoryFormatParser,
                    );

                    expect(callbacks.references).to.eql(
                        expected.map(([contents, source, kind]) => {
                            const start = doc.getText().indexOf(source);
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

            it("should call back on StoryData with the zoom level included", () => {
                const callbacks = new MockCallbacks();
                const storyData = buildStoryData({ zoom: 0.83 });
                const doc = buildDocument({
                    content:
                        ":: StoryData\n" +
                        JSON.stringify(storyData, null, "\t"),
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyData?.zoom).to.eql(0.83);
            });

            it("should call back on StoryData even if told to parse passage names only", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: StoryData\n" +
                        "{\n" +
                        '\t"ifid": "62891577-8D8E-496F-B46C-9FF0194C0EAC"\n' +
                        "}\n",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.PassageNames,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyDataRange?.start).to.eql(
                    Position.create(1, 0),
                );
                expect(callbacks.storyDataRange?.end).to.eql(
                    Position.create(3, 1),
                );
            });

            it("should call back on StoryData if told to parse StoryData only", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: StoryData\n" +
                        "{\n" +
                        '\t"ifid": "62891577-8D8E-496F-B46C-9FF0194C0EAC"\n' +
                        "}\n",
                });

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.StoryData,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyDataRange?.start).to.eql(
                    Position.create(1, 0),
                );
                expect(callbacks.storyDataRange?.end).to.eql(
                    Position.create(3, 1),
                );
            });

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
                            const callbacks = new MockCallbacks();
                            let format: string | undefined = "Initial";
                            const content = `${header}\n${storyDataJson}\n\n:: Other\nText`;

                            uut.parse(
                                buildDocument({
                                    content: content.replace(/\n/g, eol),
                                }),
                                callbacks,
                                level,
                                { format },
                                (f) => {
                                    format = f?.format;
                                    return undefined;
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
                const callbacks = new MockCallbacks();

                uut.parse(
                    buildDocument({ content: ":: Other\n:: StoryData" }),
                    callbacks,
                    ParseLevel.StoryData,
                    undefined,
                    noStoryFormatParser,
                );

                expect(callbacks.storyData).to.eql({ ifid: "" });
                expect(callbacks.storyDataRange).to.eql(
                    Range.create(1, 12, 1, 12),
                );
            });

            it("should report a StoryData header's tags and diagnostics once", () => {
                const callbacks = new MockCallbacks();

                uut.parse(
                    buildDocument({
                        content: `:: StoryData [tag] junk\n${storyDataJson}`,
                    }),
                    callbacks,
                    ParseLevel.Full,
                    undefined,
                    noStoryFormatParser,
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
            it("should parse passage text based on the initial story format", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage\nI am the passage contents!\n",
                });
                const receivedContents: string[] = [];

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    {
                        format: "FakeFormat",
                    },
                    (format: StoryFormat | undefined) => {
                        if (format?.format == "FakeFormat") {
                            return {
                                id: "FakeFormat",
                                parsePassageText: (passageText: string) => {
                                    receivedContents.push(passageText);
                                },
                            } as unknown as StoryFormatParser;
                        }
                        return undefined;
                    },
                );

                expect(receivedContents).to.eql([
                    "I am the passage contents!\n",
                ]);
            });

            it("should parse passage text based on the story format in the StoryData passage", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: Passage\nI am the passage contents!\n\n" +
                        ":: StoryData\n" +
                        "{\n" +
                        '\t"ifid": "62891577-8D8E-496F-B46C-9FF0194C0EAC"\n' +
                        '\t"format": "FakeFormat"\n' +
                        "}\n\n" +
                        ":: Other Passage\nMe? Also contents!\n\n",
                });
                const receivedContents: string[] = [];

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    {
                        format: "FakeFormat",
                    },
                    (format: StoryFormat | undefined) => {
                        if (format?.format == "FakeFormat") {
                            return {
                                id: "FakeFormat",
                                parsePassageText: (passageText: string) => {
                                    receivedContents.push(passageText);
                                },
                            } as unknown as StoryFormatParser;
                        }
                        return undefined;
                    },
                );

                expect(receivedContents).to.eql([
                    "I am the passage contents!\n\n",
                    "Me? Also contents!\n\n",
                ]);
            });

            it("should set the current passage in the parsing state before parsing passage text", () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content:
                        ":: Passage to be parsed\nI am the passage contents!\n",
                });
                const receivedContents: string[] = [];

                uut.parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    {
                        format: "FakeFormat",
                    },
                    (format: StoryFormat | undefined) => {
                        if (format?.format == "FakeFormat") {
                            return {
                                id: "FakeFormat",
                                parsePassageText: (
                                    passageText: string,
                                    textIndex: number,
                                    state: ParsingState,
                                ) => {
                                    receivedContents.push(
                                        state.currentPassage?.name.contents ||
                                            "nope!",
                                    );
                                },
                            } as unknown as StoryFormatParser;
                        }
                        return undefined;
                    },
                );

                expect(receivedContents).to.eql(["Passage to be parsed"]);
            });
        });

        describe("Links", () => {
            it("should produce no semantic tokens for an empty [[]] link", () => {
                const header = ":: Passage\n";
                const passage =
                    "We shall introduce: a link!\n" + "Here it is: [[]]\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const storyFormatParsingState = { passageTokens: {} };

                uut.findAndParseLinks(
                    passage,
                    header.length,
                    state,
                    storyFormatParsingState,
                );

                expect(storyFormatParsingState.passageTokens).to.be.empty;
            });

            it("should set semantic tokens for a [[target]] link", () => {
                const header = ":: Passage\n";
                const passage =
                    "We shall introduce: a link!\n" +
                    "Here it is: [[ target passage ]]\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const storyFormatParsingState = { passageTokens: {} };

                uut.findAndParseLinks(
                    passage,
                    2,
                    state,
                    storyFormatParsingState,
                );
                const result = storyFormatParsingState.passageTokens;

                expect(result).to.eql({
                    45: {
                        text: "target passage",
                        at: 45,
                        type: ETokenType.class,
                        modifiers: [],
                    },
                });
            });

            it("should capture the passage reference for a [[target]] link", () => {
                const header = ":: Passage\n";
                const passage =
                    "We shall introduce: a link!\n" +
                    "Here it is: [[ target passage ]]\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const storyFormatParsingState = { passageTokens: {} };

                uut.findAndParseLinks(
                    passage,
                    header.length,
                    state,
                    storyFormatParsingState,
                );
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "target passage",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 15, 2, 29),
                        ),
                        kind: TwineSymbolKind.Passage,
                        writtenIn: "link-target-only",
                    },
                ]);
            });

            it("should not capture a passage reference for a [[target]] link that's a URL", () => {
                const header = ":: Passage\n";
                const passage =
                    "We shall introduce: a URL link!\n" +
                    "Here it is: [[ https://herewe.go/ ]]\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const storyFormatParsingState = { passageTokens: {} };

                uut.findAndParseLinks(
                    passage,
                    header.length,
                    state,
                    storyFormatParsingState,
                );
                const result = callbacks.references;

                expect(result).to.be.empty;
            });

            it("should set semantic tokens for a [[display|target]] link", () => {
                const header = ":: Passage\n";
                const passage =
                    "We shall introduce: a link!\n" +
                    "Here it is: [[display w a string | target passage]]\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const storyFormatParsingState = { passageTokens: {} };

                uut.findAndParseLinks(
                    passage,
                    2,
                    state,
                    storyFormatParsingState,
                );
                const result = storyFormatParsingState.passageTokens;

                expect(result).to.eql({
                    44: {
                        text: "display w a string",
                        at: 44,
                        type: ETokenType.string,
                        modifiers: [],
                    },
                    63: {
                        text: "|",
                        at: 63,
                        type: ETokenType.keyword,
                        modifiers: [],
                    },
                    65: {
                        text: "target passage",
                        at: 65,
                        type: ETokenType.class,
                        modifiers: [],
                    },
                });
            });

            it("should capture the passage reference for a [[display|target]] link", () => {
                const header = ":: Passage\n";
                const passage =
                    "We shall introduce: a link!\n" +
                    "Here it is: [[display w a string | target passage ]]\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const storyFormatParsingState = { passageTokens: {} };

                uut.findAndParseLinks(
                    passage,
                    header.length,
                    state,
                    storyFormatParsingState,
                );
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "target passage",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 35, 2, 49),
                        ),
                        kind: TwineSymbolKind.Passage,
                        writtenIn: "link-after-bar",
                    },
                ]);
            });

            it("should set semantic tokens for a [[display->target]] link", () => {
                const header = ":: Passage\n";
                const passage =
                    "We shall introduce: a link!\n" +
                    "Here it is: [[display w a string -> target passage]]\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const storyFormatParsingState = { passageTokens: {} };

                uut.findAndParseLinks(
                    passage,
                    2,
                    state,
                    storyFormatParsingState,
                );
                const result = storyFormatParsingState.passageTokens;

                expect(result).to.eql({
                    44: {
                        text: "display w a string",
                        at: 44,
                        type: ETokenType.string,
                        modifiers: [],
                    },
                    63: {
                        text: "->",
                        at: 63,
                        type: ETokenType.keyword,
                        modifiers: [],
                    },
                    66: {
                        text: "target passage",
                        at: 66,
                        type: ETokenType.class,
                        modifiers: [],
                    },
                });
            });

            it("should capture the passage reference for a [[display->target]] link", () => {
                const header = ":: Passage\n";
                const passage =
                    "We shall introduce: a link!\n" +
                    "Here it is: [[display w a string -> target passage ]]\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const storyFormatParsingState = { passageTokens: {} };

                uut.findAndParseLinks(
                    passage,
                    header.length,
                    state,
                    storyFormatParsingState,
                );
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "target passage",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 36, 2, 50),
                        ),
                        kind: TwineSymbolKind.Passage,
                        writtenIn: "link-after-arrow",
                    },
                ]);
            });

            it("should set semantic tokens for a [[target<-display]] link", () => {
                const header = ":: Passage\n";
                const passage =
                    "We shall introduce: a link!\n" +
                    "Here it is: [[ target passage <- display w a string ]]\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const storyFormatParsingState = { passageTokens: {} };

                uut.findAndParseLinks(
                    passage,
                    2,
                    state,
                    storyFormatParsingState,
                );
                const result = storyFormatParsingState.passageTokens;

                expect(result).to.eql({
                    45: {
                        text: "target passage",
                        at: 45,
                        type: ETokenType.class,
                        modifiers: [],
                    },
                    60: {
                        text: "<-",
                        at: 60,
                        type: ETokenType.keyword,
                        modifiers: [],
                    },
                    63: {
                        text: "display w a string",
                        at: 63,
                        type: ETokenType.string,
                        modifiers: [],
                    },
                });
            });

            it("should capture the passage reference for a [[target<-display]] link", () => {
                const header = ":: Passage\n";
                const passage =
                    "We shall introduce: a link!\n" +
                    "Here it is: [[ target passage <- display w a string ]]\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const storyFormatParsingState = { passageTokens: {} };

                uut.findAndParseLinks(
                    passage,
                    header.length,
                    state,
                    storyFormatParsingState,
                );
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "target passage",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 15, 2, 29),
                        ),
                        kind: TwineSymbolKind.Passage,
                        writtenIn: "link-before-arrow",
                    },
                ]);
            });
        });

        describe("Html", () => {
            it("should set an embedded document for an HTML style tag", () => {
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
                    callbacks: callbacks,
                });

                uut.findAndParseHtml(passage, header.length, state);
                const [result] = callbacks.embeddedDocuments;

                expect(result.document.getText()).to.eql(
                    "\n  html {\n    margin: 1px;\n  }\n",
                );
                expect(result.document.languageId).to.eql("css");
                expect(result.range).to.eql(Range.create(2, 19, 6, 0));
            });

            it("should replace the HTML style section with blanks in the subsection", () => {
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
                    callbacks: callbacks,
                });

                const result = uut.findAndParseHtml(
                    passage,
                    header.length,
                    state,
                );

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
            it("should flag passages with metadata before tags", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "fake content",
                    callbacks: callbacks,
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
                it("should flag passages with metadata before tags", () => {
                    const callbacks = new MockCallbacks();
                    const doc = buildDocument({
                        content:
                            ':: Passage 1 {"position":"600,400"} [tag]\nP1 contents',
                    });

                    uut.parse(
                        doc,
                        callbacks,
                        ParseLevel.Full,
                        undefined,
                        noStoryFormatParser,
                    );

                    expect(callbacks.errors.length).to.equal(1);
                    expect(callbacks.errors[0].message).to.include(
                        "Tags need to come before metadata",
                    );
                    expect(callbacks.errors[0].range).to.eql(
                        Range.create(0, 36, 0, 41),
                    );
                });

                it("should flag passages with text after metadata", () => {
                    const callbacks = new MockCallbacks();
                    const doc = buildDocument({
                        content:
                            ':: Passage 1 {"position":"600,400"} Bad!\nP1 contents',
                    });

                    uut.parse(
                        doc,
                        callbacks,
                        ParseLevel.Full,
                        undefined,
                        noStoryFormatParser,
                    );

                    expect(callbacks.errors.length).to.equal(1);
                    expect(callbacks.errors[0].message).to.include(
                        "Passage headers can't have text after metadata",
                    );
                    expect(callbacks.errors[0].range).to.eql(
                        Range.create(0, 36, 0, 40),
                    );
                });

                it("should flag passages with text after tags when there is no metadata", () => {
                    const callbacks = new MockCallbacks();
                    const doc = buildDocument({
                        content: ":: Passage 1 [tag1] Bad!\nP1 contents",
                    });

                    uut.parse(
                        doc,
                        callbacks,
                        ParseLevel.Full,
                        undefined,
                        noStoryFormatParser,
                    );

                    expect(callbacks.errors.length).to.equal(1);
                    expect(callbacks.errors[0].message).to.include(
                        "Passage headers can't have text after tags",
                    );
                    expect(callbacks.errors[0].range).to.eql(
                        Range.create(0, 20, 0, 24),
                    );
                });

                it("should flag passages with names containing unescaped link markup metacharacters", () => {
                    const callbacks = new MockCallbacks();
                    const doc = buildDocument({
                        content: ":: Passage ] 1 } Bad!\nP1 contents",
                    });

                    uut.parse(
                        doc,
                        callbacks,
                        ParseLevel.Full,
                        undefined,
                        noStoryFormatParser,
                    );

                    expect(callbacks.errors.length).to.equal(2);
                    expect(callbacks.errors[0].message).to.include(
                        "Passage names can't include } or ] without a \\ in front of it",
                    );
                    expect(callbacks.errors[0].range).to.eql(
                        Range.create(0, 11, 0, 12),
                    );
                    expect(callbacks.errors[1].message).to.include(
                        "Passage names can't include } or ] without a \\ in front of it",
                    );
                    expect(callbacks.errors[1].range).to.eql(
                        Range.create(0, 15, 0, 16),
                    );
                });

                it("should flag passages with badly-formatted tags", () => {
                    const callbacks = new MockCallbacks();
                    const doc = buildDocument({
                        content: ":: Passage 1 [nopers\nP1 contents",
                    });

                    uut.parse(
                        doc,
                        callbacks,
                        ParseLevel.Full,
                        undefined,
                        noStoryFormatParser,
                    );

                    expect(callbacks.errors.length).to.equal(1);
                    expect(callbacks.errors[0].message).to.include(
                        "Tags aren't formatted correctly",
                    );
                    expect(callbacks.errors[0].range).to.eql(
                        Range.create(0, 13, 0, 20),
                    );
                });

                it("should warn when trying to disable non-existent diagnostics", () => {
                    const callbacks = new MockCallbacks();
                    const doc = buildDocument({
                        content:
                            ":: Passage 1 [tt3-disable missing-passage,nope,incorrect-javascript]\nP1 contents",
                    });

                    uut.parse(
                        doc,
                        callbacks,
                        ParseLevel.Full,
                        undefined,
                        noStoryFormatParser,
                    );

                    expect(callbacks.errors.length).to.equal(1);
                    expect(callbacks.errors[0].message).to.include(
                        "Unrecognized diagnostic code",
                    );
                    expect(callbacks.errors[0].range).to.eql(
                        Range.create(0, 42, 0, 46),
                    );
                });
            });
        });
    });
});
