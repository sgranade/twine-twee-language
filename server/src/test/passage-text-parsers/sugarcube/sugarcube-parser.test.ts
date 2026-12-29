import "mocha";
import { expect } from "chai";
import {
    Diagnostic,
    DiagnosticSeverity,
    DiagnosticTag,
    Location,
    Range,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { diagnosticFixes } from "../../../diagnostics";
import { doValidation } from "../../../embedded-languages";
import { parse } from "../../../parser";
import { ParseLevel } from "../../../parser-types";
import { ProjSymbol, TwineSymbolKind } from "../../../project-index";
import {
    ETokenModifier,
    ETokenType,
    SemanticToken,
} from "../../../semantic-tokens";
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

/**
 * Parse the text of a passage that has no name or tags in its parsing state,
 * unless it's a script passage.
 *
 * @param passage Text to parse. It starts on line 1, after a header line.
 * @returns The callbacks and document, and the callbacks' results as strings:
 *   - `references`: `contents@line:start-end Kind`, then any other properties
 *   - `nonMacroReferences`: `references` without the macros'
 *   - `tokens`: `text@line:start type`, then any modifiers
 *   - `errors`: `Severity@line:start-end code: message`, with any tags after
 *     the code
 */
function parsePassage(
    passage: string,
    {
        formatVersion,
        macros,
        isScript = false,
        callbacks = new MockCallbacks(),
    }: {
        formatVersion?: string;
        /** Replaces the built-in macros. */
        macros?: MacroInfo[];
        isScript?: boolean;
        callbacks?: BaseMockCallbacks;
    } = {},
) {
    const header = isScript ? ":: Passage [script]\n" : ":: Passage\n";
    const state = buildParsingState({ content: header + passage, callbacks });
    if (formatVersion !== undefined) {
        state.storyFormat = { format: "SugarCube", formatVersion };
    }
    if (isScript) state.currentPassage = buildPassage({ isScript });
    const parser = uut.getSugarCubeParser(
        formatVersion,
        macros && {
            allMacros: () => Object.fromEntries(macros.map((m) => [m.name, m])),
            allMacroEnums: () => ({}),
        },
    );
    parser?.parsePassageText(passage, header.length, state);

    const document = state.textDocument;
    return {
        callbacks,
        document,
        references: callbacks.references.map(describeReference),
        nonMacroReferences: callbacks.references
            .filter((r) => !isMacro(r))
            .map(describeReference),
        tokens: callbacks.tokens.map((t) => describeToken(t, document)),
        errors: callbacks.errors.map(describeError),
    };
}

/**
 * Parse a whole document as a SugarCube story's, including its passage headers.
 *
 * @param content Document text.
 * @param formatVersion SugarCube version. If undefined, the story format is
 * unknown.
 */
function parseDocument(content: string, formatVersion?: string) {
    const callbacks = new MockCallbacks();
    const document = buildDocument({ content });
    parse(
        document,
        callbacks,
        ParseLevel.Full,
        formatVersion === undefined
            ? undefined
            : { format: "SugarCube", formatVersion },
        () => uut.getSugarCubeParser(formatVersion),
    );
    return { callbacks, document };
}

function isMacro({ kind }: ProjSymbol): boolean {
    return (
        kind === OSugarCubeSymbolKind.KnownMacro ||
        kind === OSugarCubeSymbolKind.StoryMacro
    );
}

function nameOf(names: Record<string, unknown>, value: unknown): string {
    return Object.keys(names).find((k) => names[k] === value) ?? `${value}`;
}

function describeRange({ start, end }: Range): string {
    const endLine = end.line === start.line ? "" : `${end.line}:`;
    return `${start.line}:${start.character}-${endLine}${end.character}`;
}

function describeReference(reference: ProjSymbol): string {
    const { contents, location, kind, ...rest } = reference;
    expect(location.uri).to.equal("fake-uri");
    return [
        `${contents}@${describeRange(location.range)}`,
        nameOf({ ...TwineSymbolKind, ...OSugarCubeSymbolKind }, kind),
        ...Object.entries(rest).map(([k, v]) => (v === true ? k : `${k}=${v}`)),
    ].join(" ");
}

function describeToken(token: SemanticToken, document: TextDocument): string {
    const { line, char, length, tokenType, tokenModifiers } = token;
    const text = document.getText(
        Range.create(line, char, line, char + length),
    );
    // A token that runs past the end of its line would lose text here
    expect(text.length).to.equal(length);
    return [
        `${text}@${line}:${char}`,
        nameOf(ETokenType, tokenType),
        ...tokenModifiers.map((m) => nameOf(ETokenModifier, m)),
    ].join(" ");
}

function describeError(error: Diagnostic): string {
    const { severity, range, code, message, tags = [] } = error;
    return (
        [
            `${nameOf(DiagnosticSeverity, severity)}@${describeRange(range)}`,
            code,
            ...tags.map((t) => `[${nameOf(DiagnosticTag, t)}]`),
        ].join(" ") + `: ${message}`
    );
}

describe("SugarCube Parser", () => {
    describe("special passages", () => {
        it("should create an embedded css document for a stylesheet-tagged passage", () => {
            const { callbacks } = parseDocument(
                ":: Passage [stylesheet]\nContents!\n",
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
                const { callbacks } = parseDocument(
                    ":: Passage [stylesheet]\n" + passage,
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
                const { callbacks } = parseDocument(
                    `:: ${header}\n<<set $zz to 1>>[[Nope]] ?tmpl <<if>>\n`,
                    "2.37.3",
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
                const start = `:: ${header}\n`.length;
                const { callbacks, document } = parseDocument(
                    `:: ${header}\n${passage}`,
                    version ?? "2.37.3",
                );
                const found = callbacks.references.filter(
                    (r) => r.kind !== TwineSymbolKind.Tag,
                );

                expect(
                    found.map((r) => {
                        const { range } = r.location;
                        const text = document.getText(range);
                        return (
                            `${r.contents}@${document.offsetAt(range.start) - start}` +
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
                const { callbacks } = parseDocument(
                    `:: Parked [${tags}]\nState.variables.zz = 1;\n`,
                );

                expect(
                    callbacks.references.some((r) => r.contents === "$zz"),
                ).to.equal(isIndexed);
            });
        }

        it("should not create an embedded html document on a Twine.audio tagged passage with no format version", () => {
            const { callbacks } = parseDocument(
                ":: Passage [Twine.audio]\nStuff\n",
            );

            expect(callbacks.embeddedDocuments).to.be.empty;
            expect(callbacks.errors).to.be.empty;
        });

        it("should create an embedded deferred JavaScript document for a script-tagged passage", () => {
            const passage = "\n var1['prop'] = { other: 1}\n";

            const { embeddedDocuments } = parsePassage(passage, {
                isScript: true,
            }).callbacks;
            const [result] = embeddedDocuments;

            expect(embeddedDocuments.length).to.equal(1);
            expect(result.document.getText()).to.eql(passage);
            expect(result.document.languageId).to.eql("javascript");
            expect(result.range).to.eql(Range.create(1, 0, 3, 0));
            expect(result.deferToStoryFormat).to.be.true;
            expect(result.isPassage).to.be.false;
        });

        for (const [title, passage, references] of [
            [
                "should parse variables in a script passage",
                "\n State.variables.var1.prop = { other: 1}\n",
                [
                    "$var1@2:17-21 Variable sigilOutsideRange",
                    "$var1.prop@2:22-26 PropertySet",
                    "$var1.prop.other@2:31-36 PropertySet",
                ],
            ],
            [
                "should not treat browser, jQuery globals, or bare names as variables in a script passage",
                "\nlocation.reload(); $('#x').hide(); jQuery.fx.off = v;\n",
                [],
            ],
            [
                "should parse variables that include line continuations in a script passage",
                "\n State.variables.var1 = 'Example string\\\nwith line continuation and break'; State.variables.var2 = 1\n",
                [
                    "$var1@2:17-21 VariableSet sigilOutsideRange",
                    "$var2@3:51-55 VariableSet sigilOutsideRange",
                ],
            ],
            [
                "should capture bare and property assignments as writes in a script passage",
                "\n State.variables.a = 1; State.variables.b.c = 2\n",
                [
                    "$a@2:17-18 VariableSet sigilOutsideRange",
                    "$b@2:40-41 Variable sigilOutsideRange",
                    "$b.c@2:42-43 PropertySet",
                ],
            ],
            [
                "should capture State.temporary variables in a script passage",
                "\n State.temporary.var.prop = 1\n",
                [
                    "_var@2:17-20 Variable sigilOutsideRange",
                    "_var.prop@2:21-25 PropertySet",
                ],
            ],
        ] as [string, string, string[]][]) {
            it(title, () => {
                expect(
                    parsePassage(passage, { isScript: true }).references,
                ).to.eql(references);
            });
        }

        it("should not treat SugarCube's built-in functions as variables in a script passage", () => {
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

            expect(parsePassage(passage, { isScript: true }).references).to.eql(
                [],
            );
        });

        it("should capture semantic tokens that include line continuations in a script passage", () => {
            const passage =
                "\n var1 = { first: 'Example string\\\nwith line continuation and break'}\n";

            const { tokens } = parsePassage(passage, { isScript: true });

            // The string is broken into two single-line semantic tokens
            expect(tokens).to.eql([
                "var1@2:1 variable",
                "=@2:6 operator",
                "first@2:10 property",
                "'Example string\\@2:17 string",
                "with line continuation and break'@3:0 string",
            ]);
        });

        describe("State Roots in TwineScript", () => {
            for (const [title, passage, nonMacroReferences] of [
                [
                    "should capture State.setVar with a literal key as a variable set",
                    "<<run State.setVar('$x', 5)>>",
                    ["$x@1:21-22 VariableSet sigilOutsideRange"],
                ],
                [
                    "should record a spread of a state root as a shape source",
                    "<<run State.variables.o = {...State.variables.base, a: 1}>>",
                    [
                        "$o@1:22-23 VariableSet sigilOutsideRange shapeSources=$base",
                        "$base@1:46-50 Variable sigilOutsideRange",
                        "$o.a@1:52-53 PropertySet",
                    ],
                ],
                [
                    "should record a copy through a state root as a shape source",
                    "<<set _p to State.variables.player>>",
                    [
                        "_p@1:6-8 VariableSet shapeSources=$player",
                        "$player@1:28-34 Variable sigilOutsideRange",
                    ],
                ],
                [
                    "should record a sigiled variable assigned through a state root as a shape source",
                    "<<run State.variables.r = $a>>",
                    [
                        "$r@1:22-23 VariableSet sigilOutsideRange shapeSources=$a",
                        "$a@1:26-28 Variable",
                    ],
                ],
                [
                    "should not capture a bare identifier as a story variable",
                    "<<run State.variables.r = fn()>>",
                    ["$r@1:22-23 VariableSet sigilOutsideRange opaque"],
                ],
                [
                    "should record a copy through variables() as a shape source",
                    "<<set $x to variables().y>>",
                    [
                        "$x@1:6-8 VariableSet shapeSources=$y",
                        "$y@1:24-25 Variable sigilOutsideRange",
                    ],
                ],
                [
                    "should record a copy through State.getVar as a shape source",
                    "<<set $x to State.getVar('_y')>>",
                    [
                        "$x@1:6-8 VariableSet shapeSources=_y",
                        "_y@1:27-28 Variable sigilOutsideRange",
                    ],
                ],
                [
                    "should record a copy through SugarCube.State as a shape source",
                    "<<set $x to SugarCube.State.variables.y>>",
                    [
                        "$x@1:6-8 VariableSet shapeSources=$y",
                        "$y@1:38-39 Variable sigilOutsideRange",
                    ],
                ],
            ] as [string, string, string[]][]) {
                it(title, () => {
                    expect(parsePassage(passage).nonMacroReferences).to.eql(
                        nonMacroReferences,
                    );
                });
            }
        });
    });

    describe("variables", () => {
        for (const [title, passage, references] of [
            [
                "should capture a variable reference for a naked variable",
                "Some content.\nThis is a $bare_variable.\n",
                ["$bare_variable@2:10-24 Variable"],
            ],
            [
                "should capture a variable reference for a naked variable and its property",
                "Some content.\nThis is a $bareVariable.prop.\n",
                [
                    "$bareVariable@2:10-23 Variable",
                    "$bareVariable.prop@2:24-28 Property",
                ],
            ],
            [
                "should capture a variable reference for a naked variable and a variable used in bracket property access",
                "Some content.\nThis is a $bareVariable[_otherVar].\n",
                [
                    "$bareVariable@2:10-23 Variable",
                    "_otherVar@2:24-33 Variable",
                ],
            ],
            [
                "should capture variable references for a naked variable and a TwineScript variable used in bracket property access",
                "Some content.\nThis is a $obj[$$key].\n",
                ["$obj@2:10-14 Variable", "$$key@2:15-20 Variable"],
            ],
            [
                "should not capture a variable reference for text with underscores",
                "Some content.\nThis is no_variable.\n",
                [],
            ],
            [
                "should not capture a variable reference for a naked variable inside nowiki quote markup",
                'Some content.\nThis is not a """$bareVariable""".\n',
                [],
            ],
            [
                "should not capture a variable reference for a naked variable inside nowiki tag markup",
                "Some content.\nThis is not a <nowiki>$bareVariable</nowiki>.\n",
                [],
            ],
            [
                "should not capture a variable reference for a naked variable inside verbatim html markup",
                "Some content.\nThis is not a <html>$bareVariable</html>.\n",
                [],
            ],
            [
                "should not capture a variable reference for a naked variable preceded by a double $ sigil",
                "Some content.\nThis is not a $$bareVariable.\n",
                [],
            ],
            [
                "should capture a variable reference for a naked variable after an escaped $ sigil",
                "Some content.\nThis costs $$$price.\n",
                ["$price@2:13-19 Variable"],
            ],
            [
                "should not capture a variable reference for a naked variable preceded by two escaped $ sigils",
                "Some content.\nThis is not $$$$price.\n",
                [],
            ],
            [
                "should capture a variable reference for a naked temporary variable whose name starts with $",
                "Some content.\nThis is a _$tempVar.\n",
                ["_$tempVar@2:10-19 Variable"],
            ],
            [
                "should capture a variable reference for a naked variable starting underline markup",
                "Some content.\nThis is __$name here__.\n",
                ["$name@2:10-15 Variable"],
            ],
            [
                "should capture a variable reference for a naked variable after escaped $ sigils right after a word",
                "Some content.\nThis is a$$$price.\n",
                ["$price@2:11-17 Variable"],
            ],
            [
                "should capture a variable reference for a temporary variable starting underline markup right after a word",
                "Some content.\nThis is a___name here__.\n",
                ["_name@2:11-16 Variable"],
            ],
            [
                "should not capture a variable reference for a $ sigil after a lone underscore",
                "Some content.\nThis is not word_$price.\n",
                [],
            ],
            [
                "should not capture a variable reference for underline markup",
                "Some content.\nThis is __Warning__.\n",
                [],
            ],
            [
                "should capture a variable reference for a temporary variable whose underline markup starts right after a word",
                "Some content.\nThis is ___name here__.\n",
                ["_name@2:10-15 Variable"],
            ],
            [
                "should not capture a variable reference for a naked variable in inline {{{code markup}}}",
                "Some content.\nThis is not a {{{$bareVariable}}}.\n",
                [],
            ],
            [
                "should not capture the built-in variables $args, _args, or _contents (for widgets)",
                "Some content.\n<<widget>> $args _args _contents <</widget>>\n",
                ["widget@2:2-8 KnownMacro"],
            ],
        ] as [string, string, string[]][]) {
            it(title, () => {
                expect(parsePassage(passage).references).to.eql(references);
            });
        }

        for (const [title, passage, tokens] of [
            [
                "should produce a semantic token for a naked variable",
                "Some content.\nThis is a $bareVariable.\n",
                ["$bareVariable@2:10 variable"],
            ],
            [
                "should produce a semantic token for a naked variable and its property",
                "Some content.\nThis is a $bareVariable.prop.\n",
                ["$bareVariable@2:10 variable", "prop@2:24 property"],
            ],
            [
                "should produce a semantic token for a naked variable and a variable used in bracket property access",
                "Some content.\nThis is a $bareVariable[$otherVar].\n",
                ["$bareVariable@2:10 variable", "$otherVar@2:24 variable"],
            ],
            [
                "should produce semantic tokens for a naked variable and a string (and its containing property) used in bracket property access",
                "Some content.\nThis is a $bareVariable['string'].\n",
                [
                    "$bareVariable@2:10 variable",
                    "'string'@2:24 string",
                    "string@2:25 property",
                ],
            ],
            [
                "should produce a semantic token for a naked variable and a number used in bracket property access",
                "Some content.\nThis is a $bareVariable[7].\n",
                ["$bareVariable@2:10 variable", "7@2:24 number"],
            ],
        ] as [string, string, string[]][]) {
            it(title, () => {
                expect(parsePassage(passage).tokens).to.eql(tokens);
            });
        }
    });

    describe("links", () => {
        const intro = "We shall introduce: a link!\nHere it is: ";

        for (const [link, tokens] of [
            ["[[]]", ["[[@2:12 operator", "]]@2:14 operator"]],
            [
                "[[ target passage ]]",
                [
                    "[[@2:12 operator",
                    "target passage@2:15 class",
                    "]]@2:30 operator",
                ],
            ],
            [
                '[[ "go to" + $tempy ]]',
                [
                    "[[@2:12 operator",
                    '"go to"@2:15 string',
                    "+@2:23 operator",
                    "$tempy@2:25 variable",
                    "]]@2:32 operator",
                ],
            ],
            [
                "[[display w a string | target passage]]",
                [
                    "[[@2:12 operator",
                    "display w a string@2:14 string",
                    "|@2:33 keyword",
                    "target passage@2:35 class",
                    "]]@2:49 operator",
                ],
            ],
            [
                "[[display w a string -> target passage]]",
                [
                    "[[@2:12 operator",
                    "display w a string@2:14 string",
                    "->@2:33 keyword",
                    "target passage@2:36 class",
                    "]]@2:50 operator",
                ],
            ],
            [
                "[[ target passage <- display w a string ]]",
                [
                    "[[@2:12 operator",
                    "target passage@2:15 class",
                    "<-@2:30 keyword",
                    "display w a string@2:33 string",
                    "]]@2:52 operator",
                ],
            ],
            [
                "[[ target passage ][$tempy to 7]]",
                [
                    "[[@2:12 operator",
                    "target passage@2:15 class",
                    "][@2:30 operator",
                    "$tempy@2:32 variable",
                    "to@2:39 operator",
                    "7@2:42 number",
                    "]]@2:43 operator",
                ],
            ],
            [
                "[[display w a string | target passage][$tempy to 7]]",
                [
                    "[[@2:12 operator",
                    "display w a string@2:14 string",
                    "|@2:33 keyword",
                    "target passage@2:35 class",
                    "][@2:49 operator",
                    "$tempy@2:51 variable",
                    "to@2:58 operator",
                    "7@2:61 number",
                    "]]@2:62 operator",
                ],
            ],
            [
                "[[display w a string -> target passage][$tempy to 7]]",
                [
                    "[[@2:12 operator",
                    "display w a string@2:14 string",
                    "->@2:33 keyword",
                    "target passage@2:36 class",
                    "][@2:50 operator",
                    "$tempy@2:52 variable",
                    "to@2:59 operator",
                    "7@2:62 number",
                    "]]@2:63 operator",
                ],
            ],
            [
                "[[ target passage <- display w a string ][$tempy to 7]]",
                [
                    "[[@2:12 operator",
                    "target passage@2:15 class",
                    "<-@2:30 keyword",
                    "display w a string@2:33 string",
                    "][@2:52 operator",
                    "$tempy@2:54 variable",
                    "to@2:61 operator",
                    "7@2:64 number",
                    "]]@2:65 operator",
                ],
            ],
        ] as [string, string[]][]) {
            it(`should set semantic tokens for ${link}`, () => {
                expect(parsePassage(`${intro}${link}\n`).tokens).to.eql(tokens);
            });
        }

        // A target that's an expression isn't a passage reference
        for (const [link, references] of [
            [
                "[[ target passage ]]",
                ["target passage@2:15-29 Passage writtenIn=link-target-only"],
            ],
            ["[[ previous() ]]", []],
            ['[[ "go to" + $tempy ]]', ["$tempy@2:25-31 Variable"]],
            [
                "[[display w a string | target passage ]]",
                ["target passage@2:35-49 Passage writtenIn=link-after-bar"],
            ],
            ["[[display w a string | previous() ]]", []],
            [
                "[[display w a string -> target passage ]]",
                ["target passage@2:36-50 Passage writtenIn=link-after-arrow"],
            ],
            ["[[display w a string -> previous() ]]", []],
            [
                "[[ target passage <- display w a string ]]",
                ["target passage@2:15-29 Passage writtenIn=link-before-arrow"],
            ],
            ["[[ previous() <- display w a string ]]", []],
            [
                "[[ target passage ][$tempy to 7]]",
                [
                    "target passage@2:15-29 Passage writtenIn=link-target-only",
                    "$tempy@2:32-38 VariableSet",
                ],
            ],
            ["[[ previous() ][$tempy to 7]]", ["$tempy@2:28-34 VariableSet"]],
            [
                "[[display w a string | target passage ][$tempy to 7]]",
                [
                    "target passage@2:35-49 Passage writtenIn=link-after-bar",
                    "$tempy@2:52-58 VariableSet",
                ],
            ],
            [
                "[[display w a string | previous() ][$tempy to 7]]",
                ["$tempy@2:48-54 VariableSet"],
            ],
            [
                "[[display w a string -> target passage ][$tempy to 7]]",
                [
                    "target passage@2:36-50 Passage writtenIn=link-after-arrow",
                    "$tempy@2:53-59 VariableSet",
                ],
            ],
            [
                "[[display w a string -> previous() ][$tempy to 7]]",
                ["$tempy@2:49-55 VariableSet"],
            ],
            [
                "[[ target passage <- display w a string ][$tempy to 7]]",
                [
                    "target passage@2:15-29 Passage writtenIn=link-before-arrow",
                    "$tempy@2:54-60 VariableSet",
                ],
            ],
            [
                "[[ previous() <- display w a string ][$tempy to 7]]",
                ["$tempy@2:50-56 VariableSet"],
            ],
        ] as [string, string[]][]) {
            it(`should capture ${references.join(", ") || "nothing"} for ${link}`, () => {
                expect(parsePassage(`${intro}${link}\n`).references).to.eql(
                    references,
                );
            });
        }
    });

    describe("macros", () => {
        it("should produce semantic tokens for a simple macro", () => {
            const { tokens } = parsePassage(
                "Some content.\nA macro: <<testy>>.\n",
            );

            expect(tokens).to.eql(["testy@2:11 function"]);
        });

        for (const [version, isDeprecated] of [
            ["2.0", false],
            ["2.1", true],
            ["2.2", true],
            ["abc", false],
        ] as const) {
            it(`should ${isDeprecated ? "" : "not "}indicate deprecation in the semantic token of a macro deprecated in 2.1 when the story format version is ${version}`, () => {
                const macro = {
                    ...buildMacroInfo({ name: "testy" }),
                    deprecated: "2.1",
                };

                const { tokens } = parsePassage("A macro: <<testy>>.\n", {
                    formatVersion: version,
                    macros: [macro],
                });

                expect(tokens).to.eql([
                    `testy@1:11 function${isDeprecated ? " deprecated" : ""}`,
                ]);
            });
        }

        for (const [formatVersion, tokens] of [
            [
                "2.37.3",
                [
                    "silently@1:2 function deprecated",
                    "/@1:15 function",
                    "silently@1:16 function deprecated",
                ],
            ],
            ["2.36.1", ["silently@1:2 function", "/silently@1:15 function"]],
        ] as [string, string[]][]) {
            it(`should strike through only the macro name on each <<silently>> tag at ${formatVersion}`, () => {
                expect(
                    parsePassage("<<silently>>x<</silently>>\n", {
                        formatVersion,
                    }).tokens,
                ).to.eql(tokens);
            });
        }

        for (const formatVersion of ["2.37.3", undefined]) {
            it(`should indicate deprecation in the semantic token of a custom macro that a T3LT definition marks as deprecated at ${formatVersion ?? "no format version"}`, () => {
                const yaml =
                    "sugarcube-2:\n    macros:\n        testy:\n            deprecated: true\n";
                const macros = tweeConfigFileToMacrosAndEnums(yaml, true)
                    .macrosAndEnums?.macros;

                const { tokens } = parsePassage("A macro: <<testy>>.\n", {
                    formatVersion,
                    macros,
                });

                expect(tokens).to.eql(["testy@1:11 function deprecated"]);
            });
        }

        for (const [title, passage, references] of [
            [
                "should capture a custom macro's use as a story macro reference",
                "Macro: <<testy>>",
                ["testy@1:9-14 StoryMacro"],
            ],
            [
                "should not capture a macro reference inside a {{{no-wiki block}}}",
                "Macro: {{{<<testy>>}}}",
                [],
            ],
            [
                'should not capture a macro reference inside a """no-wiki block"""',
                'Macro: """<<testy>>"""',
                [],
            ],
            [
                "should not capture a macro reference inside a <nowiki></nowiki> block",
                "Macro: <nowiki><<testy>></nowiki>",
                [],
            ],
            [
                "should not capture a macro reference inside an <html></html> block",
                "Macro: <html><<testy>></html>",
                [],
            ],
            [
                "should not capture a macro reference inside a <script></script> block",
                "Macro: <script><<testy>></script>",
                [],
            ],
            [
                "should not capture a macro reference inside a <style></style> block",
                "Macro: <style><<testy>></style>",
                [],
            ],
        ] as [string, string, string[]][]) {
            it(title, () => {
                const macros = [buildMacroInfo({ name: "testy" })];

                expect(parsePassage(passage, { macros }).references).to.eql(
                    references,
                );
            });
        }

        it("should pass arguments to a macro's parse function if defined", () => {
            const macro = buildMacroInfo({ name: "testy" });
            let macroArgs: string | undefined;
            let macroArgsIndex: number | undefined;
            macro.parseArgs = (args, argsIndex) => {
                macroArgs = args;
                macroArgsIndex = argsIndex;
                return true;
            };

            parsePassage("Macro: <<testy arg1 arg2>>", { macros: [macro] });

            expect(macroArgs).to.eql("arg1 arg2");
            expect(macroArgsIndex).to.equal(26);
        });

        it("should pass children to a container macro's parseChildren function if defined", () => {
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

            parsePassage("Macro: <<testy>><<kid>><<kid>><</testy>>", {
                macros: [testyMacro, kidMacro],
            });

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
                    const passage = `<<type ${args}>>text<</type>>`;

                    expect(parsePassage(passage).errors).to.be.empty;
                });
            }

            for (const [title, passage, references] of [
                // Make sure the <<script>> macro isn't mistaken for the <script> HTML tag
                [
                    "should capture a reference for the script macro",
                    "Macro: <<script>><</script>>",
                    ["script@1:9-15 KnownMacro"],
                ],
                [
                    "should ignore macros inside the script macro",
                    "Macro: <<script>><<silently>><</script>>",
                    ["script@1:9-15 KnownMacro"],
                ],
                [
                    "should create variables for the contents of a TwineScript script macro",
                    "Macro: <<script TwineScript>>\nif ($items.includes('bloody knife')) {\n  _hit += 1;\n}\n<</script>>",
                    [
                        "script@1:9-15 KnownMacro",
                        "$items@2:4-10 Variable",
                        "_hit@3:2-6 Variable",
                        "$items.includes@2:11-19 Property isCallee",
                    ],
                ],
                [
                    "should create variables for the contents of a JavaScript script macro",
                    "Macro: <<script>>\nif (State.variables.items.includes('bloody knife')) {\n  State.temporary.hit += 1;\n}\n<</script>>",
                    [
                        "script@1:9-15 KnownMacro",
                        "$items@2:20-25 Variable sigilOutsideRange",
                        "_hit@3:18-21 VariableSet sigilOutsideRange",
                        "$items.includes@2:26-34 Property isCallee",
                    ],
                ],
                [
                    "should not capture the variable `output` used in a JavaScript script macro",
                    "Macro: <<script>>\noutput.wiki('Added!');\n<</script>>",
                    ["script@1:9-15 KnownMacro"],
                ],
                [
                    "should create variables for the contents of a set macro",
                    "Macro: <<set $tempy to {other: 1}>>",
                    [
                        "set@1:9-12 KnownMacro",
                        "$tempy@1:13-19 VariableSet",
                        "$tempy.other@1:24-29 PropertySet",
                    ],
                ],
            ] as [string, string, string[]][]) {
                it(title, () => {
                    expect(parsePassage(passage).references).to.eql(references);
                });
            }

            it("should create semantic tokens for the contents of a script macro as JavaScript", () => {
                const { tokens } = parsePassage(
                    "Macro: <<script>>const tempy = 1;<</script>>",
                );

                expect(tokens).to.eql([
                    "script@1:9 function",
                    "const@1:17 keyword",
                    "tempy@1:23 variable",
                    "1@1:31 number",
                    "/script@1:35 function",
                ]);
            });

            it("should set a deferred embedded document for the contents of a JavaScript script macro", () => {
                const script =
                    "\nif ($items.includes('bloody knife')) {\n  _hit += 1;\n}\n";

                const { callbacks } = parsePassage(
                    `Macro: <<script>>${script}<</script>>`,
                );
                // The first embedded document is the entire passage
                const [, result] = callbacks.embeddedDocuments;

                expect(result.document.getText()).to.eql(script);
                expect(result.document.languageId).to.eql("javascript");
                expect(result.range).to.eql(Range.create(1, 17, 5, 0));
                expect(result.deferToStoryFormat).to.be.true;
            });
        });

        describe("unknown macro arguments", () => {
            it("should produce semantic tokens for argument values of unknown macros", () => {
                const { tokens } = parsePassage(
                    "Let's go: <<a 'string' $var1 to true `'str' + $testy` [$var2, $var3] {'one': $var4}>>\n",
                );

                expect(tokens).to.eql([
                    "a@1:12 function",
                    "'string'@1:14 string",
                    "$var1@1:23 variable",
                    "to@1:29 operator",
                    "true@1:32 keyword",
                    "'str'@1:38 string",
                    "+@1:44 operator",
                    "$testy@1:46 variable",
                    "$var2@1:55 variable",
                    "$var3@1:62 variable",
                    "one@1:71 property",
                    "$var4@1:77 variable",
                ]);
            });

            for (const [title, passage, references] of [
                [
                    "should capture variable references for argument values of unknown macros",
                    "Let's go: <<a $var1 to _var2 `'str' + $testy` [$var2, _var3] {'one': $var4}>>\n",
                    [
                        "a@1:12-13 StoryMacro",
                        "$var1@1:14-19 Variable",
                        "_var2@1:23-28 Variable",
                        "$testy@1:38-44 Variable",
                        "$var2@1:47-52 Variable",
                        "_var3@1:54-59 Variable",
                        "$var4@1:69-74 Variable",
                    ],
                ],
                [
                    "should not capture variable references for bare words that don't start with $ or _ for unknown macros",
                    "Let's go: <<a var1>>\n",
                    ["a@1:12-13 StoryMacro"],
                ],
                [
                    "should capture passage references for argument values for unknown macros",
                    "Let's go: <<a [[Passage Name]]>>\n",
                    [
                        "a@1:12-13 StoryMacro",
                        "Passage Name@1:16-28 Passage writtenIn=link-target-only",
                    ],
                ],
            ] as [string, string, string[]][]) {
                it(title, () => {
                    expect(parsePassage(passage).references).to.eql(references);
                });
            }
        });

        describe("Custom macro argument parsing", () => {
            it("should send the argument text to a macro's custom parse function", () => {
                const macro = buildMacroInfo({ name: "a" });
                const allArgs: string[] = [];
                macro.parseArgs = (args) => {
                    allArgs.push(args ?? "UNDEFINED");
                    return true;
                };

                parsePassage("Let's go: <<a true 1 bare 'cont' $testy>>\n", {
                    macros: [macro],
                });

                expect(allArgs).to.eql(["true 1 bare 'cont' $testy"]);
            });

            it("should stop parsing macro arguments if the macro's custom parse function returns true", () => {
                const macro = buildMacroInfo({ name: "a" });
                macro.arguments = true;
                macro.parseArgs = () => true;

                const { tokens, references } = parsePassage(
                    "Let's go: <<a true 1 bare 'cont' $testy>>\n",
                    { macros: [macro] },
                );

                // If there's no more parsing, then no non-macro tokens or references should be created
                expect(tokens).to.eql(["a@1:12 function"]);
                expect(references).to.eql(["a@1:12-13 StoryMacro"]);
            });

            it("should continue parsing macro arguments if the macro's custom parse function returns false", () => {
                const macro = buildMacroInfo({ name: "a" });
                macro.arguments = true;
                macro.parseArgs = () => false;

                const { tokens, references } = parsePassage(
                    "Let's go: <<a $testy>>\n",
                    {
                        macros: [macro],
                    },
                );

                expect(tokens).to.eql([
                    "a@1:12 function",
                    "$testy@1:14 variable",
                ]);
                expect(references).to.eql([
                    "a@1:12-13 StoryMacro",
                    "$testy@1:14-20 Variable",
                ]);
            });
        });

        describe("T3LT macro arguments", () => {
            const parseWithArgs = (passage: string, format: string) =>
                parsePassage(passage, {
                    macros: [
                        buildMacroInfoWithArgs({ name: "a", args: [format] }),
                    ],
                });

            for (const [title, format, passage, tokens] of [
                // An argument that fails an `|`'s left side and matches its right
                // side takes the right side's type
                [
                    "should produce semantic tokens for <<a auto>> with the format number | 'auto'",
                    "number | 'auto'",
                    "<<a auto>>",
                    ["a@1:2 function"],
                ],
                [
                    'should produce semantic tokens for <<a "off">> with the format bool | text',
                    "bool | text",
                    '<<a "off">>',
                    ["a@1:2 function", '"off"@1:4 string'],
                ],
                [
                    "should produce semantic tokens for <<a 1>> with the format bool | number",
                    "bool | number",
                    "<<a 1>>",
                    ["a@1:2 function", "1@1:4 number"],
                ],
                [
                    "should produce semantic tokens for base argument types",
                    "boolean &+ number &+ bareword &+ string &+ (bool | var)",
                    "Let's go: <<a true 1 bare 'cont' $testy>>\n",
                    [
                        "a@1:12 function",
                        "true@1:14 keyword",
                        "1@1:19 number",
                        "'cont'@1:26 string",
                        "$testy@1:33 keyword",
                    ],
                ],
                [
                    "should produce semantic tokens for backticks used in text type arguments",
                    "text",
                    "Let's go: <<a `'str' + $testy`>>\n",
                    [
                        "a@1:12 function",
                        "'str'@1:15 string",
                        "+@1:21 operator",
                        "$testy@1:23 variable",
                    ],
                ],
            ] as [string, string, string, string[]][]) {
                it(title, () => {
                    expect(parseWithArgs(passage, format).tokens).to.eql(
                        tokens,
                    );
                });
            }

            for (const [title, format, passage, nonMacroReferences] of [
                [
                    "should capture variable references for var types",
                    "boolean &+ number &+ bareword &+ (string |+ var | bool)",
                    "Let's go: <<a true 1 bare 'cont' $testy>>\n",
                    ["$testy@1:33-39 Variable"],
                ],
                [
                    "should capture variable references for backticks used in text type arguments",
                    "text",
                    "Let's go: <<a `'str' + $testy`>>\n",
                    ["$testy@1:23-29 Variable"],
                ],
                [
                    "should capture references for link values",
                    "link",
                    "Let's go: <<a [[Passage Name<-Display text][$testy to 7]]>>\n",
                    [
                        "Passage Name@1:16-28 Passage writtenIn=link-before-arrow",
                        "$testy@1:44-50 VariableSet",
                    ],
                ],
                [
                    "should capture passage references for passage values that are strings",
                    "bareword &+ passage",
                    "Let's go: <<a bare 'Passage Name'>>\n",
                    [
                        "Passage Name@1:20-32 Passage writtenIn=single-quoted-string",
                    ],
                ],
                [
                    "should capture passage references for passage values that are bare words",
                    "bareword &+ passage",
                    "Let's go: <<a bare Passage>>\n",
                    ["Passage@1:19-26 Passage writtenIn=sugarcube-bareword"],
                ],
                [
                    "should capture a set variable for receiver values",
                    "bareword &+ receiver",
                    "Let's go: <<a bare '$testy'>>\n",
                    ["$testy@1:20-26 VariableSet opaque"],
                ],
                [
                    "should capture a quoted receiver's property path as a variable read and an opaque property write",
                    "bareword &+ receiver",
                    "Let's go: <<a bare '$p.stats'>>\n",
                    [
                        "$p@1:20-22 Variable",
                        "$p.stats@1:23-28 PropertySet opaque",
                    ],
                ],
                [
                    "should capture variable reads for receiver values in backticks",
                    "bareword &+ receiver",
                    "Let's go: <<a bare `$testy`>>\n",
                    ["$testy@1:20-26 Variable"],
                ],
                [
                    "should capture only variable reads for a computed receiver in backticks",
                    "bareword &+ receiver",
                    "Let's go: <<a bare `$a[_i]`>>\n",
                    ["$a@1:20-22 Variable", "_i@1:23-25 Variable"],
                ],
            ] as [string, string, string, string[]][]) {
                it(title, () => {
                    expect(
                        parseWithArgs(passage, format).nonMacroReferences,
                    ).to.eql(nonMacroReferences);
                });
            }

            it("should capture nothing for a quoted receiver that isn't an assignment target", () => {
                const { nonMacroReferences, tokens, errors } = parseWithArgs(
                    "Let's go: <<a bare '$junk + 1'>>\n",
                    "bareword &+ receiver",
                );

                expect(nonMacroReferences).to.be.empty;
                expect(tokens).to.eql(["a@1:12 function"]);
                expect(errors).to.be.empty;
            });
        });

        describe("passage-typed macro arguments", () => {
            for (const [passage, nonMacroReferences] of [
                ["<<goto $q>>", ["$q@1:7-9 Variable"]],
                ["<<goto _q>>", ["_q@1:7-9 Variable"]],
                [
                    "<<goto $q.next>>",
                    ["$q@1:7-9 Variable", "$q.next@1:10-14 Property"],
                ],
                ["<<goto setup.next>>", ["setup.next@1:13-17 Property"]],
                ["<<goto settings.next>>", ["settings.next@1:16-20 Property"]],
                ['<<link "x" $q>><</link>>', ["$q@1:11-13 Variable"]],
                ['<<button "x" $q>><</button>>', ["$q@1:13-15 Variable"]],
                ["<<goto `$q`>>", ["$q@1:8-10 Variable"]],
                ["<<include `$q`>>", ["$q@1:11-13 Variable"]],
                ['<<link "x" `$q`>><</link>>', ["$q@1:12-14 Variable"]],
                ['<<button "x" `$q`>><</button>>', ["$q@1:14-16 Variable"]],
                ["<<actions `$q`>>", ["$q@1:11-13 Variable"]],
                ["<<goto `setup.next`>>", ["setup.next@1:14-18 Property"]],
                [
                    "<<actions $q $r>>",
                    ["$q@1:10-12 Variable", "$r@1:13-15 Variable"],
                ],
                [
                    '<<actions "a" "b">>',
                    [
                        "a@1:11-12 Passage writtenIn=double-quoted-string",
                        "b@1:15-16 Passage writtenIn=double-quoted-string",
                    ],
                ],
                [
                    "<<actions a b>>",
                    [
                        "a@1:10-11 Passage writtenIn=sugarcube-bareword",
                        "b@1:12-13 Passage writtenIn=sugarcube-bareword",
                    ],
                ],
                ["<<choice $q>>", ["$q@1:9-11 Variable"]],
                [
                    '<<choice "Next">>',
                    ["Next@1:10-14 Passage writtenIn=double-quoted-string"],
                ],
                [
                    '<<choice "Next" "text">>',
                    ["Next@1:10-14 Passage writtenIn=double-quoted-string"],
                ],
                ["<<link [[x|$q]]>><</link>>", ["$q@1:11-13 Variable"]],
            ] as [string, string[]][]) {
                it(`should capture only ${nonMacroReferences.join(", ")} in ${passage}`, () => {
                    expect(parsePassage(passage).nonMacroReferences).to.eql(
                        nonMacroReferences,
                    );
                });
            }

            it("should produce variable and property semantic tokens for a variable's property", () => {
                expect(parsePassage("<<goto $q.next>>").tokens).to.eql([
                    "goto@1:2 function",
                    "$q@1:7 variable",
                    "next@1:10 property",
                ]);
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
                    const { callbacks, document } = parseDocument(
                        header + passage,
                        "2.37.3",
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
                            location: Location.create(document.uri, range),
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
        });
    });

    describe("TwineScript statements", () => {
        // References (without macro references), errors and tokens
        const parse = (passage: string, formatVersion?: string) => {
            const { callbacks } = parsePassage(passage, { formatVersion });
            return {
                references: callbacks.references.filter((r) => !isMacro(r)),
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

        for (const [
            title,
            passage,
            nonMacroReferences,
            errors,
            formatVersion,
        ] of [
            [
                "should index and diagnose every statement in a <<set>> macro",
                '<<set $a to "x"; $b to Setting.getValue("v")>>',
                ["$a@1:6-8 VariableSet", "$b@1:17-19 VariableSet opaque"],
                [
                    "Error@1:31-39 not-available-yet: `Setting.getValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                ],
                "2.36.1",
            ],
            [
                "should index every statement in a <<run>> macro",
                "<<run $a.push(1); $b.push(2)>>",
                [
                    "$a@1:6-8 Variable",
                    "$b@1:18-20 Variable",
                    "$a.push@1:9-13 Property isCallee",
                    "$b.push@1:21-25 Property isCallee",
                ],
                [],
            ],
            [
                "should index a variable image source",
                "[img[$src][P][$a to 1]]",
                [
                    "$src@1:5-9 Variable",
                    "P@1:11-12 Passage writtenIn=link-after-bar",
                    "$a@1:14-16 VariableSet",
                ],
                [],
            ],
            [
                "should report a syntax error that starts at text after a complete statement",
                "<<set $a to 1 $b>>",
                ["$a@1:6-8 VariableSet", "$b@1:14-16 Variable"],
                ["Error@1:14-16 incorrect-javascript: Unexpected token '$b'"],
            ],
            [
                "should not report an error for a trailing semicolon",
                "<<set $a to 1;>>",
                ["$a@1:6-8 VariableSet"],
                [],
            ],
            [
                "should report a syntax error for code that starts with an object literal",
                "<<print {a: 1, b: 2}>>",
                [],
                ["Error@1:16-17 incorrect-javascript: Unexpected token ':'"],
            ],
            [
                "should not report an error for an object literal <<for>> range collection",
                "<<for _k, _v range {a: 1, b: 2}>><</for>>",
                ["_k@1:6-8 VariableSet", "_v@1:10-12 VariableSet opaque"],
                [],
            ],
            [
                "should index every statement in a <<for>> range collection",
                "<<for _v range $a; $b>><</for>>",
                [
                    "_v@1:6-8 VariableSet opaque",
                    "$a@1:15-17 Variable",
                    "$b@1:19-21 Variable",
                ],
                [],
            ],
            [
                "should report text after the expression in an expression-only site as a syntax error",
                "<<for _v range {a: 1} $b + 1 >><</for>>",
                ["_v@1:6-8 VariableSet opaque"],
                [
                    "Error@1:22-28 incorrect-javascript: Unexpected text after the expression",
                ],
            ],
            [
                "should parse a TwineScript <<script>> body as statements",
                "<<script TwineScript>>$a.push(1); $b.push(2)<</script>>",
                [
                    "$a@1:22-24 Variable",
                    "$b@1:34-36 Variable",
                    "$a.push@1:25-29 Property isCallee",
                    "$b.push@1:37-41 Property isCallee",
                ],
                [],
            ],
            [
                "should capture a property write in a <<run>> macro",
                "<<run $a.b = 1>>",
                ["$a@1:6-8 Variable", "$a.b@1:9-10 PropertySet"],
                [],
            ],
            [
                "should capture an assignment in a <<print>> macro as a property read",
                "<<print $a.b = 1>>",
                ["$a@1:8-10 Variable", "$a.b@1:11-12 Property"],
                [],
            ],
            [
                "should capture a <<set>> of a call's result as an opaque assignment",
                "<<set _r to fn()>>",
                ["_r@1:6-8 VariableSet opaque"],
                [],
            ],
            [
                "should not capture an assignment in a <<print>> macro as opaque",
                "<<print $x = fn()>>",
                ["$x@1:8-10 Variable"],
                [],
            ],
            // Word operators
            [
                "should leave a property named like a word operator alone",
                "<<set $o to $p.to>>",
                [
                    "$o@1:6-8 VariableSet shapeSources=$p.to",
                    "$p@1:12-14 Variable",
                    "$p.to@1:15-17 Property",
                ],
                [],
            ],
            [
                "should leave a variable named like a word operator alone",
                "<<set $to to 1>>",
                ["$to@1:6-9 VariableSet"],
                [],
            ],
            // Sigils
            [
                "should name a story variable with a doubled sigil as SugarCube does",
                "<<set $$x to 1>>",
                ["$$x@1:6-9 VariableSet"],
                [],
            ],
            [
                "should name State.variables.$x as $$x",
                "<<run State.variables.$x = 1>>",
                ["$$x@1:22-24 VariableSet sigilOutsideRange"],
                [],
            ],
            [
                "should index $_x from <<set $_x to 1>>",
                "<<set $_x to 1>>",
                ["$_x@1:6-9 VariableSet"],
                [],
            ],
            [
                "should index _$x from <<set _$x to 1>>",
                "<<set _$x to 1>>",
                ["_$x@1:6-9 VariableSet"],
                [],
            ],
            [
                "should leave a sigil after a period as part of a property name",
                "<<set $o.$x to 1>>",
                ["$o@1:6-8 Variable", "$o.$x@1:9-11 PropertySet"],
                [],
            ],
        ] as [string, string, string[], string[], string?][]) {
            it(title, () => {
                const result = parsePassage(passage, { formatVersion });

                expect(result.nonMacroReferences).to.eql(nonMacroReferences);
                expect(result.errors).to.eql(errors);
            });
        }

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

        describe("word operators", () => {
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
            for (const passage of ['<<run "a"+$x>>', "<<run $o[$x]>>"]) {
                it(`should desugar a sigil after a quote or operator in ${passage}`, () => {
                    const { references } = parse(passage);

                    expect(references.map((r) => r.contents)).to.include("$x");
                });
            }

            it("should desugar a sigil after spread syntax", () => {
                // Undesugared, `$x` is also reported as an unbound name,
                // which this file's MockCallbacks would hide
                const { callbacks } = parsePassage("<<run $o.push(...$x)>>", {
                    callbacks: new BaseMockCallbacks(),
                });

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
            options: { formatVersion?: string; isScript?: boolean } = {},
        ) => {
            const { callbacks, document } = parsePassage(passage, options);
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
                        document.getText(s.location.range),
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
            const { tokens } = parsePassage(
                "/* comments\n more comments\n  end comment */",
            );

            expect(tokens).to.eql([
                "/* comments@1:0 comment",
                " more comments@2:0 comment",
                "  end comment */@3:0 comment",
            ]);
        });

        for (const [open, close] of [
            ["/*", "*/"],
            ["/%", "%/"],
            ["<!--", "-->"],
        ]) {
            it(`should ignore all contents inside a ${open} ${close} block comment`, () => {
                const passage = `${open} comments\n $bare_variable [[ passage ]]\n<<testy>>\nend comment ${close}`;
                const macros = [buildMacroInfo({ name: "testy" })];

                expect(parsePassage(passage, { macros }).references).to.be
                    .empty;
            });
        }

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
                const { callbacks, document } = parsePassage(passage);
                const kinds: Record<number, string> = {
                    [ETokenType.function]: "fn",
                    [ETokenType.comment]: "comment",
                };

                expect({
                    diagnostics: callbacks.errors.map(
                        (e) =>
                            `${e.message}@${e.range.start.character}+${document.offsetAt(e.range.end) - document.offsetAt(e.range.start)}`,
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
                // This keeps unbound names
                const { callbacks } = parsePassage(tag, {
                    callbacks: new BaseMockCallbacks(),
                });
                const place = ({ start, end }: Range) =>
                    [
                        start.character,
                        tag.slice(start.character, end.character),
                    ] as const;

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
            const { callbacks } = parsePassage(tag, {
                formatVersion: "2.37.3",
            });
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

        // The browser lowercases attribute names, so SugarCube honors any case
        for (const [tag, references] of [
            [
                '<a data-passage="OtherPassage">',
                [
                    "OtherPassage@2:39-51 Passage writtenIn=double-quoted-attribute",
                ],
            ],
            [
                "<a data-passage=\"$tempy + 'Passage'\">",
                ["$tempy@2:39-45 Variable"],
            ],
            [
                '<area  data-passage="OtherPassage">',
                [
                    "OtherPassage@2:43-55 Passage writtenIn=double-quoted-attribute",
                ],
            ],
            [
                '<button   data-passage="OtherPassage">',
                [
                    "OtherPassage@2:46-58 Passage writtenIn=double-quoted-attribute",
                ],
            ],
            [
                '<audio data-passage="OtherPassage">',
                [
                    "OtherPassage@2:43-55 Passage writtenIn=double-quoted-attribute",
                ],
            ],
            [
                '<img  data-passage="OtherPassage">',
                [
                    "OtherPassage@2:42-54 Passage writtenIn=double-quoted-attribute",
                ],
            ],
            [
                '<image data-passage="OtherPassage">',
                [
                    "OtherPassage@2:43-55 Passage writtenIn=double-quoted-attribute",
                ],
            ],
            [
                '<source data-passage="OtherPassage">',
                [
                    "OtherPassage@2:44-56 Passage writtenIn=double-quoted-attribute",
                ],
            ],
            [
                '<video data-passage="OtherPassage">',
                [
                    "OtherPassage@2:43-55 Passage writtenIn=double-quoted-attribute",
                ],
            ],
            [
                '<a DATA-PASSAGE="Next">go</a>',
                ["Next@2:39-43 Passage writtenIn=double-quoted-attribute"],
            ],
            ['<span SC-EVAL:Title="$y">x</span>', ["$y@2:43-45 Variable"]],
            [
                "<a data-setter=\"$thing to 'done'\">",
                ["$thing@2:38-44 VariableSet"],
            ],
            [
                "<area  data-setter=\"$thing to 'done'\">",
                ["$thing@2:42-48 VariableSet"],
            ],
            [
                "<button   data-setter=\"$thing to 'done'\">",
                ["$thing@2:45-51 VariableSet"],
            ],
            [
                "<span sc-eval:id=\"'pre-' + _id + '-suf'\">",
                ["_id@2:49-52 Variable"],
            ],
            ["<span @id=\"'pre-' + _id + '-suf'\">", ["_id@2:42-45 Variable"]],
            ["<span id=\"'pre-' + _id + '-suf'\">", []],
        ] as [string, string[]][]) {
            it(`should capture ${references.join(", ") || "nothing"} in ${tag}`, () => {
                const passage = `Some content.\ndata-passage example: ${tag}.\n`;

                expect(parsePassage(passage).references).to.eql(references);
            });
        }
    });

    describe("html", () => {
        it("should create an embedded html document for the passage", () => {
            const { callbacks } = parsePassage("Contents!\n");
            const result = callbacks.embeddedDocuments[0];

            expect(callbacks.embeddedDocuments.length).to.equal(1);
            expect(result.document.getText()).to.eql("Contents!\n");
            expect(result.document.languageId).to.eql("html");
            expect(result.range).to.eql(Range.create(1, 0, 2, 0));
            expect(result.isPassage).to.be.true;
        });

        it("should create an embedded css document for the style tag", () => {
            const { callbacks } = parsePassage(
                "HTML: <style>p {\n  color: #26b72b;\n}</style>",
            );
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
        for (const [title, passage, tokens] of [
            [
                "should create semantic tokens for inline CSS style lists",
                "@@color: red; Text@@\n",
                [
                    "@@@1:0 decorator",
                    "color@1:2 property",
                    "red@1:9 string",
                    "@@@1:18 decorator",
                ],
            ],
            [
                "should create semantic tokens for inline class and ID lists",
                "@@#alfa;.bravo#charlie .delta; Text@@\n",
                [
                    "@@@1:0 decorator",
                    "#alfa@1:2 class",
                    ".bravo@1:8 class",
                    "#charlie@1:14 class",
                    ".delta@1:23 class",
                    "@@@1:35 decorator",
                ],
            ],
            [
                "should create semantic tokens for block style lists",
                "@@#alfa;.bravo;color: red;\nText@@\n",
                [
                    "@@@1:0 decorator",
                    "#alfa@1:2 class",
                    ".bravo@1:8 class",
                    "color@1:15 property",
                    "red@1:22 string",
                    "@@@2:4 decorator",
                ],
            ],
        ] as [string, string, string[]][]) {
            it(title, () => {
                expect(parsePassage(passage).tokens).to.eql(tokens);
            });
        }
    });

    describe("errors", () => {
        describe("special passages", () => {
            for (const [title, header, formatVersion, errors] of [
                [
                    "should warn on a StoryDisplayTitle passage before version 2.31.0",
                    ":: StoryDisplayTitle",
                    "2.30.0",
                    [
                        "Warning@0:3-20 ignored-in-this-version: StoryDisplayTitle isn't supported in SugarCube version 2.30.0",
                    ],
                ],
                [
                    "should warn on a StoryInterface passage before version 2.18.0",
                    ":: StoryInterface",
                    "2.17.0",
                    [
                        "Warning@0:3-17 ignored-in-this-version: StoryInterface isn't supported in SugarCube version 2.17.0",
                    ],
                ],
                [
                    "should warn on a StoryShare passage as of version 2.37.0",
                    ":: StoryShare",
                    "2.37.0",
                    [
                        "Warning@0:3-13 deprecated [Deprecated]: StoryShare is deprecated as of SugarCube version 2.37.0",
                    ],
                ],
                [
                    "should warn on a Twine.audio tagged passage before version 2.24.0",
                    ":: Passage [Twine.audio]",
                    "2.23.0",
                    [
                        "Warning@0:12-23 ignored-in-this-version: Twine.audio isn't supported in SugarCube version 2.23.0",
                    ],
                ],
                [
                    "should warn on a Twine.video tagged passage before version 2.24.0",
                    ":: Passage [Twine.video]",
                    "2.23.0",
                    [
                        "Warning@0:12-23 ignored-in-this-version: Twine.video isn't supported in SugarCube version 2.23.0",
                    ],
                ],
                [
                    "should warn on a Twine.vtt tagged passage before version 2.24.0",
                    ":: Passage [Twine.vtt]",
                    "2.23.0",
                    [
                        "Warning@0:12-21 ignored-in-this-version: Twine.vtt isn't supported in SugarCube version 2.23.0",
                    ],
                ],
                [
                    "should error on a passage with multiple media tags",
                    ":: Passage [Twine.image Twine.audio]",
                    "2.37.0",
                    [
                        "Error@0:12-23 no-multiple-media-passage-tags: Multiple media passage tags aren't allowed",
                        "Error@0:24-35 no-multiple-media-passage-tags: Multiple media passage tags aren't allowed",
                    ],
                ],
                [
                    "should warn on a bookmark-tagged passage as of version 2.37.0",
                    ":: Passage [bookmark]",
                    "2.37.0",
                    [
                        "Warning@0:12-20 deprecated [Deprecated]: bookmark is deprecated as of SugarCube version 2.37.0",
                    ],
                ],
            ] as [string, string, string, string[]][]) {
                it(title, () => {
                    const { callbacks } = parseDocument(
                        `${header}\nStuff\n`,
                        formatVersion,
                    );

                    expect(callbacks.errors.map(describeError)).to.eql(errors);
                });
            }
        });

        describe("variables", () => {
            // The <<widget>> rows use the variable in child macros and as a naked variable
            for (const [title, passage, errors] of [
                [
                    "should warn on the variable $args used outside of a <<widget>> macro",
                    "Let's go: $args\n",
                    [
                        "Warning@1:10-15 unexpected-widget-variable: $args typically only exists inside <<widget>> macros. If this variable name is correct, consider renaming it.",
                    ],
                ],
                [
                    "should warn on the variable _args used outside of a <<widget>> macro",
                    "Let's go: _args\n",
                    [
                        "Warning@1:10-15 unexpected-widget-variable: _args typically only exists inside <<widget>> macros. If this variable name is correct, consider renaming it.",
                    ],
                ],
                [
                    "should warn on the variable _contents used outside of a <<widget>> macro",
                    "Let's go: _contents\n",
                    [
                        "Warning@1:10-19 unexpected-widget-variable: _contents typically only exists inside <<widget>> macros. If this variable name is correct, consider renaming it.",
                    ],
                ],
                [
                    "should not warn on the variable _args used inside of a <<widget>> macro",
                    'Let\'s go: <<widget "name">><<if _args>>_args<</if>><</widget>>\n',
                    [],
                ],
                [
                    "should not warn on the variable _args used inside of an unclosed <<widget>> macro",
                    'Let\'s go: <<widget "name">><<if _args>>_args<</if>>\n',
                    [
                        "Error@1:10-27 missing-close-macro: Closing macro <</widget>> not found",
                    ],
                ],
                [
                    "should not warn on the variable State.variables.args used inside of a <<script>> inside a <<widget>> macro",
                    'Let\'s go: <<widget "name">><<script>>const v = State.variables.args[0];<</script>><</widget>>\n',
                    [],
                ],
            ] as [string, string, string[]][]) {
                it(title, () => {
                    expect(parsePassage(passage).errors).to.eql(errors);
                });
            }
        });

        describe("deprecated $args in widgets", () => {
            it("should warn on $args in a <<widget>> body at SugarCube 2.36.0", () => {
                const { errors } = parsePassage(
                    '<<widget "w">><<print $args[0]>><</widget>>\n',
                    { formatVersion: "2.36.0" },
                );

                expect(errors).to.eql([
                    "Warning@1:22-27 deprecated [Deprecated]: `$args` is deprecated as of SugarCube version 2.36.0; use `_args` instead",
                ]);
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
                    const { errors } = parsePassage(`${passage}\n`, {
                        formatVersion,
                    }).callbacks;

                    expect(errors.map((e) => e.code).sort()).to.eql(
                        [...codes].sort(),
                    );
                });
            }

            it("should not report State.variables.args in a script passage as deprecated", () => {
                const { errors } = parsePassage(
                    "const a = State.variables.args[0];\n",
                    { formatVersion: "2.37.3", isScript: true },
                ).callbacks;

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
                    const { errors } = parsePassage(`${passage}\n`, {
                        formatVersion: "2.37.3",
                    }).callbacks;

                    expect(
                        errors.map((e) => [
                            e.message,
                            diagnosticFixes(e).preferredFix !== undefined,
                        ]),
                    ).to.eql(expected.map((m) => [m, m === withFix]));
                });
            }
        });

        describe("API use that depends on the format version", () => {
            // Each row is [title, passage, SugarCube version, errors, whether
            // it's a script passage]
            for (const [title, passage, formatVersion, errors, isScript] of [
                [
                    "should error on a too-new Setting call in a script passage",
                    'Setting.addValue("x", 1);\n',
                    "2.36.1",
                    [
                        "Error@1:8-16 not-available-yet: `Setting.addValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                    true,
                ],
                [
                    "should error on a too-new Setting call in a <<script>> block",
                    '<<script>>Setting.getValue("x");<</script>>\n',
                    "2.36.1",
                    [
                        "Error@1:18-26 not-available-yet: `Setting.getValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                ],
                [
                    "should not error on a Setting call without a format version in a script passage",
                    'Setting.addValue("x", 1);\n',
                    undefined,
                    [],
                    true,
                ],
                [
                    "should error on a too-new Setting call in a back-ticked passage expression",
                    '<<goto `Setting.getValue("p")`>>',
                    "2.36.1",
                    [
                        "Error@1:16-24 not-available-yet: `Setting.getValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                ],
                [
                    "should warn on a deprecated method call in a <<run>> macro, tagged deprecated",
                    "<<run Save.slots.save(0)>>\n",
                    "2.37.0",
                    [
                        "Warning@1:17-21 deprecated [Deprecated]: `Save.slots.save` is deprecated as of SugarCube version 2.37.0; use `Save.browser.slot.save` instead",
                    ],
                ],
                [
                    "should locate a deprecated method call after desugared text in the passage text",
                    "<<set $x to $y and Save.slots.save(0)>>\n",
                    "2.37.0",
                    [
                        "Warning@1:30-34 deprecated [Deprecated]: `Save.slots.save` is deprecated as of SugarCube version 2.37.0; use `Save.browser.slot.save` instead",
                    ],
                ],
                [
                    "should warn on a deprecated property read in a <<print>> macro",
                    "<<print Story.title>>\n",
                    "2.37.0",
                    [
                        "Warning@1:14-19 deprecated [Deprecated]: `Story.title` is deprecated as of SugarCube version 2.37.0; use `Story.name` instead",
                    ],
                ],
                [
                    "should warn on a deprecated Passage object getter in a <<print>> macro",
                    '<<print Story.get("A").title>>\n',
                    "2.37.0",
                    [
                        "Warning@1:23-28 deprecated [Deprecated]: `<Passage>.title` is deprecated as of SugarCube version 2.37.0; use `<Passage>.name` instead",
                    ],
                ],
                [
                    "should warn on an assignment to a deprecated Config setting in a <<set>> macro on the setting name",
                    "<<set Config.saves.slots to 4>>\n",
                    "2.37.0",
                    [
                        "Warning@1:19-24 deprecated [Deprecated]: `Config.saves.slots` is deprecated as of SugarCube version 2.37.0; use `Config.saves.maxSlotSaves` instead",
                    ],
                ],
                [
                    "should warn on an assignment to a deprecated Config setting in a <<run>> macro",
                    "<<run Config.saves.slots = 4>>\n",
                    "2.37.0",
                    [
                        "Warning@1:19-24 deprecated [Deprecated]: `Config.saves.slots` is deprecated as of SugarCube version 2.37.0; use `Config.saves.maxSlotSaves` instead",
                    ],
                ],
                [
                    "should error on a read of a throwing Config setting in a <<print>> macro, untagged",
                    "<<print Config.saves.slots>>\n",
                    "2.37.0",
                    [
                        "Error@1:21-26 removed: `Config.saves.slots` can't be read as of SugarCube version 2.37.0; use `Config.saves.maxSlotSaves` instead",
                    ],
                ],
                [
                    "should error on a built-in used through SugarCube that it doesn't export in a <<run>> macro",
                    '<<run SugarCube.recall("k")>>\n',
                    "2.37.3",
                    [
                        "Error@1:16-22 not-exported: `recall` isn't on the `SugarCube` object; use `recall` directly",
                    ],
                ],
                [
                    "should error on a too-new Setting call in a <<run>> macro",
                    '<<run Setting.setValue("muted", true)>>\n',
                    "2.36.1",
                    [
                        "Error@1:14-22 not-available-yet: `Setting.setValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                ],
                [
                    "should locate a too-new Setting call after desugared text in the passage text",
                    '<<set $x to $y and Setting.getValue("volume")>>\n',
                    "2.36.1",
                    [
                        "Error@1:27-35 not-available-yet: `Setting.getValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                ],
                [
                    "should error on a too-new window.SugarCube.Setting call",
                    '<<run window.SugarCube.Setting.setValue("muted", true)>>\n',
                    "2.36.1",
                    [
                        "Error@1:31-39 not-available-yet: `Setting.setValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                ],
                [
                    "should not error on a too-new call through a local binding that shadows Setting",
                    '<<run ((Setting) => Setting.setValue("muted", true))(_s)>>\n',
                    "2.36.1",
                    [],
                ],
                [
                    "should error on a too-new Setting call in a <<set>> to a temporary variable",
                    '<<set _v to Setting.getValue("volume")>>\n',
                    "2.36.1",
                    [
                        "Error@1:20-28 not-available-yet: `Setting.getValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                ],
                [
                    "should error on a too-new SugarCube.Setting call",
                    '<<set _v to SugarCube.Setting.getValue("volume")>>\n',
                    "2.36.1",
                    [
                        "Error@1:30-38 not-available-yet: `Setting.getValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                ],
                [
                    "should not error on a bare read of a too-new Setting method",
                    "<<if Setting.addValue>>yes<</if>>\n",
                    "2.36.1",
                    [],
                ],
                [
                    "should not error on an optional call of a too-new Setting method",
                    '<<run Setting.addValue?.("x", 1)>>\n',
                    "2.36.1",
                    [],
                ],
                [
                    "should not error on a Setting call at the version it was added in",
                    '<<run Setting.setValue("muted", true)>>\n',
                    "2.37.0",
                    [],
                ],
                [
                    "should not error on a Setting call without a format version",
                    '<<run Setting.setValue("muted", true)>>\n',
                    undefined,
                    [],
                ],
                [
                    "should not error on a Setting call with an unparseable format version",
                    '<<run Setting.setValue("muted", true)>>\n',
                    "not-a-version",
                    [],
                ],
                [
                    "should error on a too-new method in Story JavaScript",
                    "Save.browser.slot.save(1);\n",
                    "2.36.1",
                    [
                        "Error@1:18-22 not-available-yet: `Save.browser.slot.save` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                    true,
                ],
                [
                    "should error on a too-new method in a <<run>> macro",
                    "<<run Save.browser.slot.save(0)>>\n",
                    "2.36.1",
                    [
                        "Error@1:24-28 not-available-yet: `Save.browser.slot.save` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                ],
                [
                    "should locate a too-new method after desugared text in the passage text",
                    "<<set $x to $y and Story.filter(f)>>\n",
                    "2.36.1",
                    [
                        "Error@1:25-31 not-available-yet: `Story.filter` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                ],
                [
                    "should not error on a too-new method that an optional chain guards in a <<run>> macro",
                    "<<run Save.browser?.slot.save(0)>>\n",
                    "2.36.1",
                    [],
                ],
                [
                    "should error on a too-new method that an optional chain doesn't guard in a <<run>> macro",
                    "<<run State.metadata?.entries()>>\n",
                    "2.35.0",
                    [
                        "Error@1:22-29 not-available-yet: `State.metadata.entries` isn't available until SugarCube version 2.36.0 but your StoryFormat version is 2.35.0",
                    ],
                ],
                [
                    "should not error on a too-new method without a format version",
                    "<<run Save.browser.slot.save(0)>>\n",
                    undefined,
                    [],
                ],
                [
                    "should error on a too-new global function in Story JavaScript",
                    'let a = triggerEvent("x");\n',
                    "2.36.1",
                    [
                        "Error@1:8-20 not-available-yet: `triggerEvent` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                    ],
                    true,
                ],
                [
                    "should error on a too-new global function in an <<if>> macro",
                    '<<if $x is 1 and hasVisited("p")>><</if>>\n',
                    "2.6.0",
                    [
                        "Error@1:17-27 not-available-yet: `hasVisited` isn't available until SugarCube version 2.7.0 but your StoryFormat version is 2.6.0",
                    ],
                ],
            ] as [string, string, string | undefined, string[], boolean?][]) {
                it(title, () => {
                    expect(
                        parsePassage(passage, { formatVersion, isScript })
                            .errors,
                    ).to.eql(errors);
                });
            }
        });

        describe("macros", () => {
            // Each row is [title, passage, macros (or undefined for the
            // built-in ones), errors, SugarCube version]
            for (const [title, passage, macros, errors, formatVersion] of [
                [
                    "should error on a macro when the story format's version is earlier than when the macro was added to SugarCube",
                    "Let's go: <<testy>>\n",
                    [{ ...buildMacroInfo({ name: "testy" }), since: "2.1.1" }],
                    [
                        "Error@1:10-19 not-available-yet: `testy` isn't available until SugarCube version 2.1.1 but your StoryFormat version is 2.1",
                    ],
                    "2.1",
                ],
                [
                    "should error on a macro when the story format's version is later than when the macro was removed from SugarCube",
                    "Let's go: <<testy>>\n",
                    [{ ...buildMacroInfo({ name: "testy" }), removed: "2.1" }],
                    [
                        "Error@1:10-19 removed: `testy` was removed in SugarCube version 2.1 and your StoryFormat version is 2.1",
                    ],
                    "2.1",
                ],
                [
                    "should error on a macro inside a link setter",
                    "Let's go: [[passage][<<testy>>]]\n",
                    [buildMacroInfo({ name: "testy" })],
                    [
                        // The link hides the macro, so the setter also has a syntax error
                        "Warning@1:21-30 link-setter-ignores-macros: Macros aren't evaluated inside link setters",
                        "Error@1:21-22 incorrect-javascript: Unexpected token '<'",
                    ],
                ],
                // The body boundary table checks each hidden macro's message and range
                [
                    "should warn on a hidden macro with the hidden-macro code",
                    '<a title="<<print $x>>">y</a>',
                    undefined,
                    [
                        'Warning@1:10-22 hidden-macro: SugarCube won\'t run a macro inside an HTML tag. To set an attribute from TwineScript, use an attribute directive, like `@title="$x"`.',
                    ],
                ],
                [
                    "should error on a closing macro that isn't a container",
                    "Let's go: <</testy>>\n",
                    [buildMacroInfo({ name: "testy" })],
                    [
                        "Error@1:10-20 macro-has-no-closing-macro: <<testy>> macro isn't a container and so doesn't have a closing macro",
                    ],
                ],
                [
                    "should error on a container macro that's missing its closing macro",
                    "Let's go: <<testy>>\n",
                    [buildMacroInfo({ name: "testy", container: true })],
                    [
                        "Error@1:10-19 missing-close-macro: Closing macro <</testy>> not found",
                    ],
                ],
                [
                    "should error on a container macro that's missing its opening macro",
                    "Let's go: <</testy>>\n",
                    [buildMacroInfo({ name: "testy", container: true })],
                    [
                        "Error@1:10-20 missing-open-macro: Opening macro <<testy>> not found",
                    ],
                ],
                [
                    "should warn on a container macro whose closing macro uses the alternate 'end' format",
                    "Let's go: <<testy>><<endtesty>>\n",
                    [buildMacroInfo({ name: "testy", container: true })],
                    [
                        "Warning@1:21-29 deprecated [Deprecated]: <<endtesty>> is deprecated; use <</testy>> instead",
                    ],
                ],
                [
                    "should warn on each tag of <<silently>> at SugarCube 2.37.0, naming <<silent>>, tagged deprecated",
                    "<<silently>>x<</silently>>\n",
                    undefined,
                    [
                        "Warning@1:2-10 deprecated [Deprecated]: `<<silently>>` is deprecated as of SugarCube version 2.37.0; use `<<silent>>` instead",
                        "Warning@1:16-24 deprecated [Deprecated]: `<<silently>>` is deprecated as of SugarCube version 2.37.0; use `<<silent>>` instead",
                    ],
                    "2.37.0",
                ],
                [
                    "should span the whole name of a deprecated macro whose name starts with end",
                    "<<endtesty>>\n",
                    [
                        {
                            ...buildMacroInfo({ name: "endtesty" }),
                            deprecated: true,
                        },
                    ],
                    [
                        "Warning@1:2-10 deprecated [Deprecated]: `<<endtesty>>` is deprecated",
                    ],
                    "2.37.3",
                ],
                [
                    "should error on a child macro that isn't contained in its required parent",
                    "Let's go: <<a>>\n<<b>>\n<<b>>\n<</a>>\n<<b>>\n",
                    [
                        buildMacroInfo({ name: "a", container: true }),
                        {
                            ...buildMacroInfo({ name: "b" }),
                            parents: [{ name: "a", max: 2 }],
                        },
                    ],
                    [
                        "Error@5:0-5 missing-parent-macro: Must be inside <<a>> macro",
                    ],
                ],
                [
                    "should error on a container macro that has too many children",
                    "Let's go: <<a>>\n<<b>>\n<<b>>\n<<b>>\n<</a>>\n",
                    [
                        buildMacroInfo({ name: "a", container: true }),
                        {
                            ...buildMacroInfo({ name: "b" }),
                            parents: [{ name: "a", max: 2 }],
                        },
                    ],
                    [
                        "Error@4:0-5 too-many-child-macros: Child macro <<b>> can be used at most 2 times",
                    ],
                ],
                [
                    "should not error on a nested container macro that has just enough children",
                    "Let's go: <<a>>\n<<b>>\n<<a>>\n<<b>>\n<</a>>\n<</a>>\n<<a>>\n<<a>>\n<<b>>\n<</a>>\n<<b>>\n<</a>>\n",
                    [
                        buildMacroInfo({ name: "a", container: true }),
                        {
                            ...buildMacroInfo({ name: "b" }),
                            parents: [{ name: "a", max: 1 }],
                        },
                    ],
                    [],
                ],
                // Macro arguments
                [
                    "should raise an error on a malformed string",
                    "Let's go: <<a 'unterminated>>\n",
                    undefined,
                    [
                        "Error@1:14-27 macro-argument-parsing-error: Unable to parse macro argument: unterminated single quoted string",
                    ],
                ],
                [
                    "should not error on an array argument",
                    "Let's go: <<a [1, 2, 3]>>\n",
                    undefined,
                    [],
                ],
                [
                    "should not error on an object argument",
                    "Let's go: <<a {1: 2, 3: 4}>>\n",
                    undefined,
                    [],
                ],
                [
                    "should raise a warning for no arguments to a macro that expects them",
                    "Let's go: <<a>>\n",
                    [{ ...buildMacroInfo({ name: "a" }), arguments: true }],
                    ["Warning@1:12-13 expected-arguments: Expected arguments"],
                ],
                [
                    "should raise a warning for arguments to a macro that doesn't take them",
                    "Let's go: <<a testy whoops = 7>>\n",
                    [{ ...buildMacroInfo({ name: "a" }), arguments: false }],
                    [
                        "Warning@1:14-30 expected-no-arguments: Expected no arguments",
                    ],
                ],
                [
                    "should do nothing for a macro whose arguments are undefined",
                    "Let's go: <<a [no error here]>>\n",
                    [buildMacroInfo({ name: "a" })],
                    [],
                ],
                [
                    "should not error on link values",
                    "Let's go: <<a [[Passage Name<-Display text][$testy to 7]]>>\n",
                    [buildMacroInfoWithArgs({ name: "a", args: ["link"] })],
                    [],
                ],
                [
                    "should raise an error for a non-boolean argument to a macro that takes a boolean",
                    "Let's go: <<a 1>>\n",
                    [buildMacroInfoWithArgs({ name: "a", args: ["boolean"] })],
                    [
                        "Error@1:14-15 invalid-macro-arguments: Argument is not a boolean",
                    ],
                ],
                [
                    "should not raise an error for a closing tag of a container macro that takes an argument",
                    "Let's go: <<a 1>><</a>>\n",
                    [
                        buildMacroInfoWithArgs({
                            name: "a",
                            container: true,
                            args: ["number"],
                        }),
                    ],
                    [],
                ],
                [
                    "should raise a warning for a closing macro with any arguments",
                    "Let's go: <<a 1>><</a flooby>>\n",
                    [
                        buildMacroInfoWithArgs({
                            name: "a",
                            container: true,
                            args: ["number"],
                        }),
                    ],
                    [
                        "Warning@1:22-28 expected-no-arguments: Closing macros don't take arguments",
                    ],
                ],
                [
                    "should warn on linkNoSetter values with a setter",
                    "Let's go: <<a [[Passage Name<-Display text][$testy to 7]]>>\n",
                    [
                        buildMacroInfoWithArgs({
                            name: "a",
                            args: ["linkNoSetter"],
                        }),
                    ],
                    [
                        "Warning@1:14-57 macro-argument-warning: Argument is a link, but does not allow setter syntax",
                    ],
                ],
            ] as [
                string,
                string,
                MacroInfo[] | undefined,
                string[],
                string?,
            ][]) {
                it(title, () => {
                    expect(
                        parsePassage(passage, { macros, formatVersion }).errors,
                    ).to.eql(errors);
                });
            }

            it("should offer a preferred fix on each tag of <<silently>> that renames it to <<silent>>", () => {
                const { errors } = parsePassage(
                    "<<silently>>x<</silently>>\n",
                    { formatVersion: "2.37.3" },
                ).callbacks;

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
                    const { errors } = parsePassage(`${passage}\n`, {
                        formatVersion,
                    }).callbacks;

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
                    const macros = tweeConfigFileToMacrosAndEnums(yaml, true)
                        .macrosAndEnums?.macros;

                    const { errors } = parsePassage("A macro: <<testy>>.\n", {
                        formatVersion: version,
                        macros,
                    }).callbacks;

                    expect(errors.map((e) => e.message)).to.eql(messages);
                    expect(errors.map((e) => diagnosticFixes(e))).to.eql(
                        messages.map(() => ({})),
                    );
                });
            }

            it("should put the closer warning on <<endsilently>>'s name, where its strikethrough is", () => {
                const { callbacks, tokens } = parsePassage(
                    "<<silently>>x<<endsilently>>\n",
                    { formatVersion: "2.37.3" },
                );

                expect(tokens).to.eql([
                    "silently@1:2 function deprecated",
                    "endsilently@1:15 function deprecated",
                ]);
                expect(callbacks.errors.map((e) => e.range)).to.eql([
                    Range.create(1, 2, 1, 10),
                    Range.create(1, 15, 1, 26),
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

            describe("macro arguments", () => {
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
                        const { callbacks } = parsePassage(
                            `Let's go: <<a bare ${receiver}>>\n`,
                            {
                                macros: [
                                    buildMacroInfoWithArgs({
                                        name: "a",
                                        args: ["bareword &+ receiver"],
                                    }),
                                ],
                            },
                        );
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
            });
        });

        describe("html and svg attributes", () => {
            // The browser lowercases attribute names, so SugarCube honors any case
            for (const [title, passage, errors] of [
                [
                    "should error on an HTML tag with both data-passage and href attributes",
                    'Some content.\nThis is no good: <a href="https://tech.omfg" data-passage = "OtherPassage">.\n',
                    [
                        'Error@2:45-57 either-data-passage-or-href: Both "data-passage" and "href" attributes aren\'t allowed',
                    ],
                ],
                [
                    "should error on an HTML tag whose data-setter attribute has an @ evaluation directive",
                    'Some content.\nThis is no good: <a @data-setter = "_id to 7">.\n',
                    [
                        'Error@2:20-21 no-evaluation-directive: "data-setter" can\'t have an evaluation directive',
                    ],
                ],
                [
                    "should error on an HTML tag whose data-setter attribute has an sc-eval evaluation directive",
                    'Some content.\nThis is no good: <a sc-eval:data-setter = "_id to 7">.\n',
                    [
                        'Error@2:20-28 no-evaluation-directive: "data-setter" can\'t have an evaluation directive',
                    ],
                ],
                [
                    "should error on uppercase data-passage and href attributes",
                    '<a DATA-PASSAGE="Next" HREF="x">go</a>',
                    [
                        'Error@1:3-15 either-data-passage-or-href: Both "data-passage" and "href" attributes aren\'t allowed',
                    ],
                ],
                [
                    "should error on an uppercase data-setter attribute that has an @ evaluation directive",
                    '<a data-passage="Next" @DATA-SETTER="$x to 1">go</a>',
                    [
                        'Error@1:23-24 no-evaluation-directive: "data-setter" can\'t have an evaluation directive',
                    ],
                ],
            ] as [string, string, string[]][]) {
                it(title, () => {
                    expect(parsePassage(passage).errors).to.eql(errors);
                });
            }
        });
    });
});
