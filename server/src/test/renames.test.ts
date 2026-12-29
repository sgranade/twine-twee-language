import "mocha";
import { expect } from "chai";
import {
    Location,
    OptionalVersionedTextDocumentIdentifier,
    Position,
    Range,
    ResponseError,
    TextDocumentEdit,
    TextEdit,
    WorkspaceEdit,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { StoryFormatParser } from "../passage-text-parsers/types";
import { updateProjectIndex, updateScriptFileIndex } from "../indexer";
import { ParseLevel } from "../parser-types";
import { Index, ScriptFileRole, TwineSymbolKind } from "../project-index";
import { getReferencesToSymbolAt } from "../references";
import { buildPassage } from "./builders";

import * as uut from "../renames";

describe("Renames", () => {
    describe("Prepare Renames", () => {
        it("should return the range and name of a passage at the location", () => {
            const index = new Index();
            index.setDefinitions("source-uri", [
                {
                    contents: "defined",
                    kind: TwineSymbolKind.Passage,
                    location: Location.create(
                        "source-uri",
                        Range.create(3, 4, 3, 7),
                    ),
                },
            ]);

            const result = uut.prepareRename(
                "source-uri",
                Position.create(3, 5),
                index,
            );

            expect(result).to.eql({
                range: Range.create(3, 4, 3, 7),
                placeholder: "defined",
            });
        });

        it("should return the range of a reference at the location", () => {
            const index = new Index();
            index.setReferences("source-uri", [
                {
                    contents: "defined",
                    kind: TwineSymbolKind.Passage,
                    locations: [
                        Location.create("source-uri", Range.create(3, 4, 3, 7)),
                    ],
                },
            ]);

            const result = uut.prepareRename(
                "source-uri",
                Position.create(3, 5),
                index,
            );

            expect(result).to.eql(Range.create(3, 4, 3, 7));
        });

        // Each row is [story format, name of a passage or tag, text with a
        // reference to it or its header, the name's source text there]
        for (const [format, name, text, source] of [
            ["SugarCube", "R&D", '<a data-passage="R&amp;D">', "R&amp;D"],
            [
                "SugarCube",
                'Say "hi"',
                String.raw`<<goto "Say \"hi\"">>`,
                String.raw`Say \"hi\"`,
            ],
            ["SugarCube", "7", "<<goto 007>>", "007"],
            [
                "Chapbook",
                "It's",
                String.raw`{embed passage: 'It\'s'}`,
                String.raw`It\'s`,
            ],
            // Names and tags in headers
            ...["SugarCube", "Chapbook", "Unknown"].flatMap((format) => [
                [format, "A [b]", String.raw`:: A \[b\]`, String.raw`A \[b\]`],
                [format, "a[b", String.raw`:: P [a\[b]`, String.raw`a\[b`],
                // Names in StoryData
                [
                    format,
                    'Say "hi"',
                    ":: StoryData\n" + String.raw`{"start": "Say \"hi\""}`,
                    String.raw`Say \"hi\"`,
                ],
                [
                    format,
                    String.raw`a\b`,
                    ":: StoryData\n" +
                        String.raw`{"tag-colors": {"a\\b": "red"}}`,
                    String.raw`a\\b`,
                ],
            ]),
        ]) {
            it(`should offer ${name} as the name to edit for ${text} in ${format}`, () => {
                const doc = TextDocument.create(
                    "file:///story.tw",
                    "twee3",
                    1,
                    `:: StoryData\n{"ifid": "11111111-DEFA-4F70-B7A2-27742230C0FC", "format": "${format}", "format-version": "${format === "Chapbook" ? "2.3.0" : "2.37.3"}"}\n\n:: Start\n${text}\n`,
                );
                const index = new Index();
                updateProjectIndex(doc, ParseLevel.Full, index);
                const start = doc.getText().indexOf(source);
                const range = Range.create(
                    doc.positionAt(start),
                    doc.positionAt(start + source.length),
                );

                const result = uut.prepareRename(
                    doc.uri,
                    doc.positionAt(start + 1),
                    index,
                );

                expect(result).to.eql({ range, placeholder: name });
            });
        }
    });

    describe("Generate Renames", () => {
        describe("Passages", () => {
            it("should preferentially return renames from a story format", () => {
                const passages = [
                    buildPassage({
                        label: "Passage 1",
                        location: {
                            uri: "fake-uri",
                            range: Range.create(1, 1, 2, 2),
                        },
                    }),
                ];
                const passageReferences = [
                    {
                        contents: "Passage 1",
                        locations: [
                            Location.create(
                                "other-uri",
                                Range.create(5, 2, 5, 4),
                            ),
                        ],
                        kind: TwineSymbolKind.Passage,
                    },
                ];
                const index = new Index();
                index.setPassages("fake-uri", passages);
                index.setReferences("other-uri", passageReferences);

                const result = uut.generateRenames(
                    "fake-uri",
                    Position.create(1, 2),
                    "New Passage 1",
                    index,
                    () => {
                        return {
                            id: "FakeFormat",
                            generateRenamesAt: () => {
                                return {
                                    "totally-other-uri": [
                                        TextEdit.replace(
                                            Range.create(5, 2, 5, 6),
                                            "$renamed",
                                        ),
                                    ],
                                };
                            },
                        } as unknown as StoryFormatParser;
                    },
                );

                expect(result).to.eql({
                    changes: {
                        "totally-other-uri": [
                            TextEdit.replace(
                                Range.create(5, 2, 5, 6),
                                "$renamed",
                            ),
                        ],
                    },
                });
            });

            it("should return no renames if a story format returns undefined", () => {
                const passages = [
                    buildPassage({
                        label: "Passage 1",
                        location: {
                            uri: "fake-uri",
                            range: Range.create(1, 1, 2, 2),
                        },
                    }),
                ];
                const passageReferences = [
                    {
                        contents: "Passage 1",
                        locations: [
                            Location.create(
                                "other-uri",
                                Range.create(5, 2, 5, 4),
                            ),
                        ],
                        kind: TwineSymbolKind.Passage,
                    },
                ];
                const index = new Index();
                index.setPassages("fake-uri", passages);
                index.setReferences("other-uri", passageReferences);

                const result = uut.generateRenames(
                    "fake-uri",
                    Position.create(1, 2),
                    "New Passage 1",
                    index,
                    () => {
                        return {
                            id: "FakeFormat",
                            generateRenamesAt: () => undefined,
                        } as unknown as StoryFormatParser;
                    },
                );

                expect(result).to.be.null;
            });

            it("should rename passages at the passage's actual location", () => {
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
                            Location.create(
                                "other-uri",
                                Range.create(5, 2, 5, 4),
                            ),
                        ],
                        kind: TwineSymbolKind.Passage,
                    },
                    {
                        contents: "Passage 2",
                        locations: [
                            Location.create(
                                "other-uri",
                                Range.create(5, 6, 7, 8),
                            ),
                            Location.create(
                                "other-uri",
                                Range.create(9, 10, 11, 12),
                            ),
                        ],
                        kind: TwineSymbolKind.Passage,
                    },
                ];
                const index = new Index();
                index.setPassages("fake-uri", passages);
                index.setReferences("other-uri", passageReferences);

                const result = uut.generateRenames(
                    "fake-uri",
                    Position.create(1, 2),
                    "New Passage 1",
                    index,
                );

                expect(result).to.eql({
                    changes: {
                        "fake-uri": [
                            TextEdit.replace(
                                Range.create(1, 1, 2, 2),
                                "New Passage 1",
                            ),
                        ],
                        "other-uri": [
                            TextEdit.replace(
                                Range.create(5, 2, 5, 4),
                                "New Passage 1",
                            ),
                        ],
                    },
                });
            });

            it("should rename passages at a reference to the passage", () => {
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
                            Location.create(
                                "other-uri",
                                Range.create(5, 2, 5, 4),
                            ),
                        ],
                        kind: TwineSymbolKind.Passage,
                    },
                    {
                        contents: "Passage 2",
                        locations: [
                            Location.create(
                                "other-uri",
                                Range.create(5, 6, 7, 8),
                            ),
                            Location.create(
                                "other-uri",
                                Range.create(9, 10, 11, 12),
                            ),
                        ],
                        kind: TwineSymbolKind.Passage,
                    },
                ];
                const index = new Index();
                index.setPassages("fake-uri", passages);
                index.setReferences("other-uri", passageReferences);

                const result = uut.generateRenames(
                    "other-uri",
                    Position.create(5, 4),
                    "New Passage 1",
                    index,
                );

                expect(result).to.eql({
                    changes: {
                        "fake-uri": [
                            TextEdit.replace(
                                Range.create(1, 1, 2, 2),
                                "New Passage 1",
                            ),
                        ],
                        "other-uri": [
                            TextEdit.replace(
                                Range.create(5, 2, 5, 4),
                                "New Passage 1",
                            ),
                        ],
                    },
                });
            });

            // Each row is [passage's name, its new name, text of a passage
            // that refers to it, that text once it's renamed]
            for (const [oldName, newName, text, renamed] of [
                [
                    "Menu",
                    `It's "X"`,
                    `{embed passage: 'Menu'} {reveal link: 'x', passage: "Menu"}`,
                    String.raw`{embed passage: 'It\'s "X"'} {reveal link: 'x', passage: "It's \"X\""}`,
                ],
                [
                    "Menu",
                    String.raw`a\b`,
                    `{embed passage: 'Menu'} {link to: "Menu"}`,
                    String.raw`{embed passage: 'a\\b'} {link to: "a\\b"}`,
                ],
                // References whose text differs from the name are renamed, too
                [
                    "It's",
                    "Menu",
                    String.raw`{embed passage: 'It\'s'} {link to: "It's"} [[It's]]`,
                    `{embed passage: 'Menu'} {link to: "Menu"} [[Menu]]`,
                ],
                // Only links limit which names a passage can have
                [
                    "Menu",
                    "a|b",
                    "{embed passage: 'Menu'}",
                    "{embed passage: 'a|b'}",
                ],
                // Links can't escape a name
                [
                    "Menu",
                    `It's "X"`,
                    "[[Menu]] [[go->Menu]]",
                    `[[It's "X"]] [[go->It's "X"]]`,
                ],
            ]) {
                it(`should rename ${oldName} to ${newName} from its header and every reference in ${text}`, () => {
                    const storyData =
                        ':: StoryData\n{"ifid": "11111111-DEFA-4F70-B7A2-27742230C0FC", "format": "Chapbook", "format-version": "2.3.0"}\n\n';
                    const content = (name: string, text: string) =>
                        `${storyData}:: ${name.replaceAll("\\", "\\\\")}\nHi\n\n:: Other\n${text}\n`;
                    const doc = TextDocument.create(
                        "file:///story.tw",
                        "twee3",
                        1,
                        content(oldName, text),
                    );
                    const index = new Index();
                    updateProjectIndex(doc, ParseLevel.Full, index);
                    const references = index
                        .getReferences(doc.uri, TwineSymbolKind.Passage)!
                        .filter((ref) => ref.contents === oldName)
                        .flatMap((ref) => ref.locations);
                    expect(references).to.have.lengthOf(
                        text.match(/\{embed|\{reveal|\{link|\[\[/g)!.length,
                    );

                    for (const position of [
                        doc.positionAt(storyData.length + 4),
                        ...references.map((l) => l.range.start),
                    ]) {
                        const result = uut.generateRenames(
                            doc.uri,
                            position,
                            newName,
                            index,
                        ) as WorkspaceEdit;

                        expect(
                            TextDocument.applyEdits(
                                doc,
                                result.changes![doc.uri],
                            ),
                        ).to.equal(content(newName, renamed));
                    }
                });
            }

            // Each row is [new name for `Menu`, each link that can't take it with
            // the broken link that the refusal shows]
            for (const [newName, broken] of [
                [
                    "a|b",
                    {
                        "[[Menu]]": "[[a|b]]",
                        "[[Go->Menu]]": "[[text->a|b]]",
                        "[[Menu<-Go]]": "[[a|b<-text]]",
                    },
                ],
                [
                    "a->b",
                    {
                        "[[Menu]]": "[[a->b]]",
                        "[[Menu<-Go]]": "[[a->b<-text]]",
                    },
                ],
                [
                    "a<-b",
                    {
                        "[[Menu]]": "[[a<-b]]",
                        "[[Menu<-Go]]": "[[a<-b<-text]]",
                    },
                ],
                [
                    "a[b]",
                    {
                        "[[Menu]]": "[[a[b]]]",
                        "[[Go|Menu]]": "[[text|a[b]]]",
                        "[[Go->Menu]]": "[[text->a[b]]]",
                    },
                ],
                ...["a]]b", "https://x.com"].map((name) => [
                    name,
                    {
                        "[[Menu]]": `[[${name}]]`,
                        "[[Go|Menu]]": `[[text|${name}]]`,
                        "[[Go->Menu]]": `[[text->${name}]]`,
                        "[[Menu<-Go]]": `[[${name}<-text]]`,
                    },
                ]),
                ...["a]b", "a[b", "a][b", "~a", '5" pipe'].map((name) => [
                    name,
                    {},
                ]),
            ] as [string, Record<string, string>][]) {
                for (const link of [
                    "[[Menu]]",
                    "[[Go|Menu]]",
                    "[[Go->Menu]]",
                    "[[Menu<-Go]]",
                ]) {
                    const shown = broken[link];
                    it(`should ${shown ? "refuse to rename" : "rename"} Menu to ${newName} in ${link} in Chapbook`, () => {
                        const storyData =
                            ':: StoryData\n{"ifid": "11111111-DEFA-4F70-B7A2-27742230C0FC", "format": "Chapbook", "format-version": "2.3.0"}\n\n';
                        const text = (name: string, link: string) =>
                            `${storyData}:: ${name}\nHi\n\n:: Other\n${link}\n`;
                        const doc = TextDocument.create(
                            "file:///story.tw",
                            "twee3",
                            1,
                            text("Menu", link),
                        );
                        const index = new Index();
                        updateProjectIndex(doc, ParseLevel.Full, index);

                        // From the header and from the link
                        for (const at of [
                            storyData.length + 3,
                            doc.getText().lastIndexOf("Menu"),
                        ]) {
                            const result = uut.generateRenames(
                                doc.uri,
                                doc.positionAt(at),
                                newName,
                                index,
                            );

                            if (shown !== undefined) {
                                expect(result).to.be.instanceOf(ResponseError);
                                expect(
                                    (result as ResponseError).message,
                                ).to.equal(
                                    `Can't rename \`Menu\` to \`${newName}\`: \`${shown}\` wouldn't link to \`${newName}\`.`,
                                );
                            } else {
                                expect(
                                    TextDocument.applyEdits(
                                        doc,
                                        (result as WorkspaceEdit).changes![
                                            doc.uri
                                        ],
                                    ),
                                ).to.equal(
                                    text(
                                        newName.replace(/[[\]]/g, "\\$&"),
                                        link.replace("Menu", () => newName),
                                    ),
                                );
                            }
                        }
                    });
                }
            }
        });

        describe("Headers and StoryData", () => {
            const storyData = (format: string) =>
                `:: StoryData\n{"ifid": "11111111-DEFA-4F70-B7A2-27742230C0FC", "format": "${format}", "format-version": "2.3.0"`;

            /**
             * Rename the symbol that starts at `|` in a story's text. Text
             * that starts with a comma adds properties to StoryData.
             */
            function rename(format: string, marked: string, newName: string) {
                const before =
                    storyData(format) + (marked.startsWith(",") ? "" : "}\n\n");
                const at = before.length + marked.indexOf("|");
                const doc = TextDocument.create(
                    "file:///story.tw",
                    "twee3",
                    1,
                    before + marked.replace("|", ""),
                );
                const index = new Index();
                updateProjectIndex(doc, ParseLevel.Full, index);
                const result = uut.generateRenames(
                    doc.uri,
                    doc.positionAt(at),
                    newName,
                    index,
                );
                const renamed = () =>
                    TextDocument.applyEdits(
                        doc,
                        (result as WorkspaceEdit).changes![doc.uri],
                    ).slice(before.length);
                return { result, renamed };
            }

            const formats = ["SugarCube", "Chapbook", "Unknown"];

            // Each row is [formats, text with a `|` where the rename starts,
            // the new name, the renamed text]
            for (const [rowFormats, marked, newName, expected] of [
                [formats, ":: |Menu\nHi", "Nav", ":: Nav\nHi"],
                [
                    formats,
                    ":: |Menu [t]\nHi",
                    "A [b]",
                    String.raw`:: A \[b\] [t]` + "\nHi",
                ],
                [formats, "::|Menu\nHi", ":x", String.raw`::\:x` + "\nHi"],
                [formats, "::|Menu\nHi", " a ", "::a\nHi"],
                [
                    formats,
                    ":: P [|foo x]\nHi\n\n:: Q [foo]\n",
                    "a]b",
                    String.raw`:: P [a\]b x]` +
                        "\nHi\n\n" +
                        String.raw`:: Q [a\]b]` +
                        "\n",
                ],
                [formats, ":: P [|foo x]\nHi", " y ", ":: P [y x]\nHi"],
                // Names in StoryData are escaped as JSON
                [
                    formats,
                    ', "start": "Menu"}\n\n:: |Menu\n',
                    'Say "hi"',
                    String.raw`, "start": "Say \"hi\""}` + '\n\n:: Say "hi"\n',
                ],
                [
                    formats,
                    ', "start": "|Menu"}\n\n:: Menu\n',
                    String.raw`a\b [c]`,
                    String.raw`, "start": "a\\b [c]"}` +
                        "\n\n" +
                        String.raw`:: a\\b \[c\]` +
                        "\n",
                ],
                [
                    formats,
                    ', "tag-colors": {"foo": "red"}}\n\n:: P [|foo]\n',
                    "a]b",
                    ', "tag-colors": {"a]b": "red"}}\n\n' +
                        String.raw`:: P [a\]b]` +
                        "\n",
                ],
                [
                    formats,
                    ', "tag-colors": {"|foo": "red"}}\n\n:: P [foo]\n',
                    'a"b',
                    String.raw`, "tag-colors": {"a\"b": "red"}}` +
                        '\n\n:: P [a"b]\n',
                ],
                // The author sorts out a color that the new tag already has
                [
                    formats,
                    ', "tag-colors": {"foo": "red", "bar": "blue"}}\n\n:: P [|foo]\n',
                    "bar",
                    ', "tag-colors": {"bar": "red", "bar": "blue"}}\n\n:: P [bar]\n',
                ],
                // Other references aren't escaped like headers, but are trimmed
                [
                    ["SugarCube"],
                    ':: |Menu\n[[Menu]] <<goto "Menu">>\n',
                    " A [b] ",
                    String.raw`:: A \[b\]` + '\n[[A [b]]] <<goto "A [b]">>\n',
                ],
                [
                    ["Chapbook"],
                    ":: Menu\n[[|Menu]] {embed passage: 'Menu'}\n",
                    " a{b ",
                    String.raw`:: a\{b` + "\n[[a{b]] {embed passage: 'a{b'}\n",
                ],
            ] as [string[], string, string, string][]) {
                for (const format of rowFormats) {
                    it(`should rename ${JSON.stringify(marked)} to ${JSON.stringify(newName)} in ${format}`, () => {
                        const { renamed } = rename(format, marked, newName);

                        expect(renamed()).to.equal(expected);
                    });
                }
            }

            for (const format of formats) {
                for (const c of ["[", "]", "{", "}", "\\", ":"]) {
                    const name = `${c}x${c}y${c}`;

                    it(`should write a passage name and a tag of ${name} so they're read back in ${format}`, () => {
                        for (const marked of ["::|a[b]\n", "::a[|b]\n"]) {
                            const { renamed } = rename(format, marked, name);

                            const index = new Index();
                            updateProjectIndex(
                                TextDocument.create(
                                    "file:///renamed.tw",
                                    "twee3",
                                    1,
                                    renamed(),
                                ),
                                ParseLevel.Full,
                                index,
                            );
                            const [passage] =
                                index.getPassages("file:///renamed.tw") ?? [];
                            expect([
                                passage.name.contents,
                                passage.tags?.map((t) => t.contents),
                            ]).to.eql(
                                marked.startsWith("::|")
                                    ? [name, ["b"]]
                                    : ["a", [name]],
                            );
                        }
                    });
                }

                for (const [marked, newName, reason] of [
                    [":: |Menu\nHi", "", "a passage needs a name"],
                    [":: |Menu\nHi", "  ", "a passage needs a name"],
                    [":: P [|foo]\nHi", " ", "a tag can't be empty"],
                    [":: P [|foo]\nHi", "x y", "a tag can't have spaces in it"],
                ]) {
                    it(`should refuse to rename ${JSON.stringify(marked)} to ${JSON.stringify(newName)} in ${format}`, () => {
                        const { result } = rename(format, marked, newName);

                        expect(result).to.be.instanceOf(ResponseError);
                        expect((result as ResponseError).message).to.contain(
                            reason,
                        );
                    });
                }
            }
        });
    });

    describe("References in StoryData", () => {
        for (const format of ["SugarCube", "Chapbook", "Unknown"]) {
            // Each row is [text with a `|` where the cursor is, the name there]
            for (const [marked, name] of [
                ['"start": "|Menu"}\n\n:: Menu\n', "Menu"],
                ['"start": "Menu"}\n\n:: |Menu\n', "Menu"],
                ['"tag-colors": {"|foo": "red"}}\n\n:: P [foo]\n', "foo"],
                ['"tag-colors": {"foo": "red"}}\n\n:: P [|foo]\n', "foo"],
            ]) {
                it(`should find every reference to ${name} from the cursor in ${JSON.stringify(marked)} in ${format}`, () => {
                    const text = `:: StoryData\n{"format": "${format}", "format-version": "2.3.0", ${marked}`;
                    const doc = TextDocument.create(
                        "file:///story.tw",
                        "twee3",
                        1,
                        text.replace("|", ""),
                    );
                    const index = new Index();
                    updateProjectIndex(doc, ParseLevel.Full, index);

                    const result = getReferencesToSymbolAt(
                        doc.uri,
                        doc.positionAt(text.indexOf("|")),
                        index,
                        true,
                    );

                    const found = (result ?? [])
                        .map(({ range }) => doc.offsetAt(range.start))
                        .sort((a, b) => a - b);
                    expect(found).to.eql(
                        [...doc.getText().matchAll(new RegExp(name, "g"))].map(
                            (m) => m.index,
                        ),
                    );
                });
            }
        }
    });

    describe("Story Variables in .js Files", () => {
        interface ProjectFile {
            uri: string;
            content: string;
            role?: ScriptFileRole;
        }

        const storyData = (format: string, version: string) =>
            `:: StoryData\n{"ifid": "x", "format": "${format}", "format-version": "${version}"}\n\n`;

        function buildProject(files: ProjectFile[]): {
            index: Index;
            docs: Record<string, TextDocument>;
        } {
            const index = new Index();
            const docs: Record<string, TextDocument> = {};
            for (const file of files) {
                docs[file.uri] = TextDocument.create(
                    file.uri,
                    file.role ? "javascript" : "twee3",
                    1,
                    file.content,
                );
            }
            for (const file of files.filter((f) => !f.role)) {
                updateProjectIndex(docs[file.uri], ParseLevel.Full, index);
            }
            for (const file of files.filter((f) => f.role)) {
                updateScriptFileIndex(
                    docs[file.uri],
                    file.role as ScriptFileRole,
                    ParseLevel.Full,
                    index,
                );
            }
            return { index, docs };
        }

        function positionOf(doc: TextDocument, marker: string): Position {
            const at = doc.getText().indexOf(marker);
            if (at < 0) throw new Error(`No "${marker}" in ${doc.uri}`);
            return doc.positionAt(at);
        }

        // The text of each changed file after applying a workspace edit
        function applied(
            docs: Record<string, TextDocument>,
            edit: WorkspaceEdit | null | unknown,
        ): Record<string, string> {
            const result: Record<string, string> = {};
            const changes = (edit as WorkspaceEdit | null)?.changes ?? {};
            for (const [uri, edits] of Object.entries(changes)) {
                result[uri] = TextDocument.applyEdits(docs[uri], edits);
            }
            return result;
        }

        describe("SugarCube", () => {
            const sugarcube = storyData("SugarCube", "2.36.1");

            it("should rewrite only the name in each state root when renaming from twee", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///story.tw",
                        content: sugarcube + ":: Start\n<<set $gold to 1>>\n",
                    },
                    {
                        uri: "file:///s.js",
                        content:
                            "State.variables.gold = 2;\nvariables().gold;\nconst v = State.variables;\nv.gold;\nState.variables['gold'];\nState.active.variables.gold;\nconst m = State.active;\nm.variables.gold;\n",
                        role: "story-script",
                    },
                ]);
                const tw = docs["file:///story.tw"];

                const result = uut.generateRenames(
                    tw.uri,
                    positionOf(tw, "$gold"),
                    "$coins",
                    index,
                );

                expect(applied(docs, result)).to.eql({
                    "file:///story.tw":
                        sugarcube + ":: Start\n<<set $coins to 1>>\n",
                    "file:///s.js":
                        "State.variables.coins = 2;\nvariables().coins;\nconst v = State.variables;\nv.coins;\nState.variables['coins'];\nState.active.variables.coins;\nconst m = State.active;\nm.variables.coins;\n",
                });
            });

            it("should keep the sigil inside getVar strings and add the original sigil when it's omitted", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///story.tw",
                        content: sugarcube + ":: Start\n<<set $gold to 1>>\n",
                    },
                    {
                        uri: "file:///s.js",
                        content:
                            "State.getVar('$gold');\nState.variables.gold;\n",
                        role: "story-script",
                    },
                ]);
                const js = docs["file:///s.js"];

                const result = uut.generateRenames(
                    js.uri,
                    positionOf(js, "gold;"),
                    "coins",
                    index,
                );

                expect(applied(docs, result)).to.eql({
                    "file:///story.tw":
                        sugarcube + ":: Start\n<<set $coins to 1>>\n",
                    "file:///s.js":
                        "State.getVar('$coins');\nState.variables.coins;\n",
                });
            });

            it("should accept the original sigil typed from a .js file", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///story.tw",
                        content: sugarcube + ":: Start\n<<set $gold to 1>>\n",
                    },
                    {
                        uri: "file:///s.js",
                        content: "State.variables.gold;\n",
                        role: "story-script",
                    },
                ]);
                const js = docs["file:///s.js"];

                const result = uut.generateRenames(
                    js.uri,
                    positionOf(js, "gold"),
                    "$coins",
                    index,
                );

                expect(applied(docs, result)).to.eql({
                    "file:///story.tw":
                        sugarcube + ":: Start\n<<set $coins to 1>>\n",
                    "file:///s.js": "State.variables.coins;\n",
                });
            });

            for (const [marker, newName, twAfter, jsAfter] of [
                [
                    "hp",
                    "health",
                    "<<set $player to {health: 1}>><<run const q = $player; q.health = 2; const { health: hp } = q>>",
                    "const p = State.variables.player;\np.health = 2;\nconst { player } = State.variables;\nplayer.health;\nconst { health: hp } = p;\n",
                ],
                [
                    "$player",
                    "$hero",
                    "<<set $hero to {hp: 1}>><<run const q = $hero; q.hp = 2; const { hp } = q>>",
                    "const p = State.variables.hero;\np.hp = 2;\nconst { hero: player } = State.variables;\nplayer.hp;\nconst { hp } = p;\n",
                ],
            ]) {
                it(`should rename ${marker} through aliases of a variable`, () => {
                    const { index, docs } = buildProject([
                        {
                            uri: "file:///story.tw",
                            content:
                                sugarcube +
                                ":: Start\n<<set $player to {hp: 1}>><<run const q = $player; q.hp = 2; const { hp } = q>>\n",
                        },
                        {
                            uri: "file:///s.js",
                            content:
                                "const p = State.variables.player;\np.hp = 2;\nconst { player } = State.variables;\nplayer.hp;\nconst { hp } = p;\n",
                            role: "story-script",
                        },
                    ]);
                    const tw = docs["file:///story.tw"];

                    const result = uut.generateRenames(
                        tw.uri,
                        positionOf(tw, marker),
                        newName,
                        index,
                    );

                    expect(applied(docs, result)).to.eql({
                        "file:///story.tw": `${sugarcube}:: Start\n${twAfter}\n`,
                        "file:///s.js": jsAfter,
                    });
                });
            }

            it("should keep the local binding when renaming a shorthand destructured setup property", () => {
                const { index, docs } = buildProject([
                    { uri: "file:///story.tw", content: sugarcube },
                    {
                        uri: "file:///s.js",
                        content:
                            "setup.shop = {};\nconst { shop } = setup;\nshop.hp = 1;\n",
                        role: "story-script",
                    },
                ]);
                const js = docs["file:///s.js"];

                const result = uut.generateRenames(
                    js.uri,
                    positionOf(js, "shop ="),
                    "store",
                    index,
                );

                expect(applied(docs, result)).to.eql({
                    "file:///s.js":
                        "setup.store = {};\nconst { store: shop } = setup;\nshop.hp = 1;\n",
                });
            });

            it("should keep the local binding when renaming a shorthand destructured name", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///story.tw",
                        content: sugarcube + ":: Start\n<<set $gold to 1>>\n",
                    },
                    {
                        uri: "file:///s.js",
                        content: "const { gold, hp: h } = State.variables;\n",
                        role: "story-script",
                    },
                ]);
                const tw = docs["file:///story.tw"];

                const result = uut.generateRenames(
                    tw.uri,
                    positionOf(tw, "$gold"),
                    "$coins",
                    index,
                );

                expect(applied(docs, result)["file:///s.js"]).to.equal(
                    "const { coins: gold, hp: h } = State.variables;\n",
                );
            });

            it("should rename only the key of a renamed destructured name", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///s.js",
                        content:
                            "State.variables.hp = 1;\nconst { gold, hp: h } = State.variables;\n",
                        role: "story-script",
                    },
                    { uri: "file:///story.tw", content: sugarcube },
                ]);
                const js = docs["file:///s.js"];

                const result = uut.generateRenames(
                    js.uri,
                    positionOf(js, "hp"),
                    "health",
                    index,
                );

                expect(applied(docs, result)["file:///s.js"]).to.equal(
                    "State.variables.health = 1;\nconst { gold, health: h } = State.variables;\n",
                );
            });

            it("should version edits to open buffers and leave closed files unversioned when the client supports document changes", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///story.tw",
                        content: sugarcube + ":: Start\n<<set $gold to 1>>\n",
                    },
                    {
                        uri: "file:///s.js",
                        content: "State.variables.gold;\n",
                        role: "story-script",
                    },
                ]);
                const tw = docs["file:///story.tw"];
                const js = docs["file:///s.js"];

                const result = uut.generateRenames(
                    tw.uri,
                    positionOf(tw, "$gold"),
                    "$coins",
                    index,
                    undefined,
                    {
                        documentChanges: true,
                        versionOf: (uri) => (uri === tw.uri ? 7 : null),
                    },
                );

                expect(result).to.eql({
                    documentChanges: [
                        TextDocumentEdit.create(
                            OptionalVersionedTextDocumentIdentifier.create(
                                tw.uri,
                                7,
                            ),
                            [
                                TextEdit.replace(
                                    Range.create(
                                        positionOf(tw, "$gold"),
                                        positionOf(tw, " to 1"),
                                    ),
                                    "$coins",
                                ),
                            ],
                        ),
                        TextDocumentEdit.create(
                            OptionalVersionedTextDocumentIdentifier.create(
                                js.uri,
                                null,
                            ),
                            [
                                TextEdit.replace(
                                    Range.create(
                                        positionOf(js, "gold"),
                                        positionOf(js, ";"),
                                    ),
                                    "coins",
                                ),
                            ],
                        ),
                    ],
                });
            });

            describe("with T3LT configs", () => {
                const configUri = "file:///c.twee-config.yaml";
                const twUri = "file:///story.tw";
                const setUp = (whileReading = () => {}) => {
                    const project = buildProject([
                        {
                            uri: twUri,
                            content:
                                sugarcube +
                                ':: W [widget]\n<<widget "gadget">><</widget>>\n:: Start\n<<gadget>><<set $gold to 1>>\n',
                        },
                    ]);
                    const versions: Record<string, number> = { [twUri]: 7 };
                    let reads = 0;
                    const rename = (text: string, newName: string) =>
                        uut.renameWithConfigs(
                            twUri,
                            positionOf(project.docs[twUri], text),
                            newName,
                            project.index,
                            {
                                refreshIndex: () => {},
                                readConfigs: async () => {
                                    reads++;
                                    await Promise.resolve();
                                    whileReading();
                                    return [
                                        {
                                            uri: configUri,
                                            text: "# Unsaved\nsugarcube-2: {macros: {gadget: {}}}",
                                            version: 3,
                                        },
                                    ];
                                },
                            },
                            {
                                documentChanges: true,
                                versionOf: (uri) => versions[uri] ?? null,
                            },
                        );
                    return { ...project, versions, rename, reads: () => reads };
                };

                it("should version a config's edits with its buffer's version", async () => {
                    const { rename } = setUp();

                    const result = (await rename("gadget>>", "gizmo")) as {
                        documentChanges: TextDocumentEdit[];
                    };

                    expect(
                        result.documentChanges.map((c) => c.textDocument),
                    ).to.eql([
                        { uri: twUri, version: 7 },
                        { uri: configUri, version: 3 },
                    ]);
                    expect(result.documentChanges[1].edits).to.eql([
                        TextEdit.replace(Range.create(1, 23, 1, 29), "gizmo"),
                    ]);
                });

                it("should collect the story's edits after reading the configs", async () => {
                    const late = "file:///late.tw";
                    const h = setUp(() =>
                        updateProjectIndex(
                            TextDocument.create(
                                late,
                                "twee3",
                                1,
                                ":: Late\n<<gadget>>\n",
                            ),
                            ParseLevel.Full,
                            h.index,
                        ),
                    );

                    const result = (await h.rename("gadget>>", "gizmo")) as {
                        documentChanges: TextDocumentEdit[];
                    };

                    expect(
                        result.documentChanges.map((c) => c.textDocument.uri),
                    ).to.include(late);
                });

                it("should give up if the document changes while reading the configs", async () => {
                    const h = setUp(() => void h.versions[twUri]++);

                    const result = await h.rename("gadget>>", "gizmo");

                    expect(result).to.be.instanceOf(ResponseError);
                    expect((result as ResponseError).message).to.include(
                        "changed",
                    );
                });

                it("should not read the configs to rename a variable", async () => {
                    const h = setUp();

                    const result = await h.rename("$gold", "$coins");

                    expect(result).to.have.property("documentChanges");
                    expect(h.reads()).to.equal(0);
                });
            });

            it("should refuse a new property name that isn't a JavaScript identifier", () => {
                const { index, docs } = buildProject([
                    { uri: "file:///story.tw", content: sugarcube },
                    {
                        uri: "file:///s.js",
                        content: "State.variables.gold.amount = 2;\n",
                        role: "story-script",
                    },
                ]);
                const js = docs["file:///s.js"];

                const result = uut.generateRenames(
                    js.uri,
                    positionOf(js, "amount"),
                    "not valid",
                    index,
                );

                expect(result).to.be.instanceOf(ResponseError);
            });

            it("should refuse to change a $ variable into a _ variable", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///story.tw",
                        content: sugarcube + ":: Start\n<<set $gold to 1>>\n",
                    },
                ]);
                const tw = docs["file:///story.tw"];

                const result = uut.generateRenames(
                    tw.uri,
                    positionOf(tw, "$gold"),
                    "_gold",
                    index,
                );

                expect(result).to.be.instanceOf(ResponseError);
                expect((result as ResponseError).message).to.include(
                    "swapping between `$` story variables and `_` temporary variables",
                );
            });

            it("should refuse a new name that isn't a JavaScript identifier", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///story.tw",
                        content: sugarcube + ":: Start\n<<set $gold to 1>>\n",
                    },
                ]);
                const tw = docs["file:///story.tw"];

                const result = uut.generateRenames(
                    tw.uri,
                    positionOf(tw, "$gold"),
                    "$gold-coins",
                    index,
                );

                expect(result).to.be.instanceOf(ResponseError);
                expect((result as ResponseError).message).to.include(
                    "gold-coins",
                );
            });
        });

        describe("Chapbook", () => {
            const chapbook = storyData("Chapbook", "2.3.0");
            const twee = {
                uri: "file:///story.tw",
                content: chapbook + ":: Start\ngold: 1\n--\n{gold}\n",
            };

            function renameFromTwee(
                files: ProjectFile[],
                newName: string,
            ): {
                result: ReturnType<typeof uut.generateRenames>;
                docs: Record<string, TextDocument>;
            } {
                const { index, docs } = buildProject([twee, ...files]);
                const tw = docs[twee.uri];
                const result = uut.generateRenames(
                    tw.uri,
                    positionOf(tw, "gold"),
                    newName,
                    index,
                );
                return { result, docs };
            }

            it("should rewrite one segment of a dotted key and whole bare names", () => {
                // No arrange

                const { result, docs } = renameFromTwee(
                    [
                        {
                            uri: "file:///s.js",
                            content:
                                "engine.state.get('gold.purse');\nconsole.log(gold);\n",
                            role: "story-script",
                        },
                    ],
                    "coins",
                );

                expect(applied(docs, result)["file:///s.js"]).to.equal(
                    "engine.state.get('coins.purse');\nconsole.log(coins);\n",
                );
            });

            it("should refuse a new name that isn't a JavaScript identifier", () => {
                // No arrange

                const { result } = renameFromTwee([], "gold coins");

                expect(result).to.be.instanceOf(ResponseError);
            });

            it("should refuse a new property name that isn't a JavaScript identifier", () => {
                const { index, docs } = buildProject([
                    twee,
                    {
                        uri: "file:///s.js",
                        content: "engine.state.get('gold.amount');\n",
                        role: "story-script",
                    },
                ]);
                const js = docs["file:///s.js"];

                const result = uut.generateRenames(
                    js.uri,
                    positionOf(js, "amount"),
                    "not valid",
                    index,
                );

                expect(result).to.be.instanceOf(ResponseError);
            });

            it("should refuse a reserved word when an edit lands on a bare name", () => {
                // No arrange

                const { result } = renameFromTwee(
                    [
                        {
                            uri: "file:///s.js",
                            content: "console.log(gold);\n",
                            role: "story-script",
                        },
                    ],
                    "class",
                );

                expect(result).to.be.instanceOf(ResponseError);
                expect((result as ResponseError).message).to.include(
                    "reserved word",
                );
            });

            it("should allow a reserved word when no edit lands on a bare name", () => {
                // No arrange

                const { result, docs } = renameFromTwee(
                    [
                        {
                            uri: "file:///s.js",
                            content: "engine.state.get('gold');\n",
                            role: "story-script",
                        },
                    ],
                    "class",
                );

                expect(applied(docs, result)["file:///s.js"]).to.equal(
                    "engine.state.get('class');\n",
                );
            });

            it("should refuse a bare-name rename onto a root-level declaration, naming the conflict", () => {
                // No arrange

                const { result } = renameFromTwee(
                    [
                        {
                            uri: "file:///s.js",
                            content: "console.log(gold);\n",
                            role: "story-script",
                        },
                        {
                            uri: "file:///helpers.js",
                            content: "function coins() {}\n",
                            role: "story-script",
                        },
                    ],
                    "coins",
                );

                expect(result).to.be.instanceOf(ResponseError);
                expect((result as ResponseError).message)
                    .to.include("coins")
                    .and.to.include("file:///helpers.js");
            });

            it("should refuse a bare-name rename onto an excluded name, naming the conflict", () => {
                // No arrange

                const { result } = renameFromTwee(
                    [
                        {
                            uri: "file:///s.js",
                            content: "console.log(gold);\n",
                            role: "story-script",
                        },
                    ],
                    "document",
                );

                expect(result).to.be.instanceOf(ResponseError);
                expect((result as ResponseError).message).to.include(
                    "document",
                );
            });
        });

        describe("Prepare Renames", () => {
            it("should return the sigil-free name range on a SugarCube variable", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///story.tw",
                        content: storyData("SugarCube", "2.36.1"),
                    },
                    {
                        uri: "file:///s.js",
                        content: "State.getVar('$gold');\n",
                        role: "story-script",
                    },
                ]);
                const js = docs["file:///s.js"];

                const result = uut.prepareRename(
                    js.uri,
                    positionOf(js, "old"),
                    index,
                );

                expect(result).to.eql(
                    Range.create(positionOf(js, "gold"), positionOf(js, "')")),
                );
            });

            it("should return null on alias bindings, root expressions and other strings", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///story.tw",
                        content: storyData("SugarCube", "2.36.1"),
                    },
                    {
                        uri: "file:///s.js",
                        content:
                            "const v = State.variables;\nv.gold;\nconsole.log('gold');\n",
                        role: "story-script",
                    },
                ]);
                const js = docs["file:///s.js"];

                for (const marker of ["v =", "State", "gold');"]) {
                    expect(
                        uut.prepareRename(
                            js.uri,
                            positionOf(js, marker),
                            index,
                        ),
                        marker,
                    ).to.be.undefined;
                }
            });

            it("should return the range of a Chapbook conditional reference that qualifies", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///story.tw",
                        content:
                            storyData("Chapbook", "2.3.0") +
                            ":: Start\ngold: 1\n--\n",
                    },
                    {
                        uri: "file:///s.js",
                        content: "console.log(gold);\n",
                        role: "story-script",
                    },
                ]);
                const js = docs["file:///s.js"];

                const result = uut.prepareRename(
                    js.uri,
                    positionOf(js, "gold"),
                    index,
                );

                expect(result).to.eql(
                    Range.create(positionOf(js, "gold"), positionOf(js, ");")),
                );
            });

            it("should return null on Chapbook declarations and conditional references that don't qualify", () => {
                const { index, docs } = buildProject([
                    {
                        uri: "file:///story.tw",
                        content:
                            storyData("Chapbook", "2.3.0") +
                            ":: Start\ngold: 1\n--\n",
                    },
                    {
                        uri: "file:///s.js",
                        content: "var helper = 1;\nconsole.log(unset);\n",
                        role: "story-script",
                    },
                ]);
                const js = docs["file:///s.js"];

                for (const marker of ["helper", "unset"]) {
                    expect(
                        uut.prepareRename(
                            js.uri,
                            positionOf(js, marker),
                            index,
                        ),
                        marker,
                    ).to.be.undefined;
                }
            });
        });
    });
});
