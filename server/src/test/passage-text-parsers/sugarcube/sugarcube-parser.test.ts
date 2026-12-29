import "mocha";
import { expect } from "chai";
import {
    DiagnosticSeverity,
    DiagnosticTag,
    Location,
    Range,
} from "vscode-languageserver";

import { diagnosticFixes } from "../../../diagnostics";
import { doValidation } from "../../../embedded-languages";
import { parse } from "../../../parser";
import { ParseLevel } from "../../../parser-types";
import { ProjSymbol, TwineSymbolKind } from "../../../project-index";
import { ETokenModifier, ETokenType } from "../../../semantic-tokens";
import {
    MacroInfo,
    tweeConfigFileToMacrosAndEnums,
} from "../../../passage-text-parsers/sugarcube/macros";
import {
    MacroLocationInfo,
    OSugarCubeSymbolKind,
} from "../../../passage-text-parsers/sugarcube/types";
import {
    MockCallbacks as BaseMockCallbacks,
    buildDocument,
    buildParsingState,
    buildPassage,
} from "../../builders";
import {
    buildMacroInfo,
    buildMacroInfoWithArgs,
} from "./macros/macro-builders";

import * as uut from "../../../passage-text-parsers/sugarcube";

// Skip unbound script-level names
class MockCallbacks extends BaseMockCallbacks {
    onSymbolReference(symbol: ProjSymbol): void {
        if (symbol.kind !== OSugarCubeSymbolKind.UnboundName)
            super.onSymbolReference(symbol);
    }
}

