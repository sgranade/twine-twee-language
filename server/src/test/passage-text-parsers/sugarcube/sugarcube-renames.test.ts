import { expect } from "chai";
import "mocha";
import {
    Location,
    Position,
    Range,
    ResponseError,
    TextEdit,
    WorkspaceEdit,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { updateProjectIndex } from "../../../indexer";
import { ParseLevel } from "../../../parser-types";
import { Index, TwineSymbolKind } from "../../../project-index";
import { OSugarCubeSymbolKind } from "../../../passage-text-parsers/sugarcube/types";
import { generateRenames } from "../../../renames";

import { buildDocument } from "../../builders";
import * as uut from "../../../passage-text-parsers/sugarcube/sugarcube-renames";

describe("SugarCube Renames", () => {
    it("should return null for non-variable renames", () => {
        const references = [
            {
                contents: "prop",
                locations: [
                    Location.create("fake-uri", Range.create(5, 2, 5, 4)),
                ],
                kind: OSugarCubeSymbolKind.Property,
            },
        ];
        const index = new Index();
        index.setReferences("fake-uri", references);

        const result = uut.generateRenames(
            "fake-uri",
            Position.create(5, 3),
            "renamed",
            index,
        );

        expect(result).to.be.null;
    });

    it("should rename variables at the variable's definition", () => {
        const definitionReferences = [
            {
                contents: "$var",
                locations: [
                    Location.create("fake-uri", Range.create(5, 2, 5, 6)),
                ],
                kind: OSugarCubeSymbolKind.VariableSet,
            },
        ];
        const otherReferences = [
            {
                contents: "$var",
                locations: [
                    Location.create("other-uri", Range.create(7, 4, 7, 8)),
                ],
                kind: OSugarCubeSymbolKind.Variable,
            },
        ];
        const index = new Index();
        index.setReferences("fake-uri", definitionReferences);
        index.setReferences("other-uri", otherReferences);

        const result = uut.generateRenames(
            "fake-uri",
            Position.create(5, 3),
            "$renamed",
            index,
        );

        expect(result).to.eql({
            "fake-uri": [
                TextEdit.replace(Range.create(5, 2, 5, 6), "$renamed"),
            ],
            "other-uri": [
                TextEdit.replace(Range.create(7, 4, 7, 8), "$renamed"),
            ],
        });
    });

    it("should rename variables at a reference to the variable", () => {
        const definitionReferences = [
            {
                contents: "$var",
                locations: [
                    Location.create("fake-uri", Range.create(5, 2, 5, 6)),
                ],
                kind: OSugarCubeSymbolKind.VariableSet,
            },
        ];
        const otherReferences = [
            {
                contents: "$var",
                locations: [
                    Location.create("other-uri", Range.create(7, 4, 7, 8)),
                ],
                kind: OSugarCubeSymbolKind.Variable,
            },
        ];
        const index = new Index();
        index.setReferences("fake-uri", definitionReferences);
        index.setReferences("other-uri", otherReferences);

        const result = uut.generateRenames(
            "other-uri",
            Position.create(7, 5),
            "$renamed",
            index,
        );

        expect(result).to.eql({
            "fake-uri": [
                TextEdit.replace(Range.create(5, 2, 5, 6), "$renamed"),
            ],
            "other-uri": [
                TextEdit.replace(Range.create(7, 4, 7, 8), "$renamed"),
            ],
        });
    });

    it("should rename State.variables variables at a reference to the Twinescript variable", () => {
        const definitionReferences = [
            {
                contents: "$var",
                locations: [
                    Location.create("fake-uri", Range.create(5, 2, 5, 6)),
                ],
                kind: OSugarCubeSymbolKind.VariableSet,
            },
        ];
        const otherReferences = [
            {
                contents: "$var",
                // Note that locations is only 3 chars wide because the actual text is `State.variables.var`
                locations: [
                    Location.create("other-uri", Range.create(7, 4, 7, 7)),
                ],
                kind: OSugarCubeSymbolKind.Variable,
                sigilOutsideRange: true,
            },
        ];
        const index = new Index();
        index.setReferences("fake-uri", definitionReferences);
        index.setReferences("other-uri", otherReferences);

        const result = uut.generateRenames(
            "fake-uri",
            Position.create(5, 2),
            "$renamed",
            index,
        );

        expect(result).to.eql({
            "fake-uri": [
                TextEdit.replace(Range.create(5, 2, 5, 6), "$renamed"),
            ],
            "other-uri": [
                TextEdit.replace(Range.create(7, 4, 7, 7), "renamed"),
            ],
        });
    });

    it("should rename State.variables variables at a reference to the State.variable variable", () => {
        const definitionReferences = [
            {
                contents: "$var",
                locations: [
                    Location.create("fake-uri", Range.create(5, 2, 5, 6)),
                ],
                kind: OSugarCubeSymbolKind.VariableSet,
            },
        ];
        const otherReferences = [
            {
                contents: "$var",
                // Note that locations is only 3 chars wide because the actual text is `State.variables.var`
                locations: [
                    Location.create("other-uri", Range.create(7, 4, 7, 7)),
                ],
                kind: OSugarCubeSymbolKind.Variable,
                sigilOutsideRange: true,
            },
        ];
        const index = new Index();
        index.setReferences("fake-uri", definitionReferences);
        index.setReferences("other-uri", otherReferences);

        const result = uut.generateRenames(
            "other-uri",
            Position.create(7, 5),
            "renamed",
            index,
        );

        expect(result).to.eql({
            "fake-uri": [
                TextEdit.replace(Range.create(5, 2, 5, 6), "$renamed"),
            ],
            "other-uri": [
                TextEdit.replace(Range.create(7, 4, 7, 7), "renamed"),
            ],
        });
    });

    it("should rename State.temporary variables at a reference to the State.temporary variable", () => {
        const definitionReferences = [
            {
                contents: "_var",
                locations: [
                    Location.create("fake-uri", Range.create(5, 2, 5, 6)),
                ],
                kind: OSugarCubeSymbolKind.VariableSet,
            },
        ];
        const otherReferences = [
            {
                contents: "_var",
                // Note that locations is only 3 chars wide because the actual text is `State.temporary.var`
                locations: [
                    Location.create("other-uri", Range.create(7, 4, 7, 7)),
                ],
                kind: OSugarCubeSymbolKind.Variable,
                sigilOutsideRange: true,
            },
        ];
        const index = new Index();
        index.setReferences("fake-uri", definitionReferences);
        index.setReferences("other-uri", otherReferences);

        const result = uut.generateRenames(
            "other-uri",
            Position.create(7, 5),
            "renamed",
            index,
        );

        expect(result).to.eql({
            "fake-uri": [
                TextEdit.replace(Range.create(5, 2, 5, 6), "_renamed"),
            ],
            "other-uri": [
                TextEdit.replace(Range.create(7, 4, 7, 7), "renamed"),
            ],
        });
    });

    // Each row is [passage's name, its new name, text of the passages that
    // refer to it, that text once it's renamed]
    for (const [oldName, newName, text, renamed] of [
        // Quotes that match the attribute's are encoded
        [
            "Menu",
            'The "X"',
            `<a data-passage="Menu"><a data-passage='Menu'>[[Menu]]`,
            `<a data-passage="The &quot;X&quot;"><a data-passage='The "X"'>[[The "X"]]`,
        ],
        [
            "Menu",
            "It's",
            `<a data-passage="Menu"><a data-passage='Menu'>[[Menu]]`,
            `<a data-passage="It's"><a data-passage='It&#39;s'>[[It's]]`,
        ],
        [
            "Menu",
            'The "X"',
            `\n:: StoryInterface\n<p data-passage="Menu"></p><p data-init-passage='Menu'></p>`,
            `\n:: StoryInterface\n<p data-passage="The &quot;X&quot;"></p><p data-init-passage='The "X"'></p>`,
        ],
        // An `&` is encoded only if it'd be decoded
        [
            "Menu",
            "R&D",
            '<a data-passage="Menu"><a data-passage=Menu>[[Menu]]',
            '<a data-passage="R&D"><a data-passage=R&D>[[R&D]]',
        ],
        [
            "Menu",
            "A&amp;B",
            '<a data-passage="Menu"><a data-passage=Menu>[[Menu]]',
            '<a data-passage="A&amp;amp;B"><a data-passage=A&amp;amp;B>[[A&amp;B]]',
        ],
        [
            "Menu",
            "&#39;&eacute;& &x",
            '<a data-passage="Menu">',
            '<a data-passage="&amp;#39;&amp;eacute;& &x">',
        ],
        // An unquoted value gets quotes only if it needs them
        [
            "Menu",
            "Main menu",
            "<a data-passage=Menu>",
            '<a data-passage="Main menu">',
        ],
        [
            "Menu",
            'The "X"',
            "<a data-passage=Menu>",
            '<a data-passage="The &quot;X&quot;">',
        ],
        [
            "Menu",
            "Main menu",
            "\n:: StoryInterface\n<p data-passage=&#32;Menu></p>",
            '\n:: StoryInterface\n<p data-passage="Main menu"></p>',
        ],
        ["Menu", "Nav", "<a data-passage=Menu>", "<a data-passage=Nav>"],
        // References with entities are renamed, too
        [
            "R&D",
            "Labs",
            '<a data-passage="R&amp;D"><a data-passage="R&D"><a data-passage=R&#38;D>[[R&D]]\n' +
                '\n:: StoryInterface\n<p data-passage=" R&amp;D "></p>',
            '<a data-passage="Labs"><a data-passage="Labs"><a data-passage=Labs>[[Labs]]\n' +
                '\n:: StoryInterface\n<p data-passage=" Labs "></p>',
        ],
        // Links aren't decoded
        [
            "R&D",
            "Labs",
            '<a data-passage="R&amp;D">[[R&amp;D]]',
            '<a data-passage="Labs">[[R&amp;D]]',
        ],
        // Backslashes and a string's own quotes are escaped in macro
        // arguments, and a bareword becomes a string if it needs to
        [
            "Menu",
            'The "X"',
            `<<goto "Menu">><<goto 'Menu'>><<goto Menu>>`,
            String.raw`<<goto "The \"X\"">><<goto 'The "X"'>><<goto "The \"X\"">>`,
        ],
        [
            "Menu",
            "It's",
            `<<goto "Menu">><<goto 'Menu'>><<goto Menu>>`,
            String.raw`<<goto "It's">><<goto 'It\'s'>><<goto "It's">>`,
        ],
        [
            "Menu",
            String.raw`a\b`,
            `<<goto "Menu">><<goto 'Menu'>><<goto Menu>>`,
            String.raw`<<goto "a\\b">><<goto 'a\\b'>><<goto "a\\b">>`,
        ],
        [
            "Menu",
            "Nav",
            `<<goto "Menu">><<actions Menu 'Menu'>>`,
            `<<goto "Nav">><<actions Nav 'Nav'>>`,
        ],
        // Only links limit which names a passage can have
        [
            "Menu",
            "a|b",
            '<<goto "Menu">><a data-passage="Menu">',
            '<<goto "a|b">><a data-passage="a|b">',
        ],
        // SugarCube would read these barewords as something else
        ["Menu", "true", "<<goto Menu>>", '<<goto "true">>'],
        ["Menu", "$x", "<<goto Menu>>", '<<goto "$x">>'],
        ["Menu", "12", "<<goto Menu>>", '<<goto "12">>'],
        ["Menu", "Main menu", "<<goto Menu>>", '<<goto "Main menu">>'],
        // References whose text differs from the name are renamed, too
        [
            'Say "hi"',
            "Menu",
            String.raw`<<goto "Say \"hi\"">><<goto 'Say "hi"'>>`,
            `<<goto "Menu">><<goto 'Menu'>>`,
        ],
        [
            String.raw`a\b`,
            "Menu",
            String.raw`<<goto "a\\b">><<goto a\b>>`,
            '<<goto "Menu">><<goto Menu>>',
        ],
        [
            "café",
            "Menu",
            String.raw`<<goto "caf\u00e9">><<goto café>>[[café]]`,
            '<<goto "Menu">><<goto Menu>>[[Menu]]',
        ],
        [
            "7",
            "Menu",
            '<<goto 007>><<goto "7">>',
            '<<goto Menu>><<goto "Menu">>',
        ],
    ] as const) {
        it(`should rename ${JSON.stringify(oldName)} to ${JSON.stringify(newName)} from its header and every reference in ${JSON.stringify(text)}`, () => {
            const storyData =
                ':: StoryData\n{"ifid": "11111111-DEFA-4F70-B7A2-27742230C0FC", "format": "SugarCube", "format-version": "2.37.3"}\n\n';
            const content = (name: string, text: string) =>
                // A header escapes backslashes, too
                `${storyData}:: ${name.replaceAll("\\", "\\\\")}\nHi\n\n:: Other\n${text}\n`;
            const doc = buildDocument({
                content: content(oldName, text),
            });
            const index = new Index();
            updateProjectIndex(doc, ParseLevel.Full, index);
            const positions = [
                doc.positionAt(storyData.length + 4),
                ...index
                    .getReferences(doc.uri, TwineSymbolKind.Passage)!
                    .filter((ref) => ref.contents === oldName)
                    .flatMap((ref) => ref.locations.map((l) => l.range.start)),
            ];
            expect(positions).to.have.length.above(1);

            for (const position of positions) {
                const result = uut.generateRenames(
                    doc.uri,
                    position,
                    newName,
                    index,
                ) as { [uri: string]: TextEdit[] };

                expect(TextDocument.applyEdits(doc, result[doc.uri])).to.equal(
                    content(newName, renamed),
                );
            }
        });
    }

    const sugarCubeData = {
        ifid: "x",
        storyFormat: { format: "SugarCube", formatVersion: "2.37.3" },
    };

    // Links by the form that decides which names they can take
    const linksByForm = {
        target: ["[[Menu]]", "[[Menu][$x to 1]]", "<<link [[Menu]]>><</link>>"],
        bar: [
            "[[Go|Menu]]",
            "[[Go|Menu][$x to 1]]",
            "<<link [[Go|Menu]]>><</link>>",
            "[img[a.png][Menu]]",
            "[img[Alt|a.png][Menu][$x to 1]]",
        ],
        arrow: ["[[Go->Menu]]", "<<link [[Go->Menu]]>><</link>>"],
        backArrow: ["[[Menu<-Go]]", "[[Menu<-Go][$x to 1]]"],
    };

    // Each row is [new name for `Menu`, the broken link that the refusal shows
    // for each form that can't take the name]
    for (const [newName, broken] of [
        ["a|b", { target: "[[a|b]]", backArrow: "[[a|b<-text]]" }],
        ["a->b", { target: "[[a->b]]", backArrow: "[[a->b<-text]]" }],
        ["a<-b", { target: "[[a<-b]]", backArrow: "[[a<-b<-text]]" }],
        ...["a]]b", "a]b", "a[b", "a][b", "~a", '5" pipe'].map(
            (name) =>
                [
                    name,
                    {
                        target: `[[${name}]]`,
                        bar: `[[text|${name}]]`,
                        arrow: `[[text->${name}]]`,
                        backArrow: `[[${name}<-text]]`,
                    },
                ] as const,
        ),
        ["a[b]", {}],
        ["https://x.com", {}],
        ['The "X"', {}],
        // SugarCube looks for a passage before it tries TwineScript
        ["$x", {}],
        ["12", {}],
    ] as [string, Partial<Record<keyof typeof linksByForm, string>>][]) {
        for (const [form, links] of Object.entries(linksByForm)) {
            const shown = broken[form as keyof typeof linksByForm];
            for (const link of links) {
                it(`should ${shown ? "refuse to rename" : "rename"} Menu to ${newName} in ${link}`, () => {
                    const text = (name: string, link: string) =>
                        `:: ${name}\n\n:: Other\n${link}\n`;
                    const doc = buildDocument({ content: text("Menu", link) });
                    const index = new Index();
                    index.setStoryData(sugarCubeData, "file:///data.tw");
                    updateProjectIndex(doc, ParseLevel.Full, index);

                    // From the header and from the link
                    for (const at of [3, doc.getText().lastIndexOf("Menu")]) {
                        const result = generateRenames(
                            doc.uri,
                            doc.positionAt(at),
                            newName,
                            index,
                        );

                        if (shown !== undefined) {
                            expect(result).to.be.instanceOf(ResponseError);
                            expect((result as ResponseError).message).to.equal(
                                `Can't rename \`Menu\` to \`${newName}\`: \`${shown}\` wouldn't link to \`${newName}\`.`,
                            );
                        } else {
                            expect(
                                TextDocument.applyEdits(
                                    doc,
                                    (result as WorkspaceEdit).changes![doc.uri],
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
    }

    it("should refuse a rename from anywhere if it'd break a link in another file", () => {
        const index = new Index();
        index.setStoryData(sugarCubeData, "file:///data.tw");
        const docs = [
            '<<goto "Menu">><a data-passage="Menu">[[Go|Menu]]',
            "[[Go->Menu]] [[Menu]]",
        ].map((text, i) =>
            buildDocument({
                uri: `file:///${i}.tw`,
                content: `:: ${i === 0 ? "Menu" : "Other"}\n${text}\n`,
            }),
        );
        for (const doc of docs) updateProjectIndex(doc, ParseLevel.Full, index);

        for (const doc of docs) {
            for (const { index: at } of doc.getText().matchAll(/Menu/g)) {
                const result = uut.generateRenames(
                    doc.uri,
                    doc.positionAt(at),
                    "a|b",
                    index,
                );

                expect(result).to.be.instanceOf(ResponseError);
                expect((result as ResponseError).message).to.equal(
                    "Can't rename `Menu` to `a|b`: `[[a|b]]` wouldn't link to `a|b`.",
                );
            }
        }
    });

    // Each row is [variable or property's name, its new name, a passage's text
    // with entities in its attributes, that text once it's renamed]
    for (const [oldName, newName, text, renamed] of [
        [
            "$n",
            "$total",
            `<<set $n to 1>><a data-setter="$n to &quot;$n&quot; + $n"><b @title='$n &gt; 1 &amp;&amp; &#36;n'><a data-passage="&quot;Room &quot; + $n">`,
            `<<set $total to 1>><a data-setter="$total to &quot;$n&quot; + $total"><b @title='$total &gt; 1 &amp;&amp; $total'><a data-passage="&quot;Room &quot; + $total">`,
        ],
        [
            "$o.key",
            "name",
            '<<set $o.key to 1>><b @title="$o[&quot;key&quot;] &lt; $o.key">',
            '<<set $o.name to 1>><b @title="$o[&quot;name&quot;] &lt; $o.name">',
        ],
    ] as const) {
        it(`should rename ${oldName} to ${newName} from every reference in ${JSON.stringify(text)}`, () => {
            const header = ":: Passage\n";
            const doc = buildDocument({
                content: `${header}${text}\n\n:: StoryData\n{"ifid": "11111111-DEFA-4F70-B7A2-27742230C0FC", "format": "SugarCube", "format-version": "2.37.3"}\n`,
            });
            const index = new Index();
            updateProjectIndex(doc, ParseLevel.Full, index);
            const positions = [
                OSugarCubeSymbolKind.Variable,
                OSugarCubeSymbolKind.VariableSet,
                OSugarCubeSymbolKind.Property,
                OSugarCubeSymbolKind.PropertySet,
            ]
                .flatMap((kind) => index.getReferences(doc.uri, kind) ?? [])
                .filter((ref) => ref.contents === oldName)
                .flatMap((ref) => ref.locations.map((l) => l.range.start));
            expect(positions).to.have.length.above(1);

            for (const position of positions) {
                // The format leaves some renames to the general logic
                const result = generateRenames(
                    doc.uri,
                    position,
                    newName,
                    index,
                ) as WorkspaceEdit;

                expect(
                    TextDocument.applyEdits(
                        doc,
                        result.changes![doc.uri],
                    ).slice(header.length, header.length + renamed.length),
                ).to.equal(renamed);
            }
        });
    }
});
