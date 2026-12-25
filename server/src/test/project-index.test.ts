import { expect } from "chai";
import "mocha";
import { Diagnostic, Location, Position, Range } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { DiagnosticCodes } from "@tt3/shared";
import { EmbeddedDocument } from "../embedded-languages";
import { SemanticToken } from "../semantic-tokens";

import { buildPassage, buildTag } from "./builders";
import * as uut from "../project-index";

describe("Project Index", () => {
    describe("Story Title", () => {
        it("should return undefined if no story title has been set", () => {
            const index = new uut.Index();

            const result = index.getStoryTitle();

            expect(result).to.be.undefined;
        });

        it("should set the story title", () => {
            const index = new uut.Index();
            index.setStoryTitle("Title!", "fake-uri");

            const result = index.getStoryTitle();

            expect(result).to.equal("Title!");
        });

        it("should set the story title's URI", () => {
            const index = new uut.Index();
            index.setStoryTitle("Title!", "fake-uri");

            const result = index.getStoryTitleUri();

            expect(result).to.equal("fake-uri");
        });
    });

    describe("Story Data", () => {
        it("should return undefined if no story data has been set", () => {
            const index = new uut.Index();

            const result = index.getStoryData();

            expect(result).to.be.undefined;
        });

        it("should set the story data", () => {
            const index = new uut.Index();
            index.setStoryData(
                {
                    ifid: "fake-ifid",
                    storyFormat: {
                        format: "Fake Format",
                    },
                },
                "fake-uri",
            );

            const result = index.getStoryData();

            expect(result).to.eql({
                ifid: "fake-ifid",
                storyFormat: {
                    format: "Fake Format",
                },
            });
        });

        it("should set the story data's URI", () => {
            const index = new uut.Index();
            index.setStoryData(
                {
                    ifid: "fake-ifid",
                },
                "fake-uri",
            );

            const result = index.getStoryDataUri();

            expect(result).to.equal("fake-uri");
        });
    });

    describe("Passages", () => {
        it("should return undefined for unindexed files", () => {
            const index = new uut.Index();

            const result = index.getPassages("nopers");

            expect(result).to.be.undefined;
        });

        it("should return passages for indexed files", () => {
            const passages = [
                buildPassage({ label: "Passage 1" }),
                buildPassage({ label: "Passage 2" }),
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);

            const result = index.getPassages("fake-uri");

            expect(result).to.eql(passages);
        });
    });

    describe("Definitions", () => {
        it("should return undefined for unindexed files", () => {
            const index = new uut.Index();

            const result = index.getDefinitions("nopers", 1);

            expect(result).to.be.undefined;
        });

        it("should return definitions for indexed files", () => {
            const definitions = [
                {
                    contents: "one",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: 1,
                },
                {
                    contents: "two",
                    location: Location.create(
                        "fake-uri",
                        Range.create(5, 6, 7, 8),
                    ),
                    kind: 2,
                },
            ];
            const index = new uut.Index();
            index.setDefinitions("fake-uri", definitions);

            const result = index.getDefinitions("fake-uri", 1);

            expect(result).to.eql([
                {
                    contents: "one",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: 1,
                },
            ]);
        });
    });

    describe("References", () => {
        it("should return undefined for unindexed files", () => {
            const index = new uut.Index();

            const result = index.getReferences("nopers", 1);

            expect(result).to.be.undefined;
        });

        it("should return references for indexed files", () => {
            const references = [
                {
                    contents: "one",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: 1,
                },
                {
                    contents: "two",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: 2,
                },
            ];
            const index = new uut.Index();
            index.setReferences("fake-uri", references);

            const result = index.getReferences("fake-uri", 1);

            expect(result).to.eql([
                {
                    contents: "one",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: 1,
                },
            ]);
        });
    });

    describe("Embedded Documents", () => {
        it("should return an empty array for an unindexed file", () => {
            const index = new uut.Index();

            const result = index.getEmbeddedDocuments("nopers");

            expect(result).to.be.empty;
        });

        it("should return embedded documents for indexed files", () => {
            const docs: EmbeddedDocument[] = [
                EmbeddedDocument.create(
                    "fake-sub-uri",
                    "json",
                    '{ "prop": 7 }',
                    7,
                    TextDocument.create("fake-uri", "", 2, "fake-content"),
                ),
            ];
            const index = new uut.Index();
            index.setEmbeddedDocuments("fake-uri", docs);

            const result = index.getEmbeddedDocuments("fake-uri");

            expect(result).to.eql(docs);
        });
    });

    describe("Tokens", () => {
        it("should return an empty array for an unindexed file", () => {
            const index = new uut.Index();

            const result = index.getSemanticTokens("nopers");

            expect(result).to.be.empty;
        });

        it("should return tokens for indexed files", () => {
            const fakeTokens: SemanticToken[] = [
                {
                    line: 1,
                    char: 2,
                    length: 3,
                    tokenModifiers: [1],
                    tokenType: 2,
                },
            ];
            const index = new uut.Index();
            index.setSemanticTokens("fake-uri", fakeTokens);

            const result = index.getSemanticTokens("fake-uri");

            expect(result).to.eql(fakeTokens);
        });
    });

    describe("Folding Ranges", () => {
        it("should return an empty array for an unindexed file", () => {
            const index = new uut.Index();

            const result = index.getFoldingRanges("nopers");

            expect(result).to.be.empty;
        });

        it("should return ranges for indexed files", () => {
            const fakeRanges = [
                Range.create(1, 2, 3, 4),
                Range.create(5, 6, 7, 8),
            ];
            const index = new uut.Index();
            index.setFoldingRanges("fake-uri", fakeRanges);

            const result = index.getFoldingRanges("fake-uri");

            expect(result).to.eql(fakeRanges);
        });
    });

    describe("Decoration Ranges", () => {
        it("should return an empty array for an unindexed file", () => {
            const index = new uut.Index();

            const result = index.getDecorationRanges("nopers");

            expect(result).to.be.empty;
        });

        it("should return ranges for indexed files", () => {
            const fakeRanges = [
                { type: 1, range: Range.create(1, 2, 3, 4) },
                { type: 1, range: Range.create(5, 6, 7, 8) },
            ];
            const index = new uut.Index();
            index.setDecorationRanges("fake-uri", fakeRanges);

            const result = index.getDecorationRanges("fake-uri");

            expect(result).to.eql(fakeRanges);
        });
    });

    describe("Parse Errors", () => {
        it("should return an empty array for missing files", () => {
            const index = new uut.Index();

            const result = index.getParseErrors("nopers");

            expect(result).to.be.empty;
        });

        it("should return errors for indexed files", () => {
            const errors = [
                Diagnostic.create(Range.create(1, 1, 2, 2), "Problem 1"),
                Diagnostic.create(Range.create(3, 3, 4, 4), "Another problem"),
            ];
            const index = new uut.Index();
            index.setParseErrors("fake-uri", errors);

            const result = index.getParseErrors("fake-uri");

            expect(result).to.eql(errors);
        });
    });

    describe("Symbol Locations By Name", () => {
        it("should return undefined for a non-existent symbol", () => {
            const index = new uut.Index();

            const result = index.getSymbolDefinitionsByName(
                "nopers",
                uut.TwineSymbolKind.Passage,
            );

            expect(result).to.be.empty;
        });

        it("should return the location of an indexed passage", () => {
            const passages = [
                buildPassage({ label: "Passage 1" }),
                buildPassage({
                    label: "Passage 2",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(1, 1, 2, 2),
                    },
                }),
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);

            const result = index.getSymbolDefinitionsByName(
                "Passage 2",
                uut.TwineSymbolKind.Passage,
            );

            expect(result).to.eql([
                Location.create("fake-uri", Range.create(1, 1, 2, 2)),
            ]);
        });

        it("should return the location of an indexed symbol definition", () => {
            const definitions = [
                {
                    contents: "one",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: 12,
                },
                {
                    contents: "two",
                    location: Location.create(
                        "fake-uri",
                        Range.create(5, 6, 7, 8),
                    ),
                    kind: 25,
                },
            ];
            const index = new uut.Index();
            index.setDefinitions("fake-uri", definitions);

            const result = index.getSymbolDefinitionsByName("two", 25);

            expect(result).to.eql([
                Location.create("fake-uri", Range.create(5, 6, 7, 8)),
            ]);
        });
    });

    describe("Definition At", () => {
        it("should return undefined for a position where no passage name is defined", () => {
            const passages = [
                buildPassage({ label: "Passage 1" }),
                buildPassage({
                    label: "Passage 2",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(1, 1, 2, 2),
                    },
                }),
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);

            const result = index.getDefinitionAt(
                "fake-uri",
                Position.create(2, 3),
            );

            expect(result).to.be.undefined;
        });

        it("should return the passage for a position in its name", () => {
            const passages = [
                buildPassage({
                    label: "Passage 1",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(1, 1, 2, 2),
                    },
                }),
                buildPassage({
                    label: "Passage 2",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(3, 3, 4, 4),
                    },
                }),
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);

            const result = index.getDefinitionAt(
                "fake-uri",
                Position.create(4, 4),
            );

            expect(result).to.eql({
                contents: "Passage 2",
                location: Location.create("fake-uri", Range.create(3, 3, 4, 4)),
                kind: uut.TwineSymbolKind.Passage,
            });
        });

        it("should return a symbol definition for a position in that definition", () => {
            const definitions = [
                {
                    contents: "one",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: 12,
                },
                {
                    contents: "two",
                    location: Location.create(
                        "fake-uri",
                        Range.create(5, 6, 7, 8),
                    ),
                    kind: 25,
                },
            ];
            const index = new uut.Index();
            index.setDefinitions("fake-uri", definitions);

            const result = index.getDefinitionAt(
                "fake-uri",
                Position.create(6, 4),
            );

            expect(result).to.eql({
                contents: "two",
                location: Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                kind: 25,
            });
        });
    });

    describe("Reference At", () => {
        it("should return undefined for a position with no reference", () => {
            const references = [
                {
                    contents: "one",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: 8,
                },
            ];
            const index = new uut.Index();
            index.setReferences("fake-uri", references);

            const result = index.getReferenceAt(
                "fake-uri",
                Position.create(10, 2),
            );

            expect(result).to.be.undefined;
        });

        it("should return a reference for a position in that reference's location", () => {
            const references = [
                {
                    contents: "one",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: 8,
                },
                {
                    contents: "two",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: 12,
                },
            ];
            const index = new uut.Index();
            index.setReferences("fake-uri", references);

            const result = index.getReferenceAt(
                "fake-uri",
                Position.create(10, 2),
            );

            expect(result).to.eql({
                contents: "two",
                location: Location.create(
                    "fake-uri",
                    Range.create(9, 10, 11, 12),
                ),
                kind: 12,
            });
        });
    });

    describe("All References At", () => {
        it("should return references for a position in one of that references' locations", () => {
            const references = [
                {
                    contents: "one",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: 8,
                },
                {
                    contents: "two",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: 12,
                },
            ];
            const index = new uut.Index();
            index.setReferences("fake-uri", references);

            const result = index.getAllReferencesAt(
                "fake-uri",
                Position.create(10, 2),
            );

            expect(result).to.eql({
                contents: "two",
                locations: [
                    Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                    Location.create("fake-uri", Range.create(9, 10, 11, 12)),
                ],
                kind: 12,
            });
        });
    });

    describe("Definition By Symbol At", () => {
        it("should return undefined for a position where no symbol or reference exists", () => {
            const passages = [
                buildPassage({
                    label: "Passage 1",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(1, 1, 2, 2),
                    },
                }),
                buildPassage({
                    label: "Passage 2",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(3, 3, 4, 4),
                    },
                }),
            ];
            const passageReferences = [
                {
                    contents: "Passage 1",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 2, 5, 4)),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
                {
                    contents: "Passage 2",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);
            index.setReferences("fake-uri", passageReferences);

            const result = index.getDefinitionsBySymbolAt(
                "fake-uri",
                Position.create(2, 3),
            );

            expect(result).to.be.empty;
        });

        it("should return the passage for a position located at a reference to it", () => {
            const passages = [
                buildPassage({
                    label: "Passage 1",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(1, 1, 2, 2),
                    },
                }),
                buildPassage({
                    label: "Passage 2",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(3, 3, 4, 4),
                    },
                }),
            ];
            const passageReferences = [
                {
                    contents: "Passage 1",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 2, 5, 4)),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
                {
                    contents: "Passage 2",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);
            index.setReferences("fake-uri", passageReferences);

            const result = index.getDefinitionsBySymbolAt(
                "fake-uri",
                Position.create(7, 8),
            );

            expect(result).to.eql([
                Location.create("fake-uri", Range.create(3, 3, 4, 4)),
            ]);
        });

        it("should return the passage for a position located at the actual passage", () => {
            const passages = [
                buildPassage({
                    label: "Passage 1",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(1, 1, 2, 2),
                    },
                }),
                buildPassage({
                    label: "Passage 2",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(3, 3, 4, 4),
                    },
                }),
            ];
            const passageReferences = [
                {
                    contents: "Passage 1",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 2, 5, 4)),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
                {
                    contents: "Passage 2",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);
            index.setReferences("fake-uri", passageReferences);

            const result = index.getDefinitionsBySymbolAt(
                "fake-uri",
                Position.create(1, 8),
            );

            expect(result).to.eql([
                Location.create("fake-uri", Range.create(1, 1, 2, 2)),
            ]);
        });

        it("should return the symbol for a position located at the actual symbol definition", () => {
            const definitions = [
                {
                    contents: "one",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: 17,
                },
                {
                    contents: "two",
                    location: Location.create(
                        "fake-uri",
                        Range.create(5, 6, 7, 8),
                    ),
                    kind: 25,
                },
            ];
            const index = new uut.Index();
            index.setDefinitions("fake-uri", definitions);

            const result = index.getDefinitionsBySymbolAt(
                "fake-uri",
                Position.create(1, 8),
            );

            expect(result).to.eql([
                Location.create("fake-uri", Range.create(1, 2, 3, 4)),
            ]);
        });
    });

    describe("References To Symbol At", () => {
        it("should return undefined for a position where no symbol or reference exists", () => {
            const passages = [
                buildPassage({
                    label: "Passage 1",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(1, 1, 2, 2),
                    },
                }),
                buildPassage({
                    label: "Passage 2",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(3, 3, 4, 4),
                    },
                }),
            ];
            const passageReferences = [
                {
                    contents: "Passage 1",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 2, 5, 4)),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
                {
                    contents: "Passage 2",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);
            index.setReferences("fake-uri", passageReferences);

            const result = index.getReferencesToSymbolAt(
                "fake-uri",
                Position.create(2, 3),
                false,
            );

            expect(result).to.be.undefined;
        });

        it("should return references for a position located at a reference to it, without the definition", () => {
            const passages = [
                buildPassage({
                    label: "Passage 1",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(1, 1, 2, 2),
                    },
                }),
                buildPassage({
                    label: "Passage 2",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(3, 3, 4, 4),
                    },
                }),
            ];
            const passageReferences = [
                {
                    contents: "Passage 1",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 2, 5, 4)),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
                {
                    contents: "Passage 2",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);
            index.setReferences("fake-uri", passageReferences);

            const result = index.getReferencesToSymbolAt(
                "fake-uri",
                Position.create(7, 8),
                false,
            );

            expect(result).to.eql({
                contents: "Passage 2",
                locations: [
                    Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                    Location.create("fake-uri", Range.create(9, 10, 11, 12)),
                ],
                kind: uut.TwineSymbolKind.Passage,
            });
        });

        it("should return references from both callee and non-callee entries for the same name", () => {
            const propertyReferences = [
                {
                    contents: "$arr.push",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 1, 6)),
                    ],
                    kind: 99,
                },
                {
                    contents: "$arr.push",
                    locations: [
                        Location.create("fake-uri", Range.create(3, 4, 3, 8)),
                    ],
                    kind: 99,
                    isCallee: true,
                },
            ];
            const index = new uut.Index();
            index.setReferences("fake-uri", propertyReferences);

            const result = index.getReferencesToSymbolAt(
                "fake-uri",
                Position.create(3, 5),
                false,
            );

            expect(result?.locations).to.have.deep.members([
                Location.create("fake-uri", Range.create(1, 2, 1, 6)),
                Location.create("fake-uri", Range.create(3, 4, 3, 8)),
            ]);
        });

        it("should return references for a position located at a reference to it, including the definition", () => {
            const passages = [
                buildPassage({
                    label: "Passage 1",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(1, 1, 2, 2),
                    },
                }),
                buildPassage({
                    label: "Passage 2",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(3, 3, 4, 4),
                    },
                }),
            ];
            const passageReferences = [
                {
                    contents: "Passage 1",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 2, 5, 4)),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
                {
                    contents: "Passage 2",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);
            index.setReferences("fake-uri", passageReferences);

            const result = index.getReferencesToSymbolAt(
                "fake-uri",
                Position.create(7, 8),
                true,
            );

            expect(result).to.eql({
                contents: "Passage 2",
                locations: [
                    Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                    Location.create("fake-uri", Range.create(9, 10, 11, 12)),
                    Location.create("fake-uri", Range.create(3, 3, 4, 4)),
                ],
                kind: uut.TwineSymbolKind.Passage,
            });
        });

        it("should return references for a position located at the actual passage, without the definition", () => {
            const passages = [
                buildPassage({
                    label: "Passage 1",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(1, 1, 2, 2),
                    },
                }),
                buildPassage({
                    label: "Passage 2",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(3, 3, 4, 4),
                    },
                }),
            ];
            const passageReferences = [
                {
                    contents: "Passage 1",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 2, 5, 4)),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
                {
                    contents: "Passage 2",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);
            index.setReferences("fake-uri", passageReferences);

            const result = index.getReferencesToSymbolAt(
                "fake-uri",
                Position.create(1, 8),
                false,
            );

            expect(result).to.eql({
                contents: "Passage 1",
                locations: [
                    Location.create("fake-uri", Range.create(5, 2, 5, 4)),
                ],
                kind: uut.TwineSymbolKind.Passage,
            });
        });

        it("should return references for a position located at the actual passage, including the definition", () => {
            const passages = [
                buildPassage({
                    label: "Passage 1",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(1, 1, 2, 2),
                    },
                }),
                buildPassage({
                    label: "Passage 2",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(3, 3, 4, 4),
                    },
                }),
            ];
            const passageReferences = [
                {
                    contents: "Passage 1",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 2, 5, 4)),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
                {
                    contents: "Passage 2",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: uut.TwineSymbolKind.Passage,
                },
            ];
            const index = new uut.Index();
            index.setPassages("fake-uri", passages);
            index.setReferences("fake-uri", passageReferences);

            const result = index.getReferencesToSymbolAt(
                "fake-uri",
                Position.create(1, 8),
                true,
            );

            expect(result).to.eql({
                contents: "Passage 1",
                locations: [
                    Location.create("fake-uri", Range.create(5, 2, 5, 4)),
                    Location.create("fake-uri", Range.create(1, 1, 2, 2)),
                ],
                kind: uut.TwineSymbolKind.Passage,
            });
        });
    });

    describe("Passages By Name", () => {
        it("should return a passage from any indexed file", () => {
            const passages1 = [
                buildPassage({ label: "F1 P1" }),
                buildPassage({ label: "F1 P2" }),
            ];
            const passages2 = [
                buildPassage({ label: "F2 P1" }),
                buildPassage({ label: "F2 P2" }),
            ];
            const index = new uut.Index();
            index.setPassages("file1", passages1);
            index.setPassages("file2", passages2);

            const result = index.getPassage("F2 P1");

            expect(result).to.eql([passages2[0]]);
        });

        it("should return multiple passages if they share the same name", () => {
            const passages1 = [
                buildPassage({ label: "F1 P1" }),
                buildPassage({ label: "F1 P2" }),
            ];
            const passages2 = [
                buildPassage({ label: "F2 P1" }),
                buildPassage({ label: "F1 P2" }),
            ];
            const index = new uut.Index();
            index.setPassages("file1", passages1);
            index.setPassages("file2", passages2);

            const result = index.getPassage("F1 P2");

            expect(result).to.eql([passages1[1], passages2[1]]);
        });

        it("should return an empty array for a passage name that's not any indexed file", () => {
            const passages1 = [
                buildPassage({ label: "F1 P1" }),
                buildPassage({ label: "F1 P2" }),
            ];
            const passages2 = [
                buildPassage({ label: "F2 P1" }),
                buildPassage({ label: "F2 P2" }),
            ];
            const index = new uut.Index();
            index.setPassages("file1", passages1);
            index.setPassages("file2", passages2);

            const result = index.getPassage("f2 p1");

            expect(result).to.be.empty;
        });
    });

    describe("Passages By Location", () => {
        it("should return a passage from any indexed file", () => {
            const passages = [
                buildPassage({
                    label: "F1 P1",
                    scope: Range.create(1, 0, 17, 22),
                }),
                buildPassage({
                    label: "F1 P2",
                    scope: Range.create(18, 0, 22, 29),
                }),
            ];
            const index = new uut.Index();
            index.setPassages("file1", passages);

            const result = index.getPassageAt("file1", Position.create(19, 2));

            expect(result).to.eql(passages[1]);
        });

        it("should return undefined for a location not contained in a passage", () => {
            const passages = [
                buildPassage({
                    label: "F1 P1",
                    scope: Range.create(1, 0, 17, 22),
                }),
                buildPassage({
                    label: "F1 P2",
                    scope: Range.create(18, 0, 22, 29),
                }),
            ];
            const index = new uut.Index();
            index.setPassages("file1", passages);

            const result = index.getPassageAt("file1", Position.create(0, 2));

            expect(result).to.be.undefined;
        });
    });

    describe("Passage Names", () => {
        it("should return passage names across all indexed files", () => {
            const passages1 = [
                buildPassage({ label: "F1 P1" }),
                buildPassage({ label: "F1 P2" }),
            ];
            const passages2 = [
                buildPassage({ label: "F2 P1" }),
                buildPassage({ label: "F2 P2" }),
            ];
            const index = new uut.Index();
            index.setPassages("file1", passages1);
            index.setPassages("file2", passages2);

            const result = index.getPassageNames();

            expect(result).to.eql(["F1 P1", "F1 P2", "F2 P1", "F2 P2"]);
        });

        it("should return passage names with duplicates and in sort order", () => {
            const passages1 = [
                buildPassage({ label: "F1 P1" }),
                buildPassage({ label: "spoiler" }),
            ];
            const passages2 = [
                buildPassage({ label: "spoiler" }),
                buildPassage({ label: "F2 P2" }),
            ];
            const index = new uut.Index();
            index.setPassages("file1", passages1);
            index.setPassages("file2", passages2);

            const result = index.getPassageNames();

            expect(result).to.eql(["F1 P1", "F2 P2", "spoiler", "spoiler"]);
        });
    });

    describe("Passage Tags", () => {
        it("should return passage tags across all indexed files", () => {
            const passages1 = [
                buildPassage({ label: "F1 P1" }),
                buildPassage({ label: "F1 P2" }),
            ];
            const passages2 = [
                buildPassage({ label: "F2 P1" }),
                buildPassage({ label: "F2 P2" }),
            ];
            passages1[0].tags = [buildTag("oneTag"), buildTag("anotherTag")];
            passages2[1].tags = [buildTag("thirdTag")];
            const index = new uut.Index();
            index.setPassages("file1", passages1);
            index.setPassages("file2", passages2);

            const result = index.getAllPassageTags();

            expect(result).to.eql([
                "anotherTag",
                "oneTag",
                "thirdTag",
                "tt3-disable",
            ]);
        });

        it("should return passage tags with duplicates and in sort order", () => {
            const passages1 = [
                buildPassage({ label: "F1 P1" }),
                buildPassage({ label: "spoiler" }),
            ];
            const passages2 = [
                buildPassage({ label: "spoiler" }),
                buildPassage({ label: "F2 P2" }),
            ];
            passages1[0].tags = [buildTag("oneTag"), buildTag("anotherTag")];
            passages2[0].tags = [
                buildTag("anotherTag"),
                buildTag("aDifferentTag"),
            ];
            passages2[1].tags = [buildTag("thirdTag")];
            const index = new uut.Index();
            index.setPassages("file1", passages1);
            index.setPassages("file2", passages2);

            const result = index.getAllPassageTags();

            expect(result).to.eql([
                "aDifferentTag",
                "anotherTag",
                "anotherTag",
                "oneTag",
                "thirdTag",
                "tt3-disable",
            ]);
        });
    });

    describe("Disabling Diagnostics", () => {
        it("should indicate when a diagnostic is disabled in a range", () => {
            const index = new uut.Index();
            index.setDisabledDiagnosticRanges("fake-uri", {
                [DiagnosticCodes.MissingPassage]: [Range.create(1, 1, 5, 1)],
            });

            const result = index.diagnosticIsDisabled(
                "fake-uri",
                DiagnosticCodes.MissingPassage,
                Range.create(2, 1, 2, 4),
            );

            expect(result).to.be.true;
        });

        it("should indicate when a diagnostic is not disabled in a range", () => {
            const index = new uut.Index();
            index.setDisabledDiagnosticRanges("fake-uri", {
                [DiagnosticCodes.MissingPassage]: [Range.create(1, 1, 5, 1)],
            });

            const result = index.diagnosticIsDisabled(
                "fake-uri",
                DiagnosticCodes.MissingPassage,
                Range.create(6, 1, 6, 4),
            );

            expect(result).to.be.false;
        });

        it("should remove disabled diagnostics", () => {
            const index = new uut.Index();
            index.setDisabledDiagnosticRanges("fake-uri", {
                [DiagnosticCodes.MissingPassage]: [
                    Range.create(2, 1, 3, 1),
                    Range.create(5, 1, 6, 1),
                ],
            });

            const result = index.reduceDiagnostics("fake-uri", [
                {
                    range: Range.create(1, 3, 1, 17),
                    message: "1",
                    code: DiagnosticCodes.MissingPassage,
                },
                {
                    range: Range.create(2, 3, 2, 17),
                    message: "2",
                    code: DiagnosticCodes.MissingPassage,
                },
                {
                    range: Range.create(4, 3, 4, 17),
                    message: "3",
                    code: DiagnosticCodes.MissingPassage,
                },
                {
                    range: Range.create(5, 3, 5, 17),
                    message: "4",
                    code: DiagnosticCodes.MissingPassage,
                },
                {
                    range: Range.create(5, 3, 5, 17),
                    message: "5",
                    code: DiagnosticCodes.ReplacesStoryData,
                },
            ]);

            expect(result).to.eql([
                {
                    range: Range.create(1, 3, 1, 17),
                    message: "1",
                    code: DiagnosticCodes.MissingPassage,
                },
                {
                    range: Range.create(4, 3, 4, 17),
                    message: "3",
                    code: DiagnosticCodes.MissingPassage,
                },
                {
                    range: Range.create(5, 3, 5, 17),
                    message: "5",
                    code: DiagnosticCodes.ReplacesStoryData,
                },
            ]);
        });
    });

    describe("Getting Indexed URIs", () => {
        it("should return URIs from passages", () => {
            const index = new uut.Index();
            index.setPassages("fake-uri", []);

            const result = index.getIndexedUris();

            expect(result).to.eql(["fake-uri"]);
        });

        it("should return URIs from definitions", () => {
            const index = new uut.Index();
            index.setDefinitions("fake-uri", []);

            const result = index.getIndexedUris();

            expect(result).to.eql(["fake-uri"]);
        });

        it("should return URIs from references", () => {
            const index = new uut.Index();
            index.setReferences("fake-uri", []);

            const result = index.getIndexedUris();

            expect(result).to.eql(["fake-uri"]);
        });

        it("should return URIs from embedded documents", () => {
            const index = new uut.Index();
            index.setEmbeddedDocuments("fake-uri", []);

            const result = index.getIndexedUris();

            expect(result).to.eql(["fake-uri"]);
        });

        it("should return URIs from semantic tokens", () => {
            const index = new uut.Index();
            index.setSemanticTokens("fake-uri", []);

            const result = index.getIndexedUris();

            expect(result).to.eql(["fake-uri"]);
        });

        it("should return URIs from parse errors", () => {
            const index = new uut.Index();
            index.setParseErrors("fake-uri", []);

            const result = index.getIndexedUris();

            expect(result).to.eql(["fake-uri"]);
        });

        it("should return each URI once", () => {
            const index = new uut.Index();
            index.setPassages("fake-uri", []);
            index.setReferences("fake-uri", []);
            index.setEmbeddedDocuments("fake-uri", []);
            index.setSemanticTokens("fake-uri", []);
            index.setParseErrors("fake-uri", []);

            const result = index.getIndexedUris();

            expect(result).to.eql(["fake-uri"]);
        });
    });

    describe("Removing Documents", () => {
        it("should remove the story title if a deleted document contained it", () => {
            const index = new uut.Index();
            index.setStoryTitle("Title!", "storytitle-uri");

            index.removeDocument("storytitle-uri");
            const result = index.getStoryTitle();

            expect(result).to.be.undefined;
        });

        it("should leave the story title alone if a deleted document didn't contain it", () => {
            const index = new uut.Index();
            index.setStoryTitle("Title!", "storytitle-uri");

            index.removeDocument("other-uri");
            const result = index.getStoryTitle();

            expect(result).to.equal("Title!");
        });

        it("should remove story data if a deleted document contained it", () => {
            const index = new uut.Index();
            index.setStoryData(
                {
                    ifid: "fake-ifid",
                },
                "storydata-uri",
            );

            index.removeDocument("storydata-uri");
            const result = index.getStoryData();

            expect(result).to.be.undefined;
        });

        it("should leave story data alone if a deleted document didn't contain it", () => {
            const index = new uut.Index();
            index.setStoryData(
                {
                    ifid: "fake-ifid",
                },
                "storydata-uri",
            );

            index.removeDocument("other-uri");
            const result = index.getStoryData();

            expect(result).not.to.be.undefined;
        });

        it("should remove passages from a deleted document", () => {
            const passages1 = [
                buildPassage({ label: "F1 P1" }),
                buildPassage({ label: "F1 P2" }),
            ];
            const passages2 = [
                buildPassage({ label: "F2 P1" }),
                buildPassage({ label: "F2 P2" }),
            ];
            const index = new uut.Index();
            index.setPassages("file1", passages1);
            index.setPassages("file2", passages2);

            index.removeDocument("file1");
            const result = index.getPassageNames();

            expect(result).to.eql(["F2 P1", "F2 P2"]);
        });

        it("should remove embedded documents for a deleted document", () => {
            const docs: EmbeddedDocument[] = [
                EmbeddedDocument.create(
                    "fake-sub-uri",
                    "json",
                    '{ "prop": 7 }',
                    7,
                    TextDocument.create("fake-uri", "", 2, "fake-content"),
                ),
            ];
            const index = new uut.Index();
            index.setEmbeddedDocuments("fake-uri", docs);

            index.removeDocument("fake-uri");
            const result = index.getEmbeddedDocuments("fake-uri");

            expect(result).to.be.empty;
        });

        it("should remove definitions from a deleted document", () => {
            const definitions1 = [
                {
                    contents: "one",
                    location: Location.create(
                        "file1",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: 1,
                },
            ];
            const definitions2 = [
                {
                    contents: "two",
                    location: Location.create(
                        "file2",
                        Range.create(5, 6, 7, 8),
                    ),
                    kind: 1,
                },
            ];
            const index = new uut.Index();
            index.setDefinitions("file1", definitions1);
            index.setDefinitions("file2", definitions2);

            index.removeDocument("file1");
            const result1 = index.getDefinitions("file1", 1);
            const result2 = index.getDefinitions("file2", 1);

            expect(result1).to.be.undefined;
            expect(result2).to.eql(definitions2);
        });

        it("should remove references from a deleted document", () => {
            const references1 = [
                {
                    contents: "one",
                    locations: [
                        Location.create("file1", Range.create(1, 2, 3, 4)),
                    ],
                    kind: 1,
                },
            ];
            const references2 = [
                {
                    contents: "two",
                    locations: [
                        Location.create("file2", Range.create(5, 6, 7, 8)),
                    ],
                    kind: 1,
                },
            ];
            const index = new uut.Index();
            index.setReferences("file1", references1);
            index.setReferences("file2", references2);

            index.removeDocument("file1");
            const result1 = index.getReferences("file1", 1);
            const result2 = index.getReferences("file2", 1);

            expect(result1).to.be.undefined;
            expect(result2).to.eql(references2);
        });

        it("should remove tokens for a deleted document", () => {
            const fakeTokens: SemanticToken[] = [
                {
                    line: 1,
                    char: 2,
                    length: 3,
                    tokenModifiers: [1],
                    tokenType: 2,
                },
            ];
            const index = new uut.Index();
            index.setSemanticTokens("fake-uri", fakeTokens);

            index.removeDocument("fake-uri");
            const result = index.getSemanticTokens("fake-uri");

            expect(result).to.be.empty;
        });

        it("should remove folding ranges for a deleted document", () => {
            const fakeRanges = [
                Range.create(1, 2, 3, 4),
                Range.create(5, 6, 7, 8),
            ];
            const index = new uut.Index();
            index.setFoldingRanges("fake-uri", fakeRanges);

            index.removeDocument("fake-uri");
            const result = index.getFoldingRanges("fake-uri");

            expect(result).to.be.empty;
        });

        it("should remove decoration ranges for a deleted document", () => {
            const fakeRanges = [
                { type: 1, range: Range.create(1, 2, 3, 4) },
                { type: 1, range: Range.create(5, 6, 7, 8) },
            ];
            const index = new uut.Index();
            index.setDecorationRanges("fake-uri", fakeRanges);

            index.removeDocument("fake-uri");
            const result = index.getFoldingRanges("fake-uri");

            expect(result).to.be.empty;
        });

        it("should remove parse errors for a deleted document", () => {
            const errors = [
                Diagnostic.create(Range.create(1, 1, 2, 2), "Problem 1"),
                Diagnostic.create(Range.create(3, 3, 4, 4), "Another problem"),
            ];
            const index = new uut.Index();
            index.setParseErrors("storytitle-uri", errors);

            index.removeDocument("storytitle-uri");
            const result = index.getParseErrors("storytitle-uri");

            expect(result).to.be.empty;
        });

        it("should remove disabled diagnostic ranges for a deleted document", () => {
            const index = new uut.Index();
            index.setDisabledDiagnosticRanges("storytitle-uri", {
                [DiagnosticCodes.MissingPassage]: [
                    Range.create(2, 1, 3, 1),
                    Range.create(5, 1, 6, 1),
                ],
            });

            index.removeDocument("storytitle-uri");
            const result = index.diagnosticIsDisabled(
                "storytitle-uri",
                DiagnosticCodes.MissingPassage,
                Range.create(2, 1, 2, 4),
            );

            expect(result).to.be.false;
        });

        it("should leave parse errors alone for a not-deleted document", () => {
            const errors = [
                Diagnostic.create(Range.create(1, 1, 2, 2), "Problem 1"),
                Diagnostic.create(Range.create(3, 3, 4, 4), "Another problem"),
            ];
            const index = new uut.Index();
            index.setParseErrors("storytitle-uri", errors);

            index.removeDocument("other-uri");
            const result = index.getParseErrors("storytitle-uri");

            expect(result).to.eql(errors);
        });
    });

    describe("Replacing Contents", () => {
        const filled = (uri: string, name: string) => {
            const index = new uut.Index();
            index.setPassages(uri, [buildPassage({ label: name })]);
            index.setScriptFileRole(uri, "story-script");
            return index;
        };

        it("should take on the other index's contents and drop its own", () => {
            const index = filled("old-uri", "Old");
            index.setStoryTitle("Old Title", "old-uri");
            index.setStoryData({ ifid: "old" }, "old-uri");
            const other = filled("new-uri", "New");
            other.setStoryTitle("New Title", "new-uri");
            other.setStoryData({ ifid: "new" }, "new-uri");

            index.replaceContents(other);

            expect(index.getIndexedUris()).to.eql(["new-uri"]);
            expect(index.getScriptFileUris()).to.eql(["new-uri"]);
            expect(index.getPassageNames()).to.eql(["New"]);
            expect(index.getStoryTitle()).to.eql("New Title");
            expect(index.getStoryTitleUri()).to.eql("new-uri");
            expect(index.getStoryData()).to.eql({ ifid: "new" });
            expect(index.getStoryDataUri()).to.eql("new-uri");
        });

        it("should drop a story title and StoryData that the other index lacks", () => {
            const index = filled("old-uri", "Old");
            index.setStoryTitle("Old Title", "old-uri");
            index.setStoryData({ ifid: "old" }, "old-uri");

            index.replaceContents(new uut.Index());

            expect(index.getStoryTitle()).to.be.undefined;
            expect(index.getStoryTitleUri()).to.be.undefined;
            expect(index.getStoryData()).to.be.undefined;
            expect(index.getStoryDataUri()).to.be.undefined;
        });
    });

    describe("Renaming Documents", () => {
        it("should keep the story title if a renamed document contained it", () => {
            const index = new uut.Index();
            index.setStoryTitle("Title!", "storytitle-uri");

            index.renameDocument("storytitle-uri", "newstorytitle-uri");
            const result = index.getStoryTitle();

            expect(result).to.eql("Title!");
        });

        it("should keep story data if a deleted document contained it", () => {
            const index = new uut.Index();
            index.setStoryData(
                {
                    ifid: "fake-ifid",
                },
                "storydata-uri",
            );

            index.renameDocument("storydata-uri", "newstorydata-uri");
            const result = index.getStoryData();

            expect(result).to.eql({ ifid: "fake-ifid" });
        });

        it("should keep passages from a renamed document", () => {
            const passages1 = [
                buildPassage({ label: "F1 P1" }),
                buildPassage({ label: "F1 P2" }),
            ];
            const index = new uut.Index();
            index.setPassages("file1", passages1);

            index.renameDocument("file1", "newfile1");
            const result = index.getPassageNames();

            expect(result).to.eql(["F1 P1", "F1 P2"]);
        });

        it("should overwrite passages for a document renamed to an already-existing document", () => {
            const passages1 = [
                buildPassage({ label: "F1 P1" }),
                buildPassage({ label: "F1 P2" }),
            ];
            const passages2 = [
                buildPassage({ label: "F2 P1" }),
                buildPassage({ label: "F2 P2" }),
            ];
            const index = new uut.Index();
            index.setPassages("file1", passages1);
            index.setPassages("file2", passages2);

            index.renameDocument("file1", "file2");
            const result = index.getPassageNames();

            expect(result).to.eql(["F1 P1", "F1 P2"]);
        });

        it("should keep embedded documents for a renamed document", () => {
            const docs: EmbeddedDocument[] = [
                EmbeddedDocument.create(
                    "fake-sub-uri",
                    "json",
                    '{ "prop": 7 }',
                    7,
                    TextDocument.create("fake-uri", "", 2, "fake-content"),
                ),
            ];
            const index = new uut.Index();
            index.setEmbeddedDocuments("fake-uri", docs);

            index.renameDocument("fake-uri", "other-uri");
            const result1 = index.getEmbeddedDocuments("fake-uri");
            const result2 = index.getEmbeddedDocuments("other-uri");

            expect(result1).to.be.empty;
            expect(result2.length).to.equal(1);
            expect(result2[0].document).to.eql(
                TextDocument.create("fake-sub-uri", "json", 2, '{ "prop": 7 }'),
            );
        });

        it("should overwrite embedded documents for a document renamed to an already-existing document", () => {
            const docs1: EmbeddedDocument[] = [
                EmbeddedDocument.create(
                    "fake-sub-uri",
                    "json",
                    '{ "prop": 7 }',
                    7,
                    TextDocument.create("fake-uri", "", 2, "fake-content"),
                ),
            ];
            const docs2: EmbeddedDocument[] = [
                EmbeddedDocument.create(
                    "other-sub-uri",
                    "css",
                    "selector: whatever",
                    12,
                    TextDocument.create(
                        "other-uri",
                        "",
                        2,
                        "other-fake-content",
                    ),
                ),
            ];
            const index = new uut.Index();
            index.setEmbeddedDocuments("fake-uri", docs1);
            index.setEmbeddedDocuments("other-uri", docs2);

            index.renameDocument("fake-uri", "other-uri");
            const result1 = index.getEmbeddedDocuments("fake-uri");
            const result2 = index.getEmbeddedDocuments("other-uri");

            expect(result1).to.be.empty;
            expect(result2.length).to.equal(1);
            expect(result2[0].document).to.eql(
                TextDocument.create("fake-sub-uri", "json", 2, '{ "prop": 7 }'),
            );
        });

        it("should keep definitions for a renamed document", () => {
            const definitions = [
                {
                    contents: "one",
                    location: Location.create(
                        "file1",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: 1,
                },
            ];
            const index = new uut.Index();
            index.setDefinitions("file1", definitions);

            index.renameDocument("file1", "file2");
            const result1 = index.getDefinitions("file1", 1);
            const result2 = index.getDefinitions("file2", 1);

            expect(result1).to.be.undefined;
            expect(result2).to.eql(definitions);
        });

        it("should overwrite definitions for a document renamed to an already-existing document", () => {
            const definitions1 = [
                {
                    contents: "one",
                    location: Location.create(
                        "file1",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: 1,
                },
            ];
            const definitions2 = [
                {
                    contents: "two",
                    location: Location.create(
                        "file2",
                        Range.create(5, 6, 7, 8),
                    ),
                    kind: 1,
                },
            ];
            const index = new uut.Index();
            index.setDefinitions("file1", definitions1);
            index.setDefinitions("file2", definitions2);

            index.renameDocument("file1", "file2");
            const result1 = index.getDefinitions("file1", 1);
            const result2 = index.getDefinitions("file2", 1);

            expect(result1).to.be.undefined;
            expect(result2).to.eql(definitions1);
        });

        it("should keep references for a renamed document", () => {
            const references = [
                {
                    contents: "one",
                    locations: [
                        Location.create("file1", Range.create(1, 2, 3, 4)),
                    ],
                    kind: 1,
                },
            ];
            const index = new uut.Index();
            index.setReferences("file1", references);

            index.renameDocument("file1", "file2");
            const result1 = index.getReferences("file1", 1);
            const result2 = index.getReferences("file2", 1);

            expect(result1).to.be.undefined;
            expect(result2).to.eql(references);
        });

        it("should overwrite references for a document renamed to an already-existing document", () => {
            const references1 = [
                {
                    contents: "one",
                    locations: [
                        Location.create("file1", Range.create(1, 2, 3, 4)),
                    ],
                    kind: 1,
                },
            ];
            const references2 = [
                {
                    contents: "two",
                    locations: [
                        Location.create("file2", Range.create(5, 6, 7, 8)),
                    ],
                    kind: 1,
                },
            ];
            const index = new uut.Index();
            index.setReferences("file1", references1);
            index.setReferences("file2", references2);

            index.renameDocument("file1", "file2");
            const result1 = index.getReferences("file1", 1);
            const result2 = index.getReferences("file2", 1);

            expect(result1).to.be.undefined;
            expect(result2).to.eql(references1);
        });

        it("should keep tokens for a renamed document", () => {
            const fakeTokens: SemanticToken[] = [
                {
                    line: 1,
                    char: 2,
                    length: 3,
                    tokenModifiers: [1],
                    tokenType: 2,
                },
            ];
            const index = new uut.Index();
            index.setSemanticTokens("fake-uri", fakeTokens);

            index.renameDocument("fake-uri", "other-uri");
            const result1 = index.getSemanticTokens("fake-uri");
            const result2 = index.getSemanticTokens("other-uri");

            expect(result1).to.be.empty;
            expect(result2).to.eql(fakeTokens);
        });

        it("should keep folding ranges for a renamed document", () => {
            const fakeRanges = [
                Range.create(1, 2, 3, 4),
                Range.create(5, 6, 7, 8),
            ];
            const index = new uut.Index();
            index.setFoldingRanges("fake-uri", fakeRanges);

            index.renameDocument("fake-uri", "other-uri");
            const result1 = index.getFoldingRanges("fake-uri");
            const result2 = index.getFoldingRanges("other-uri");

            expect(result1).to.be.empty;
            expect(result2).to.eql(fakeRanges);
        });

        it("should keep decoration ranges for a renamed document", () => {
            const fakeRanges = [
                { type: 1, range: Range.create(1, 2, 3, 4) },
                { type: 1, range: Range.create(5, 6, 7, 8) },
            ];
            const index = new uut.Index();
            index.setDecorationRanges("fake-uri", fakeRanges);

            index.renameDocument("fake-uri", "other-uri");
            const result1 = index.getDecorationRanges("fake-uri");
            const result2 = index.getDecorationRanges("other-uri");

            expect(result1).to.be.empty;
            expect(result2).to.eql(fakeRanges);
        });

        it("should keep parse errors for a renamed document", () => {
            const errors = [
                Diagnostic.create(Range.create(1, 1, 2, 2), "Problem 1"),
                Diagnostic.create(Range.create(3, 3, 4, 4), "Another problem"),
            ];
            const index = new uut.Index();
            index.setParseErrors("storytitle-uri", errors);

            index.renameDocument("storytitle-uri", "other-uri");
            const result1 = index.getParseErrors("storytitle-uri");
            const result2 = index.getParseErrors("other-uri");

            expect(result1).to.be.empty;
            expect(result2).to.eql(errors);
        });

        it("should keep disabled diagnostic ranges for a renamed document", () => {
            const index = new uut.Index();
            index.setDisabledDiagnosticRanges("storytitle-uri", {
                [DiagnosticCodes.MissingPassage]: [
                    Range.create(2, 1, 3, 1),
                    Range.create(5, 1, 6, 1),
                ],
            });

            index.renameDocument("storytitle-uri", "other-uri");
            const result1 = index.diagnosticIsDisabled(
                "storytitle-uri",
                DiagnosticCodes.MissingPassage,
                Range.create(2, 1, 2, 4),
            );
            const result2 = index.diagnosticIsDisabled(
                "other-uri",
                DiagnosticCodes.MissingPassage,
                Range.create(2, 1, 2, 4),
            );

            expect(result1).to.be.false;
            expect(result2).to.be.true;
        });
    });
});
