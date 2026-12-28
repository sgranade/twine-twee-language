import { expect } from "chai";
import "mocha";
import {
    Location,
    Position,
    Range,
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
    ] as const) {
        it(`should rename ${JSON.stringify(oldName)} to ${JSON.stringify(newName)} from its header and every reference in ${JSON.stringify(text)}`, () => {
            const storyData =
                ':: StoryData\n{"ifid": "11111111-DEFA-4F70-B7A2-27742230C0FC", "format": "SugarCube", "format-version": "2.37.3"}\n\n';
            const content = (name: string, text: string) =>
                `${storyData}:: ${name}\nHi\n\n:: Other\n${text}\n`;
            const doc = buildDocument({ content: content(oldName, text) });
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