describe("SugarCube Parser", () => {
    describe("special passages", () => {
        it("should create an embedded css document for a stylesheet-tagged passage", () => {
            const callbacks = new MockCallbacks();
            const doc = buildDocument({
                content: ":: Passage [stylesheet]\nContents!\n",
            });

            parse(doc, callbacks, ParseLevel.Full, undefined, () =>
                uut.getSugarCubeParser(undefined),
            );
            const result = callbacks.embeddedDocuments[0];

            expect(callbacks.embeddedDocuments.length).to.equal(1);
            expect(result.document.getText()).to.eql("Contents!\n");
            expect(result.document.languageId).to.eql("css");
            expect(result.range).to.eql(Range.create(1, 0, 2, 0));
            expect(result.isPassage).to.be.false;
        });

        // SugarCube rewrites image markup in a stylesheet passage to `url()`,
        // using the source as literal text. Each row is [passage text, CSS
        // document text, whether the CSS service should find no errors].
        for (const [passage, css, cssIsValid] of [
            [
                "body{background:[img[bg.png]];color:red}",
                `body{background:url(${" ".repeat(8)});color:red}`,
                true,
            ],
            [
                "body{background:[img[$bg]]}",
                `body{background:url(${" ".repeat(5)})}`,
                true,
            ],
            // Image markup that doesn't parse fully is left alone
            [
                "body{background:[img[a.png]]]}",
                "body{background:[img[a.png]]]}",
                false,
            ],
            ["body{color:red}", "body{color:red}", true],
        ] as [string, string, boolean][]) {
            it(`should mask image markup in the stylesheet passage ${JSON.stringify(passage)}`, async () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: ":: Passage [stylesheet]\n" + passage,
                });

                parse(doc, callbacks, ParseLevel.Full, undefined, () =>
                    uut.getSugarCubeParser(undefined),
                );
                const [result] = callbacks.embeddedDocuments;
                const cssErrors = cssIsValid ? await doValidation(result) : [];

                expect({
                    css: callbacks.embeddedDocuments.map((d) =>
                        d.document.getText(),
                    ),
                    references: callbacks.references
                        .filter((r) => r.kind !== TwineSymbolKind.Tag)
                        .map((r) => r.contents),
                    diagnostics: callbacks.errors.map((e) => e.message),
                    tokens: callbacks.tokens.length,
                    cssErrors: cssErrors.map((e) => e.message),
                }).to.eql({
                    css: [css],
                    references: [],
                    diagnostics: [],
                    tokens: 0,
                    cssErrors: [],
                });
            });
        }

        // Each row is [header, passage name, tags, whether the text is read as
        // markup, embedded documents' languages]
        for (const [header, name, tags, isMarkup, documents] of [
            ["Parked [annotation]", "Parked", ["annotation"], false, []],
            ["Parked [Twine.private]", "Parked", ["Twine.private"], false, []],
            ["Parked [Twine.audio]", "Parked", ["Twine.audio"], false, []],
            ["Parked [Twine.image]", "Parked", ["Twine.image"], false, []],
            ["Parked [Twine.video]", "Parked", ["Twine.video"], false, []],
            ["Parked [Twine.vtt]", "Parked", ["Twine.vtt"], false, []],
            [
                "Parked [nobr annotation]",
                "Parked",
                ["nobr", "annotation"],
                false,
                [],
            ],
            ["StoryInterface", "StoryInterface", [], false, ["html"]],
            [
                "StoryInterface [annotation]",
                "StoryInterface",
                ["annotation"],
                false,
                [],
            ],
            ["Parked [nobr]", "Parked", ["nobr"], true, ["html"]],
            ["Parked [Annotation]", "Parked", ["Annotation"], true, ["html"]],
        ] as [string, string, string[], boolean, string[]][]) {
            it(`should ${isMarkup ? "" : "not "}parse the text of ":: ${header}" as markup`, () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: `:: ${header}\n<<set $zz to 1>>[[Nope]] ?tmpl <<if>>\n`,
                });

                parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    { format: "SugarCube", formatVersion: "2.37.3" },
                    (format) => uut.getSugarCubeParser(format?.formatVersion),
                );
                const isTag = (r: ProjSymbol) => r.kind === TwineSymbolKind.Tag;
                const contents = callbacks.references
                    .filter((r) => !isTag(r))
                    .map((r) => r.contents);

                expect({
                    names: callbacks.passages.map((p) => p.name.contents),
                    tags: callbacks.references
                        .filter(isTag)
                        .map((r) => r.contents),
                    documents: callbacks.embeddedDocuments.map(
                        (d) => d.document.languageId,
                    ),
                }).to.eql({ names: [name], tags, documents });
                if (isMarkup) {
                    expect(contents).to.include.members(["$zz", "set", "Nope"]);
                    expect(callbacks.errors).to.not.be.empty;
                } else {
                    expect(contents).to.eql([]);
                    expect(callbacks.definitions).to.eql([]);
                    expect(callbacks.errors).to.eql([]);
                    expect(callbacks.tokens).to.eql([]);
                }
            });
        }

        // Each row is [header, passage text, references as `contents@offset`
        // (then `=text` if the text they cover differs), SugarCube version
        // (2.37.3 by default)]
        for (const [header, passage, references, version] of [
            ["StoryInterface", '<div data-passage="Menu"></div>', ["Menu@19"]],
            ["StoryInterface", "<p DATA-PASSAGE = 'A b'></p>", ["A b@19"]],
            ["StoryInterface", "<p data-passage=Menu></p>", ["Menu@16"]],
            [
                "StoryInterface",
                '<div data-init-passage="Menu"></div>',
                ["Menu@24"],
            ],
            // Every version
            [
                "StoryInterface",
                '<p data-passage="A"></p><p data-init-passage="B"></p>',
                ["A@17", "B@46"],
                "2.18.0",
            ],
            // Variables don't work there
            [
                "StoryInterface",
                '<p data-passage="$menu"></p><p data-init-passage="_t"></p>',
                ["$menu@17", "_t@50"],
            ],
            // SugarCube trims names
            ["StoryInterface", '<p data-passage=" \n A b "></p>', ["A b@20"]],
            [
                "StoryInterface",
                '<p data-passage=""></p><p data-init-passage="  "></p>',
                [],
            ],
            [
                "StoryInterface",
                '<!-- <p data-passage="A"> --><p data-passage="B"></p><!-- <p data-init-passage="C">',
                ["B@46"],
            ],
            // Only whole attributes count
            [
                "StoryInterface",
                `<p title="data-passage='A'" x-data-passage="B" data-passage></p>`,
                [],
            ],
            // Nothing else is markup, and an `href` is fine
            [
                "StoryInterface",
                '<a href="x" data-passage="A" data-setter="$x to 1" @title="$y">$z [[B]]</a>',
                ["A@26"],
            ],
            // SugarCube doesn't load this passage
            ["StoryInterface [annotation]", '<p data-passage="A"></p>', []],
            // An ordinary attribute in other passages
            ["Other", '<p data-init-passage="A"></p>', []],
            // The browser decodes HTML entities
            [
                "StoryInterface",
                '<p data-passage="R&amp;D"></p><p data-init-passage="R&amp;D"></p>',
                ["R&D@17=R&amp;D", "R&D@52=R&amp;D"],
            ],
            ["Other", '<a data-passage="R&amp;D">', ["R&D@17=R&amp;D"]],
            ["Other", "<a data-passage=R&amp;D>", ["R&D@16=R&amp;D"]],
            [
                "Other",
                '<a data-passage="a&#39;&#x27;&#X27;&amp;&lt;&gt;&quot;&apos;&nbsp;b">',
                [
                    "a'''&<>\"'\u00a0b@17=a&#39;&#x27;&#X27;&amp;&lt;&gt;&quot;&apos;&nbsp;b",
                ],
            ],
            // Decoded once, and numbers as the browser does
            [
                "Other",
                '<a data-passage="A&amp;amp;B">',
                ["A&amp;B@17=A&amp;amp;B"],
            ],
            [
                "Other",
                '<a data-passage="a&#146;&#0;&#x110000;&#128512;b">',
                [
                    "a\u2019\ufffd\ufffd\u{1f600}b@17=a&#146;&#0;&#x110000;&#128512;b",
                ],
            ],
            // Other entities, and ones with no `;`, are left as they are
            [
                "Other",
                '<a data-passage="R&D &eacute; &AMP; &amp &#39 &#;">',
                ["R&D &eacute; &AMP; &amp &#39 &#;@17"],
            ],
            // Trimmed after decoding
            [
                "StoryInterface",
                '<p data-passage=" &nbsp;R&amp;D&#32; "></p><p data-passage="&nbsp;"></p>',
                ["R&D@24=R&amp;D"],
            ],
            // It's not evaluated as TwineScript here
            [
                "StoryInterface",
                '<p data-passage="&quot;Room &quot; + $n"></p>',
                ['"Room " + $n@17=&quot;Room &quot; + $n'],
            ],
        ] as [string, string, string[], string?][]) {
            it(`should index ${references.join(", ") || "nothing"} in ":: ${header}" with the text ${JSON.stringify(passage)}`, () => {
                const callbacks = new MockCallbacks();
                const start = `:: ${header}\n`.length;
                const doc = buildDocument({
                    content: `:: ${header}\n${passage}`,
                });

                parse(
                    doc,
                    callbacks,
                    ParseLevel.Full,
                    {
                        format: "SugarCube",
                        formatVersion: version ?? "2.37.3",
                    },
                    (format) => uut.getSugarCubeParser(format?.formatVersion),
                );
                const found = callbacks.references.filter(
                    (r) => r.kind !== TwineSymbolKind.Tag,
                );

                expect(
                    found.map((r) => {
                        const { range } = r.location;
                        const text = doc.getText(range);
                        return (
                            `${r.contents}@${doc.offsetAt(range.start) - start}` +
                            (text === r.contents ? "" : `=${text}`)
                        );
                    }),
                ).to.eql(references);
                expect(
                    found.every((r) => r.kind === TwineSymbolKind.Passage),
                ).to.equal(true);
                expect(callbacks.errors).to.eql([]);
                expect(
                    callbacks.tokens.map(({ line, char, length }) =>
                        Range.create(line, char, line, char + length),
                    ),
                ).to.eql(found.map((r) => r.location.range));
            });
        }

        // Each row is [tags, whether the script is indexed]
        for (const [tags, isIndexed] of [
            ["annotation script", true],
            ["script stylesheet", true],
            ["Twine.private script", false],
        ] as [string, boolean][]) {
            it(`should ${isIndexed ? "" : "not "}index the script in a passage tagged "${tags}"`, () => {
                const callbacks = new MockCallbacks();
                const doc = buildDocument({
                    content: `:: Parked [${tags}]\nState.variables.zz = 1;\n`,
                });

                parse(doc, callbacks, ParseLevel.Full, undefined, () =>
                    uut.getSugarCubeParser(undefined),
                );

                expect(
                    callbacks.references.some((r) => r.contents === "$zz"),
                ).to.equal(isIndexed);
            });
        }

        it("should not create an embedded html document on a Twine.audio tagged passage", () => {
            const header = ":: Passage [Twine.audio]\n";
            const passage = "Stuff\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
            });
            state.currentPassage.tags = [
                {
                    contents: "Twine.audio",
                    location: Location.create(
                        "fake-uri",
                        Range.create(0, 12, 0, 23),
                    ),
                },
            ];
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);

            expect(callbacks.embeddedDocuments).to.be.empty;
        });

        it("should not create an embedded html document on a Twine.image tagged passage", () => {
            const header = ":: Passage [Twine.image]\n";
            const passage = "Stuff\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
            });
            state.currentPassage.tags = [
                {
                    contents: "Twine.image",
                    location: Location.create(
                        "fake-uri",
                        Range.create(0, 12, 0, 23),
                    ),
                },
            ];
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);

            expect(callbacks.embeddedDocuments).to.be.empty;
        });

        it("should not create an embedded html document on a Twine.video tagged passage", () => {
            const header = ":: Passage [Twine.video]\n";
            const passage = "Stuff\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
            });
            state.currentPassage.tags = [
                {
                    contents: "Twine.video",
                    location: Location.create(
                        "fake-uri",
                        Range.create(0, 12, 0, 23),
                    ),
                },
            ];
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);

            expect(callbacks.embeddedDocuments).to.be.empty;
        });

        it("should not create an embedded html document on a Twine.vtt tagged passage", () => {
            const header = ":: Passage [Twine.vtt]\n";
            const passage = "Stuff\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
            });
            state.currentPassage.tags = [
                {
                    contents: "Twine.vtt",
                    location: Location.create(
                        "fake-uri",
                        Range.create(0, 12, 0, 23),
                    ),
                },
            ];
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);

            expect(callbacks.embeddedDocuments).to.be.empty;
        });

        it("should create an embedded deferred JavaScript document for a script-tagged passage", () => {
            const header = ":: Passage [script]\n";
            const passage = "\n var1['prop'] = { other: 1}\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
                isScript: true,
            });
            state.currentPassage.tags = [
                {
                    contents: "script",
                    location: Location.create(
                        "fake-uri",
                        Range.create(0, 12, 0, 18),
                    ),
                },
            ];
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.embeddedDocuments[0];

            expect(callbacks.embeddedDocuments.length).to.equal(1);
            expect(result.document.getText()).to.eql(
                "\n var1['prop'] = { other: 1}\n",
            );
            expect(result.document.languageId).to.eql("javascript");
            expect(result.range).to.eql(Range.create(1, 0, 3, 0));
            expect(result.deferToStoryFormat).to.be.true;
            expect(result.isPassage).to.be.false;
        });

        it("should parse variables in a script passage", () => {
            const header = ":: Passage [script]\n";
            const passage = "\n State.variables.var1.prop = { other: 1}\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
                isScript: true,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$var1",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 17, 2, 21),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                    sigilOutsideRange: true,
                },
                {
                    contents: "$var1.prop",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 22, 2, 26),
                    ),
                    kind: OSugarCubeSymbolKind.PropertySet,
                },
                {
                    contents: "$var1.prop.other",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 31, 2, 36),
                    ),
                    kind: OSugarCubeSymbolKind.PropertySet,
                },
            ]);
        });

        it("should not treat browser, jQuery globals, or bare names as variables in a script passage", () => {
            const header = ":: Passage [script]\n";
            const passage =
                "\nlocation.reload(); $('#x').hide(); jQuery.fx.off = v;\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
                isScript: true,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references.map((r) => r.contents);

            expect(result).to.eql([]);
        });

        it("should not treat SugarCube's built-in functions as variables in a script passage", () => {
            const header = ":: Passage [script]\n";
            const builtInFunctions = [
                "clone",
                "either",
                "forget",
                "hasVisited",
                "importScripts",
                "importStyles",
                "lastVisited",
                "memorize",
                "passage",
                "previous",
                "random",
                "randomFloat",
                "recall",
                "setPageElement",
                "tags",
                "temporary",
                "time",
                "triggerEvent",
                "turns",
                "variables",
                "visited",
                "visitedTags",
            ];
            const passage =
                "\n" +
                builtInFunctions.map((f) => `${f}();`).join(" ") +
                " v;\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
                isScript: true,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references.map((r) => r.contents);

            expect(result).to.eql([]);
        });

        it("should parse variables that include line continuations in a script passage", () => {
            const header = ":: Passage [script]\n";
            const passage =
                "\n State.variables.var1 = 'Example string\\\nwith line continuation and break'; State.variables.var2 = 1\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
                isScript: true,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$var1",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 17, 2, 21),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                    sigilOutsideRange: true,
                },
                {
                    contents: "$var2",
                    location: Location.create(
                        "fake-uri",
                        Range.create(3, 51, 3, 55),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                    sigilOutsideRange: true,
                },
            ]);
        });

        it("should capture semantic tokens that include line continuations in a script passage", () => {
            const header = ":: Passage [script]\n";
            const passage =
                "\n var1 = { first: 'Example string\\\nwith line continuation and break'}\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
                isScript: true,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;
            expect(result).to.eql([
                {
                    line: 2,
                    char: 1,
                    length: 4,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 6,
                    length: 1,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 10,
                    length: 5,
                    tokenType: ETokenType.property,
                    tokenModifiers: [],
                },
                // The string will be broken into two single-line semantic tokens
                {
                    line: 2,
                    char: 17,
                    length: 16,
                    tokenType: ETokenType.string,
                    tokenModifiers: [],
                },
                {
                    line: 3,
                    char: 0,
                    length: 33,
                    tokenType: ETokenType.string,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should capture bare and property assignments as writes in a script passage", () => {
            const header = ":: Passage [script]\n";
            const passage =
                "\n State.variables.a = 1; State.variables.b.c = 2\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
                isScript: true,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references.map((r) => [
                r.contents,
                r.kind,
            ]);

            expect(result).to.eql([
                ["$a", OSugarCubeSymbolKind.VariableSet],
                ["$b", OSugarCubeSymbolKind.Variable],
                ["$b.c", OSugarCubeSymbolKind.PropertySet],
            ]);
        });

        it("should capture a property write in a <<run>> macro", () => {
            const header = ":: Passage\n";
            const passage = "<<run $a.b = 1>>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references
                .filter((r) => r.contents.startsWith("$a"))
                .map((r) => [r.contents, r.kind]);

            expect(result).to.eql([
                ["$a", OSugarCubeSymbolKind.Variable],
                ["$a.b", OSugarCubeSymbolKind.PropertySet],
            ]);
        });

        describe("State Roots in TwineScript", () => {
            const referencesFor = (passage: string) => {
                const header = ":: Passage\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                uut.getSugarCubeParser(undefined)?.parsePassageText(
                    passage,
                    header.length,
                    state,
                );
                return callbacks.references.filter(
                    (r) => r.contents !== "run" && r.contents !== "set",
                );
            };

            it("should capture State.setVar with a literal key as a variable set", () => {
                // No arrange

                const result = referencesFor(
                    "<<run State.setVar('$x', 5)>>",
                ).map((r) => [r.contents, r.kind]);

                expect(result).to.eql([
                    ["$x", OSugarCubeSymbolKind.VariableSet],
                ]);
            });

            it("should record a spread of a state root as a shape source", () => {
                // No arrange

                const result = referencesFor(
                    "<<run State.variables.o = {...State.variables.base, a: 1}>>",
                ).find((r) => r.contents === "$o");

                expect(result?.shapeSources).to.eql(["$base"]);
                expect(result?.opaque).to.not.be.true;
            });

            it("should record a copy through a state root as a shape source", () => {
                // No arrange

                const result = referencesFor(
                    "<<set _p to State.variables.player>>",
                ).find((r) => r.contents === "_p");

                expect(result?.shapeSources).to.eql(["$player"]);
                expect(result?.opaque).to.not.be.true;
            });

            it("should record a sigiled variable assigned through a state root as a shape source", () => {
                // No arrange

                const result = referencesFor(
                    "<<run State.variables.r = $a>>",
                ).find((r) => r.contents === "$r");

                expect(result?.shapeSources).to.eql(["$a"]);
            });

            it("should not capture a bare identifier as a story variable", () => {
                // No arrange

                const result = referencesFor(
                    "<<run State.variables.r = fn()>>",
                ).map((r) => r.contents);

                expect(result).to.eql(["$r"]);
            });

            it("should locate a variable reached through a state root without its sigil", () => {
                const result = referencesFor(
                    "<<set _p to State.variables.player>>",
                ).find((r) => r.contents === "$player");

                // `player` is at 28-34 in `<<set _p to State.variables.player>>`
                expect(result?.location.range).to.eql(
                    Range.create(1, 28, 1, 34),
                );
            });

            it("should locate a State.setVar key without its sigil", () => {
                const result = referencesFor(
                    "<<run State.setVar('$x', 5)>>",
                ).find((r) => r.contents === "$x");

                expect(result?.location.range).to.eql(
                    Range.create(1, 21, 1, 22),
                );
            });

            it("should record a copy through variables() as a shape source", () => {
                const result = referencesFor(
                    "<<set $x to variables().y>>",
                ).find((r) => r.contents === "$x");

                expect(result?.shapeSources).to.eql(["$y"]);
                expect(result?.opaque).to.not.be.true;
            });

            it("should record a copy through State.getVar as a shape source", () => {
                const result = referencesFor(
                    "<<set $x to State.getVar('_y')>>",
                ).find((r) => r.contents === "$x");

                expect(result?.shapeSources).to.eql(["_y"]);
                expect(result?.opaque).to.not.be.true;
            });

            it("should record a copy through SugarCube.State as a shape source", () => {
                const result = referencesFor(
                    "<<set $x to SugarCube.State.variables.y>>",
                ).find((r) => r.contents === "$x");

                expect(result?.shapeSources).to.eql(["$y"]);
                expect(result?.opaque).to.not.be.true;
            });
        });

        it("should capture an assignment in a <<print>> macro as a property read", () => {
            const header = ":: Passage\n";
            const passage = "<<print $a.b = 1>>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references
                .filter((r) => r.contents.startsWith("$a"))
                .map((r) => [r.contents, r.kind]);

            expect(result).to.eql([
                ["$a", OSugarCubeSymbolKind.Variable],
                ["$a.b", OSugarCubeSymbolKind.Property],
            ]);
        });

        it("should capture a <<set>> of a call's result as an opaque assignment", () => {
            const header = ":: Passage\n";
            const passage = "<<set _r to fn()>>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references
                .filter((r) => r.contents === "_r")
                .map((r) => [r.kind, r.opaque]);

            expect(result).to.eql([[OSugarCubeSymbolKind.VariableSet, true]]);
        });

        it("should not capture an assignment in a <<print>> macro as opaque", () => {
            const header = ":: Passage\n";
            const passage = "<<print $x = fn()>>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references
                .filter((r) => r.contents === "$x")
                .map((r) => [r.kind, r.opaque]);

            expect(result).to.eql([[OSugarCubeSymbolKind.Variable, undefined]]);
        });

        it("should capture State.temporary variables in a script passage", () => {
            const header = ":: Passage [script]\n";
            const passage = "\n State.temporary.var.prop = 1\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
                isScript: true,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result.length).to.eql(2);
            expect(result[0]).to.eql({
                contents: "_var",
                location: Location.create(
                    "fake-uri",
                    Range.create(2, 17, 2, 20),
                ),
                kind: OSugarCubeSymbolKind.Variable,
                sigilOutsideRange: true,
            });
            expect(result[1]).to.eql({
                contents: "_var.prop",
                location: Location.create(
                    "fake-uri",
                    Range.create(2, 21, 2, 25),
                ),
                kind: OSugarCubeSymbolKind.PropertySet,
            });
        });

        it("should capture State.variables variables in a script passage", () => {
            const header = ":: Passage [script]\n";
            const passage = "\n State.variables.var.prop = 1\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.currentPassage = buildPassage({
                label: "Passage",
                isScript: true,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result.length).to.eql(2);
            expect(result[0]).to.eql({
                contents: "$var",
                location: Location.create(
                    "fake-uri",
                    Range.create(2, 17, 2, 20),
                ),
                kind: OSugarCubeSymbolKind.Variable,
                sigilOutsideRange: true,
            });
            expect(result[1]).to.eql({
                contents: "$var.prop",
                location: Location.create(
                    "fake-uri",
                    Range.create(2, 21, 2, 25),
                ),
                kind: OSugarCubeSymbolKind.PropertySet,
            });
        });
    });

    describe("variables", () => {
        it("should capture a variable reference for a naked variable", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is a $bare_variable.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$bare_variable",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 10, 2, 24),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        it("should capture a variable reference for a naked variable and its property", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" + "This is a $bareVariable.prop.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(callbacks.references.length).to.equal(2);
            expect(result).to.eql([
                {
                    contents: "$bareVariable",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 10, 2, 23),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
                {
                    contents: "$bareVariable.prop",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 24, 2, 28),
                    ),
                    kind: OSugarCubeSymbolKind.Property,
                },
            ]);
        });

        it("should capture a variable reference for a naked variable and a variable used in bracket property access", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" + "This is a $bareVariable[_otherVar].\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(callbacks.references.length).to.equal(2);
            expect(result).to.eql([
                {
                    contents: "$bareVariable",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 10, 2, 23),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
                {
                    contents: "_otherVar",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 24, 2, 33),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        it("should capture variable references for a naked variable and a TwineScript variable used in bracket property access", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is a $obj[$$key].\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$obj",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 10, 2, 14),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
                {
                    contents: "$$key",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 15, 2, 20),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        it("should not capture a variable reference for text with underscores", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is no_variable.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should not capture a variable reference for a naked variable inside nowiki quote markup", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" + 'This is not a """$bareVariable""".\n';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should not capture a variable reference for a naked variable inside nowiki tag markup", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                "This is not a <nowiki>$bareVariable</nowiki>.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should not capture a variable reference for a naked variable inside verbatim html markup", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                "This is not a <html>$bareVariable</html>.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should not capture a variable reference for a naked variable preceded by a double $ sigil", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" + "This is not a $$bareVariable.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should capture a variable reference for a naked variable after an escaped $ sigil", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This costs $$$price.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$price",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 13, 2, 19),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        it("should not capture a variable reference for a naked variable preceded by two escaped $ sigils", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is not $$$$price.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should capture a variable reference for a naked temporary variable whose name starts with $", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is a _$tempVar.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "_$tempVar",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 10, 2, 19),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        it("should capture a variable reference for a naked variable starting underline markup", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is __$name here__.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$name",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 10, 2, 15),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        it("should capture a variable reference for a naked variable after escaped $ sigils right after a word", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is a$$$price.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$price",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 11, 2, 17),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        it("should capture a variable reference for a temporary variable starting underline markup right after a word", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is a___name here__.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "_name",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 11, 2, 16),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        it("should not capture a variable reference for a $ sigil after a lone underscore", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is not word_$price.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should not capture a variable reference for underline markup", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is __Warning__.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should capture a variable reference for a temporary variable whose underline markup starts right after a word", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is ___name here__.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "_name",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 10, 2, 15),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        it("should not capture a variable reference for a naked variable in inline {{{code markup}}}", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" + "This is not a {{{$bareVariable}}}.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should not capture the built-in variables $args, _args, or _contents (for widgets)", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                "<<widget>> $args _args _contents <</widget>>\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "widget",
                    kind: OSugarCubeSymbolKind.KnownMacro,
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 2, 2, 8),
                    ),
                },
            ]);
        });

        it("should produce a semantic token for a naked variable", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is a $bareVariable.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(result).to.eql([
                {
                    line: 2,
                    char: 10,
                    length: 13,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should produce a semantic token for a naked variable and its property", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" + "This is a $bareVariable.prop.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(callbacks.tokens.length).to.equal(2);
            expect(result).to.eql([
                {
                    line: 2,
                    char: 10,
                    length: 13,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 24,
                    length: 4,
                    tokenType: ETokenType.property,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should produce a semantic token for a naked variable and a variable used in bracket property access", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" + "This is a $bareVariable[$otherVar].\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(callbacks.tokens.length).to.equal(2);
            expect(result).to.eql([
                {
                    line: 2,
                    char: 10,
                    length: 13,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 24,
                    length: 9,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should produce semantic tokens for a naked variable and a string (and its containing property) used in bracket property access", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" + "This is a $bareVariable['string'].\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(callbacks.tokens.length).to.equal(3);
            expect(result).to.eql([
                {
                    line: 2,
                    char: 10,
                    length: 13,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 24,
                    length: 8,
                    tokenType: ETokenType.string,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 25,
                    length: 6,
                    tokenType: ETokenType.property,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should produce a semantic token for a naked variable and a number used in bracket property access", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "This is a $bareVariable[7].\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(callbacks.tokens.length).to.equal(2);
            expect(result).to.eql([
                {
                    line: 2,
                    char: 10,
                    length: 13,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 24,
                    length: 1,
                    tokenType: ETokenType.number,
                    tokenModifiers: [],
                },
            ]);
        });
    });

    describe("links", () => {
        it("should produce semantic tokens for the brackets in an empty [[]] link", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" + "Here it is: [[]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const [leftBracketToken, rightBracketToken] = callbacks.tokens;

            expect(callbacks.tokens.length).to.equal(2);
            expect(leftBracketToken).to.eql({
                line: 2,
                char: 12,
                length: 2,
                tokenType: ETokenType.operator,
                tokenModifiers: [],
            });
            expect(rightBracketToken).to.eql({
                line: 2,
                char: 14,
                length: 2,
                tokenType: ETokenType.operator,
                tokenModifiers: [],
            });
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
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const [leftBracketToken, targetToken, rightBracketToken] =
                callbacks.tokens;

            expect(callbacks.tokens.length).to.equal(3);
            expect(leftBracketToken).to.eql({
                line: 2,
                char: 12,
                length: 2,
                tokenType: ETokenType.operator,
                tokenModifiers: [],
            });
            expect(rightBracketToken).to.eql({
                line: 2,
                char: 30,
                length: 2,
                tokenType: ETokenType.operator,
                tokenModifiers: [],
            });
            expect(targetToken).to.eql({
                line: 2,
                char: 15,
                length: 14,
                tokenType: ETokenType.class,
                tokenModifiers: [],
            });
        });

        it("should set semantic tokens for a [[target]] link with TwineScript", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                'Here it is: [[ "go to" + $tempy ]]\n';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(result).to.eql([
                {
                    line: 2,
                    char: 12,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 15,
                    length: 7,
                    tokenType: ETokenType.string,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 23,
                    length: 1,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 25,
                    length: 6,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 32,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
            ]);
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
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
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

        it("should not capture a passage reference for a [[link]] with a function call", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[ previous() ]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should capture variable references for a [[link]] with TwineScript", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                'Here it is: [[ "go to" + $tempy ]]\n';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$tempy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 25, 2, 31),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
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
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const [
                leftBracketToken,
                displayToken,
                barToken,
                targetToken,
                rightBracketToken,
            ] = callbacks.tokens;

            expect(callbacks.tokens.length).to.equal(5);
            expect(leftBracketToken).to.eql({
                line: 2,
                char: 12,
                length: 2,
                tokenType: ETokenType.operator,
                tokenModifiers: [],
            });
            expect(displayToken).to.eql({
                line: 2,
                char: 14,
                length: 18,
                tokenType: ETokenType.string,
                tokenModifiers: [],
            });
            expect(barToken).to.eql({
                line: 2,
                char: 33,
                length: 1,
                tokenType: ETokenType.keyword,
                tokenModifiers: [],
            });
            expect(targetToken).to.eql({
                line: 2,
                char: 35,
                length: 14,
                tokenType: ETokenType.class,
                tokenModifiers: [],
            });
            expect(rightBracketToken).to.eql({
                line: 2,
                char: 49,
                length: 2,
                tokenType: ETokenType.operator,
                tokenModifiers: [],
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
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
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

        it("should not capture a passage reference for a [[display|target]] link with a function call", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[display w a string | previous() ]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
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
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const [
                leftBracketToken,
                displayToken,
                arrowToken,
                targetToken,
                rightBracketToken,
            ] = callbacks.tokens;

            expect(callbacks.tokens.length).to.equal(5);
            expect(leftBracketToken).to.eql({
                line: 2,
                char: 12,
                length: 2,
                tokenType: ETokenType.operator,
                tokenModifiers: [],
            });
            expect(displayToken).to.eql({
                line: 2,
                char: 14,
                length: 18,
                tokenType: ETokenType.string,
                tokenModifiers: [],
            });
            expect(arrowToken).to.eql({
                line: 2,
                char: 33,
                length: 2,
                tokenType: ETokenType.keyword,
                tokenModifiers: [],
            });
            expect(targetToken).to.eql({
                line: 2,
                char: 36,
                length: 14,
                tokenType: ETokenType.class,
                tokenModifiers: [],
            });
            expect(rightBracketToken).to.eql({
                line: 2,
                char: 50,
                length: 2,
                tokenType: ETokenType.operator,
                tokenModifiers: [],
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
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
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

        it("should not capture a passage reference for a [[display->target]] link with a function call", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[display w a string -> previous() ]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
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
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const [
                leftBracketToken,
                targetToken,
                arrowToken,
                displayToken,
                rightBracketToken,
            ] = callbacks.tokens;

            expect(callbacks.tokens.length).to.equal(5);
            expect(leftBracketToken).to.eql({
                line: 2,
                char: 12,
                length: 2,
                tokenType: ETokenType.operator,
                tokenModifiers: [],
            });
            expect(targetToken).to.eql({
                line: 2,
                char: 15,
                length: 14,
                tokenType: ETokenType.class,
                tokenModifiers: [],
            });
            expect(arrowToken).to.eql({
                line: 2,
                char: 30,
                length: 2,
                tokenType: ETokenType.keyword,
                tokenModifiers: [],
            });
            expect(displayToken).to.eql({
                line: 2,
                char: 33,
                length: 18,
                tokenType: ETokenType.string,
                tokenModifiers: [],
            });
            expect(rightBracketToken).to.eql({
                line: 2,
                char: 52,
                length: 2,
                tokenType: ETokenType.operator,
                tokenModifiers: [],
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
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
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

        it("should not capture a passage reference for a [[target<-display]] link with a function", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[ previous() <- display w a string ]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should set semantic tokens for a [[target][setter]] link", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a setter link!\n" +
                "Here it is: [[ target passage ][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const results = callbacks.tokens;

            expect(results).to.eql([
                {
                    line: 2,
                    char: 12,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 15,
                    length: 14,
                    tokenType: ETokenType.class,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 30,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 32,
                    length: 6,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 39,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 42,
                    length: 1,
                    tokenType: ETokenType.number,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 43,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should capture the passage reference for a [[target][setter]] link", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[ target passage ][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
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
                {
                    contents: "$tempy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 32, 2, 38),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
        });

        it("should not capture a passage reference for a [[target][setter]] link with a function", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[ previous() ][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$tempy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 28, 2, 34),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
        });

        it("should set semantic tokens for a [[display|target][setter]] link", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[display w a string | target passage][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(result).to.eql([
                {
                    line: 2,
                    char: 12,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 14,
                    length: 18,
                    tokenType: ETokenType.string,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 33,
                    length: 1,
                    tokenType: ETokenType.keyword,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 35,
                    length: 14,
                    tokenType: ETokenType.class,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 49,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 51,
                    length: 6,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 58,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 61,
                    length: 1,
                    tokenType: ETokenType.number,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 62,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should capture the passage reference for a [[display|target][setter]] link", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[display w a string | target passage ][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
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
                {
                    contents: "$tempy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 52, 2, 58),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
        });

        it("should not capture a passage reference for a [[display|target][setter]] link with a function", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[display w a string | previous() ][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$tempy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 48, 2, 54),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
        });

        it("should set semantic tokens for a [[display->target][setter]] link", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[display w a string -> target passage][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const results = callbacks.tokens;

            expect(results).to.eql([
                {
                    line: 2,
                    char: 12,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 14,
                    length: 18,
                    tokenType: ETokenType.string,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 33,
                    length: 2,
                    tokenType: ETokenType.keyword,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 36,
                    length: 14,
                    tokenType: ETokenType.class,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 50,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 52,
                    length: 6,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 59,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 62,
                    length: 1,
                    tokenType: ETokenType.number,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 63,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should capture the passage reference for a [[display->target][setter]] link", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[display w a string -> target passage ][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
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
                {
                    contents: "$tempy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 53, 2, 59),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
        });

        it("should not capture a passage reference for a [[display->target][setter]] link with a function", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[display w a string -> previous() ][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$tempy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 49, 2, 55),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
        });

        it("should set semantic tokens for a [[target<-display][setter]] link", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[ target passage <- display w a string ][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(result).to.eql([
                {
                    line: 2,
                    char: 12,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 15,
                    length: 14,
                    tokenType: ETokenType.class,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 30,
                    length: 2,
                    tokenType: ETokenType.keyword,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 33,
                    length: 18,
                    tokenType: ETokenType.string,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 52,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 54,
                    length: 6,
                    tokenType: ETokenType.variable,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 61,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 64,
                    length: 1,
                    tokenType: ETokenType.number,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 65,
                    length: 2,
                    tokenType: ETokenType.operator,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should capture the passage reference for a [[target<-display][setter]] link", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[ target passage <- display w a string ][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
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
                {
                    contents: "$tempy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 54, 2, 60),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
        });

        it("should not capture a passage reference for a [[target<-display][setter]] link with a function", () => {
            const header = ":: Passage\n";
            const passage =
                "We shall introduce: a link!\n" +
                "Here it is: [[ previous() <- display w a string ][$tempy to 7]]\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$tempy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 50, 2, 56),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
        });
    });

    describe("macros", () => {
        it("should produce semantic tokens for a simple macro", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "A macro: <<testy>>.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const [functionToken] = callbacks.tokens;

            expect(callbacks.tokens.length).to.equal(1);
            expect(functionToken).to.eql({
                line: 2,
                char: 11,
                length: 5,
                tokenType: ETokenType.function,
                tokenModifiers: [],
            });
        });

        it("should indicate deprecation in a simple macro's semantic token when applicable", () => {
            const header = ":: Passage\n";
            const passage = "Some content.\n" + "A macro: <<testy>>.\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            state.storyFormat = {
                format: "SugarCube",
                formatVersion: "2.1",
            };
            const macro = buildMacroInfo({ name: "testy" });
            macro.deprecated = "2.1";
            const parser = uut.getSugarCubeParser("2.1", {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);
            const [functionToken] = callbacks.tokens;

            expect(callbacks.tokens.length).to.equal(1);
            expect(functionToken).to.eql({
                line: 2,
                char: 11,
                length: 5,
                tokenType: ETokenType.function,
                tokenModifiers: [ETokenModifier.deprecated],
            });
        });

        for (const [version, isDeprecated] of [
            ["2.0", false],
            ["2.2", true],
            ["abc", false],
        ] as const) {
            it(`should ${isDeprecated ? "" : "not "}indicate deprecation in the semantic token of a macro deprecated in 2.1 when the story format version is ${version}`, () => {
                const header = ":: Passage\n";
                const passage = "A macro: <<testy>>.\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: version,
                };
                const macro = buildMacroInfo({ name: "testy" });
                macro.deprecated = "2.1";
                const parser = uut.getSugarCubeParser(version, {
                    allMacros: () => {
                        return { testy: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const [macroToken] = callbacks.tokens;

                expect(macroToken.tokenModifiers).to.eql(
                    isDeprecated ? [ETokenModifier.deprecated] : [],
                );
            });
        }

        for (const [version, tokens] of [
            [
                "2.37.3",
                [
                    [2, 8, [ETokenModifier.deprecated]],
                    [15, 1, []],
                    [16, 8, [ETokenModifier.deprecated]],
                ],
            ],
            [
                "2.36.1",
                [
                    [2, 8, []],
                    [15, 9, []],
                ],
            ],
        ] as const) {
            it(`should strike through only the macro name on each <<silently>> tag at ${version}`, () => {
                const header = ":: Passage\n";
                const passage = "<<silently>>x<</silently>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: version,
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);

                expect(
                    callbacks.tokens.map((t) => [
                        t.char,
                        t.length,
                        t.tokenType,
                        t.tokenModifiers,
                    ]),
                ).to.eql(
                    tokens.map(([char, length, modifiers]) => [
                        char,
                        length,
                        ETokenType.function,
                        modifiers,
                    ]),
                );
            });
        }

        for (const version of ["2.37.3", undefined]) {
            it(`should indicate deprecation in the semantic token of a custom macro that a T3LT definition marks as deprecated at ${version ?? "no format version"}`, () => {
                const header = ":: Passage\n";
                const passage = "A macro: <<testy>>.\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                if (version !== undefined) {
                    state.storyFormat = {
                        format: "SugarCube",
                        formatVersion: version,
                    };
                }
                const yaml =
                    "sugarcube-2:\n    macros:\n        testy:\n            deprecated: true\n";
                const [macro] =
                    tweeConfigFileToMacrosAndEnums(yaml, true).macrosAndEnums
                        ?.macros ?? [];
                const parser = uut.getSugarCubeParser(version, {
                    allMacros: () => {
                        return { testy: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const [macroToken] = callbacks.tokens;

                expect(macroToken.tokenModifiers).to.eql([
                    ETokenModifier.deprecated,
                ]);
            });
        }

        it("should capture a custom macro's use as a story macro reference", () => {
            const header = ":: Passage\n";
            const passage = "Macro: <<testy>>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const macro = buildMacroInfo({
                name: "testy",
            });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references[0];

            expect(callbacks.references.length).to.equal(1);
            expect(result).to.eql({
                contents: "testy",
                location: Location.create(
                    "fake-uri",
                    Range.create(1, 9, 1, 14),
                ),
                kind: OSugarCubeSymbolKind.StoryMacro,
            });
        });

        it("should not capture a macro reference inside a {{{no-wiki block}}}", () => {
            const header = ":: Passage\n";
            const passage = "Macro: {{{<<testy>>}}}";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const macro = buildMacroInfo({
                name: "testy",
            });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it('should not capture a macro reference inside a """no-wiki block"""', () => {
            const header = ":: Passage\n";
            const passage = 'Macro: """<<testy>>"""';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const macro = buildMacroInfo({
                name: "testy",
            });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should not capture a macro reference inside a <nowiki></nowiki> block", () => {
            const header = ":: Passage\n";
            const passage = "Macro: <nowiki><<testy>></nowiki>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const macro = buildMacroInfo({
                name: "testy",
            });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should not capture a macro reference inside an <html></html> block", () => {
            const header = ":: Passage\n";
            const passage = "Macro: <html><<testy>></html>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const macro = buildMacroInfo({
                name: "testy",
            });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should not capture a macro reference inside a <script></script> block", () => {
            const header = ":: Passage\n";
            const passage = "Macro: <script><<testy>></script>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const macro = buildMacroInfo({
                name: "testy",
            });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should not capture a macro reference inside a <style></style> block", () => {
            const header = ":: Passage\n";
            const passage = "Macro: <style><<testy>></style>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const macro = buildMacroInfo({
                name: "testy",
            });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should pass arguments to a macro's parse function if defined", () => {
            const header = ":: Passage\n";
            const passage = "Macro: <<testy arg1 arg2>>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const macro = buildMacroInfo({
                name: "testy",
            });
            let macroArgs: string | undefined;
            let macroArgsIndex: number | undefined;
            macro.parseArgs = (args, argsIndex) => {
                macroArgs = args;
                macroArgsIndex = argsIndex;
                return true;
            };
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);

            expect(macroArgs).to.eql("arg1 arg2");
            expect(macroArgsIndex).to.equal(26);
        });

        it("should pass children to a container macro's parseChildren function if defined", () => {
            const header = ":: Passage\n";
            const passage = "Macro: <<testy>><<kid>><<kid>><</testy>>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const testyMacro = buildMacroInfo({
                name: "testy",
                container: true,
            });
            let macroKids: MacroLocationInfo[] | undefined;
            testyMacro.parseChildren = (kids) => {
                macroKids = kids;
            };
            const kidMacro = buildMacroInfo({ name: "kid" });
            kidMacro.parents = ["testy"];
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: testyMacro, kid: kidMacro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);

            expect(macroKids).to.eql([
                { name: "kid", fullText: "<<kid>>", at: 27, id: 1 },
                { name: "kid", fullText: "<<kid>>", at: 34, id: 2 },
            ]);
        });

        describe("built-in macros", () => {
            // `<<type>>` options SugarCube accepts, in any order and w/repeats
            for (const args of [
                "40ms",
                '40ms start 1s keep class "a b" class c skipkey x',
                "40ms id x element span none",
            ]) {
                it(`should not raise an error for <<type ${args}>>`, () => {
                    const header = ":: Passage\n";
                    const passage = `<<type ${args}>>text<</type>>`;
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const parser = uut.getSugarCubeParser("2.37.3");

                    parser?.parsePassageText(passage, header.length, state);

                    expect(callbacks.errors).to.be.empty;
                });
            }

            // Added this test to make sure the <<script>> macro isn't mistaken for the <script> HTML tag
            it("should capture a reference for the script macro", () => {
                const header = ":: Passage\n";
                const passage = "Macro: <<script>><</script>>";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.references[0];

                expect(callbacks.references.length).to.equal(1);
                expect(result).to.eql({
                    contents: "script",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 9, 1, 15),
                    ),
                    kind: OSugarCubeSymbolKind.KnownMacro,
                });
            });

            it("should create semantic tokens for the contents of a script macro as JavaScript", () => {
                const header = ":: Passage\n";
                const passage = "Macro: <<script>>const tempy = 1;<</script>>";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.tokens;

                // Slice to get rid of the tokens for the <<script>> macro
                expect(result.slice(1, -1)).to.eql([
                    {
                        line: 1,
                        char: 17,
                        length: 5,
                        tokenType: ETokenType.keyword,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 23,
                        length: 5,
                        tokenType: ETokenType.variable,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 31,
                        length: 1,
                        tokenType: ETokenType.number,
                        tokenModifiers: [],
                    },
                ]);
            });

            it("should ignore macros inside the script macro", () => {
                const header = ":: Passage\n";
                const passage = "Macro: <<script>><<silently>><</script>>";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "script",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 9, 1, 15),
                        ),
                        kind: OSugarCubeSymbolKind.KnownMacro,
                    },
                ]);
            });

            it("should create variables for the contents of a TwineScript script macro", () => {
                const header = ":: Passage\n";
                const passage =
                    "Macro: <<script TwineScript>>\n" +
                    "if ($items.includes('bloody knife')) {\n" +
                    "  _hit += 1;\n" +
                    "}\n" +
                    "<</script>>";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "script",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 9, 1, 15),
                        ),
                        kind: OSugarCubeSymbolKind.KnownMacro,
                    },
                    {
                        contents: "$items",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 4, 2, 10),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                    {
                        contents: "_hit",
                        location: Location.create(
                            "fake-uri",
                            Range.create(3, 2, 3, 6),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                    {
                        contents: "$items.includes",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 11, 2, 19),
                        ),
                        kind: OSugarCubeSymbolKind.Property,
                        isCallee: true,
                    },
                ]);
            });

            it("should create variables for the contents of a JavaScript script macro", () => {
                const header = ":: Passage\n";
                const passage =
                    "Macro: <<script>>\n" +
                    "if (State.variables.items.includes('bloody knife')) {\n" +
                    "  State.temporary.hit += 1;\n" +
                    "}\n" +
                    "<</script>>";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "script",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 9, 1, 15),
                        ),
                        kind: OSugarCubeSymbolKind.KnownMacro,
                    },
                    {
                        contents: "$items",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 20, 2, 25),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                        sigilOutsideRange: true,
                    },
                    {
                        contents: "_hit",
                        location: Location.create(
                            "fake-uri",
                            Range.create(3, 18, 3, 21),
                        ),
                        kind: OSugarCubeSymbolKind.VariableSet,
                        sigilOutsideRange: true,
                    },
                    {
                        contents: "$items.includes",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 26, 2, 34),
                        ),
                        kind: OSugarCubeSymbolKind.Property,
                        isCallee: true,
                    },
                ]);
            });

            it("should not capture the variable `output` used in a JavaScript script macro", () => {
                const header = ":: Passage\n";
                const passage =
                    "Macro: <<script>>\n" +
                    "output.wiki('Added!');\n" +
                    "<</script>>";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "script",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 9, 1, 15),
                        ),
                        kind: OSugarCubeSymbolKind.KnownMacro,
                    },
                ]);
            });

            it("should set a deferred embedded document for the contents of a JavaScript script macro", () => {
                const header = ":: Passage\n";
                const passage =
                    "Macro: <<script>>\n" +
                    "if ($items.includes('bloody knife')) {\n" +
                    "  _hit += 1;\n" +
                    "}\n" +
                    "<</script>>";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                // The first embedded document is the entire passage
                const [, result] = callbacks.embeddedDocuments;

                expect(result.document.getText()).to.eql(
                    "\nif ($items.includes('bloody knife')) {\n" +
                        "  _hit += 1;\n" +
                        "}\n",
                );
                expect(result.document.languageId).to.eql("javascript");
                expect(result.range).to.eql(Range.create(1, 17, 5, 0));
                expect(result.deferToStoryFormat).to.be.true;
            });

            it("should create variables for the contents of a set macro", () => {
                const header = ":: Passage\n";
                const passage = "Macro: <<set $tempy to {other: 1}>>";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "set",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 9, 1, 12),
                        ),
                        kind: OSugarCubeSymbolKind.KnownMacro,
                    },
                    {
                        contents: "$tempy",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 13, 1, 19),
                        ),
                        kind: OSugarCubeSymbolKind.VariableSet,
                    },
                    {
                        contents: "$tempy.other",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 24, 1, 29),
                        ),
                        kind: OSugarCubeSymbolKind.PropertySet,
                    },
                ]);
            });
        });

        describe("unknown macro arguments", () => {
            it("should produce semantic tokens for argument values of unknown macros", () => {
                const header = ":: Passage\n";
                const passage =
                    "Let's go: <<a 'string' $var1 to true `'str' + $testy` [$var2, $var3] {'one': $var4}>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.tokens;

                expect(result).to.eql([
                    {
                        line: 1,
                        char: 12,
                        length: 1,
                        tokenType: ETokenType.function,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 14,
                        length: 8,
                        tokenType: ETokenType.string,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 23,
                        length: 5,
                        tokenType: ETokenType.variable,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 29,
                        length: 2,
                        tokenType: ETokenType.operator,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 32,
                        length: 4,
                        tokenType: ETokenType.keyword,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 38,
                        length: 5,
                        tokenType: ETokenType.string,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 44,
                        length: 1,
                        tokenType: ETokenType.operator,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 46,
                        length: 6,
                        tokenType: ETokenType.variable,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 55,
                        length: 5,
                        tokenType: ETokenType.variable,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 62,
                        length: 5,
                        tokenType: ETokenType.variable,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 71,
                        length: 3,
                        tokenType: ETokenType.property,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 77,
                        length: 5,
                        tokenType: ETokenType.variable,
                        tokenModifiers: [],
                    },
                ]);
            });

            it("should capture variable references for argument values of unknown macros", () => {
                const header = ":: Passage\n";
                const passage =
                    "Let's go: <<a $var1 to _var2 `'str' + $testy` [$var2, _var3] {'one': $var4}>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references;

                expect(results.slice(1)).to.eql([
                    {
                        contents: "$var1",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 14, 1, 19),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                    {
                        contents: "_var2",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 23, 1, 28),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                    {
                        contents: "$testy",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 38, 1, 44),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                    {
                        contents: "$var2",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 47, 1, 52),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                    {
                        contents: "_var3",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 54, 1, 59),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                    {
                        contents: "$var4",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 69, 1, 74),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });

            it("should not capture variable references for bare words that don't start with $ or _ for unknown macros", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a var1>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references;

                expect(results).to.eql([
                    {
                        contents: "a",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 12, 1, 13),
                        ),
                        kind: OSugarCubeSymbolKind.StoryMacro,
                    },
                ]);
            });

            it("should capture passage references for argument values for unknown macros", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a [[Passage Name]]>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references;

                expect(results.length).to.equal(2);
                expect(results[1]).to.eql({
                    contents: "Passage Name",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 16, 1, 28),
                    ),
                    kind: TwineSymbolKind.Passage,
                    writtenIn: "link-target-only",
                });
            });
        });

        describe("Custom macro argument parsing", () => {
            it("should send the argument text to a macro's custom parse function", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a true 1 bare 'cont' $testy>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfo({
                    name: "a",
                });
                const allArgs: string[] = [];
                macro.parseArgs = (args) => {
                    allArgs.push(args ?? "UNDEFINED");
                    return true;
                };
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);

                expect(allArgs).to.eql(["true 1 bare 'cont' $testy"]);
            });

            it("should stop parsing macro arguments if the macro's custom parse function returns true", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a true 1 bare 'cont' $testy>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfo({
                    name: "a",
                });
                macro.arguments = true;
                macro.parseArgs = () => {
                    return true;
                };
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);

                // If there's no more parsing, then no non-macro tokens or references should be created
                expect(callbacks.tokens).to.eql([
                    {
                        line: 1,
                        char: 12,
                        length: 1,
                        tokenType: ETokenType.function,
                        tokenModifiers: [],
                    },
                ]);
                expect(callbacks.references).to.eql([
                    {
                        contents: "a",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 12, 1, 13),
                        ),
                        kind: OSugarCubeSymbolKind.StoryMacro,
                    },
                ]);
            });

            it("should continue parsing macro arguments if the macro's custom parse function returns false", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a $testy>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfo({
                    name: "a",
                });
                macro.arguments = true;
                macro.parseArgs = () => {
                    return false;
                };
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);

                expect(callbacks.tokens).to.eql([
                    {
                        line: 1,
                        char: 12,
                        length: 1,
                        tokenType: ETokenType.function,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 14,
                        length: 6,
                        tokenType: ETokenType.variable,
                        tokenModifiers: [],
                    },
                ]);
                expect(callbacks.references).to.eql([
                    {
                        contents: "a",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 12, 1, 13),
                        ),
                        kind: OSugarCubeSymbolKind.StoryMacro,
                    },
                    {
                        contents: "$testy",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 14, 1, 20),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });
        });

        describe("T3LT macro arguments", () => {
            // An argument that fails an `|`'s left side and matches its right
            // side takes the right side's type
            for (const [format, passage, expected] of [
                ["number | 'auto'", "<<a auto>>", []],
                ["bool | text", '<<a "off">>', [['"off"', ETokenType.string]]],
                ["bool | number", "<<a 1>>", [["1", ETokenType.number]]],
            ] as const) {
                it(`should produce semantic tokens for ${passage} with the format ${format}`, () => {
                    const header = ":: Passage\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const macro = buildMacroInfoWithArgs({
                        name: "a",
                        args: [format],
                    });
                    const parser = uut.getSugarCubeParser(undefined, {
                        allMacros: () => ({ a: macro }),
                        allMacroEnums: () => ({}),
                    });

                    parser?.parsePassageText(passage, header.length, state);

                    // Skip the macro name's token
                    expect(
                        callbacks.tokens
                            .slice(1)
                            .map((t) => [
                                passage.slice(t.char, t.char + t.length),
                                t.tokenType,
                            ]),
                    ).to.eql(expected);
                });
            }

            it("should produce semantic tokens for base argument types", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a true 1 bare 'cont' $testy>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: [
                        "boolean &+ number &+ bareword &+ string &+ (bool | var)",
                    ],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.tokens;

                expect(result).to.eql([
                    {
                        line: 1,
                        char: 12,
                        length: 1,
                        tokenType: ETokenType.function,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 14,
                        length: 4,
                        tokenType: ETokenType.keyword,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 19,
                        length: 1,
                        tokenType: ETokenType.number,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 26,
                        length: 6,
                        tokenType: ETokenType.string,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 33,
                        length: 6,
                        tokenType: ETokenType.keyword,
                        tokenModifiers: [],
                    },
                ]);
            });

            it("should capture variable references for var types", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a true 1 bare 'cont' $testy>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: [
                        "boolean &+ number &+ bareword &+ (string |+ var | bool)",
                    ],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references;

                expect(results.slice(1)).to.eql([
                    {
                        contents: "$testy",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 33, 1, 39),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });

            it("should produce semantic tokens for backticks used in text type arguments", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a `'str' + $testy`>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: ["text"],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.tokens;

                expect(result).to.eql([
                    {
                        line: 1,
                        char: 12,
                        length: 1,
                        tokenType: ETokenType.function,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 15,
                        length: 5,
                        tokenType: ETokenType.string,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 21,
                        length: 1,
                        tokenType: ETokenType.operator,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 23,
                        length: 6,
                        tokenType: ETokenType.variable,
                        tokenModifiers: [],
                    },
                ]);
            });

            it("should capture variable references for backticks used in text type arguments", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a `'str' + $testy`>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: ["text"],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references;

                expect(results.slice(1)).to.eql([
                    {
                        contents: "$testy",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 23, 1, 29),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });

            it("should capture references for link values", () => {
                const header = ":: Passage\n";
                const passage =
                    "Let's go: <<a [[Passage Name<-Display text][$testy to 7]]>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: ["link"],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references;

                expect(results.slice(1)).to.eql([
                    {
                        contents: "Passage Name",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 16, 1, 28),
                        ),
                        kind: TwineSymbolKind.Passage,
                        writtenIn: "link-before-arrow",
                    },
                    {
                        contents: "$testy",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 44, 1, 50),
                        ),
                        kind: OSugarCubeSymbolKind.VariableSet,
                    },
                ]);
            });

            it("should capture passage references for passage values that are strings", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a bare 'Passage Name'>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: ["bareword &+ passage"],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references;

                expect(results.slice(1)).to.eql([
                    {
                        contents: "Passage Name",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 20, 1, 32),
                        ),
                        kind: TwineSymbolKind.Passage,
                        writtenIn: "single-quoted-string",
                    },
                ]);
            });

            it("should capture passage references for passage values that are bare words", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a bare Passage>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: ["bareword &+ passage"],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references;

                expect(results.slice(1)).to.eql([
                    {
                        contents: "Passage",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 19, 1, 26),
                        ),
                        kind: TwineSymbolKind.Passage,
                        writtenIn: "sugarcube-bareword",
                    },
                ]);
            });

            it("should capture a set variable for receiver values", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a bare '$testy'>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: ["bareword &+ receiver"],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references;

                expect(results.slice(1)).to.eql([
                    {
                        contents: "$testy",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 20, 1, 26),
                        ),
                        kind: OSugarCubeSymbolKind.VariableSet,
                        opaque: true,
                    },
                ]);
            });

            it("should capture a quoted receiver's property path as a variable read and an opaque property write", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a bare '$p.stats'>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: ["bareword &+ receiver"],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references
                    .slice(1)
                    .map((r) => [r.contents, r.kind, r.opaque]);

                expect(results).to.eql([
                    ["$p", OSugarCubeSymbolKind.Variable, undefined],
                    ["$p.stats", OSugarCubeSymbolKind.PropertySet, true],
                ]);
            });

            it("should capture variable reads for receiver values in backticks", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a bare `$testy`>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: ["bareword &+ receiver"],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references;

                expect(results.slice(1)).to.eql([
                    {
                        contents: "$testy",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 20, 1, 26),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });

            it("should capture only variable reads for a computed receiver in backticks", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a bare `$a[_i]`>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: ["bareword &+ receiver"],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const results = callbacks.references
                    .slice(1)
                    .map((r) => [r.contents, r.kind, r.opaque]);

                expect(results).to.eql([
                    ["$a", OSugarCubeSymbolKind.Variable, undefined],
                    ["_i", OSugarCubeSymbolKind.Variable, undefined],
                ]);
            });

            it("should capture nothing for a quoted receiver that isn't an assignment target", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<a bare '$junk + 1'>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfoWithArgs({
                    name: "a",
                    args: ["bareword &+ receiver"],
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const references = callbacks.references.slice(1);
                const receiverTokens = callbacks.tokens.filter(
                    (t) => t.char >= 19,
                );

                expect(references).to.be.empty;
                expect(receiverTokens).to.be.empty;
                expect(callbacks.errors).to.be.empty;
            });
        });

        describe("passage-typed macro arguments", () => {
            // References from parsing a passage with the built-in macros,
            // after a `:: Passage` header line, without the macro's own reference
            const referencesFor = (passage: string) => {
                const header = ":: Passage\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);
                parser?.parsePassageText(passage, header.length, state);
                return callbacks.references.filter(
                    (r) =>
                        r.kind !== OSugarCubeSymbolKind.KnownMacro &&
                        r.kind !== OSugarCubeSymbolKind.StoryMacro,
                );
            };

            it("should capture a variable reference and no passage reference for a story variable", () => {
                const references = referencesFor("<<goto $q>>");

                expect(references).to.eql([
                    {
                        contents: "$q",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 7, 1, 9),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });

            it("should capture a variable reference and no passage reference for a temporary variable", () => {
                const references = referencesFor("<<goto _q>>");

                expect(references).to.eql([
                    {
                        contents: "_q",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 7, 1, 9),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });

            it("should capture variable and property references for a variable's property", () => {
                const references = referencesFor("<<goto $q.next>>");

                expect(references).to.eql([
                    {
                        contents: "$q",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 7, 1, 9),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                    {
                        contents: "$q.next",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 10, 1, 14),
                        ),
                        kind: OSugarCubeSymbolKind.Property,
                    },
                ]);
            });

            it("should capture a setup property reference and no passage reference for a setup access", () => {
                const references = referencesFor("<<goto setup.next>>");

                expect(references).to.eql([
                    {
                        contents: "setup.next",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 13, 1, 17),
                        ),
                        kind: OSugarCubeSymbolKind.Property,
                    },
                ]);
            });

            it("should capture a setting reference and no passage reference for a settings access", () => {
                const references = referencesFor("<<goto settings.next>>");

                expect(references).to.eql([
                    {
                        contents: "settings.next",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 16, 1, 20),
                        ),
                        kind: OSugarCubeSymbolKind.Property,
                    },
                ]);
            });

            it("should produce variable and property semantic tokens for a variable's property", () => {
                const header = ":: Passage\n";
                const passage = "<<goto $q.next>>";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.tokens;

                // Slice to get rid of the token for the macro name
                expect(result.slice(1)).to.eql([
                    {
                        line: 1,
                        char: 7,
                        length: 2,
                        tokenType: ETokenType.variable,
                        tokenModifiers: [],
                    },
                    {
                        line: 1,
                        char: 10,
                        length: 4,
                        tokenType: ETokenType.property,
                        tokenModifiers: [],
                    },
                ]);
            });

            for (const passage of [
                '<<link "x" $q>><</link>>',
                '<<button "x" $q>><</button>>',
            ]) {
                it(`should capture a variable reference and no passage reference for a variable in ${passage}`, () => {
                    const start = passage.indexOf("$q");

                    const references = referencesFor(passage);

                    expect(references).to.eql([
                        {
                            contents: "$q",
                            location: Location.create(
                                "fake-uri",
                                Range.create(1, start, 1, start + 2),
                            ),
                            kind: OSugarCubeSymbolKind.Variable,
                        },
                    ]);
                });
            }

            for (const macro of ["goto", "include"]) {
                it(`should capture a variable reference inside the back-ticks and no passage reference for a back-ticked expression in <<${macro}>>`, () => {
                    const references = referencesFor(`<<${macro} \`$q\`>>`);
                    const start = macro.length + 4; // "<<", macro, " `"

                    expect(references).to.eql([
                        {
                            contents: "$q",
                            location: Location.create(
                                "fake-uri",
                                Range.create(1, start, 1, start + 2),
                            ),
                            kind: OSugarCubeSymbolKind.Variable,
                        },
                    ]);
                });
            }

            for (const passage of [
                '<<link "x" `$q`>><</link>>',
                '<<button "x" `$q`>><</button>>',
                "<<actions `$q`>>",
            ]) {
                it(`should capture a variable reference for a back-ticked passage expression in ${passage}`, () => {
                    const start = passage.indexOf("$q");

                    const references = referencesFor(passage);

                    expect(references).to.eql([
                        {
                            contents: "$q",
                            location: Location.create(
                                "fake-uri",
                                Range.create(1, start, 1, start + 2),
                            ),
                            kind: OSugarCubeSymbolKind.Variable,
                        },
                    ]);
                });
            }

            it("should capture a setup property reference for a back-ticked setup access", () => {
                const references = referencesFor("<<goto `setup.next`>>");

                expect(references).to.eql([
                    {
                        contents: "setup.next",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 14, 1, 18),
                        ),
                        kind: OSugarCubeSymbolKind.Property,
                    },
                ]);
            });

            it("should error on a too-new Setting call in a back-ticked passage expression", () => {
                const header = ":: Passage\n";
                const passage = '<<goto `Setting.getValue("p")`>>';
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.36.1",
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const errors = callbacks.errors;

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].range).to.eql(Range.create(1, 16, 1, 24));
            });

            // Each row is [argument, the passage's name, the source text its
            // range covers, how it's written], or only the argument if it
            // isn't a reference
            for (const [arg, contents, source, writtenIn] of [
                ['"Next"', "Next", "Next", "double-quoted-string"],
                ["'Next'", "Next", "Next", "single-quoted-string"],
                ["Next", "Next", "Next", "sugarcube-bareword"],
                // Strings are decoded as JavaScript
                [
                    String.raw`"Say \"hi\""`,
                    'Say "hi"',
                    String.raw`Say \"hi\"`,
                    "double-quoted-string",
                ],
                [
                    String.raw`'It\'s'`,
                    "It's",
                    String.raw`It\'s`,
                    "single-quoted-string",
                ],
                [
                    String.raw`"a\\b"`,
                    String.raw`a\b`,
                    String.raw`a\\b`,
                    "double-quoted-string",
                ],
                [
                    String.raw`"caf\u00e9 \x41\u{42}\q"`,
                    "café ABq",
                    String.raw`caf\u00e9 \x41\u{42}\q`,
                    "double-quoted-string",
                ],
                // ...unless they aren't valid in strict mode, which SugarCube uses
                [String.raw`"a\u12"`],
                [String.raw`"a\07"`],
                // Barewords are literal, but SugarCube converts numbers
                [
                    String.raw`a\b`,
                    String.raw`a\b`,
                    String.raw`a\b`,
                    "sugarcube-bareword",
                ],
                ["007", "7", "007", "sugarcube-bareword"],
                ["NaN", "NaN", "NaN", "sugarcube-bareword"],
            ] as [string, string?, string?, string?][]) {
                it(`should capture ${contents === undefined ? "no passage reference" : `a passage reference to ${contents}`} for the argument ${arg}`, () => {
                    const header = ":: Passage\n";
                    const passage = `<<goto ${arg}>>`;
                    const callbacks = new MockCallbacks();
                    const doc = buildDocument({ content: header + passage });

                    parse(
                        doc,
                        callbacks,
                        ParseLevel.Full,
                        { format: "SugarCube", formatVersion: "2.37.3" },
                        (format) =>
                            uut.getSugarCubeParser(format?.formatVersion),
                    );

                    const references = callbacks.references.filter(
                        (r) => r.kind === TwineSymbolKind.Passage,
                    );
                    if (contents === undefined || source === undefined) {
                        expect(references).to.eql([]);
                        return;
                    }
                    const at = passage.indexOf(source);
                    const range = Range.create(1, at, 1, at + source.length);
                    expect(references).to.eql([
                        {
                            contents,
                            location: Location.create(doc.uri, range),
                            kind: TwineSymbolKind.Passage,
                            writtenIn,
                        },
                    ]);
                    expect(
                        callbacks.tokens.map(({ line, char, length }) =>
                            Range.create(line, char, line, char + length),
                        ),
                    ).to.deep.include(range);
                });
            }

            it("should capture a variable reference for every variable argument to <<actions>>", () => {
                const references = referencesFor("<<actions $q $r>>");

                expect(references).to.eql([
                    {
                        contents: "$q",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 10, 1, 12),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                    {
                        contents: "$r",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 13, 1, 15),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });

            for (const [passage, writtenIn] of [
                ['<<actions "a" "b">>', "double-quoted-string"],
                ["<<actions a b>>", "sugarcube-bareword"],
            ]) {
                it(`should capture a passage reference for every passage argument in ${passage}`, () => {
                    const aStart = passage.lastIndexOf("a");
                    const bStart = passage.lastIndexOf("b");

                    const references = referencesFor(passage);

                    expect(references).to.eql([
                        {
                            contents: "a",
                            location: Location.create(
                                "fake-uri",
                                Range.create(1, aStart, 1, aStart + 1),
                            ),
                            kind: TwineSymbolKind.Passage,
                            writtenIn,
                        },
                        {
                            contents: "b",
                            location: Location.create(
                                "fake-uri",
                                Range.create(1, bStart, 1, bStart + 1),
                            ),
                            kind: TwineSymbolKind.Passage,
                            writtenIn,
                        },
                    ]);
                });
            }

            it("should capture a variable reference and no passage reference for a variable argument to <<choice>>", () => {
                const references = referencesFor("<<choice $q>>");

                expect(references).to.eql([
                    {
                        contents: "$q",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 9, 1, 11),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });

            for (const passage of [
                '<<choice "Next">>',
                '<<choice "Next" "text">>',
            ]) {
                it(`should capture a passage reference only for the passage name in ${passage}`, () => {
                    const references = referencesFor(passage);

                    expect(references).to.eql([
                        {
                            contents: "Next",
                            location: Location.create(
                                "fake-uri",
                                Range.create(1, 10, 1, 14),
                            ),
                            kind: TwineSymbolKind.Passage,
                            writtenIn: "double-quoted-string",
                        },
                    ]);
                });
            }

            it("should capture only a variable reference for a variable link target", () => {
                const references = referencesFor("<<link [[x|$q]]>><</link>>");

                expect(references).to.eql([
                    {
                        contents: "$q",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 11, 1, 13),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });
        });
    });

    describe("TwineScript statements", () => {
        // References (without macro references) and errors from parsing a
        // passage after a `:: Passage` header line
        const parse = (passage: string, formatVersion?: string) => {
            const header = ":: Passage\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            if (formatVersion !== undefined) {
                state.storyFormat = { format: "SugarCube", formatVersion };
            }
            const parser = uut.getSugarCubeParser(undefined);
            parser?.parsePassageText(passage, header.length, state);
            return {
                references: callbacks.references.filter(
                    (r) =>
                        r.kind !== OSugarCubeSymbolKind.KnownMacro &&
                        r.kind !== OSugarCubeSymbolKind.StoryMacro,
                ),
                errors: callbacks.errors,
                tokens: callbacks.tokens,
            };
        };

        // Setter macros' assignments are writes, other macros' are reads
        for (const [passage, kind] of [
            ["<<set $a = $b.c>>", OSugarCubeSymbolKind.VariableSet],
            ["<<run $a = $b.c>>", OSugarCubeSymbolKind.VariableSet],
            ["<<if $a = $b.c>><</if>>", OSugarCubeSymbolKind.Variable],
            [
                "<<if 1>><<elseif $a = $b.c>><</if>>",
                OSugarCubeSymbolKind.Variable,
            ],
            [
                "<<switch $a = $b.c>><<case 1>><</switch>>",
                OSugarCubeSymbolKind.Variable,
            ],
            ["<<print $a = $b.c>>", OSugarCubeSymbolKind.Variable],
            ["<<= $a = $b.c>>", OSugarCubeSymbolKind.Variable],
            ["<<- $a = $b.c>>", OSugarCubeSymbolKind.Variable],
        ] as const) {
            it(`should parse the arguments of ${passage} as TwineScript`, () => {
                const { references, tokens, errors } = parse(passage);

                expect(errors).to.be.empty;
                expect(references.map((r) => [r.contents, r.kind])).to.eql([
                    ["$a", kind],
                    ["$b", OSugarCubeSymbolKind.Variable],
                    ["$b.c", OSugarCubeSymbolKind.Property],
                ]);
                expect(
                    tokens
                        .filter((t) => t.tokenType === ETokenType.operator)
                        .map((t) => passage.slice(t.char, t.char + t.length)),
                ).to.eql(["="]);
            });
        }

        it("should index and diagnose every statement in a <<set>> macro", () => {
            const { references, errors } = parse(
                '<<set $a to "x"; $b to Setting.getValue("v")>>',
                "2.36.1",
            );

            expect(
                references
                    .filter((r) => r.kind === OSugarCubeSymbolKind.VariableSet)
                    .map((r) => r.contents),
            ).to.eql(["$a", "$b"]);
            expect(errors.length).to.equal(1);
            expect(errors[0].code).to.equal("not-available-yet");
            expect(errors[0].severity).to.eql(DiagnosticSeverity.Error);
            expect(errors[0].range).to.eql(Range.create(1, 31, 1, 39));
        });

        it("should index every statement in a <<run>> macro", () => {
            const { references } = parse("<<run $a.push(1); $b.push(2)>>");

            expect(references.map((r) => r.contents)).to.have.members([
                "$a",
                "$a.push",
                "$b",
                "$b.push",
            ]);
        });

        for (const passage of [
            "<<if $a; $b>>x<</if>>",
            "<<if 0>><<elseif $a; $b>>x<</if>>",
            "<<print $a; $b>>",
            "<<= $a; $b>>",
            "<<- $a; $b>>",
            "<<switch $a; $b>><</switch>>",
        ]) {
            it(`should read every statement in ${passage}`, () => {
                const { references, errors } = parse(passage);

                expect(references.map((r) => [r.contents, r.kind])).to.eql([
                    ["$a", OSugarCubeSymbolKind.Variable],
                    ["$b", OSugarCubeSymbolKind.Variable],
                ]);
                expect(errors).to.be.empty;
            });
        }

        for (const passage of [
            "[[go|P][$a to 1; $b to 2]]",
            "[img[pic.png][P][$a to 1; $b to 2]]",
            '<a data-setter="$a to 1; $b to 2">x</a>',
        ]) {
            it(`should assign every statement in ${passage}`, () => {
                const { references, errors } = parse(passage);

                expect(
                    references
                        .filter(
                            (r) => r.kind === OSugarCubeSymbolKind.VariableSet,
                        )
                        .map((r) => r.contents),
                ).to.eql(["$a", "$b"]);
                expect(errors).to.be.empty;
            });
        }

        it("should index a variable image source", () => {
            const { references } = parse("[img[$src][P][$a to 1]]");

            expect(
                references.map((r) => [r.contents, r.location.range]),
            ).to.have.deep.members([
                ["$src", Range.create(1, 5, 1, 9)],
                ["P", Range.create(1, 11, 1, 12)],
                ["$a", Range.create(1, 14, 1, 16)],
            ]);
        });

        for (const passage of [
            "<<link `$a; $b`>><</link>>",
            '<<textbox `$a; $b` "">>',
            "<<cycle '_c'>><<option `$a; $b`>><</cycle>>",
            "<<unknownmacro `$a; $b`>>",
        ]) {
            it(`should index every statement in a back-ticked argument in ${passage}`, () => {
                const { references } = parse(passage);

                expect(references.map((r) => r.contents)).to.include("$b");
            });
        }

        it("should report a syntax error that starts at text after a complete statement", () => {
            const { errors } = parse("<<set $a to 1 $b>>");

            expect(errors.length).to.equal(1);
            expect(errors[0].severity).to.eql(DiagnosticSeverity.Error);
            expect(errors[0].range.start).to.eql({ line: 1, character: 14 });
        });

        it("should not report an error for a trailing semicolon", () => {
            const { errors } = parse("<<set $a to 1;>>");

            expect(errors).to.be.empty;
        });

        it("should report a syntax error for code that starts with an object literal", () => {
            const { errors } = parse("<<print {a: 1, b: 2}>>");

            expect(errors.length).to.equal(1);
            expect(errors[0].severity).to.eql(DiagnosticSeverity.Error);
        });

        it("should not report an error for an object literal <<for>> range collection", () => {
            const { errors } = parse(
                "<<for _k, _v range {a: 1, b: 2}>><</for>>",
            );

            expect(errors).to.be.empty;
        });

        it("should index every statement in a <<for>> range collection", () => {
            const { references, errors } = parse(
                "<<for _v range $a; $b>><</for>>",
            );

            expect(references.map((r) => r.contents)).to.eql([
                "_v",
                "$a",
                "$b",
            ]);
            expect(errors).to.be.empty;
        });

        it("should report text after the expression in an expression-only site as a syntax error", () => {
            const { errors } = parse("<<for _v range {a: 1} $b + 1 >><</for>>");

            expect(errors.length).to.equal(1);
            expect(errors[0].severity).to.eql(DiagnosticSeverity.Error);
            expect(errors[0].range).to.eql(Range.create(1, 22, 1, 28));
        });

        it("should locate references, semantic tokens and diagnostics on both sides of a semicolon", () => {
            const { references, errors, tokens } = parse(
                '<<set $x to $y and $z; $w to Setting.getValue("v")>>',
                "2.36.1",
            );

            expect(
                references.map((r) => [r.contents, r.location.range]),
            ).to.eql([
                ["$x", Range.create(1, 6, 1, 8)],
                ["$y", Range.create(1, 12, 1, 14)],
                ["$z", Range.create(1, 19, 1, 21)],
                ["$w", Range.create(1, 23, 1, 25)],
            ]);
            expect(
                tokens
                    .filter((t) => t.line === 1 && t.char >= 15)
                    .map((t) => [t.char, t.length, t.tokenType]),
            ).to.include.deep.members([
                [15, 3, ETokenType.operator], // and
                [19, 2, ETokenType.variable], // $z
                [23, 2, ETokenType.variable], // $w
                [26, 2, ETokenType.operator], // to
            ]);
            expect(errors.length).to.equal(1);
            expect(errors[0].code).to.equal("not-available-yet");
            expect(errors[0].range).to.eql(Range.create(1, 37, 1, 45));
        });

        it("should keep an assignment in a <<print>> macro a read", () => {
            const { references } = parse("<<print $x = 1>>");

            expect(references.map((r) => [r.contents, r.kind])).to.eql([
                ["$x", OSugarCubeSymbolKind.Variable],
            ]);
        });

        it("should parse a TwineScript <<script>> body as statements", () => {
            const { references, errors } = parse(
                "<<script TwineScript>>$a.push(1); $b.push(2)<</script>>",
            );

            expect(references.map((r) => r.contents)).to.have.members([
                "$a",
                "$a.push",
                "$b",
                "$b.push",
            ]);
            expect(errors).to.be.empty;
        });

        describe("word operators", () => {
            it("should leave a property named like a word operator alone", () => {
                const { references, errors } = parse("<<set $o to $p.to>>");

                expect(errors).to.be.empty;
                expect(references.map((r) => r.contents)).to.have.members([
                    "$o",
                    "$p",
                    "$p.to",
                ]);
            });

            for (const passage of [
                "<<if $item.is and $x.not>><</if>>",
                "<<run $list.and()>>",
            ]) {
                it(`should report no errors for properties named like word operators in ${passage}`, () => {
                    const { errors } = parse(passage);

                    expect(errors).to.be.empty;
                });
            }

            it("should desugar standalone word operators", () => {
                const { references, tokens, errors } = parse(
                    "<<if $a is $b and not $c>><</if>>",
                );

                expect(errors).to.be.empty;
                expect(references.map((r) => r.contents)).to.eql([
                    "$a",
                    "$b",
                    "$c",
                ]);
                expect(
                    tokens
                        .filter((t) => t.tokenType === ETokenType.operator)
                        .map((t) => [t.char, t.length]),
                ).to.eql([
                    [8, 2], // is
                    [14, 3], // and
                    [18, 3], // not
                ]);
            });

            for (const [passage, kind, operator] of [
                ["<<set $x to 1>>", OSugarCubeSymbolKind.VariableSet, [9, 2]], // to
                ["<<if def $x>><</if>>", OSugarCubeSymbolKind.Variable, [5, 3]], // def
            ] as const) {
                it(`should desugar the standalone word operator in ${passage}`, () => {
                    const { references, tokens, errors } = parse(passage);

                    expect(errors).to.be.empty;
                    expect(references.map((r) => [r.contents, r.kind])).to.eql([
                        ["$x", kind],
                    ]);
                    expect(
                        tokens
                            .filter((t) => t.tokenType === ETokenType.operator)
                            .map((t) => [t.char, t.length]),
                    ).to.eql([operator]);
                });
            }

            it("should leave a variable named like a word operator alone", () => {
                const { references, errors } = parse("<<set $to to 1>>");

                expect(errors).to.be.empty;
                expect(references.map((r) => [r.contents, r.kind])).to.eql([
                    ["$to", OSugarCubeSymbolKind.VariableSet],
                ]);
            });

            it("should desugar a word operator next to a quote", () => {
                const { tokens } = parse("<<if \"a\"is'a'>><</if>>");

                expect(
                    tokens
                        .filter((t) => t.tokenType === ETokenType.operator)
                        .map((t) => [t.char, t.length]),
                ).to.eql([[8, 2]]);
            });
        });

        describe("sigils", () => {
            it("should name a story variable with a doubled sigil as SugarCube does", () => {
                const { references, errors } = parse("<<set $$x to 1>>");

                expect(errors).to.be.empty;
                expect(
                    references.map((r) => [
                        r.contents,
                        r.kind,
                        r.location.range,
                    ]),
                ).to.eql([
                    [
                        "$$x",
                        OSugarCubeSymbolKind.VariableSet,
                        Range.create(1, 6, 1, 9),
                    ],
                ]);
            });

            it("should name State.variables.$x as $$x", () => {
                const { references } = parse("<<run State.variables.$x = 1>>");

                expect(references.map((r) => r.contents)).to.eql(["$$x"]);
            });

            for (const [passage, name] of [
                ["<<set $_x to 1>>", "$_x"],
                ["<<set _$x to 1>>", "_$x"],
            ]) {
                it(`should index ${name} from ${passage}`, () => {
                    const { references } = parse(passage);

                    expect(references.map((r) => [r.contents, r.kind])).to.eql([
                        [name, OSugarCubeSymbolKind.VariableSet],
                    ]);
                });
            }

            it("should leave a sigil after a period as part of a property name", () => {
                const { references } = parse("<<set $o.$x to 1>>");

                expect(references.map((r) => r.contents)).to.have.members([
                    "$o",
                    "$o.$x",
                ]);
            });

            for (const passage of ['<<run "a"+$x>>', "<<run $o[$x]>>"]) {
                it(`should desugar a sigil after a quote or operator in ${passage}`, () => {
                    const { references } = parse(passage);

                    expect(references.map((r) => r.contents)).to.include("$x");
                });
            }

            it("should desugar a sigil after spread syntax", () => {
                // Undesugared, `$x` is also reported as an unbound name,
                // which this file's MockCallbacks would hide
                const passage = "<<run $o.push(...$x)>>";
                const header = ":: Passage\n";
                const callbacks = new BaseMockCallbacks();
                const state = buildParsingState({
                    uri: "fake-uri",
                    content: header + passage,
                    callbacks: callbacks,
                });

                uut.getSugarCubeParser(undefined)?.parsePassageText(
                    passage,
                    header.length,
                    state,
                );

                expect(
                    callbacks.references
                        .filter((r) => r.contents.includes("$x"))
                        .map((r) => [r.contents, r.kind]),
                ).to.eql([["$x", OSugarCubeSymbolKind.Variable]]);
            });
        });

        describe("template literals", () => {
            it("should desugar code in a template literal whose text has a quote", () => {
                const { references, tokens, errors } = parse(
                    "<<set $m to `it's ${$x to 1}` + 'a'>>",
                );

                expect(errors).to.be.empty;
                expect(
                    references
                        .filter((r) => r.contents === "$x")
                        .map((r) => r.location.range),
                ).to.eql([Range.create(1, 20, 1, 22)]);
                expect(
                    tokens
                        .filter((t) => t.tokenType === ETokenType.operator)
                        .map((t) => [t.char, t.length]),
                ).to.deep.include([23, 2]); // to
            });

            for (const passage of [
                "<<set $m to `a`is $z>>",
                "<<set $m to `a ${$x} b`is 1>>",
            ]) {
                it(`should desugar a word operator after a template literal in ${passage}`, () => {
                    const { references, tokens, errors } = parse(passage);

                    expect(errors).to.be.empty;
                    expect(references.map((r) => r.contents)).not.to.include(
                        "is",
                    );
                    expect(
                        tokens
                            .filter((t) => t.tokenType === ETokenType.operator)
                            .map((t) => [t.char, t.length]),
                    ).to.deep.include([passage.indexOf("is"), 2]);
                });
            }

            for (const [passage, name] of [
                ["<<set $m to `a ${`b ${$y is 1}`}`>>", "$y"],
                ["<<set $m to `${ {a: '}'}.a } ${$x}`>>", "$x"],
            ]) {
                it(`should reference ${name} inside the template literal in ${passage}`, () => {
                    const { references, errors } = parse(passage);

                    expect(errors).to.be.empty;
                    expect(
                        references
                            .filter((r) => r.contents === name)
                            .map((r) => r.location.range),
                    ).to.eql([
                        Range.create(
                            1,
                            passage.indexOf(name),
                            1,
                            passage.indexOf(name) + name.length,
                        ),
                    ]);
                });
            }

            it("should map an error inside a template literal's code to the sugared text", () => {
                const { errors } = parse("<<set $m to `it's ${$x to}`>>");

                // The error covers the `to` that has no right-hand side
                expect(errors.map((e) => e.range)).to.eql([
                    Range.create(1, 23, 1, 25),
                ]);
            });

            it("should not throw on an unterminated template literal", () => {
                const { errors } = parse("<<set $m to `a ${$x>>");

                expect(errors).not.to.be.empty;
            });
        });

        for (const passage of [
            "<<unset $a $b>>",
            "<<unset $a; $b>>",
            "<<unset $a, $b>>",
            "<<unset $a ,; _b>>",
        ]) {
            it(`should index every variable in ${passage}`, () => {
                const { references, errors } = parse(passage);
                const b = passage.endsWith("_b>>") ? "_b" : "$b";

                expect(references.map((r) => r.contents)).to.eql(["$a", b]);
                expect(references[1].location.range.start.character).to.equal(
                    passage.indexOf(b),
                );
                expect(errors).to.be.empty;
            });
        }
    });

    describe("templates and audio IDs", () => {
        // Template and audio ID symbols as [definition or reference and
        // kind, name, located text] from parsing a passage after a header
        // line
        const namedSymbols = (
            passage: string,
            {
                formatVersion,
                isScript = false,
            }: { formatVersion?: string; isScript?: boolean } = {},
        ) => {
            const header = ":: Passage\n";
            const callbacks = new MockCallbacks();
            const content = header + passage;
            const state = buildParsingState({
                uri: "fake-uri",
                content,
                callbacks,
            });
            if (formatVersion !== undefined) {
                state.storyFormat = { format: "SugarCube", formatVersion };
            }
            if (isScript) {
                state.currentPassage = buildPassage({
                    label: "Passage",
                    isScript: true,
                });
            }
            const parser = uut.getSugarCubeParser(undefined);
            parser?.parsePassageText(passage, header.length, state);
            const kindNames: Record<number, string> = {
                [OSugarCubeSymbolKind.Template]: "template",
                [OSugarCubeSymbolKind.AudioTrack]: "track",
                [OSugarCubeSymbolKind.AudioGroup]: "group",
                [OSugarCubeSymbolKind.Playlist]: "playlist",
            };
            const located = (symbols: ProjSymbol[], role: string): string[][] =>
                symbols
                    .filter((s) => kindNames[s.kind] !== undefined)
                    .map((s) => [
                        `${role} ${kindNames[s.kind]}`,
                        s.contents,
                        state.textDocument.getText(s.location.range),
                    ]);
            return [
                ...located(callbacks.definitions, "def"),
                ...located(callbacks.references, "ref"),
            ];
        };

        // Each row is [passage, symbols] at SugarCube 2.37.3, or else
        // [passage, templates, version], where an undefined version is
        // unknown
        for (const row of [
            ["Say ?yolo!", [["ref template", "yolo", "yolo"]]],
            ["Really?Yes", [["ref template", "Yes", "Yes"]]],
            [
                "?a-b ?c_d ?9x ?",
                [
                    ["ref template", "a-b", "a-b"],
                    ["ref template", "c_d", "c_d"],
                ],
            ],
            ["?yolo", [], "2.28.0"],
            ["?yolo", [["ref template", "yolo", "yolo"]], "2.29.0"],
            ["?yolo", [["ref template", "yolo", "yolo"]], undefined],
            ["?yolo", [["ref template", "yolo", "yolo"]], "two.twentynine"],
            ["@@color:red;?yolo@@", [["ref template", "yolo", "yolo"]]],
            // Not markup
            ["<<set $x to true ?yolo : 1>>", []],
            ["[[?yolo|P]]", []],
            ["[[P][$x to $y ?yolo : 1]]", []],
            ["/* ?yolo */", []],
            ['<span title="?yolo">x</span>', []],
            ["http://example.com/?yolo", []],
            ['<SPAN TITLE="?yolo">x</SPAN>', []],
            ['<span SC-EVAL:TITLE="$c ?yolo : 1">x</span>', []],
            ['[[$c ?yolo : "P"]]', []],
            ["<<script>>x ?yolo : 1<</script>>", []],
            // Script code
            [
                '<<script>>Template.add("yolo", "YOLO"); Template.has("a")<</script>>',
                [
                    ["def template", "yolo", "yolo"],
                    ["ref template", "a", "a"],
                ],
            ],
            [
                '<<script>>Template.add("yolo", "YOLO")<</script>>',
                [["def template", "yolo", "yolo"]],
                "2.28.0",
            ],
            // Audio IDs
            ['<<cacheaudio "bgm" "a.mp3">>', [["def track", "bgm", "bgm"]]],
            ["<<cacheaudio bgm a.mp3>>", [["def track", "bgm", "bgm"]]],
            ['<<cacheaudio " bgm " "a.mp3">>', [["def track", "bgm", "bgm"]]],
            ['<<cacheaudio "a b" "a.mp3">>', []],
            ['<<cacheaudio "a:b" "a.mp3">>', []],
            ['<<cacheaudio $id "a.mp3">>', []],
            ['<<cacheaudio `"bgm"` "a.mp3">>', []],
            [
                '<<createaudiogroup ":ui">><<track "bgm">><</createaudiogroup>>',
                [
                    ["def group", ":ui", ":ui"],
                    ["ref track", "bgm", "bgm"],
                ],
            ],
            ['<<createaudiogroup "ui">><</createaudiogroup>>', []],
            ['<<createaudiogroup ":all">><</createaudiogroup>>', []],
            ['<<createaudiogroup ":a:b">><</createaudiogroup>>', []],
            [
                '<<createplaylist "pl">><<track bgm>><</createplaylist>>',
                [
                    ["def playlist", "pl", "pl"],
                    ["ref track", "bgm", "bgm"],
                ],
            ],
            ['<<playlist "pl" play>>', [["ref playlist", "pl", "pl"]]],
            ["<<removeplaylist pl>>", [["ref playlist", "pl", "pl"]]],
            ['<<removeaudiogroup ":ui">>', [["ref group", ":ui", ":ui"]]],
            ["<<audio bgm play>>", [["ref track", "bgm", "bgm"]]],
            [
                '<<audio ":ui:not(bgm) bgm" play>>',
                [
                    ["ref group", ":ui", ":ui"],
                    ["ref track", "bgm", "bgm"],
                    ["ref track", "bgm", "bgm"],
                ],
            ],
            [
                "<<audio ':ui:sfx' play>>",
                [
                    ["ref group", ":ui", ":ui"],
                    ["ref group", ":sfx", ":sfx"],
                ],
            ],
            ['<<audio ":all:not(:ui)" stop>>', [["ref group", ":ui", ":ui"]]],
            ['<<audio "bgm" "play">>', [["ref track", "bgm", "bgm"]]],
            ["<<audio $sel play>>", []],
            ['<<playlist "" play>><<audio " " play>>', []],
            [
                '<<removeaudiogroup ":all">><<removeaudiogroup "ui">><<track "a:b">><<removeplaylist "a b">>',
                [],
            ],
            [
                '<<script>>SimpleAudio.tracks.add("sfx", "s.mp3"); SugarCube.SimpleAudio.groups.add(":g", "sfx"); window.SugarCube.SimpleAudio.lists.add(`pl`, "sfx")<</script>>',
                [
                    ["def track", "sfx", "sfx"],
                    ["def group", ":g", ":g"],
                    ["def playlist", "pl", "pl"],
                ],
            ],
            [
                '<<script>>SimpleAudio.select("bgm :ui:not(sfx)").play()<</script>>',
                [
                    ["ref track", "bgm", "bgm"],
                    ["ref group", ":ui", ":ui"],
                    ["ref track", "sfx", "sfx"],
                ],
            ],
            [
                '<<script>>SimpleAudio.tracks.add("a b", "s.mp3"); SimpleAudio.groups.add(":all", "x"); SimpleAudio.tracks.add(name, "s.mp3")<</script>>',
                [],
            ],
            [
                '<<script>>const SimpleAudio = f(); SimpleAudio.tracks.add("sfx", "s.mp3")<</script>>',
                [],
            ],
        ] as const) {
            const [passage, expected] = row;
            const formatVersion = row.length === 3 ? row[2] : "2.37.3";
            it(`should find ${JSON.stringify(expected)} in ${JSON.stringify(passage)} at ${formatVersion ?? "an unknown version"}`, () => {
                expect(namedSymbols(passage, { formatVersion })).to.eql(
                    expected,
                );
            });
        }

        it("should define templates and audio IDs in a script passage", () => {
            expect(
                namedSymbols(
                    'Template.add(["a", "b"], "X");\nSimpleAudio.tracks.add("sfx", "s.mp3");',
                    { isScript: true },
                ),
            ).to.eql([
                ["def template", "a", "a"],
                ["def template", "b", "b"],
                ["def track", "sfx", "sfx"],
            ]);
        });
    });

    describe("block comments", () => {
        it("should produce semantic tokens for a /* */ block comment", () => {
            const header = ":: Passage\n";
            const passage =
                "/* comments\n" + " more comments\n" + "  end comment */";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(result).to.eql([
                {
                    line: 1,
                    char: 0,
                    length: 11,
                    tokenType: ETokenType.comment,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 0,
                    length: 14,
                    tokenType: ETokenType.comment,
                    tokenModifiers: [],
                },
                {
                    line: 3,
                    char: 0,
                    length: 16,
                    tokenType: ETokenType.comment,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should ignore all contents inside a /* */ block comment", () => {
            const header = ":: Passage\n";
            const passage =
                "/* comments\n" +
                " $bare_variable [[ passage ]]\n" +
                "<<testy>>\n" +
                "end comment */";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const macro = buildMacroInfo({
                name: "testy",
            });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should ignore all contents inside a /% %/ block comment", () => {
            const header = ":: Passage\n";
            const passage =
                "/% comments\n" +
                " $bare_variable [[ passage ]]\n" +
                "<<testy>>\n" +
                "end comment %/";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const macro = buildMacroInfo({
                name: "testy",
            });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        it("should ignore all contents inside a <!-- --> block comment", () => {
            const header = ":: Passage\n";
            const passage =
                "<!-- comments\n" +
                " $bare_variable [[ passage ]]\n" +
                "<<testy>>\n" +
                "end comment -->";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const macro = buildMacroInfo({
                name: "testy",
            });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });

        // A container's body ends at its closing tag in the raw text, so
        // unparsed text cut off by a closing tag is plain text. Each row is
        // [passage, diagnostics as "message@char+length", references as
        // "name@char", macro and comment tokens as "kind@char+length",
        // and optional CSS documents as "text@char"].
        const hiddenInHtml =
            'SugarCube won\'t run a macro inside an HTML tag. To set an attribute from TwineScript, use an attribute directive, like `@title="$x"`.';
        const hiddenInLink =
            "SugarCube won't run a macro inside link markup. Link text is evaluated as TwineScript, not markup. To build a link with macros, use `<<link>>`.";
        const hiddenInSvg =
            "SugarCube won't run a macro inside an `<svg>` element.";
        const hiddenInUrl =
            "SugarCube won't run a macro here because it's part of the URL before it.";
        const hiddenInVariable =
            "SugarCube won't run a macro here because it's part of the naked variable before it.";
        const hiddenInStyle =
            "SugarCube won't run a macro here because it's part of the `@@` style before it.";
        for (const [passage, diagnostics, references, tokens, css = []] of [
            [
                "<<script>>/* <</script>> */<<set $x to 1>>",
                // SugarCube runs `/* ` as the script body
                ["Unterminated comment@11+1"],
                ["script@2", "set@29", "$x@33"],
                ["fn@2+6", "fn@15+7", "fn@29+3"],
            ],
            [
                "<<script>>/* note */ x = 1;<</script>>",
                [],
                ["script@2"],
                ["fn@2+6", "comment@10+10", "fn@29+7"],
            ],
            [
                `<<script>>s='"""';<</script>> after """ <<set $y to 1>>`,
                [],
                ["script@2", "set@42", "$y@46"],
                ["fn@2+6", "fn@20+7", "fn@42+3"],
            ],
            [
                '<<script>>s = "<<script>>";<</script>>',
                ["Closing macro <</script>> not found@0+10"],
                ["script@2"],
                ["fn@2+6"],
            ],
            [
                "<<if true>>/* <</if>> */<</if>>",
                ["Opening macro <<if>> not found@24+7"],
                ["if@2"],
                ["fn@2+2", "fn@16+3", "fn@26+3"],
            ],
            [
                "<<if true>>/* <<set $a to 1>> <</if>> */",
                [],
                ["if@2", "set@16", "$a@20"],
                ["fn@2+2", "fn@16+3", "fn@32+3"],
            ],
            [
                "<<if true>>/* <<set $a to 1>> */<</if>>",
                [],
                ["if@2"],
                ["fn@2+2", "comment@11+21", "fn@34+3"],
            ],
            [
                "<<if true>>/* <<if false>> */<</if>>",
                ["Closing macro <</if>> not found@0+11"],
                ["if@2"],
                ["fn@2+2", "comment@11+18"],
            ],
            [
                "<<if true>>/* <<if x>> <</if>> */<</if>>",
                [],
                ["if@2"],
                ["fn@2+2", "comment@11+22", "fn@35+3"],
            ],
            [
                "<<if true>>/* <<if x>> */ t /* <</if>> */<</if>>",
                [],
                ["if@2"],
                ["fn@2+2", "comment@11+14", "comment@28+13", "fn@43+3"],
            ],
            ['<<if true>>"""<</if>>"""', [], ["if@2"], ["fn@2+2", "fn@16+3"]],
            ["/* <<if true>> */ text", [], [], ["comment@0+17"]],
            [
                "<<if true>><style><</if>></style>",
                [],
                ["if@2"],
                ["fn@2+2", "fn@20+3"],
                [],
            ],
            [
                "<<if true>><style>p{}</style><</if>>",
                [],
                ["if@2"],
                ["fn@2+2", "fn@31+3"],
                ["p{}@18"],
            ],
            ['<style type="text/css">p{}</style>', [], [], [], ["p{}@23"]],
            ["<STYLE>p{}</STYLE>", [], [], [], ["p{}@7"]],
            ["<style>>p{}</style>", [], [], [], [">p{}@7"]],
            ["<style>p{}</style>>", [], [], [], ["p{}@7"]],
            ["<style>a</style>> b</style>", [], [], [], ["a@7"]],
            // SugarCube rewrites image markup in a <style> block to `url()`
            [
                "<style>[img[$portrait]]</style> [img[$pic]]",
                [],
                ["$portrait@12", "$pic@37"],
                [],
                [`url(${" ".repeat(11)})@7`],
            ],
            [
                "<style>body{background:[img[$p]]}</style>",
                [],
                ["$p@28"],
                [],
                [`body{background:url(${" ".repeat(4)})}@7`],
            ],
            [
                "<style>[img[bg.png]]</style>",
                [],
                [],
                [],
                [`url(${" ".repeat(8)})@7`],
            ],
            [
                "<style>[img[$a][$b]]</style>",
                [],
                ["$a@12"],
                [],
                [`url(${" ".repeat(8)})@7`],
            ],
            // Image markup that doesn't parse fully is left alone
            ["<style>[img[$a]]]</style>", [], [], [], ["[img[$a]]]@7"]],
            ["<style>[img[$a]</style>", [], [], [], ["[img[$a]@7"]],
            ["<style>[img[$a\n]]</style>", [], [], [], ["[img[$a\n]]@7"]],
            [
                "<style>p{} <<set $x to 1>>",
                [],
                ["set@13", "$x@17"],
                ["fn@13+3"],
                [],
            ],
            // An opener inside a complete macro tag is part of the tag
            [
                '<<set $z to "/*">> text <<set $w to 1>> */',
                [],
                ["set@2", "$z@6", "set@26", "$w@30"],
                ["fn@2+3", "fn@26+3"],
            ],
            [
                '<<set $x to "{{{">> t <<set $y to 1>> }}}',
                [],
                ["set@2", "$x@6", "set@24", "$y@28"],
                ["fn@2+3", "fn@24+3"],
            ],
            [
                '<<print "<!--">> a <<set $y to 1>> -->',
                [],
                ["print@2", "set@21", "$y@25"],
                ["fn@2+5", "fn@21+3"],
            ],
            ['<< "/*" >> <<set $y to 1>> */', [], [], ["comment@4+25"]],
            // Quoted strings in a macro tag can span newlines
            [
                '<<foo "a\n>><<set $y to 1>>">>',
                [
                    "Unable to parse macro argument: unterminated double quoted string@6+3",
                ],
                ["foo@2"],
                ["fn@2+3"],
            ],
            [
                "<<foo 'a\n>><<set $y to 1>>'>>",
                [
                    "Unable to parse macro argument: unterminated single quoted string@6+3",
                ],
                ["foo@2"],
                ["fn@2+3"],
            ],
            [
                '<<set $x to "a\nb">> <<set $y to 1>>',
                ["Unterminated string constant@12+3"],
                ["set@2", "$x@6", "set@7", "$y@11"],
                ["fn@2+3", "fn@7+3"],
            ],
            // A slash isn't a regex literal (this may change in SugarCube 23.8 btw)
            [
                "<<set $x to 4/2>> a <<set $y to 6/3>>",
                [],
                ["set@2", "$x@6", "set@22", "$y@26"],
                ["fn@2+3", "fn@22+3"],
            ],
            // A self-closing `/` isn't part of the arguments
            ["<<set $x to 1/>>", [], ["set@2", "$x@6"], ["fn@2+3"]],
            // A `<<` that doesn't form a tag is plain text
            ["<<set $x /* note */ text", [], ["$x@6"], ["comment@9+10"]],
            [
                '<<if true>><<set $z to "/*">><</if>> */',
                [],
                ["if@2", "set@13", "$z@17"],
                ["fn@2+2", "fn@13+3", "fn@31+3"],
            ],
            ["/* <<set $a to 1>> */", [], [], ["comment@0+21"]],
            // Markup that starts before an opener takes it
            [
                "[[a/*b|P]] text <<set $w to 1>> */",
                [],
                ["set@18", "$w@22", "P@7"],
                ["fn@18+3"],
            ],
            [
                '<a title="/*">x</a> <<set $w to 1>> */',
                [],
                ["set@22", "$w@26"],
                ["fn@22+3"],
            ],
            [
                "[img[a/*b]] <<set $w to 1>> */",
                [],
                ["set@14", "$w@18"],
                ["fn@14+3"],
            ],
            [
                "@@color:/*;x@@ <<set $w to 1>> */",
                [],
                ["set@17", "$w@21"],
                ["fn@17+3"],
            ],
            [
                "@@color(/*):x@@ <<set $w to 1>> */",
                [],
                ["set@18", "$w@22"],
                ["fn@18+3"],
            ],
            [
                '$x["/*"] <<set $w to 1>> */',
                [],
                ["set@11", "$w@15", "$x@0"],
                ["fn@11+3"],
            ],
            [
                "http://a/*b <<set $w to 1>> */",
                [],
                ["set@14", "$w@18"],
                ["fn@14+3"],
            ],
            [
                '<svg title="/*"> <<set $w to 1>> */',
                [],
                ["set@19", "$w@23"],
                ["fn@19+3"],
            ],
            ["//* <<set $w to 1>> */", [], ["set@6", "$w@10"], ["fn@6+3"]],
            // A failed link takes only its opener
            [
                "[[a/* <<set $w to 1>> */",
                ["unterminated link markup@2+22"],
                [],
                ["comment@3+21"],
            ],
            // Markup that starts before a macro tag takes it
            [
                '<a title="<<print $x>>">y</a>',
                [`${hiddenInHtml}@10+12`],
                [],
                [],
            ],
            ["http://site/<<print $x>>", [`${hiddenInUrl}@12+12`], [], []],
            // The setter has the macro, so it's a syntax error too
            [
                "[[a|P][$x to <<a>>]]",
                [
                    "Macros aren't evaluated inside link setters@13+5",
                    "Incomplete expression after the operator 'to'@10+2",
                ],
                ["P@4", "$x@7"],
                [],
            ],
            // Claimed markup that crosses a body boundary doesn't count
            [
                '<<if true>><a title="<</if>>">',
                [],
                ["if@2"],
                ["fn@2+2", "fn@23+3"],
            ],
            [
                '<<if true>><a title="/*<</if>> <<set $w to 1>> */">',
                [],
                ["if@2", "set@33", "$w@37"],
                ["fn@2+2", "fn@25+3", "fn@33+3"],
            ],
            // Unparsed text comes before an HTML tag at the same start
            ["<html><<set $v to 1>></html>", [], [], []],
            // An SVG block hides what's inside it
            ["<svg><<set $w to 1>></svg>", [`${hiddenInSvg}@5+15`], [], []],
            ["<svg>[[P]] $v</svg>", [], [], []],
            ["<svg>/* x */</svg>", [], [], []],
            [
                "<svg>/* </svg> <<set $w to 1>> */",
                [],
                ["set@17", "$w@21"],
                ["fn@17+3"],
            ],
            [
                "<svg><svg></svg><<set $w to 1>></svg>",
                [`${hiddenInSvg}@16+15`],
                [],
                [],
            ],
            ["<svg><<set $w to 1>></svg\n>", [`${hiddenInSvg}@5+15`], [], []],
            // Only an <a> or <image> with a data-passage attribute keeps
            // its special attributes and attribute directives
            [
                '<svg><a data-passage="P" @title="$x" data-setter="$y to 1">t</a></svg>',
                [],
                ["P@22", "$x@33", "$y@50"],
                [],
            ],
            [
                '<svg><IMAGE DATA-PASSAGE="P" @title="$x"/></svg>',
                [],
                ["P@26", "$x@37"],
                [],
            ],
            ['<svg><rect @title="$x" data-passage="Q"/></svg>', [], [], []],
            ['<svg><a @data-passage="$p">t</a></svg>', [], [], []],
            ['<svg><a title="data-passage" @x="$p">t</a></svg>', [], [], []],
            // An unclosed <svg> is dropped
            ["<svg> <<set $w to 1>>", [], ["set@8", "$w@12"], ["fn@8+3"]],
            // An SVG block that crosses a body boundary doesn't count
            [
                "<<if true>><svg><</if>></svg>",
                [],
                ["if@2"],
                ["fn@2+2", "fn@18+3"],
            ],
            // Same-name tags in claimed markup or an SVG block nest
            [
                "<<if true>>[[<<if x>>]] A <</if>> B <</if>>",
                [`${hiddenInLink}@13+8`],
                ["if@2", "<      >@13"],
                ["fn@2+2", "fn@38+3"],
            ],
            [
                "<<if true>><svg><<if x>></svg> A <</if>> B <</if>>",
                [`${hiddenInSvg}@16+8`],
                ["if@2"],
                ["fn@2+2", "fn@45+3"],
            ],
            [
                "<<if true>>[[<<if x>> A <</if>> B <</if>>",
                [`${hiddenInLink}@13+8`, "unterminated link markup@13+28"],
                ["if@2"],
                ["fn@2+2", "fn@36+3"],
            ],
            // Markup SugarCube matches before a macro tag, or an SVG
            // block, hides it
            [
                '<a title="<<print $x>> <<print $y>>">y</a>',
                [`${hiddenInHtml}@10+12`, `${hiddenInHtml}@23+12`],
                [],
                [],
            ],
            ['<svg title="<<print $x>>">', [`${hiddenInHtml}@12+12`], [], []],
            ["[[<<print $x>>|P]]", [`${hiddenInLink}@2+12`], ["P@15"], []],
            ["[img[<<print $x>>]]", [`${hiddenInLink}@5+12`], [], []],
            // A rejected link's opener claims the tag's first `<`
            [
                "[[<<print $x>>",
                [`${hiddenInLink}@2+12`, "unterminated link markup@2+12"],
                [],
                [],
            ],
            ['$x["<<print 1>>"]', [`${hiddenInVariable}@4+11`], ["$x@0"], []],
            ["@@color(<<print 1>>):x@@", [`${hiddenInStyle}@8+11`], [], []],
            [
                "<svg><text><<print $x>></text></svg>",
                [`${hiddenInSvg}@11+12`],
                [],
                [],
            ],
            // A tag inside a hidden one doesn't count separately
            [
                "<a title=\"<<print '<<print 1>>'>>\">y</a>",
                [`${hiddenInHtml}@10+23`],
                [],
                [],
            ],
            // The setter warning covers it
            [
                "[[a|P][$x to <<print 1>>]]",
                [
                    "Macros aren't evaluated inside link setters@13+11",
                    "Incomplete expression after the operator 'to'@10+2",
                ],
                ["P@4", "$x@7"],
                [],
            ],
            // Unknown macros, broken tags and tags that run into a
            // macro SugarCube runs aren't hidden
            ['<a title="<<notamacro>>">y</a>', [], [], []],
            ['<a title="<<print $x">y</a>', [], [], []],
            [
                '<a title="<<print $x">y</a> <<print $y>>',
                [],
                ["print@30", "$y@36"],
                ["fn@30+5"],
            ],
            [
                "[[<<print $x|P]] <<print $y>>",
                [],
                ["print@19", "$y@25", "P@13"],
                ["fn@19+5"],
            ],
            [
                "[[<<print $x> <<print $y>>",
                ["unterminated link markup@2+24"],
                ["print@16", "$y@22"],
                ["fn@16+5"],
            ],
            // The second tag is in an HTML tag inside the hidden one
            [
                "[[<<print $x <<print $y>>",
                [`${hiddenInLink}@2+23`, "unterminated link markup@2+23"],
                [],
                [],
            ],
            // Unparsed text doesn't hide macros
            ["/* <<print $x>> */", [], [], ["comment@0+18"]],
            ["<html><<print $x>></html>", [], [], []],
            ["<<print $x>>", [], ["print@2", "$x@8"], ["fn@2+5"]],
        ] as [string, string[], string[], string[], string[]?][]) {
            it(`should find body boundaries in the raw text of ${JSON.stringify(passage)}`, () => {
                const header = ":: Passage\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser("2.37.3");

                parser?.parsePassageText(passage, header.length, state);
                const kinds: Record<number, string> = {
                    [ETokenType.function]: "fn",
                    [ETokenType.comment]: "comment",
                };

                expect({
                    diagnostics: callbacks.errors.map(
                        (e) =>
                            `${e.message}@${e.range.start.character}+${state.textDocument.offsetAt(e.range.end) - state.textDocument.offsetAt(e.range.start)}`,
                    ),
                    references: callbacks.references.map(
                        (r) =>
                            `${r.contents}@${r.location.range.start.character}`,
                    ),
                    tokens: callbacks.tokens
                        .filter((t) => kinds[t.tokenType] !== undefined)
                        .map(
                            (t) =>
                                `${kinds[t.tokenType]}@${t.char}+${t.length}`,
                        ),
                    css: callbacks.embeddedDocuments
                        .filter((d) => d.document.languageId === "css")
                        .map(
                            (d) =>
                                `${d.document.getText()}@${d.range.start.character}`,
                        ),
                }).to.eql({ diagnostics, references, tokens, css });
            });
        }
    });

    describe("html and svg attributes", () => {
        // The browser decodes HTML entities before SugarCube evaluates a value.
        // Each row is [tag, references as `contents@place`, or
        // `contents@place=source` if the source text is different, errors as
        // `message@place=source`, string tokens' source text]. Places count
        // from the tag's start.
        for (const [tag, references, errors, strings] of [
            [
                '<a data-setter="$n to &quot;a&quot;">',
                ["$n@16"],
                [],
                ["&quot;a&quot;"],
            ],
            ['<b @title="$n &gt; 1">', ["$n@11"], [], []],
            ['<b @title="$n &amp;&amp; $m">', ["$n@11", "$m@25"], [], []],
            [
                '<b sc-eval:title="$o[&quot;key&quot;] + $m">',
                ["$o@18", "$m@40", "$o.key@27"],
                [],
                ["&quot;key&quot;"],
            ],
            [
                '<a data-passage="&quot;Room &quot; + $n">',
                ["$n@37"],
                [],
                ["&quot;Room &quot;"],
            ],
            // An entity inside a string
            [`<b @title="'a&amp;b' + $m">`, ["$m@23"], [], ["'a&amp;b'"]],
            [`<b @title="'&#128512;' + $m">`, ["$m@25"], [], ["'&#128512;'"]],
            // Along with sugar before and after it
            [
                "<b @title='$a gte 1 and &quot;to&quot; neq $b.c'>",
                ["$a@11", "$b@43", "$b.c@46"],
                [],
                ["&quot;to&quot;"],
            ],
            // An entity that spells part of a name
            [
                '<b @title="&#36;n + $o.k&#101;y">',
                ["$n@11=&#36;n", "$o@20", "$o.key@23=k&#101;y"],
                [],
                [],
            ],
            // Decoded once, and entities we don't decode are left alone
            [
                `<b @title="'&amp;quot;&eacute;' + $m">`,
                ["$m@34"],
                [],
                ["'&amp;quot;&eacute;'"],
            ],
            // Names that aren't in entities are still unbound names
            ['<b @title="amp &amp; $m">', ["amp@11", "$m@21"], [], []],
            // Real errors
            [
                '<b @title="$n &gt;">',
                ["$n@11"],
                ["Incomplete expression after the operator '&gt;'@14=&gt;"],
                [],
            ],
            [
                '<b @title="&quot;a&quot; + $n gt">',
                ["$n@27"],
                ["Incomplete expression after the operator 'gt'@30=gt"],
                ["&quot;a&quot;"],
            ],
            // Without entities
            ['<b @title="$n > 1 & $m">', ["$n@11", "$m@20"], [], []],
        ] as [string, string[], string[], string[]][]) {
            it(`should decode the TwineScript in ${tag}`, () => {
                const header = ":: Passage\n";
                // This keeps unbound names
                const callbacks = new BaseMockCallbacks();
                const state = buildParsingState({
                    content: header + tag,
                    callbacks,
                });
                const place = ({ start, end }: Range) =>
                    [
                        start.character,
                        tag.slice(start.character, end.character),
                    ] as const;

                uut.getSugarCubeParser("2.37.3")?.parsePassageText(
                    tag,
                    header.length,
                    state,
                );

                expect({
                    references: callbacks.references.map((r) => {
                        const [at, source] = place(r.location.range);
                        const name = r.contents.split(".").at(-1);
                        return (
                            `${r.contents}@${at}` +
                            (source === name ? "" : `=${source}`)
                        );
                    }),
                    errors: callbacks.errors.map((e) => {
                        const [at, source] = place(e.range);
                        return `${e.message}@${at}=${source}`;
                    }),
                    strings: callbacks.tokens
                        .filter((t) => t.tokenType === ETokenType.string)
                        .map((t) => tag.slice(t.char, t.char + t.length)),
                }).to.eql({ references, errors, strings });
            });
        }

        it("should fix deprecated code in an attribute with HTML entities", () => {
            const tag =
                '<b @title="&quot;a&quot; + Save.clear(&quot;b&quot;)">';
            const header = ":: Passage\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + tag,
                callbacks,
            });
            state.storyFormat = {
                format: "SugarCube",
                formatVersion: "2.37.3",
            };

            uut.getSugarCubeParser("2.37.3")?.parsePassageText(
                tag,
                header.length,
                state,
            );
            const [error] = callbacks.errors;
            const fix = diagnosticFixes(error).preferredFix;
            const place = (text: string) => {
                const at = tag.indexOf(text);
                return Range.create(1, at, 1, at + text.length);
            };

            expect(callbacks.errors).to.have.length(1);
            expect(error.range).to.eql(place("clear"));
            expect(fix?.edit).to.eql({
                range: place("Save.clear"),
                newText: "Save.browser.clear",
            });
        });

        it("should capture a passage reference in an a tag's data-passage attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                'data-passage example: <a data-passage="OtherPassage">.\n';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "OtherPassage",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 39, 2, 51),
                    ),
                    kind: TwineSymbolKind.Passage,
                    writtenIn: "double-quoted-attribute",
                },
            ]);
        });

        it("should capture a variable reference in an a tag's data-passage attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                `data-passage example: <a data-passage="$tempy + 'Passage'">.\n`;
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$tempy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 39, 2, 45),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        // The browser lowercases attribute names, so SugarCube honors any case
        for (const [text, contents, kind] of [
            ['<a DATA-PASSAGE="Next">go</a>', "Next", TwineSymbolKind.Passage],
            [
                '<span SC-EVAL:Title="$y">x</span>',
                "$y",
                OSugarCubeSymbolKind.Variable,
            ],
        ] as const) {
            it(`should capture a reference to ${contents} in ${JSON.stringify(text)}`, () => {
                const header = ":: Passage\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + text,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(text, header.length, state);
                const result = callbacks.references;

                const at = text.indexOf(contents);
                expect(result).to.eql([
                    {
                        contents: contents,
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, at, 1, at + contents.length),
                        ),
                        kind: kind,
                        ...(kind === TwineSymbolKind.Passage
                            ? { writtenIn: "double-quoted-attribute" }
                            : {}),
                    },
                ]);
            });
        }

        it("should capture a passage reference in an area tag's data-passage attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                'data-passage example: <area  data-passage="OtherPassage">.\n';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "OtherPassage",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 43, 2, 55),
                    ),
                    kind: TwineSymbolKind.Passage,
                    writtenIn: "double-quoted-attribute",
                },
            ]);
        });

        it("should capture a passage reference in a button tag's data-passage attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                'data-passage example: <button   data-passage="OtherPassage">.\n';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "OtherPassage",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 46, 2, 58),
                    ),
                    kind: TwineSymbolKind.Passage,
                    writtenIn: "double-quoted-attribute",
                },
            ]);
        });

        it("should capture a passage reference in an audio tag's data-passage attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                'data-passage example: <audio data-passage="OtherPassage">.\n';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "OtherPassage",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 43, 2, 55),
                    ),
                    kind: TwineSymbolKind.Passage,
                    writtenIn: "double-quoted-attribute",
                },
            ]);
        });

        it("should capture a passage reference in an img tag's data-passage attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                'data-passage example: <img  data-passage="OtherPassage">.\n';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "OtherPassage",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 42, 2, 54),
                    ),
                    kind: TwineSymbolKind.Passage,
                    writtenIn: "double-quoted-attribute",
                },
            ]);
        });

        it("should capture a passage reference in an image tag's data-passage attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                'data-passage example: <image data-passage="OtherPassage">.\n';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "OtherPassage",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 43, 2, 55),
                    ),
                    kind: TwineSymbolKind.Passage,
                    writtenIn: "double-quoted-attribute",
                },
            ]);
        });

        it("should capture a passage reference in a source tag's data-passage attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                'data-passage example: <source data-passage="OtherPassage">.\n';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "OtherPassage",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 44, 2, 56),
                    ),
                    kind: TwineSymbolKind.Passage,
                    writtenIn: "double-quoted-attribute",
                },
            ]);
        });

        it("should capture a passage reference in a video tag's data-passage attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                'data-passage example: <video data-passage="OtherPassage">.\n';
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "OtherPassage",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 43, 2, 55),
                    ),
                    kind: TwineSymbolKind.Passage,
                    writtenIn: "double-quoted-attribute",
                },
            ]);
        });

        it("should capture a variable reference in an a tag's data-setter attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                `data-passage example: <a data-setter="$thing to 'done'">.\n`;
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$thing",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 38, 2, 44),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
        });

        it("should capture a variable reference in an area tag's data-setter attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                `data-passage example: <area  data-setter="$thing to 'done'">.\n`;
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$thing",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 42, 2, 48),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
        });

        it("should capture a variable reference in a button tag's data-setter attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                `data-passage example: <button   data-setter="$thing to 'done'">.\n`;
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "$thing",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 45, 2, 51),
                    ),
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
        });

        it("should capture a variable reference in an sc-eval attribute directive", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                `data-passage example: <span sc-eval:id="'pre-' + _id + '-suf'">.\n`;
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "_id",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 49, 2, 52),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        it("should capture a variable reference in an @ attribute directive", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" +
                `data-passage example: <span @id="'pre-' + _id + '-suf'">.\n`;
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.eql([
                {
                    contents: "_id",
                    location: Location.create(
                        "fake-uri",
                        Range.create(2, 42, 2, 45),
                    ),
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
        });

        it("should not capture a variable reference in a plain attribute", () => {
            const header = ":: Passage\n";
            const passage =
                "Some content.\n" + `<span id="'pre-' + _id + '-suf'">.\n`;
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.references;

            expect(result).to.be.empty;
        });
    });

    describe("html", () => {
        it("should create an embedded html document for the passage", () => {
            const header = ":: Passage\n";
            const passage = "Contents!\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.embeddedDocuments[0];

            expect(callbacks.embeddedDocuments.length).to.equal(1);
            expect(result.document.getText()).to.eql("Contents!\n");
            expect(result.document.languageId).to.eql("html");
            expect(result.range).to.eql(Range.create(1, 0, 2, 0));
            expect(result.isPassage).to.be.true;
        });

        it("should create an embedded css document for the style tag", () => {
            const header = ":: Passage\n";
            const passage = "HTML: <style>p {\n  color: #26b72b;\n}</style>";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.embeddedDocuments[1];

            expect(callbacks.embeddedDocuments.length).to.equal(2); // HTML doc for the full passage + CSS
            expect(result.document.getText()).to.eql(
                "p {\n  color: #26b72b;\n}",
            );
            expect(result.document.languageId).to.eql("css");
            expect(result.range).to.eql(Range.create(1, 13, 3, 1));
            expect(result.isPassage).to.be.false;
        });
    });

    describe("custom styles", () => {
        it("should create semantic tokens for inline CSS style lists", () => {
            const header = ":: Passage\n";
            const passage = "@@color: red; Text@@\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(result).to.eql([
                {
                    line: 1,
                    char: 0,
                    length: 2,
                    tokenType: ETokenType.decorator,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 2,
                    length: 5,
                    tokenType: ETokenType.property,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 9,
                    length: 3,
                    tokenType: ETokenType.string,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 18,
                    length: 2,
                    tokenType: ETokenType.decorator,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should create semantic tokens for inline class and ID lists", () => {
            const header = ":: Passage\n";
            const passage = "@@#alfa;.bravo#charlie .delta; Text@@\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(result).to.eql([
                {
                    line: 1,
                    char: 0,
                    length: 2,
                    tokenType: ETokenType.decorator,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 2,
                    length: 5,
                    tokenType: ETokenType.class,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 8,
                    length: 6,
                    tokenType: ETokenType.class,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 14,
                    length: 8,
                    tokenType: ETokenType.class,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 23,
                    length: 6,
                    tokenType: ETokenType.class,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 35,
                    length: 2,
                    tokenType: ETokenType.decorator,
                    tokenModifiers: [],
                },
            ]);
        });

        it("should create semantic tokens for block style lists", () => {
            const header = ":: Passage\n";
            const passage = "@@#alfa;.bravo;color: red;\nText@@\n";
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                uri: "fake-uri",
                content: header + passage,
                callbacks: callbacks,
            });
            const parser = uut.getSugarCubeParser(undefined);

            parser?.parsePassageText(passage, header.length, state);
            const result = callbacks.tokens;

            expect(result).to.eql([
                {
                    line: 1,
                    char: 0,
                    length: 2,
                    tokenType: ETokenType.decorator,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 2,
                    length: 5,
                    tokenType: ETokenType.class,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 8,
                    length: 6,
                    tokenType: ETokenType.class,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 15,
                    length: 5,
                    tokenType: ETokenType.property,
                    tokenModifiers: [],
                },
                {
                    line: 1,
                    char: 22,
                    length: 3,
                    tokenType: ETokenType.string,
                    tokenModifiers: [],
                },
                {
                    line: 2,
                    char: 4,
                    length: 2,
                    tokenType: ETokenType.decorator,
                    tokenModifiers: [],
                },
            ]);
        });
    });

    describe("errors", () => {
        // Errors from parsing a passage after a header line
        const errorsInPassage = (
            passage: string,
            formatVersion?: string,
            header = ":: Passage\n",
            macros?: Record<string, MacroInfo>,
        ) => {
            const callbacks = new MockCallbacks();
            const state = buildParsingState({
                content: header + passage,
                callbacks: callbacks,
            });
            if (formatVersion !== undefined) {
                state.storyFormat = { format: "SugarCube", formatVersion };
            }
            if (header.includes("[script]")) {
                state.currentPassage = buildPassage({
                    label: "Passage",
                    isScript: true,
                });
            }
            const parser = uut.getSugarCubeParser(
                undefined,
                macros === undefined
                    ? undefined
                    : { allMacros: () => macros, allMacroEnums: () => ({}) },
            );
            parser?.parsePassageText(passage, header.length, state);
            return callbacks.errors;
        };

        describe("special passages", () => {
            it("should warn on a StoryDisplayTitle passage before version 2.31.0", () => {
                const header = ":: StoryDisplayTitle\n";
                const passage = "Stuff\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    label: "StoryDisplayTitle",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(0, 3, 0, 20),
                    },
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.30.0",
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.code).to.equal("ignored-in-this-version");
                expect(result.message).to.include(
                    "StoryDisplayTitle isn't supported in SugarCube version 2.30.0",
                );
                expect(result.range).to.eql(Range.create(0, 3, 0, 20));
            });

            it("should warn on a StoryInterface passage before version 2.18.0", () => {
                const header = ":: StoryInterface\n";
                const passage = "Stuff\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    label: "StoryInterface",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(0, 3, 0, 17),
                    },
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.17.0",
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.code).to.equal("ignored-in-this-version");
                expect(result.message).to.include(
                    "StoryInterface isn't supported in SugarCube version 2.17.0",
                );
                expect(result.range).to.eql(Range.create(0, 3, 0, 17));
            });

            it("should warn on a StoryShare passage as of version 2.37.0", () => {
                const header = ":: StoryShare\n";
                const passage = "Stuff\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    label: "StoryShare",
                    location: {
                        uri: "fake-uri",
                        range: Range.create(0, 3, 0, 13),
                    },
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.37.0",
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.code).to.equal("deprecated");
                expect(result.message).to.include(
                    "StoryShare is deprecated as of SugarCube version 2.37.0",
                );
                expect(result.range).to.eql(Range.create(0, 3, 0, 13));
            });

            it("should warn on a Twine.audio tagged passage before version 2.24.0", () => {
                const header = ":: Passage [Twine.audio]\n";
                const passage = "Stuff\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    label: "Passage",
                });
                state.currentPassage.tags = [
                    {
                        contents: "Twine.audio",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 12, 0, 23),
                        ),
                    },
                ];
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.23.0",
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.code).to.equal("ignored-in-this-version");
                expect(result.message).to.include(
                    "Twine.audio isn't supported in SugarCube version 2.23.0",
                );
                expect(result.range).to.eql(Range.create(0, 12, 0, 23));
            });

            it("should warn on a Twine.video tagged passage before version 2.24.0", () => {
                const header = ":: Passage [Twine.video]\n";
                const passage = "Stuff\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    label: "Passage",
                });
                state.currentPassage.tags = [
                    {
                        contents: "Twine.video",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 12, 0, 23),
                        ),
                    },
                ];
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.23.0",
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.code).to.equal("ignored-in-this-version");
                expect(result.message).to.include(
                    "Twine.video isn't supported in SugarCube version 2.23.0",
                );
                expect(result.range).to.eql(Range.create(0, 12, 0, 23));
            });

            it("should warn on a Twine.vtt tagged passage before version 2.24.0", () => {
                const header = ":: Passage [Twine.vtt]\n";
                const passage = "Stuff\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    label: "Passage",
                });
                state.currentPassage.tags = [
                    {
                        contents: "Twine.vtt",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 12, 0, 23),
                        ),
                    },
                ];
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.23.0",
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.code).to.equal("ignored-in-this-version");
                expect(result.message).to.include(
                    "Twine.vtt isn't supported in SugarCube version 2.23.0",
                );
                expect(result.range).to.eql(Range.create(0, 12, 0, 23));
            });

            it("should error on a passage with multiple media tags", () => {
                const header = ":: Passage [Twine.image, Twine.audio]\n";
                const passage = "Stuff\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    label: "Passage",
                });
                state.currentPassage.tags = [
                    {
                        contents: "Twine.image",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 12, 0, 23),
                        ),
                    },
                    {
                        contents: "Twine.audio",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 25, 0, 31),
                        ),
                    },
                ];
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.37.0",
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.errors;

                expect(callbacks.errors.length).to.equal(2);
                expect(result[0].severity).to.eql(DiagnosticSeverity.Error);
                expect(result[0].message).to.include(
                    "Multiple media passage tags aren't allowed",
                );
                expect(result[0].range).to.eql(Range.create(0, 12, 0, 23));
                expect(result[1].severity).to.eql(DiagnosticSeverity.Error);
                expect(result[1].message).to.include(
                    "Multiple media passage tags aren't allowed",
                );
                expect(result[1].range).to.eql(Range.create(0, 25, 0, 31));
            });

            it("should warn on a bookmark-tagged passage as of version 2.37.0", () => {
                const header = ":: Passage [bookmark]\n";
                const passage = "Stuff\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    label: "Passage",
                });
                state.currentPassage.tags = [
                    {
                        contents: "bookmark",
                        location: Location.create(
                            "fake-uri",
                            Range.create(0, 12, 0, 23),
                        ),
                    },
                ];
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.37.0",
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.message).to.include(
                    "bookmark is deprecated as of SugarCube version 2.37.0",
                );
                expect(result.range).to.eql(Range.create(0, 12, 0, 23));
            });
        });

        describe("variables", () => {
            it("should warn on the variable $args used outside of a <<widget>> macro", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: $args\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.message).to.include(
                    "$args typically only exists inside <<widget>>",
                );
                expect(result.range).to.eql(Range.create(1, 10, 1, 15));
            });

            it("should warn on the variable _args used outside of a <<widget>> macro", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: _args\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.message).to.include(
                    "_args typically only exists inside <<widget>>",
                );
                expect(result.range).to.eql(Range.create(1, 10, 1, 15));
            });

            it("should warn on the variable _contents used outside of a <<widget>> macro", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: _contents\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.message).to.include(
                    "_contents typically only exists inside <<widget>>",
                );
                expect(result.range).to.eql(Range.create(1, 10, 1, 19));
            });

            it("should not warn on the variable _args used inside of a <<widget>> macro", () => {
                const header = ":: Passage [widget]\n";
                // Test _args both in child macros and as a naked variable
                const passage =
                    'Let\'s go: <<widget "name">><<if _args>>_args<</if>><</widget>>\n';
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.errors;

                expect(result).to.be.empty;
            });

            it("should not warn on the variable _args used inside of an unclosed <<widget>> macro", () => {
                const header = ":: Passage [widget]\n";
                // Test _args both in child macros and as a naked variable
                const passage =
                    'Let\'s go: <<widget "name">><<if _args>>_args<</if>>\n';
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    "Closing macro <</widget>> not found",
                );
            });

            it("should not warn on the variable State.variables.args used inside of a <<script>> inside a <<widget>> macro", () => {
                const header = ":: Passage [widget]\n";
                // Test _args both in child macros and as a naked variable
                const passage =
                    'Let\'s go: <<widget "name">><<script>>const v = State.variables.args[0];<</script>><</widget>>\n';
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.errors;

                expect(result).to.be.empty;
            });
        });

        describe("deprecated $args in widgets", () => {
            const errorsFor = (passage: string, formatVersion?: string) =>
                errorsInPassage(
                    passage,
                    formatVersion,
                    ":: Passage [widget]\n",
                );

            it("should warn on $args in a <<widget>> body at SugarCube 2.36.0", () => {
                const errors = errorsFor(
                    '<<widget "w">><<print $args[0]>><</widget>>\n',
                    "2.36.0",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("deprecated");
                expect(errors[0].severity).to.eql(DiagnosticSeverity.Warning);
                expect(errors[0].tags).to.eql([DiagnosticTag.Deprecated]);
                expect(errors[0].message).to.equal(
                    "`$args` is deprecated as of SugarCube version 2.36.0; use `_args` instead",
                );
                expect(errors[0].range).to.eql(Range.create(1, 22, 1, 27));
            });

            for (const [passage, formatVersion, codes] of [
                ['<<widget "w">>$args<</widget>>', "2.36.0", ["deprecated"]],
                [
                    '<<widget "w">>$args.raw<</widget>>',
                    "2.37.3",
                    ["deprecated"],
                ],
                [
                    '<<widget "w">><<set $args[0] to 1>><</widget>>',
                    "2.37.3",
                    ["deprecated"],
                ],
                [
                    '<<widget "w">><<run State.variables.args[0]>><</widget>>',
                    "2.37.3",
                    ["deprecated"],
                ],
                [
                    '<<widget "w">><<run variables().args>><</widget>>',
                    "2.37.3",
                    ["deprecated"],
                ],
                [
                    '<<widget "w">><<run State.getVar("$args")>><</widget>>',
                    "2.37.3",
                    ["deprecated"],
                ],
                [
                    '<<widget "w">><<print $args>>',
                    "2.37.3",
                    ["deprecated", "missing-close-macro"],
                ],
                ['<<widget "w">><<print $args>><</widget>>', "2.35.0", []],
                ['<<widget "w">><<print $args>><</widget>>', undefined, []],
                [
                    '<<widget "w">><<print _args>>_contents<</widget>>',
                    "2.37.3",
                    [],
                ],
                ["<<print $args>>", "2.37.3", ["unexpected-widget-variable"]],
            ] as const) {
                it(`should report ${JSON.stringify(codes)} for ${passage} at version ${formatVersion}`, () => {
                    const errors = errorsFor(`${passage}\n`, formatVersion);

                    expect(errors.map((e) => e.code).sort()).to.eql(
                        [...codes].sort(),
                    );
                });
            }

            it("should not report State.variables.args in a script passage as deprecated", () => {
                const errors = errorsInPassage(
                    "const a = State.variables.args[0];\n",
                    "2.37.3",
                    ":: Passage [script]\n",
                );

                expect(errors.map((e) => e.code)).to.not.include("deprecated");
            });

            const withFix =
                "`$args` is deprecated as of SugarCube version 2.36.0; use `_args` instead";
            const withoutFix =
                "`$args` is deprecated as of SugarCube version 2.36.0";
            for (const [description, passage, expected] of [
                [
                    "a widget that sets an $args element",
                    '<<widget "w">><<print $args[0]>><<set $args[0] to 5>><</widget>>',
                    [withFix, withFix],
                ],
                [
                    "a widget that assigns $args a new value",
                    '<<widget "w">><<print $args[0]>><<set $args to [5]>><</widget>>',
                    [withoutFix, withoutFix],
                ],
                [
                    "a widget that assigns State.variables.args a new value",
                    '<<widget "w">><<print $args[0]>><<run State.variables.args = [5]>><</widget>>',
                    [withoutFix, withoutFix],
                ],
                [
                    "a widget that unsets $args",
                    '<<widget "w">><<print $args[0]>><<unset $args>><</widget>>',
                    [withoutFix, withoutFix],
                ],
                [
                    "a widget that deletes State.variables.args",
                    '<<widget "w">><<print $args[0]>><<run delete State.variables.args>><</widget>>',
                    [withoutFix, withoutFix],
                ],
                [
                    "a widget that deletes $args",
                    '<<widget "w">><<print $args[0]>><<run delete $args>><</widget>>',
                    [withoutFix, withoutFix],
                ],
                [
                    "a widget next to one that assigns $args a new value",
                    '<<widget "w">><<set $args to [5]>><</widget>><<widget "x">>$args<</widget>>',
                    [withoutFix, withFix],
                ],
                [
                    "an aliased state root",
                    '<<widget "w">><<script>>const v = State.variables; v.args[0];<</script>><</widget>>',
                    [withoutFix],
                ],
                [
                    "State.active.variables, since State.active.temporary doesn't exist",
                    '<<widget "w">><<run State.active.variables.args[0]>><</widget>>',
                    [withoutFix],
                ],
                [
                    "an alias of State.active",
                    '<<widget "w">><<script>>const m = State.active; m.variables.args[0];<</script>><</widget>>',
                    [withoutFix],
                ],
            ] as const) {
                it(`should ${expected.some((m) => m === withFix) ? "" : "not "}offer a fix in ${description}`, () => {
                    const errors = errorsFor(`${passage}\n`, "2.37.3");

                    expect(
                        errors.map((e) => [
                            e.message,
                            diagnosticFixes(e).preferredFix !== undefined,
                        ]),
                    ).to.eql(expected.map((m) => [m, m === withFix]));
                });
            }
        });

        describe("Setting methods newer than the format version in JavaScript", () => {
            it("should error on a too-new Setting call in a script passage", () => {
                const header = ":: Passage [script]\n";
                const passage = 'Setting.addValue("x", 1);\n';
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.36.1",
                };
                state.currentPassage = buildPassage({
                    label: "Passage",
                    isScript: true,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.code).to.equal("not-available-yet");
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.equal(
                    "`Setting.addValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                );
                expect(result.range).to.eql(Range.create(1, 8, 1, 16));
            });

            it("should error on a too-new Setting call in a <<script>> block", () => {
                const header = ":: Passage\n";
                const passage = '<<script>>Setting.getValue("x");<</script>>\n';
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.36.1",
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.code).to.equal("not-available-yet");
                expect(result.range).to.eql(Range.create(1, 18, 1, 26));
            });

            it("should not error on a Setting call without a format version", () => {
                const header = ":: Passage [script]\n";
                const passage = 'Setting.addValue("x", 1);\n';
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    label: "Passage",
                    isScript: true,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);

                expect(callbacks.errors).to.eql([]);
            });
        });

        describe("deprecated API calls in TwineScript", () => {
            const errorsFor = errorsInPassage;

            it("should warn on a deprecated method call in a <<run>> macro, tagged deprecated", () => {
                const errors = errorsFor(
                    "<<run Save.slots.save(0)>>\n",
                    "2.37.0",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("deprecated");
                expect(errors[0].severity).to.eql(DiagnosticSeverity.Warning);
                expect(errors[0].tags).to.eql([DiagnosticTag.Deprecated]);
                expect(errors[0].message).to.equal(
                    "`Save.slots.save` is deprecated as of SugarCube version 2.37.0; use `Save.browser.slot.save` instead",
                );
                expect(errors[0].range).to.eql(Range.create(1, 17, 1, 21));
            });

            it("should locate a deprecated method call after desugared text in the passage text", () => {
                const errors = errorsFor(
                    "<<set $x to $y and Save.slots.save(0)>>\n",
                    "2.37.0",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("deprecated");
                expect(errors[0].range).to.eql(Range.create(1, 30, 1, 34));
            });

            it("should warn on a deprecated property read in a <<print>> macro", () => {
                const errors = errorsFor("<<print Story.title>>\n", "2.37.0");

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("deprecated");
                expect(errors[0].tags).to.eql([DiagnosticTag.Deprecated]);
                expect(errors[0].message).to.equal(
                    "`Story.title` is deprecated as of SugarCube version 2.37.0; use `Story.name` instead",
                );
                expect(errors[0].range).to.eql(Range.create(1, 14, 1, 19));
            });

            it("should warn on a deprecated Passage object getter in a <<print>> macro", () => {
                const errors = errorsFor(
                    '<<print Story.get("A").title>>\n',
                    "2.37.0",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].message).to.equal(
                    "`<Passage>.title` is deprecated as of SugarCube version 2.37.0; use `<Passage>.name` instead",
                );
                expect(errors[0].range).to.eql(Range.create(1, 23, 1, 28));
            });

            it("should warn on an assignment to a deprecated Config setting in a <<set>> macro on the setting name", () => {
                const errors = errorsFor(
                    "<<set Config.saves.slots to 4>>\n",
                    "2.37.0",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("deprecated");
                expect(errors[0].tags).to.eql([DiagnosticTag.Deprecated]);
                expect(errors[0].range).to.eql(Range.create(1, 19, 1, 24));
            });

            it("should warn on an assignment to a deprecated Config setting in a <<run>> macro", () => {
                const errors = errorsFor(
                    "<<run Config.saves.slots = 4>>\n",
                    "2.37.0",
                );

                expect(errors.map((e) => e.code)).to.eql(["deprecated"]);
                expect(errors[0].range).to.eql(Range.create(1, 19, 1, 24));
            });

            it("should error on a read of a throwing Config setting in a <<print>> macro, untagged", () => {
                const errors = errorsFor(
                    "<<print Config.saves.slots>>\n",
                    "2.37.0",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("removed");
                expect(errors[0].severity).to.equal(DiagnosticSeverity.Error);
                expect(errors[0].tags).to.be.undefined;
                expect(errors[0].message).to.equal(
                    "`Config.saves.slots` can't be read as of SugarCube version 2.37.0; use `Config.saves.maxSlotSaves` instead",
                );
                expect(errors[0].range).to.eql(Range.create(1, 21, 1, 26));
            });
        });

        describe("Setting methods newer than the format version in TwineScript", () => {
            const errorsFor = errorsInPassage;

            it("should error on a built-in used through SugarCube that it doesn't export in a <<run>> macro", () => {
                const errors = errorsFor(
                    '<<run SugarCube.recall("k")>>\n',
                    "2.37.3",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-exported");
                expect(errors[0].severity).to.eql(DiagnosticSeverity.Error);
                expect(errors[0].range).to.eql(Range.create(1, 16, 1, 22));
            });

            it("should error on a too-new Setting call in a <<run>> macro", () => {
                const errors = errorsFor(
                    '<<run Setting.setValue("muted", true)>>\n',
                    "2.36.1",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].severity).to.eql(DiagnosticSeverity.Error);
                expect(errors[0].message).to.equal(
                    "`Setting.setValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                );
                expect(errors[0].range).to.eql(Range.create(1, 14, 1, 22));
            });

            it("should locate a too-new Setting call after desugared text in the passage text", () => {
                const errors = errorsFor(
                    '<<set $x to $y and Setting.getValue("volume")>>\n',
                    "2.36.1",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].range).to.eql(Range.create(1, 27, 1, 35));
            });

            it("should error on a too-new window.SugarCube.Setting call", () => {
                const errors = errorsFor(
                    '<<run window.SugarCube.Setting.setValue("muted", true)>>\n',
                    "2.36.1",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].range).to.eql(Range.create(1, 31, 1, 39));
            });

            it("should not error on a too-new call through a local binding that shadows Setting", () => {
                const errors = errorsFor(
                    '<<run ((Setting) => Setting.setValue("muted", true))(_s)>>\n',
                    "2.36.1",
                );

                expect(errors).to.eql([]);
            });

            it("should error on a too-new Setting call in a <<set>> to a temporary variable", () => {
                const errors = errorsFor(
                    '<<set _v to Setting.getValue("volume")>>\n',
                    "2.36.1",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].range).to.eql(Range.create(1, 20, 1, 28));
            });

            it("should error on a too-new SugarCube.Setting call", () => {
                const errors = errorsFor(
                    '<<set _v to SugarCube.Setting.getValue("volume")>>\n',
                    "2.36.1",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].range).to.eql(Range.create(1, 30, 1, 38));
            });

            it("should not error on a bare read of a too-new Setting method", () => {
                const errors = errorsFor(
                    "<<if Setting.addValue>>yes<</if>>\n",
                    "2.36.1",
                );

                expect(errors).to.eql([]);
            });

            it("should not error on an optional call of a too-new Setting method", () => {
                const errors = errorsFor(
                    '<<run Setting.addValue?.("x", 1)>>\n',
                    "2.36.1",
                );

                expect(errors).to.eql([]);
            });

            it("should not error on a Setting call at the version it was added in", () => {
                const errors = errorsFor(
                    '<<run Setting.setValue("muted", true)>>\n',
                    "2.37.0",
                );

                expect(errors).to.eql([]);
            });

            it("should not error on a Setting call without a format version", () => {
                const errors = errorsFor(
                    '<<run Setting.setValue("muted", true)>>\n',
                );

                expect(errors).to.eql([]);
            });

            it("should not error on a Setting call with an unparseable format version", () => {
                const errors = errorsFor(
                    '<<run Setting.setValue("muted", true)>>\n',
                    "not-a-version",
                );

                expect(errors).to.eql([]);
            });
        });

        describe("API-object methods newer than the format version", () => {
            // Errors from parsing a passage, after a `:: Passage` header line
            const errorsFor = (
                passage: string,
                formatVersion?: string,
                isScript = false,
            ) => {
                const header = isScript
                    ? ":: Passage [script]\n"
                    : ":: Passage\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                if (formatVersion !== undefined) {
                    state.storyFormat = { format: "SugarCube", formatVersion };
                }
                if (isScript) {
                    state.currentPassage = buildPassage({
                        label: "Passage",
                        isScript: true,
                    });
                }
                const parser = uut.getSugarCubeParser(undefined);
                parser?.parsePassageText(passage, header.length, state);
                return callbacks.errors;
            };

            it("should error on a too-new method in Story JavaScript", () => {
                const errors = errorsFor(
                    "Save.browser.slot.save(1);\n",
                    "2.36.1",
                    true,
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].severity).to.eql(DiagnosticSeverity.Error);
                expect(errors[0].message).to.equal(
                    "`Save.browser.slot.save` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                );
                expect(errors[0].range).to.eql(Range.create(1, 18, 1, 22));
            });

            it("should error on a too-new method in a <<run>> macro", () => {
                const errors = errorsFor(
                    "<<run Save.browser.slot.save(0)>>\n",
                    "2.36.1",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].message).to.equal(
                    "`Save.browser.slot.save` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                );
                expect(errors[0].range).to.eql(Range.create(1, 24, 1, 28));
            });

            it("should locate a too-new method after desugared text in the passage text", () => {
                const errors = errorsFor(
                    "<<set $x to $y and Story.filter(f)>>\n",
                    "2.36.1",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].range).to.eql(Range.create(1, 25, 1, 31));
            });

            it("should not error on a too-new method that an optional chain guards in a <<run>> macro", () => {
                const errors = errorsFor(
                    "<<run Save.browser?.slot.save(0)>>\n",
                    "2.36.1",
                );

                expect(errors).to.eql([]);
            });

            it("should error on a too-new method that an optional chain doesn't guard in a <<run>> macro", () => {
                const errors = errorsFor(
                    "<<run State.metadata?.entries()>>\n",
                    "2.35.0",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].message).to.equal(
                    "`State.metadata.entries` isn't available until SugarCube version 2.36.0 but your StoryFormat version is 2.35.0",
                );
                // `entries` is at 22-29
                expect(errors[0].range).to.eql(Range.create(1, 22, 1, 29));
            });

            it("should not error on a too-new method without a format version", () => {
                const errors = errorsFor("<<run Save.browser.slot.save(0)>>\n");

                expect(errors).to.eql([]);
            });

            it("should error on a too-new global function in Story JavaScript", () => {
                const errors = errorsFor(
                    'let a = triggerEvent("x");\n',
                    "2.36.1",
                    true,
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].severity).to.eql(DiagnosticSeverity.Error);
                expect(errors[0].message).to.equal(
                    "`triggerEvent` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                );
                expect(errors[0].range).to.eql(Range.create(1, 8, 1, 20));
            });

            it("should error on a too-new global function in an <<if>> macro", () => {
                const errors = errorsFor(
                    '<<if $x is 1 and hasVisited("p")>><</if>>\n',
                    "2.6.0",
                );

                expect(errors.length).to.equal(1);
                expect(errors[0].code).to.equal("not-available-yet");
                expect(errors[0].message).to.equal(
                    "`hasVisited` isn't available until SugarCube version 2.7.0 but your StoryFormat version is 2.6.0",
                );
                expect(errors[0].range).to.eql(Range.create(1, 17, 1, 27));
            });
        });

        describe("macros", () => {
            it("should error on a macro when the story format's version is earlier than when the macro was added to SugarCube", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<testy>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.1",
                };
                const macro = buildMacroInfo({
                    name: "testy",
                });
                macro.since = "2.1.1";
                const parser = uut.getSugarCubeParser("2.1", {
                    allMacros: () => {
                        return { testy: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.code).to.equal("not-available-yet");
                expect(result.message).to.include(
                    "`testy` isn't available until SugarCube version 2.1.1 but your StoryFormat version is 2.1",
                );
                expect(result.range).to.eql(Range.create(1, 10, 1, 19));
            });

            it("should error on a macro when the story format's version is later than when the macro was removed from SugarCube", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<testy>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.1",
                };
                const macro = buildMacroInfo({
                    name: "testy",
                });
                macro.removed = "2.1";
                const parser = uut.getSugarCubeParser("2.1", {
                    allMacros: () => {
                        return { testy: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    "`testy` was removed in SugarCube version 2.1 and your StoryFormat version is 2.1",
                );
                expect(result.range).to.eql(Range.create(1, 10, 1, 19));
            });

            it("should error on a macro inside a link setter", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: [[passage][<<testy>>]]\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfo({
                    name: "testy",
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { testy: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                // The link hides the macro, so it's also a syntax error in
                // the setter
                const [result, syntaxError] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(2);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.message).to.include(
                    "Macros aren't evaluated inside link setters",
                );
                expect(result.range).to.eql(Range.create(1, 21, 1, 30));
                expect(syntaxError.message).to.equal("Unexpected token '<'");
            });

            // The body boundary table checks each hidden macro's message and range
            it("should warn on a hidden macro with the hidden-macro code", () => {
                const header = ":: Passage\n";
                const passage = '<a title="<<print $x>>">y</a>';
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser("2.37.3");

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.code).to.equal("hidden-macro");
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
            });

            it("should error on a closing macro that isn't a container", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <</testy>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfo({
                    name: "testy",
                    container: false,
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { testy: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    "<<testy>> macro isn't a container and so doesn't have a closing macro",
                );
                expect(result.range).to.eql(Range.create(1, 10, 1, 20));
            });

            it("should error on a container macro that's missing its closing macro", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<testy>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfo({
                    name: "testy",
                    container: true,
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { testy: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    "Closing macro <</testy>> not found",
                );
                expect(result.range).to.eql(Range.create(1, 10, 1, 19));
            });

            it("should warn on a container macro whose closing macro uses the alternate 'end' format", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <<testy>><<endtesty>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfo({
                    name: "testy",
                    container: true,
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { testy: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.message).to.include(
                    "<<endtesty>> is deprecated; use <</testy>> instead",
                );
                expect(result.range).to.eql(Range.create(1, 21, 1, 29));
            });

            it("should warn on each tag of <<silently>> at SugarCube 2.37.0, naming <<silent>>, tagged deprecated", () => {
                const errors = errorsInPassage(
                    "<<silently>>x<</silently>>\n",
                    "2.37.0",
                );

                expect(errors.map((e) => e.code)).to.eql([
                    "deprecated",
                    "deprecated",
                ]);
                expect(errors.map((e) => e.tags)).to.eql([
                    [DiagnosticTag.Deprecated],
                    [DiagnosticTag.Deprecated],
                ]);
                expect(errors.map((e) => e.message)).to.eql([
                    "`<<silently>>` is deprecated as of SugarCube version 2.37.0; use `<<silent>>` instead",
                    "`<<silently>>` is deprecated as of SugarCube version 2.37.0; use `<<silent>>` instead",
                ]);
                expect(errors.map((e) => e.range)).to.eql([
                    Range.create(1, 2, 1, 10),
                    Range.create(1, 16, 1, 24),
                ]);
            });

            it("should offer a preferred fix on each tag of <<silently>> that renames it to <<silent>>", () => {
                const errors = errorsInPassage(
                    "<<silently>>x<</silently>>\n",
                    "2.37.3",
                );

                expect(errors.map((e) => diagnosticFixes(e))).to.eql([
                    {
                        preferredFix: {
                            title: "Replace `<<silently>>` with `<<silent>>`",
                            edit: {
                                range: Range.create(1, 2, 1, 10),
                                newText: "silent",
                            },
                        },
                    },
                    {
                        preferredFix: {
                            title: "Replace `<<silently>>` with `<<silent>>`",
                            edit: {
                                range: Range.create(1, 16, 1, 24),
                                newText: "silent",
                            },
                        },
                    },
                ]);
            });

            const silently =
                "`<<silently>>` is deprecated as of SugarCube version 2.37.0; use `<<silent>>` instead";
            const closer =
                "<<endsilently>> is deprecated; use <</silently>> instead";
            for (const [passage, formatVersion, messages, fixCount] of [
                ["<<silently>>x<</silently>>", "2.36.1", [], 0],
                ["<<silently>>x<</silently>>", undefined, [], 0],
                [
                    "<<silently>>x<<endsilently>>",
                    "2.37.3",
                    [silently, closer],
                    1,
                ],
                [
                    '<<actions "A">>',
                    "2.37.3",
                    [
                        "`<<actions>>` is deprecated as of SugarCube version 2.37.0",
                    ],
                    0,
                ],
                [
                    '<<choice "A">>',
                    "2.37.3",
                    [
                        "`<<choice>>` is deprecated as of SugarCube version 2.37.0",
                    ],
                    0,
                ],
            ] as const) {
                it(`should report ${messages.length} deprecation(s) with ${fixCount} fix(es) for ${passage} at version ${formatVersion}`, () => {
                    const errors = errorsInPassage(
                        `${passage}\n`,
                        formatVersion,
                    );

                    expect(errors.map((e) => e.message)).to.eql(messages);
                    expect(
                        errors.filter(
                            (e) =>
                                diagnosticFixes(e).preferredFix !== undefined,
                        ).length,
                    ).to.equal(fixCount);
                });
            }

            for (const [description, definition, version, messages] of [
                [
                    "no suggestions",
                    "deprecated: true",
                    "2.37.3",
                    ["`<<testy>>` is deprecated"],
                ],
                [
                    "no suggestions and no format version",
                    "deprecated: true",
                    undefined,
                    ["`<<testy>>` is deprecated"],
                ],
                [
                    "suggestions",
                    'deprecated: true\n            deprecatedSuggestions: ["newA", "newB"]',
                    "2.37.3",
                    [
                        "`<<testy>>` is deprecated; use `<<newA>>` or `<<newB>>` instead",
                    ],
                ],
                [
                    "suggestions that aren't all strings",
                    'deprecated: true\n            deprecatedSuggestions: ["newA", 3, null]',
                    "2.37.3",
                    ["`<<testy>>` is deprecated; use `<<newA>>` instead"],
                ],
                [
                    "suggestions but not deprecated",
                    'deprecated: false\n            deprecatedSuggestions: ["newA"]',
                    "2.37.3",
                    [],
                ],
                [
                    "suggestions but no deprecated field",
                    'deprecatedSuggestions: ["newA"]',
                    "2.37.3",
                    [],
                ],
            ] as const) {
                it(`should report deprecation of a custom T3LT macro with ${description}, offering no fix`, () => {
                    const yaml = `sugarcube-2:\n    macros:\n        testy:\n            ${definition}\n`;
                    const [macro] =
                        tweeConfigFileToMacrosAndEnums(yaml, true)
                            .macrosAndEnums?.macros ?? [];

                    const errors = errorsInPassage(
                        "A macro: <<testy>>.\n",
                        version,
                        undefined,
                        { testy: macro },
                    );

                    expect(errors.map((e) => e.message)).to.eql(messages);
                    expect(errors.map((e) => diagnosticFixes(e))).to.eql(
                        messages.map(() => ({})),
                    );
                });
            }

            it("should put the closer warning on <<endsilently>>'s name, where its strikethrough is", () => {
                const header = ":: Passage\n";
                const passage = "<<silently>>x<<endsilently>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.37.3",
                };
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);

                expect(
                    callbacks.tokens.map((t) => [
                        t.char,
                        t.length,
                        t.tokenModifiers,
                    ]),
                ).to.eql([
                    [2, 8, [ETokenModifier.deprecated]],
                    [15, 11, [ETokenModifier.deprecated]],
                ]);
                expect(callbacks.errors.map((e) => e.range)).to.eql([
                    Range.create(1, 2, 1, 10),
                    Range.create(1, 15, 1, 26),
                ]);
            });

            it("should span the whole name of a deprecated macro whose name starts with end", () => {
                const macro = buildMacroInfo({ name: "endtesty" });
                macro.deprecated = true;

                const errors = errorsInPassage(
                    "<<endtesty>>\n",
                    "2.37.3",
                    undefined,
                    { endtesty: macro },
                );

                expect(errors.map((e) => e.range)).to.eql([
                    Range.create(1, 2, 1, 10),
                ]);
            });

            it("should not warn on a deprecated macro when the deprecated code is disabled", () => {
                const header = ":: Passage\n";
                const passage = "<<silently>>x<</silently>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                state.storyFormat = {
                    format: "SugarCube",
                    formatVersion: "2.37.3",
                };
                state.currentPassageDisabledDiagnostics = new Set([
                    "deprecated",
                ]);
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);

                expect(callbacks.errors).to.be.empty;
            });

            it("should error on a container macro that's missing its opening macro", () => {
                const header = ":: Passage\n";
                const passage = "Let's go: <</testy>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macro = buildMacroInfo({
                    name: "testy",
                    container: true,
                });
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { testy: macro };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    "Opening macro <<testy>> not found",
                );
                expect(result.range).to.eql(Range.create(1, 10, 1, 20));
            });

            it("should error on a child macro that isn't contained in its required parent", () => {
                const header = ":: Passage\n";
                const passage =
                    "Let's go: <<a>>\n<<b>>\n<<b>>\n<</a>>\n<<b>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macroA = buildMacroInfo({
                    name: "a",
                    container: true,
                });
                const macroB = buildMacroInfo({ name: "b" });
                macroB.parents = [{ name: "a", max: 2 }];
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macroA, b: macroB };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include("Must be inside <<a>> macro");
                expect(result.range).to.eql(Range.create(5, 0, 5, 5));
            });

            it("should error on a container macro that has too many children", () => {
                const header = ":: Passage\n";
                const passage =
                    "Let's go: <<a>>\n<<b>>\n<<b>>\n<<b>>\n<</a>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macroA = buildMacroInfo({
                    name: "a",
                    container: true,
                });
                const macroB = buildMacroInfo({ name: "b" });
                macroB.parents = [{ name: "a", max: 2 }];
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macroA, b: macroB };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    "Child macro <<b>> can be used at most 2 times",
                );
                expect(result.range).to.eql(Range.create(4, 0, 4, 5));
            });

            it("should not error on a nested container macro that has just enough children", () => {
                const header = ":: Passage\n";
                const passage =
                    "Let's go: <<a>>\n<<b>>\n<<a>>\n<<b>>\n<</a>>\n<</a>>\n" +
                    "<<a>>\n<<a>>\n<<b>>\n<</a>>\n<<b>>\n<</a>>\n";
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const macroA = buildMacroInfo({
                    name: "a",
                    container: true,
                });
                const macroB = buildMacroInfo({ name: "b" });
                macroB.parents = [{ name: "a", max: 1 }];
                const parser = uut.getSugarCubeParser(undefined, {
                    allMacros: () => {
                        return { a: macroA, b: macroB };
                    },
                    allMacroEnums: () => {
                        return {};
                    },
                });

                parser?.parsePassageText(passage, header.length, state);
                const result = callbacks.errors;

                expect(result).to.be.empty;
            });

            describe("macro arguments", () => {
                it("should raise an error on a malformed string", () => {
                    const header = ":: Passage\n";
                    const passage = "Let's go: <<a 'unterminated>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const parser = uut.getSugarCubeParser(undefined);

                    parser?.parsePassageText(passage, header.length, state);
                    const [result] = callbacks.errors;

                    expect(callbacks.errors.length).to.equal(1);
                    expect(result.severity).to.eql(DiagnosticSeverity.Error);
                    expect(result.message).to.include(
                        "Unable to parse macro argument: unterminated single quoted string",
                    );
                    expect(result.range).to.eql(Range.create(1, 14, 1, 27));
                });

                it("should not error on an array argument", () => {
                    const header = ":: Passage\n";
                    const passage = "Let's go: <<a [1, 2, 3]>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const parser = uut.getSugarCubeParser(undefined);

                    parser?.parsePassageText(passage, header.length, state);
                    const result = callbacks.errors;

                    expect(result).to.be.empty;
                });

                it("should not error on an object argument", () => {
                    const header = ":: Passage\n";
                    const passage = "Let's go: <<a {1: 2, 3: 4}>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const parser = uut.getSugarCubeParser(undefined);

                    parser?.parsePassageText(passage, header.length, state);
                    const result = callbacks.errors;

                    expect(result).to.be.empty;
                });

                it("should raise a warning for no arguments to a macro that expects them", () => {
                    const header = ":: Passage\n";
                    const passage = "Let's go: <<a>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const macro = buildMacroInfo({ name: "a" });
                    macro.arguments = true;
                    const parser = uut.getSugarCubeParser(undefined, {
                        allMacros: () => {
                            return { a: macro };
                        },
                        allMacroEnums: () => {
                            return {};
                        },
                    });

                    parser?.parsePassageText(passage, header.length, state);
                    const [result] = callbacks.errors;

                    expect(callbacks.errors.length).to.equal(1);
                    expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                    expect(result.message).to.include("Expected arguments");
                    expect(result.range).to.eql(Range.create(1, 12, 1, 13));
                });

                it("should raise a warning for arguments to a macro that doesn't take them", () => {
                    const header = ":: Passage\n";
                    const passage = "Let's go: <<a testy whoops = 7>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const macro = buildMacroInfo({ name: "a" });
                    macro.arguments = false;
                    const parser = uut.getSugarCubeParser(undefined, {
                        allMacros: () => {
                            return { a: macro };
                        },
                        allMacroEnums: () => {
                            return {};
                        },
                    });

                    parser?.parsePassageText(passage, header.length, state);
                    const [result] = callbacks.errors;

                    expect(callbacks.errors.length).to.equal(1);
                    expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                    expect(result.message).to.include("Expected no arguments");
                    expect(result.range).to.eql(Range.create(1, 14, 1, 30));
                });

                it("should do nothing for a macro whose arguments are undefined", () => {
                    const header = ":: Passage\n";
                    const passage = "Let's go: <<a [no error here]>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const macro = buildMacroInfo({ name: "a" });
                    macro.arguments = undefined;
                    const parser = uut.getSugarCubeParser(undefined, {
                        allMacros: () => {
                            return { a: macro };
                        },
                        allMacroEnums: () => {
                            return {};
                        },
                    });

                    parser?.parsePassageText(passage, header.length, state);
                    const result = callbacks.errors;

                    expect(result).to.be.empty;
                });

                it("should not error on link values", () => {
                    const header = ":: Passage\n";
                    const passage =
                        "Let's go: <<a [[Passage Name<-Display text][$testy to 7]]>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const macro = buildMacroInfoWithArgs({
                        name: "a",
                        args: ["link"],
                    });
                    const parser = uut.getSugarCubeParser(undefined, {
                        allMacros: () => {
                            return { a: macro };
                        },
                        allMacroEnums: () => {
                            return {};
                        },
                    });

                    parser?.parsePassageText(passage, header.length, state);
                    const results = callbacks.errors;

                    expect(results).to.be.empty;
                });

                it("should raise an error for a non-boolean argument to a macro that takes a boolean", () => {
                    const header = ":: Passage\n";
                    const passage = "Let's go: <<a 1>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const macro = buildMacroInfoWithArgs({
                        name: "a",
                        args: ["boolean"],
                    });
                    const parser = uut.getSugarCubeParser(undefined, {
                        allMacros: () => {
                            return { a: macro };
                        },
                        allMacroEnums: () => {
                            return {};
                        },
                    });

                    parser?.parsePassageText(passage, header.length, state);
                    const [result] = callbacks.errors;

                    expect(callbacks.errors.length).to.equal(1);
                    expect(result.severity).to.eql(DiagnosticSeverity.Error);
                    expect(result.message).to.include(
                        "Argument is not a boolean",
                    );
                    expect(result.range).to.eql(Range.create(1, 14, 1, 15));
                });

                it("should not raise an error for a closing tag of a container macro that takes an argument", () => {
                    const header = ":: Passage\n";
                    const passage = "Let's go: <<a 1>><</a>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const macro = buildMacroInfoWithArgs({
                        name: "a",
                        container: true,
                        args: ["number"],
                    });
                    const parser = uut.getSugarCubeParser(undefined, {
                        allMacros: () => {
                            return { a: macro };
                        },
                        allMacroEnums: () => {
                            return {};
                        },
                    });

                    parser?.parsePassageText(passage, header.length, state);
                    const result = callbacks.errors;

                    expect(result).to.be.empty;
                });

                it("should raise a warning for a closing macro with any arguments", () => {
                    const header = ":: Passage\n";
                    const passage = "Let's go: <<a 1>><</a flooby>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const macro = buildMacroInfoWithArgs({
                        name: "a",
                        container: true,
                        args: ["number"],
                    });
                    const parser = uut.getSugarCubeParser(undefined, {
                        allMacros: () => {
                            return { a: macro };
                        },
                        allMacroEnums: () => {
                            return {};
                        },
                    });

                    parser?.parsePassageText(passage, header.length, state);
                    const [result] = callbacks.errors;

                    expect(callbacks.errors.length).to.equal(1);
                    expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                    expect(result.message).to.include(
                        "Closing macros don't take arguments",
                    );
                    expect(result.range).to.eql(Range.create(1, 22, 1, 28));
                });

                // Receiver text, then the quote fix's and the back-tick fix's
                // replacements (or undefined for no such fix, or null for no
                // warning)
                const receiverFixCases: [
                    string,
                    string | undefined | null,
                    string | undefined | null,
                ][] = [
                    ["$testy", '"$testy"', "`$testy`"],
                    ["$a.b", '"$a.b"', "`$a.b`"],
                    ["$a[0]", '"$a[0]"', "`$a[0]`"],
                    ["$a[$i]", '"$a[$i]"', "`$a[$i]`"],
                    ["_t", '"_t"', "`_t`"],
                    ["$$v", '"$$v"', "`$$v`"],
                    ['$a["b"]', `'$a["b"]'`, '`$a["b"]`'],
                    [`$a["b"]['c']`, undefined, `\`$a["b"]['c']\``],
                    ["setup.x", undefined, "`setup.x`"],
                    ["settings.x", undefined, "`settings.x`"],
                    ["setup[0]", undefined, "`setup[0]`"],
                    ["$x+1", undefined, "`$x+1`"],
                    ["$f()", undefined, "`$f()`"],
                    ["$a[`k`]", '"$a[`k`]"', undefined],
                    ["setupx", undefined, undefined],
                    ["foo", undefined, undefined],
                    ["5", undefined, undefined],
                    ["`$testy`", null, null],
                    ['"$testy"', null, null],
                ];
                for (const [receiver, quoted, backTicked] of receiverFixCases) {
                    const outcome =
                        quoted === null
                            ? "not warn"
                            : `offer the fixes ${quoted ?? "(no quote)"} and ${backTicked ?? "(no back-ticks)"}`;
                    it(`should ${outcome} for the receiver ${receiver}`, () => {
                        const header = ":: Passage\n";
                        const passage = `Let's go: <<a bare ${receiver}>>\n`;
                        const callbacks = new MockCallbacks();
                        const state = buildParsingState({
                            content: header + passage,
                            callbacks: callbacks,
                        });
                        const macro = buildMacroInfoWithArgs({
                            name: "a",
                            args: ["bareword &+ receiver"],
                        });
                        const parser = uut.getSugarCubeParser(undefined, {
                            allMacros: () => {
                                return { a: macro };
                            },
                            allMacroEnums: () => {
                                return {};
                            },
                        });

                        parser?.parsePassageText(passage, header.length, state);
                        const result = callbacks.errors.find(
                            (e) => e.code === "unquoted-receiver",
                        );

                        if (quoted === null) {
                            expect(result).to.be.undefined;
                            return;
                        }
                        const range = Range.create(
                            1,
                            19,
                            1,
                            19 + receiver.length,
                        );
                        // Receivers SugarCube can't evaluate also get an
                        // invalid-argument error, so count only this warning
                        expect(
                            callbacks.errors.filter(
                                (e) => e.code === "unquoted-receiver",
                            ).length,
                        ).to.equal(1);
                        expect(result?.severity).to.equal(
                            DiagnosticSeverity.Warning,
                        );
                        expect(result?.range).to.eql(range);
                        // Suggest only the fixes offered
                        const quoteSuggestion =
                            quoted === undefined ? "" : `, like ${quoted}`;
                        const backTickSuggestion =
                            backTicked === undefined
                                ? ""
                                : `. If you mean for ${receiver}'s value to be the variable's name, ` +
                                  `surround it with back-ticks: ${backTicked}`;
                        expect(result?.message).to.equal(
                            `Receivers take a variable's name as a quoted string${quoteSuggestion}${backTickSuggestion}`,
                        );
                        const fixes =
                            result === undefined
                                ? undefined
                                : diagnosticFixes(result);
                        expect(fixes?.preferredFix).to.eql(
                            quoted === undefined
                                ? undefined
                                : {
                                      title: `Quote as \`${quoted}\``,
                                      edit: { range, newText: quoted },
                                  },
                        );
                        expect(fixes?.otherFixes).to.eql(
                            backTicked === undefined
                                ? undefined
                                : [
                                      {
                                          title: `Wrap \`${receiver}\` in back-ticks`,
                                          edit: { range, newText: backTicked },
                                      },
                                  ],
                        );
                    });
                }

                it("should not error on link values", () => {
                    const header = ":: Passage\n";
                    const passage =
                        "Let's go: <<a [[Passage Name<-Display text][$testy to 7]]>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const macro = buildMacroInfoWithArgs({
                        name: "a",
                        args: ["link"],
                    });
                    const parser = uut.getSugarCubeParser(undefined, {
                        allMacros: () => {
                            return { a: macro };
                        },
                        allMacroEnums: () => {
                            return {};
                        },
                    });

                    parser?.parsePassageText(passage, header.length, state);
                    const results = callbacks.errors;

                    expect(results).to.be.empty;
                });

                it("should warn on linkNoSetter values with a setter", () => {
                    const header = ":: Passage\n";
                    const passage =
                        "Let's go: <<a [[Passage Name<-Display text][$testy to 7]]>>\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + passage,
                        callbacks: callbacks,
                    });
                    const macro = buildMacroInfoWithArgs({
                        name: "a",
                        args: ["linkNoSetter"],
                    });
                    const parser = uut.getSugarCubeParser(undefined, {
                        allMacros: () => {
                            return { a: macro };
                        },
                        allMacroEnums: () => {
                            return {};
                        },
                    });

                    parser?.parsePassageText(passage, header.length, state);
                    const [result] = callbacks.errors;

                    expect(callbacks.errors.length).to.equal(1);
                    expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                    expect(result.message).to.include(
                        "Argument is a link, but does not allow setter syntax",
                    );
                    expect(result.range).to.eql(Range.create(1, 14, 1, 57));
                });
            });
        });

        describe("html and svg attributes", () => {
            it("should error on an HTML tag with both data-passage and href attributes", () => {
                const header = ":: Passage\n";
                const passage =
                    "Some content.\n" +
                    'This is no good: <a href="https://tech.omfg" data-passage = "OtherPassage">.\n';
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    `Both "data-passage" and "href" attributes aren't allowed`,
                );
                expect(result.range).to.eql(Range.create(2, 45, 2, 57));
            });

            it("should error on an HTML tag whose data-setter attribute has an @ evaluation directive", () => {
                const header = ":: Passage\n";
                const passage =
                    "Some content.\n" +
                    'This is no good: <a @data-setter = "_id to 7">.\n';
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    `"data-setter" can't have an evaluation directive`,
                );
                expect(result.range).to.eql(Range.create(2, 20, 2, 21));
            });

            it("should error on an HTML tag whose data-setter attribute has an sc-eval evaluation directive", () => {
                const header = ":: Passage\n";
                const passage =
                    "Some content.\n" +
                    'This is no good: <a sc-eval:data-setter = "_id to 7">.\n';
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: header + passage,
                    callbacks: callbacks,
                });
                const parser = uut.getSugarCubeParser(undefined);

                parser?.parsePassageText(passage, header.length, state);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    `"data-setter" can't have an evaluation directive`,
                );
                expect(result.range).to.eql(Range.create(2, 20, 2, 28));
            });

            // The browser lowercases attribute names, so SugarCube honors any case
            for (const [text, message, flagged] of [
                [
                    '<a DATA-PASSAGE="Next" HREF="x">go</a>',
                    `Both "data-passage" and "href" attributes aren't allowed`,
                    "DATA-PASSAGE",
                ],
                [
                    '<a data-passage="Next" @DATA-SETTER="$x to 1">go</a>',
                    `"data-setter" can't have an evaluation directive`,
                    "@",
                ],
            ] as const) {
                it(`should error on ${JSON.stringify(flagged)} in ${JSON.stringify(text)}`, () => {
                    const header = ":: Passage\n";
                    const callbacks = new MockCallbacks();
                    const state = buildParsingState({
                        content: header + text,
                        callbacks: callbacks,
                    });
                    const parser = uut.getSugarCubeParser(undefined);

                    parser?.parsePassageText(text, header.length, state);
                    const [result] = callbacks.errors;

                    const at = text.indexOf(flagged);
                    expect(callbacks.errors.length).to.equal(1);
                    expect(result.severity).to.eql(DiagnosticSeverity.Error);
                    expect(result.message).to.include(message);
                    expect(result.range).to.eql(
                        Range.create(1, at, 1, at + flagged.length),
                    );
                });
            }
        });
    });
});
