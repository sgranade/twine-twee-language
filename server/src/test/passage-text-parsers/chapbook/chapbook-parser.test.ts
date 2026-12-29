import "mocha";
import { expect } from "chai";
import { Location, Range } from "vscode-languageserver";

import { DecorationType } from "@tt3/shared";
import { buildInsertInfo } from "./inserts/insert-builders";
import { buildModifierInfo } from "./modifiers/modifier-builders";
import { MockCallbacks, buildParsingState, buildPassage } from "../../builders";
import {
    describeError,
    describeReference,
    describeToken,
} from "../describe-results";
import { ParseLevel } from "../../../parser-types";
import { ProjSymbol } from "../../../project-index";
import {
    ArgumentRequirement,
    ChapbookSymbol,
    ChapbookSymbolKind,
    InsertInfo,
    InsertTokens,
    ModifierInfo,
    OChapbookSymbolKind,
    ValueType,
} from "../../../passage-text-parsers/chapbook/types";

import * as uut from "../../../passage-text-parsers/chapbook";

/**
 * Parse the text of a passage that has no name or tags in its parsing state,
 * unless it's a script passage.
 *
 * @param passage Text to parse. It starts on line 1, after a header line.
 * @returns The callbacks, and their results as the strings that
 * `describe-results.ts` documents.
 */
function parsePassage(
    passage: string,
    {
        formatVersion,
        inserts,
        modifiers,
        isScript = false,
        parseLevel,
    }: {
        formatVersion?: string;
        /** With `modifiers`, replaces the built-in inserts and modifiers. */
        inserts?: InsertInfo[];
        /** With `inserts`, replaces the built-in inserts and modifiers. */
        modifiers?: ModifierInfo[];
        isScript?: boolean;
        parseLevel?: ParseLevel;
    } = {},
) {
    const header = isScript ? ":: Passage [script]\n" : ":: Passage\n";
    const callbacks = new MockCallbacks();
    const state = buildParsingState({
        content: header + passage,
        callbacks,
        parseLevel,
    });
    state.storyFormat = { format: "Chapbook", formatVersion };
    if (isScript) state.currentPassage = buildPassage({ isScript });
    const parser = uut.getChapbookParser(
        formatVersion,
        inserts || modifiers
            ? {
                  allInserts: () => inserts ?? [],
                  allModifiers: () => modifiers ?? [],
              }
            : undefined,
    );
    parser?.parsePassageText(passage, header.length, state);

    return {
        callbacks,
        references: callbacks.references.map((r) =>
            describeReference(r, OChapbookSymbolKind),
        ),
        tokens: callbacks.tokens.map((t) =>
            describeToken(t, state.textDocument),
        ),
        errors: callbacks.errors.map(describeError),
    };
}

/** JavaScript that adds a custom insert or modifier, whose object is on the third line. */
function addCustom(group: "inserts" | "modifiers", info: string): string {
    return `engine.extend('2.0.1', () => {\nengine.template.${group}.add(\n${info}\n);\n});\n`;
}

/** The definition of a custom insert or modifier that has only a match. */
function buildDefinition(
    kind: ChapbookSymbolKind,
    match: RegExp,
    range: Range,
): ProjSymbol {
    return {
        name: match.source,
        contents: match.source,
        location: Location.create("fake-uri", range),
        kind,
        match,
    } as ChapbookSymbol;
}

describe("Chapbook Parser", () => {
    for (const [title, parseLevel, definitions] of [
        [
            "should parse engine extension calls even when only parsing passage names",
            ParseLevel.PassageNames,
            [
                buildDefinition(
                    OChapbookSymbolKind.CustomInsert,
                    /hi/,
                    Range.create(4, 9, 4, 11),
                ),
            ],
        ],
        [
            "should not parse engine extension calls when only parsing the StoryData passage",
            ParseLevel.StoryData,
            [],
        ],
    ] as [string, ParseLevel, ProjSymbol[]][]) {
        it(title, () => {
            const { callbacks } = parsePassage(
                "[javascript]\n" + addCustom("inserts", "{match: /hi/}"),
                { formatVersion: "2.0.1", parseLevel },
            );

            expect(callbacks.definitions).to.eql(definitions);
        });
    }

    it("should parse a variable and property set in a vars section even when only parsing passage names", () => {
        const { references } = parsePassage(
            "var1.prop: var2\n--\nThis is {var3}\n",
            { parseLevel: ParseLevel.PassageNames },
        );

        expect(references).to.eql([
            "var1@1:0-4 VariableSet",
            "var1.prop@1:5-9 PropertySet",
        ]);
    });

    it("should treat collision-prone browser global names as story variables", () => {
        const { references } = parsePassage(
            "location: 'cave'\n--\n{location} {document.title}\n",
        );

        expect(references).to.eql([
            "location@1:0-8 VariableSet",
            "location@3:1-9 Variable",
        ]);
    });

    describe("script passages", () => {
        it("should parse engine extension calls in script passages", () => {
            const { callbacks } = parsePassage(
                addCustom("inserts", "{match: /hi/}"),
                { formatVersion: "2.0.1", isScript: true },
            );

            expect(callbacks.definitions).to.eql([
                buildDefinition(
                    OChapbookSymbolKind.CustomInsert,
                    /hi/,
                    Range.create(3, 9, 3, 11),
                ),
            ]);
        });

        for (const [title, passage, references] of [
            [
                "should parse engine state set calls in script passages",
                "engine.state.set('v.p1.p2', 'value');\n",
                [
                    "v@1:18-19 VariableSet",
                    "v.p1@1:20-22 PropertySet",
                    "v.p1.p2@1:23-25 PropertySet",
                ],
            ],
            [
                "should not parse vars in script passages that are formatted like Chapbook var section",
                "\n var1: 17\n--\n",
                [],
            ],
            [
                "should read engine state get calls and ignore non-literal or escaped keys",
                "engine.state.get('a.b'); engine.state.get(k); engine.state.get('\\x66oo'); engine.state.get('a b');\n",
                [
                    "a@1:18-19 Variable",
                    "k@1:42-43 ConditionalReference",
                    "a.b@1:20-21 Property",
                ],
            ],
            [
                "should continue a get's path through chained static members, stopping at an index or call",
                "engine.state.get('p.stats').str = 1; engine.state.get('list')[0].x; engine.state.get('inv').push(y).z;\n",
                [
                    "p@1:18-19 Variable",
                    "list@1:55-59 Variable",
                    "inv@1:86-89 Variable",
                    "y@1:97-98 ConditionalReference",
                    "p.stats@1:20-25 Property",
                    "p.stats.str@1:28-31 PropertySet",
                    "inv.push@1:92-96 Property isCallee",
                ],
            ],
            [
                "should treat setDefault as an assignment and follow the engine.state alias in const s = engine.state;",
                "const s = engine.state; s.setDefault('a', 1); s.get('b');\n",
                [
                    "s@1:6-7 RootDeclaration",
                    "a@1:38-39 VariableSet",
                    "b@1:53-54 Variable",
                ],
            ],
            [
                "should treat setDefault as an assignment and follow the engine.state alias in const { state: s } = engine;",
                "const { state: s } = engine; s.setDefault('a', 1); s.get('b');\n",
                [
                    "s@1:15-16 RootDeclaration",
                    "a@1:43-44 VariableSet",
                    "b@1:58-59 Variable",
                ],
            ],
            [
                "should capture bare names in script passages as conditional references",
                "\n a = 1; b.c = 2\n",
                [
                    "a@2:1-2 ConditionalReference",
                    "b@2:8-9 ConditionalReference",
                ],
            ],
            [
                "should record root-level declarations in script passages and no story variables for them",
                "var gold = 1; function f(x) { let y; } class C {} gold; engine; go(); config;\n",
                [
                    "gold@1:4-8 RootDeclaration",
                    "f@1:23-24 RootDeclaration",
                    "C@1:45-46 RootDeclaration",
                    "config@1:70-76 Variable",
                ],
            ],
            [
                "should not index escaped spellings of bare names",
                "g\\u006Fld; gold;\n",
                ["gold@1:11-15 ConditionalReference"],
            ],
            // Opaque assignments
            [
                "should judge engine.state.set and setDefault by their value argument",
                "engine.state.set('r', fn()); engine.state.set('x', 5);const s = engine.state; s.setDefault('p', player);",
                [
                    "r@1:18-19 VariableSet opaque",
                    "fn@1:22-24 ConditionalReference",
                    "x@1:47-48 VariableSet",
                    "s@1:60-61 RootDeclaration",
                    "p@1:92-93 VariableSet opaque",
                    "player@1:96-102 ConditionalReference",
                ],
            ],
            [
                "should mark a property-path set opaque at the property, not the variable",
                "engine.state.set('a.b', fn());",
                [
                    "a@1:18-19 VariableSet",
                    "fn@1:24-26 ConditionalReference",
                    "a.b@1:20-21 PropertySet opaque",
                ],
            ],
            [
                "should ignore a self-reference through engine.state.get",
                "engine.state.set('inv', engine.state.get('inv') || {});",
                ["inv@1:18-21 VariableSet", "inv@1:42-45 Variable"],
            ],
            [
                "should never mark a conditional reference opaque",
                "a = fn(); b.c = fn();",
                [
                    "a@1:0-1 ConditionalReference",
                    "fn@1:4-6 ConditionalReference",
                    "b@1:10-11 ConditionalReference",
                    "fn@1:16-18 ConditionalReference",
                ],
            ],
        ] as [string, string, string[]][]) {
            it(title, () => {
                expect(
                    parsePassage(passage, { isScript: true }).references,
                ).to.eql(references);
            });
        }
    });

    describe("vars section", () => {
        it("should capture decoration ranges for the vars section", () => {
            const { callbacks } = parsePassage("\n var1: 17\n--\n");

            expect(callbacks.decorationRanges).to.eql([
                {
                    type: DecorationType.ChapbookVarsSection,
                    range: Range.create(1, 0, 2, 9999),
                },
            ]);
        });

        for (const [title, passage, references] of [
            [
                "should capture a variable set reference for a variable name",
                "\n var1: 17\n--\n",
                ["var1@2:1-5 VariableSet"],
            ],
            [
                "should capture a variable set reference for a variable name with a dollar sign",
                "\n$var1: 17\n--\n",
                ["$var1@2:0-5 VariableSet"],
            ],
            [
                "should capture references for a variable name and its property",
                "\n var1.prop: 17\n--\n",
                ["var1@2:1-5 VariableSet", "var1.prop@2:6-10 PropertySet"],
            ],
            [
                "should capture a reference for variables used in conditions",
                "\n var_2 (var_1 || otherVar < 2): 17\n--\n",
                [
                    "var_1@2:8-13 Variable",
                    "otherVar@2:17-25 Variable",
                    "var_2@2:1-6 VariableSet",
                ],
            ],
            [
                "should capture a reference for a variable's condition that itself contains a variable",
                "\n var1 (var2): 17\n--\n",
                ["var2@2:7-11 Variable", "var1@2:1-5 VariableSet"],
            ],
            [
                "should capture a reference for a variable's value that itself contains a variable",
                "\n var1: 1 + var2\n--\n",
                ["var1@2:1-5 VariableSet", "var2@2:11-15 Variable"],
            ],
            [
                "should not capture a reference for a variable's value that contains a namespace function",
                "\n var1: Math.floor(1.1)\n--\n",
                ["var1@2:1-5 VariableSet opaque"],
            ],
            // Opaque assignments
            [
                "should mark an entry with an opaque value opaque",
                "r: fn()\np: list[i]\nm: Math.PI\nx: 5\n--\n",
                [
                    "r@1:0-1 VariableSet opaque",
                    "fn@1:3-5 Variable",
                    "p@2:0-1 VariableSet opaque",
                    "list@2:3-7 Variable",
                    "i@2:8-9 Variable",
                    "m@3:0-1 VariableSet opaque",
                    "x@4:0-1 VariableSet",
                ],
            ],
            [
                "should record an entry's copies of story state as shape sources",
                "p: player\ns: clone(player.stats)\no: {...base, a: 1}\n--\n",
                [
                    "p@1:0-1 VariableSet shapeSources=player",
                    "player@1:3-9 Variable",
                    "s@2:0-1 VariableSet shapeSources=player.stats",
                    "clone@2:3-8 Variable",
                    "player@2:9-15 Variable",
                    "player.stats@2:16-21 Property",
                    "o@3:0-1 VariableSet shapeSources=base",
                    "o.a@3:13-14 PropertySet",
                    "base@3:7-11 Variable",
                ],
            ],
            [
                "should mark a property entry opaque at the property, not the variable",
                "a.b: fn()\n--\n",
                [
                    "a@1:0-1 VariableSet",
                    "a.b@1:2-3 PropertySet opaque",
                    "fn@1:5-7 Variable",
                ],
            ],
            [
                "should mark a conditional entry by its value, not its condition",
                "r (flag): fn()\ns (fn()): 5\n--\n",
                [
                    "flag@1:3-7 Variable",
                    "r@1:0-1 VariableSet opaque",
                    "fn@1:10-12 Variable",
                    "fn@2:3-5 Variable",
                    "s@2:0-1 VariableSet",
                ],
            ],
            [
                "should ignore an entry's self-reference",
                "inv: inv || {}\n--\n",
                ["inv@1:0-3 VariableSet", "inv@1:5-8 Variable"],
            ],
        ] as [string, string, string[]][]) {
            it(title, () => {
                expect(parsePassage(passage).references).to.eql(references);
            });
        }

        for (const [title, passage, tokens] of [
            [
                "should set semantic tokens for a variable name and its numeric value",
                "\n var1: 17\n--\n",
                ["var1@2:1 variable modification", "17@2:7 number"],
            ],
            [
                "should set semantic token for a variable name and its property",
                "\n var1.prop: 17\n--\n",
                [
                    "var1@2:1 variable modification",
                    "prop@2:6 property modification",
                    "17@2:12 number",
                ],
            ],
            [
                "should set a semantic token for a variable's condition",
                "\n var1 (true): 17\n--\n",
                [
                    "var1@2:1 variable modification",
                    "true@2:7 keyword",
                    "17@2:14 number",
                ],
            ],
            [
                "should set a semantic token for a variable's string value",
                "\n var1: 'hiya'\n--\n",
                ["var1@2:1 variable modification", "'hiya'@2:7 string"],
            ],
            [
                "should set a semantic token for a variable's boolean value",
                "\n var1: true\n--\n",
                ["var1@2:1 variable modification", "true@2:7 keyword"],
            ],
            [
                "should set a semantic token for a variable's value's operator",
                "\n var1: 1 +\n--\n",
                [
                    "var1@2:1 variable modification",
                    "1@2:7 number",
                    "+@2:9 operator",
                ],
            ],
        ] as [string, string, string[]][]) {
            it(title, () => {
                expect(parsePassage(passage).tokens).to.eql(tokens);
            });
        }
    });

    describe("text section", () => {
        it("should create an embedded html document for the text section", () => {
            const { embeddedDocuments } = parsePassage(
                "var1: 17\n--\n[mock-mod]\nContent\n",
            ).callbacks;
            const [result] = embeddedDocuments;

            expect(embeddedDocuments.length).to.equal(1);
            expect(result.document.getText()).to.eql("[mock-mod]\nContent\n");
            expect(result.range).to.eql(Range.create(3, 0, 5, 0));
            expect(result.isPassage).to.be.true;
        });

        describe("modifiers", () => {
            describe("basic semantic tokens", () => {
                it("should set semantic tokens for known modifiers", () => {
                    const { tokens } = parsePassage(
                        "[ mod1 ; mod1 nice  nice ]\nContent\n",
                        { modifiers: [buildModifierInfo({ match: /^mod1/ })] },
                    );

                    expect(tokens).to.eql([
                        "mod1@1:2 macro",
                        "mod1@1:9 macro",
                        "nice  nice@1:14 parameter",
                    ]);
                });

                for (const [title, passage, tokens] of [
                    [
                        "should set semantic tokens for unknown modifiers",
                        "[ mod1 ; mod2 nice  nice ]\nContent\n",
                        ["mod1@1:2 function", "mod2 nice  nice@1:9 function"],
                    ],
                    [
                        "should set semantic tokens for modifiers that take quote marks into account",
                        '[ mod1 "and\\"; so" ; mod2 ]\nContent\n',
                        [
                            'mod1 "and\\"; so"@1:2 function',
                            "mod2@1:21 function",
                        ],
                    ],
                    [
                        "should set a comment token for a note modifier",
                        "[ note ]\nContent\n",
                        ["note@1:2 comment", "Content@2:0 comment"],
                    ],
                    [
                        "should set a semantic token for a note modifier",
                        "Content before\n[mod; n.b. ]\nA note\nMore note\n[continue]\nUnnoteable.\n",
                        [
                            "mod@2:1 function",
                            "n.b.@2:6 comment",
                            "A note@3:0 comment",
                            "More note@4:0 comment",
                            "continue@5:1 macro",
                        ],
                    ],
                ] as [string, string, string[]][]) {
                    it(title, () => {
                        expect(parsePassage(passage).tokens).to.eql(tokens);
                    });
                }

                for (const [formatVersion, isDeprecated] of [
                    ["2.0", false],
                    ["2.1", true],
                    ["2.2", true],
                    ["abc", false],
                ] as const) {
                    it(`should ${isDeprecated ? "" : "not "}indicate deprecation in the semantic token of a modifier deprecated in 2.1 when the story format version is ${formatVersion}`, () => {
                        const modifier = {
                            ...buildModifierInfo({ match: /^mod1/ }),
                            deprecated: "2.1",
                        };

                        const { tokens } = parsePassage("[mod1]\nContent\n", {
                            formatVersion,
                            modifiers: [modifier],
                        });

                        expect(tokens).to.eql([
                            `mod1@1:1 macro${isDeprecated ? " deprecated" : ""}`,
                        ]);
                    });
                }
            });

            describe("contents parsing", () => {
                for (const [description, modifiers, kind] of [
                    [
                        "a known",
                        [buildModifierInfo({ match: /^mock-mod/ })],
                        "BuiltInModifier",
                    ],
                    ["an unknown", [], "CustomModifier"],
                ] as [string, ModifierInfo[], string][]) {
                    it(`should capture a reference for ${description} modifier`, () => {
                        const { references } = parsePassage(
                            "[mock-mod]\nContent\n",
                            { modifiers },
                        );

                        expect(references).to.eql([`mock-mod@1:1-9 ${kind}`]);
                    });
                }

                for (const [title, passage, foldingRanges] of [
                    [
                        "should capture folding ranges for modifiers",
                        "[mock-mod]\r\nContent\r\n[othermod]\nMore stuff",
                        [Range.create(1, 0, 2, 7), Range.create(3, 0, 4, 10)],
                    ],
                    [
                        "should capture folding ranges for modifiers that don't include a final \\r\\n",
                        "[mock-mod]\nContent\n[othermod]\nMore stuff\r\n",
                        [Range.create(1, 0, 2, 7), Range.create(3, 0, 4, 10)],
                    ],
                    [
                        "should not capture folding ranges for a [cont] modifier",
                        "[mock-mod]\nContent\n[continue]\nMore stuff",
                        [Range.create(1, 0, 2, 7)],
                    ],
                ] as [string, string, Range[]][]) {
                    it(title, () => {
                        expect(
                            parsePassage(passage).callbacks.foldingRanges,
                        ).to.eql(foldingRanges);
                    });
                }

                it("should capture decoration ranges for modifiers that aren't [cont] or [note]", () => {
                    const { callbacks } = parsePassage(
                        "[mock-mod]\nContent\n[othermod]\nContent\n[continue]\nMore stuff\n[note]\nAnd more\n",
                    );

                    expect(callbacks.decorationRanges).to.eql([
                        {
                            type: DecorationType.ChapbookModifierContent,
                            range: Range.create(2, 0, 2, 9999),
                        },
                        {
                            type: DecorationType.ChapbookModifierContent,
                            range: Range.create(4, 0, 4, 9999),
                        },
                    ]);
                });

                it("should send the full text to the matching modifier", () => {
                    const modifier = buildModifierInfo({ match: /^mock-mod/ });
                    let passedText: string | undefined;
                    modifier.parse = (text: string) => {
                        passedText = text;
                    };

                    parsePassage("[mock-mod stuff that follows!]\nContent\n", {
                        modifiers: [modifier],
                    });

                    expect(passedText).to.equal("mock-mod stuff that follows!");
                });

                // A known modifier whose first argument has the given type
                const modifierTaking = (type: ValueType) => ({
                    ...buildModifierInfo({ match: /^mock(-|\s+)mod/ }),
                    firstArgument: {
                        required: ArgumentRequirement.required,
                        type,
                    },
                });

                for (const [title, type, passage, references] of [
                    [
                        "should create a variable reference for a first arg that's an expression and contains a variable",
                        ValueType.expression,
                        "[mock mod tempy + other.prop]\nContent\n",
                        [
                            "mock mod@1:1-9 BuiltInModifier",
                            "tempy@1:10-15 Variable",
                            "other@1:18-23 Variable",
                            "other.prop@1:24-28 Property",
                        ],
                    ],
                    [
                        "should create a passage reference for a first arg that's a passage",
                        ValueType.passage,
                        "[mock-mod 'arg']\nContent\n",
                        [
                            "mock-mod@1:1-9 BuiltInModifier",
                            "arg@1:11-14 Passage writtenIn=single-quoted-string",
                        ],
                    ],
                    [
                        "should create a passage reference for a non-link first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "[mock-mod 'arg']\nContent\n",
                        [
                            "mock-mod@1:1-9 BuiltInModifier",
                            "arg@1:11-14 Passage writtenIn=single-quoted-string",
                        ],
                    ],
                    [
                        "should not create a passage reference for a link first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "[mock-mod 'https://link.com']\nContent\n",
                        ["mock-mod@1:1-9 BuiltInModifier"],
                    ],
                    [
                        "should create variable and property references for a non-string first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "[mock-mod  arg.prop]\nContent\n",
                        [
                            "mock-mod@1:1-9 BuiltInModifier",
                            "arg@1:11-14 Variable",
                            "arg.prop@1:15-19 Property",
                        ],
                    ],
                ] as [string, ValueType, string, string[]][]) {
                    it(title, () => {
                        const modifiers = [modifierTaking(type)];

                        expect(
                            parsePassage(passage, { modifiers }).references,
                        ).to.eql(references);
                    });
                }

                for (const [title, type, passage, tokens] of [
                    [
                        "should create a passage semantic token for a first arg that's a passage",
                        ValueType.passage,
                        "[mock-mod 'arg']\nContent\n",
                        ["mock-mod@1:1 macro", "arg@1:11 class"],
                    ],
                    [
                        "should create a passage semantic token for a non-link first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "[mock-mod 'arg']\nContent\n",
                        ["mock-mod@1:1 macro", "arg@1:11 class"],
                    ],
                    [
                        "should create a string semantic token for a link first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "[mock-mod 'https://link.com']\nContent\n",
                        [
                            "mock-mod@1:1 macro",
                            "'https://link.com'@1:10 string",
                        ],
                    ],
                    [
                        "should create a variable semantic token for a non-string first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "[mock-mod  arg]\nContent\n",
                        ["mock-mod@1:1 macro", "arg@1:11 variable"],
                    ],
                ] as [string, ValueType, string, string[]][]) {
                    it(title, () => {
                        const modifiers = [modifierTaking(type)];

                        expect(
                            parsePassage(passage, { modifiers }).tokens,
                        ).to.eql(tokens);
                    });
                }

                for (const [title, passage, references] of [
                    [
                        "should capture variables in a javascript modifier",
                        "Stuff\n\n[javascript]\n  engine.state.set('newVar', 1);\n",
                        [
                            "javascript@3:1-11 BuiltInModifier",
                            "newVar@4:20-26 VariableSet",
                        ],
                    ],
                    [
                        "should capture bare names in a javascript modifier as conditional references",
                        "Stuff\n\n[javascript]\n  a = 1; b.c = 2;\n",
                        [
                            "javascript@3:1-11 BuiltInModifier",
                            "a@4:2-3 ConditionalReference",
                            "b@4:9-10 ConditionalReference",
                        ],
                    ],
                ] as [string, string, string[]][]) {
                    it(title, () => {
                        expect(parsePassage(passage).references).to.eql(
                            references,
                        );
                    });
                }

                for (const [
                    title,
                    modifier,
                    languageId,
                    contents,
                    isDeferred,
                ] of [
                    [
                        "should set an embedded document for a CSS modifier",
                        "cSs",
                        "css",
                        "Fake CSS\nMore fake\n",
                        false,
                    ],
                    [
                        "should set a deferred embedded document for a JavaScript modifier",
                        "jAvAScrIpT",
                        "javascript",
                        "let one = 2;\nconst three = 4;\n",
                        true,
                    ],
                ] as [string, string, string, string, boolean][]) {
                    it(title, () => {
                        const { callbacks } = parsePassage(
                            `Content before\n[mod; ${modifier} ]\n${contents}[continue]\nOther content.\n`,
                        );
                        // The first embedded document is the entire passage
                        const [, result] = callbacks.embeddedDocuments;

                        expect(result.document.getText()).to.eql(contents);
                        expect(result.document.languageId).to.eql(languageId);
                        expect(result.range).to.eql(Range.create(3, 0, 5, 0));
                        expect(result.deferToStoryFormat).to.equal(isDeferred);
                    });
                }
            });
        });

        describe("links", () => {
            const intro = "We shall introduce: a link!\nHere it is: ";

            for (const [link, tokens] of [
                ["[[]]", []],
                ["[[ target passage ]]", ["target passage@2:15 class"]],
                [
                    "[[display w a string | target passage]]",
                    [
                        "display w a string@2:14 string",
                        "|@2:33 keyword",
                        "target passage@2:35 class",
                    ],
                ],
                [
                    "[[display w a string -> target passage]]",
                    [
                        "display w a string@2:14 string",
                        "->@2:33 keyword",
                        "target passage@2:36 class",
                    ],
                ],
                [
                    "[[ target passage <- display w a string ]]",
                    [
                        "target passage@2:15 class",
                        "<-@2:30 keyword",
                        "display w a string@2:33 string",
                    ],
                ],
            ] as [string, string[]][]) {
                it(`should set ${tokens.length || "no"} semantic tokens for ${link}`, () => {
                    expect(parsePassage(`${intro}${link}\n`).tokens).to.eql(
                        tokens,
                    );
                });
            }

            for (const [link, reference] of [
                [
                    "[[ target passage ]]",
                    "target passage@2:15-29 Passage writtenIn=link-target-only",
                ],
                [
                    "[[display w a string | target passage ]]",
                    "target passage@2:35-49 Passage writtenIn=link-after-bar",
                ],
                [
                    "[[display w a string -> target passage ]]",
                    "target passage@2:36-50 Passage writtenIn=link-after-arrow",
                ],
                [
                    "[[ target passage <- display w a string ]]",
                    "target passage@2:15-29 Passage writtenIn=link-before-arrow",
                ],
            ]) {
                it(`should capture the passage reference for ${link}`, () => {
                    expect(parsePassage(`${intro}${link}\n`).references).to.eql(
                        [reference],
                    );
                });
            }
        });

        describe("html", () => {
            const style = "\n  html {\n    margin: 1px;\n  }\n";
            const passage = `Some content.\nMore content<style>${style}</style> And final content`;

            it("should set an embedded document for an HTML style tag", () => {
                // The first embedded document is the entire passage
                const [, result] =
                    parsePassage(passage).callbacks.embeddedDocuments;

                expect(result.document.getText()).to.eql(style);
                expect(result.document.languageId).to.eql("css");
                expect(result.range).to.eql(Range.create(2, 19, 6, 0));
            });

            it("should not set an index reference for an HTML style tag that contains curly braces", () => {
                expect(parsePassage(passage).references).to.eql([]);
            });
        });

        describe("inserts", () => {
            describe("basic semantic tokens", () => {
                for (const [title, passage, tokens] of [
                    [
                        "should produce semantic tokens for a variable insert",
                        "Some content.\nA variable insert: { varbl  }.\n",
                        ["varbl@2:21 variable"],
                    ],
                    // To make sure our string-and-insert parsing works as expected
                    [
                        "should produce semantic tokens for two variable inserts with a quote mark between them",
                        "Some content.\nA variable insert: { varbl  } var'bl 2 {varbl2}.\n",
                        ["varbl@2:21 variable", "varbl2@2:40 variable"],
                    ],
                    [
                        "should produce semantic tokens for a simple insert",
                        "Some content.\nA function insert: { back soon  }.\n",
                        ["back soon@2:21 function"],
                    ],
                    [
                        "should produce semantic tokens for an insert with an empty argument",
                        "Some content.\nA function insert: {back soon: }.\n",
                        ["back soon@2:20 function"],
                    ],
                    [
                        "should produce semantic tokens for an insert with an argument",
                        "Some content.\nA function insert: { back soon: 'arg'  }.\n",
                        ["back soon@2:21 function", "'arg'@2:32 string"],
                    ],
                    [
                        "should produce semantic tokens for an insert with an incomplete property",
                        "Some content.\nA function insert: {back soon, prop}.\n",
                        ["back soon@2:20 function"],
                    ],
                    [
                        "should produce semantic tokens for an insert with properties",
                        "Some content.\nA function insert: { back soon,  prop1: val1, prop2 : 'val2'  }.\n",
                        [
                            "back soon@2:21 function",
                            "prop1@2:33 property",
                            "val1@2:40 variable",
                            "prop2@2:46 property",
                            "'val2'@2:54 string",
                        ],
                    ],
                    [
                        "should produce semantic tokens for an insert with an arg and properties",
                        "Some content.\nA function insert: { back soon: arg,  prop1: val1, prop2 : val2  }.\n",
                        [
                            "back soon@2:21 function",
                            "arg@2:32 variable",
                            "prop1@2:38 property",
                            "val1@2:45 variable",
                            "prop2@2:51 property",
                            "val2@2:59 variable",
                        ],
                    ],
                    [
                        "should interleave the tokens of links and inserts in document order",
                        "Link: [[target]] insert {varbl} another link [[target2]].",
                        [
                            "target@1:8 class",
                            "varbl@1:25 variable",
                            "target2@1:47 class",
                        ],
                    ],
                ] as [string, string, string[]][]) {
                    it(title, () => {
                        expect(parsePassage(passage).tokens).to.eql(tokens);
                    });
                }

                for (const [formatVersion, isDeprecated] of [
                    ["2.0", false],
                    ["2.1", true],
                    ["2.2", true],
                    ["abc", false],
                ] as const) {
                    it(`should ${isDeprecated ? "" : "not "}indicate deprecation in the semantic token of an insert deprecated in 2.1 when the story format version is ${formatVersion}`, () => {
                        const insert = {
                            ...buildInsertInfo({ match: /^back soon/ }),
                            deprecated: "2.1",
                        };

                        const { tokens } = parsePassage(
                            "A function insert: {back soon}.\n",
                            { formatVersion, inserts: [insert] },
                        );

                        expect(tokens).to.eql([
                            `back soon@1:20 function${isDeprecated ? " deprecated" : ""}`,
                        ]);
                    });
                }
            });

            describe("contents parsing", () => {
                it("should capture a variable reference for a variable insert", () => {
                    const { references } = parsePassage(
                        "Some content.\nA variable insert: { var1.prop  }.\n",
                    );

                    expect(references).to.eql([
                        "var1@2:21-25 Variable",
                        "var1.prop@2:26-30 Property",
                    ]);
                });

                it("should capture a reference for an unknown insert", () => {
                    const { references } = parsePassage(
                        "Insert: {mock insert:  'arg'}",
                        { inserts: [] },
                    );

                    expect(references).to.eql([
                        "mock insert@1:9-20 CustomInsert",
                    ]);
                });

                // A known insert whose first argument has the given type, if any
                const insertTaking = (type?: ValueType) => {
                    const insert = buildInsertInfo({ match: /^mock insert/ });
                    insert.firstArgument.type = type;
                    return insert;
                };

                for (const [title, type, passage, references] of [
                    [
                        "should capture a reference for a known insert",
                        undefined,
                        "Insert: {mock insert:  'arg'}",
                        ["mock insert@1:9-20 BuiltInInsert"],
                    ],
                    [
                        "should capture an assignment in an insert's first arg as a property read, not a write",
                        undefined,
                        "Insert: {mock insert: a.b = 1}",
                        [
                            "a@1:22-23 Variable",
                            "a.b@1:24-25 Property",
                            "mock insert@1:9-20 BuiltInInsert",
                        ],
                    ],
                    [
                        "should capture a variable reference in an insert's first arg",
                        undefined,
                        "Insert: {mock insert:  arg}",
                        [
                            "arg@1:23-26 Variable",
                            "mock insert@1:9-20 BuiltInInsert",
                        ],
                    ],
                    [
                        "should create a variable reference for a first arg that's an expression and contains a variable",
                        ValueType.expression,
                        "Insert: {mock insert:  tempy.prop}",
                        [
                            "tempy@1:23-28 Variable",
                            "tempy.prop@1:29-33 Property",
                            "mock insert@1:9-20 BuiltInInsert",
                        ],
                    ],
                    [
                        "should create a passage reference for a first arg that's a passage",
                        ValueType.passage,
                        'Insert: {mock insert:  "arg"}',
                        [
                            "mock insert@1:9-20 BuiltInInsert",
                            "arg@1:24-27 Passage writtenIn=double-quoted-string",
                        ],
                    ],
                    [
                        "should create a passage reference for a non-link first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "Insert: {mock insert:  'arg'}",
                        [
                            "mock insert@1:9-20 BuiltInInsert",
                            "arg@1:24-27 Passage writtenIn=single-quoted-string",
                        ],
                    ],
                    [
                        "should not create a passage reference for a link first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "Insert: {mock insert:  'https://link.com'}",
                        ["mock insert@1:9-20 BuiltInInsert"],
                    ],
                    [
                        "should create a variable reference for a non-string first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "Insert: {mock insert:  arg.prop}",
                        [
                            "arg@1:23-26 Variable",
                            "arg.prop@1:27-31 Property",
                            "mock insert@1:9-20 BuiltInInsert",
                        ],
                    ],
                ] as [string, ValueType | undefined, string, string[]][]) {
                    it(title, () => {
                        const inserts = [insertTaking(type)];

                        expect(
                            parsePassage(passage, { inserts }).references,
                        ).to.eql(references);
                    });
                }

                for (const [title, type, passage, tokens] of [
                    [
                        "should create a passage semantic token for a first arg that's a passage",
                        ValueType.passage,
                        "Insert: {mock insert:  'arg'}",
                        ["mock insert@1:9 function", "arg@1:24 class"],
                    ],
                    [
                        "should create a passage semantic token for a non-link first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "Insert: {mock insert:  'arg'}",
                        ["mock insert@1:9 function", "arg@1:24 class"],
                    ],
                    [
                        "should create a string semantic token for a link first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "Insert: {mock insert:  'https://link.com'}",
                        [
                            "mock insert@1:9 function",
                            "'https://link.com'@1:23 string",
                        ],
                    ],
                    [
                        "should create a variable semantic token for a non-string first arg that's a urlOrPassage",
                        ValueType.urlOrPassage,
                        "Insert: {mock insert:  arg}",
                        ["mock insert@1:9 function", "arg@1:23 variable"],
                    ],
                ] as [string, ValueType, string, string[]][]) {
                    it(title, () => {
                        const inserts = [insertTaking(type)];

                        expect(
                            parsePassage(passage, { inserts }).tokens,
                        ).to.eql(tokens);
                    });
                }

                // Each row is [title, passage, each parsed insert's arguments]
                for (const [title, passage, parsed] of [
                    [
                        "should send the first arg to the matching insert",
                        "Insert: {mock insert:  'arg'}",
                        [
                            {
                                firstArgument: { text: "'arg'", at: 34 },
                                props: {},
                            },
                        ],
                    ],
                    [
                        "should handle multiple inserts in a row on the same line",
                        "Insert: {mock insert: 'arg}'} {mock insert: 'arg{'}",
                        [
                            {
                                firstArgument: { text: "'arg}'", at: 33 },
                                props: {},
                            },
                            {
                                firstArgument: { text: "'arg{'", at: 55 },
                                props: {},
                            },
                        ],
                    ],
                    [
                        "should handle first args that have } in a string",
                        "Insert: {mock insert:  'arg}'}",
                        [
                            {
                                firstArgument: { text: "'arg}'", at: 34 },
                                props: {},
                            },
                        ],
                    ],
                    [
                        "should handle first args that have { in a string",
                        "Insert: {mock insert:  'arg{'}",
                        [
                            {
                                firstArgument: { text: "'arg{'", at: 34 },
                                props: {},
                            },
                        ],
                    ],
                    [
                        "should handle first args that have an escaped quote mark in a string",
                        "Insert: {mock insert:  'arg\\''}",
                        [
                            {
                                firstArgument: { text: "'arg\\''", at: 34 },
                                props: {},
                            },
                        ],
                    ],
                    [
                        "should send all properties to the matching insert",
                        "Insert: {mock insert ,  prop1: ['yes, yes', 'yup'], prop2: 'no'}",
                        [
                            {
                                firstArgument: undefined,
                                props: {
                                    prop1: [
                                        { text: "prop1", at: 35 },
                                        { text: "['yes, yes', 'yup']", at: 42 },
                                    ],
                                    prop2: [
                                        { text: "prop2", at: 63 },
                                        { text: "'no'", at: 70 },
                                    ],
                                },
                            },
                        ],
                    ],
                    [
                        "should send all contents to the matching insert",
                        "Insert: {mock insert: 'arg', prop1: 'yes', prop2: 'no'}",
                        [
                            {
                                firstArgument: { text: "'arg'", at: 33 },
                                props: {
                                    prop1: [
                                        { text: "prop1", at: 40 },
                                        { text: "'yes'", at: 47 },
                                    ],
                                    prop2: [
                                        { text: "prop2", at: 54 },
                                        { text: "'no'", at: 61 },
                                    ],
                                },
                            },
                        ],
                    ],
                ] as [string, string, Omit<InsertTokens, "name">[]][]) {
                    it(title, () => {
                        const insert = insertTaking();
                        const allTokens: InsertTokens[] = [];
                        insert.parse = (tokens) => {
                            allTokens.push(tokens);
                        };

                        parsePassage(passage, { inserts: [insert] });

                        expect(
                            allTokens.map(({ firstArgument, props }) => ({
                                firstArgument,
                                props,
                            })),
                        ).to.eql(parsed);
                    });
                }

                // Each row is [insert, the passage's name, the source text its
                // range covers, how it's written], or only the insert if it
                // has no passage reference
                for (const [insert, contents, source, writtenIn] of [
                    [
                        "{embed passage: 'Menu'}",
                        "Menu",
                        "Menu",
                        "single-quoted-string",
                    ],
                    [
                        `{reveal link: 'x', passage: "Menu"}`,
                        "Menu",
                        "Menu",
                        "double-quoted-string",
                    ],
                    // Strings are decoded as JavaScript
                    [
                        String.raw`{embed passage: 'It\'s'}`,
                        "It's",
                        String.raw`It\'s`,
                        "single-quoted-string",
                    ],
                    [
                        String.raw`{reveal link: 'x', passage: "a\\b \"\u00e9\""}`,
                        String.raw`a\b "é"`,
                        String.raw`a\\b \"\u00e9\"`,
                        "double-quoted-string",
                    ],
                    // ...in sloppy mode, which allows octal escapes
                    [
                        String.raw`{embed passage: 'a\101'}`,
                        "aA",
                        String.raw`a\101`,
                        "single-quoted-string",
                    ],
                    // Only a whole, valid string is a reference
                    [String.raw`{embed passage: 'a\u12'}`],
                    ["{embed passage: 'Me' + 'nu'}"],
                    // A link's target can be a URL
                    [
                        '{link to: "Menu"}',
                        "Menu",
                        "Menu",
                        "double-quoted-string",
                    ],
                    ['{link to: "https://example.com"}'],
                    [String.raw`{link to: "https:\/\/example.com"}`],
                ] as [string, string?, string?, string?][]) {
                    it(`should create ${contents === undefined ? "no passage reference" : `one passage reference to ${contents}`} for ${insert}`, () => {
                        const { references, tokens } = parsePassage(insert);
                        const at =
                            source === undefined ? -1 : insert.indexOf(source);
                        const end = at + (source?.length ?? 0);

                        expect(
                            references.filter((r) => r.includes(" Passage ")),
                        ).to.eql(
                            contents === undefined
                                ? []
                                : [
                                      `${contents}@1:${at}-${end} Passage writtenIn=${writtenIn}`,
                                  ],
                        );
                        expect(
                            tokens.filter((t) => t.endsWith(" class")),
                        ).to.eql(
                            source === undefined
                                ? []
                                : [`${source}@1:${at} class`],
                        );
                    });
                }

                it("should create a variable reference for a property that's a variable", () => {
                    const insert = buildInsertInfo({
                        match: /^mock insert/,
                        requiredProps: {
                            prop1: { placeholder: "", type: ValueType.passage },
                        },
                    });

                    const { references } = parsePassage(
                        "Insert: {mock insert:  'arg', prop1: var1.prop }",
                        { inserts: [insert] },
                    );

                    expect(references).to.eql([
                        "var1@1:37-41 Variable",
                        "var1.prop@1:42-46 Property",
                        "mock insert@1:9-20 BuiltInInsert",
                    ]);
                });

                it("should create a passage semantic token for a property that's a passage", () => {
                    const insert = buildInsertInfo({
                        match: /^mock insert/,
                        requiredProps: {
                            prop1: { placeholder: "", type: ValueType.passage },
                        },
                        optionalProps: {
                            prop2: { placeholder: "", type: ValueType.passage },
                        },
                    });

                    const { tokens } = parsePassage(
                        "Insert: {mock insert:  'arg', prop1: 'yes', prop2: 'no'}",
                        { inserts: [insert] },
                    );

                    expect(tokens).to.eql([
                        "mock insert@1:9 function",
                        "'arg'@1:23 string",
                        "prop1@1:30 property",
                        "yes@1:38 class",
                        "prop2@1:44 property",
                        "no@1:52 class",
                    ]);
                });
            });
        });

        describe("engine extensions", () => {
            const { required, optional, ignored } = ArgumentRequirement;

            // Each row is [properties after `match`, what they add to the
            // symbol definition]
            const functionRows: [string, Partial<ChapbookSymbol>][] = [
                ["", {}],
                [
                    "name: 'hi there'",
                    { name: "hi there", contents: "hi there" },
                ],
                [`description: "I'm custom!"`, { description: "I'm custom!" }],
                ["syntax: '{hi there}'", { syntax: "{hi there}" }],
                ["completions: 'one'", { completions: ["one"] }],
                [
                    "completions: ['one', 'two']",
                    { completions: ["one", "two"] },
                ],
                ...(
                    [
                        ["required: true", { required }],
                        ["required: false", { required: optional }],
                        ["required: 'required'", { required }],
                        ["required: 'optional'", { required: optional }],
                        ["required: 'ignored'", { required: ignored }],
                        [
                            `required: true, placeholder: "'arg'"`,
                            { required, placeholder: "'arg'" },
                        ],
                    ] as const
                ).map(
                    ([argument, firstArgument]) =>
                        [
                            `arguments: {\nfirstArgument: { ${argument} }\n}`,
                            { firstArgument },
                        ] as [string, Partial<ChapbookSymbol>],
                ),
            ];
            const insertRows: [string, Partial<ChapbookSymbol>][] = [
                ...(
                    ["expression", "number", "passage", "urlOrPassage"] as const
                ).map(
                    (type) =>
                        [
                            `arguments: {\nfirstArgument: { required: true, type: '${type}' }\n}`,
                            {
                                firstArgument: {
                                    required,
                                    type: ValueType[type],
                                },
                            },
                        ] as [string, Partial<ChapbookSymbol>],
                ),
                ...(["requiredProps", "optionalProps"] as const).map(
                    (props) =>
                        [
                            `arguments: {\nfirstArgument: { required: true },\n${props}: {\nfoo: null, bar: "'bar'", baz: {type: 'number', placeholder: '3'}\n}\n}`,
                            {
                                firstArgument: { required },
                                [props]: {
                                    foo: null,
                                    bar: "'bar'",
                                    baz: {
                                        type: ValueType.number,
                                        placeholder: "3",
                                    },
                                },
                            },
                        ] as [string, Partial<ChapbookSymbol>],
                ),
            ];
            for (const [group, kind, rows] of [
                [
                    "inserts",
                    OChapbookSymbolKind.CustomInsert,
                    [...functionRows, ...insertRows],
                ],
                ["modifiers", OChapbookSymbolKind.CustomModifier, functionRows],
            ] as const) {
                for (const [properties, expected] of rows) {
                    it(`should capture a symbol definition for custom ${group} with ${properties.replaceAll("\n", " ") || "only a match"}`, () => {
                        const { callbacks } = parsePassage(
                            "[javascript]\n" +
                                addCustom(
                                    group,
                                    `{match: /hi\\s+there/${properties && `, ${properties}`}}`,
                                ),
                            { formatVersion: "2.0.1" },
                        );

                        expect(callbacks.definitions).to.eql([
                            {
                                ...buildDefinition(
                                    kind,
                                    /hi\s+there/,
                                    Range.create(4, 9, 4, 19),
                                ),
                                // Only inserts have properties
                                ...(group === "inserts" &&
                                    expected.firstArgument && {
                                        requiredProps: {},
                                        optionalProps: {},
                                    }),
                                ...expected,
                            },
                        ]);
                    });
                }
            }

            it("should capture symbol definitions for multiple custom inserts in a passage", () => {
                const { callbacks } = parsePassage(
                    "[javascript]\n" +
                        addCustom("inserts", "{match: /hi\\s+there/}") +
                        addCustom("inserts", "{match: /different\\s+insert/}"),
                    { formatVersion: "2.0.1" },
                );

                expect(callbacks.definitions).to.eql([
                    buildDefinition(
                        OChapbookSymbolKind.CustomInsert,
                        /hi\s+there/,
                        Range.create(4, 9, 4, 19),
                    ),
                    buildDefinition(
                        OChapbookSymbolKind.CustomInsert,
                        /different\s+insert/,
                        Range.create(9, 9, 9, 27),
                    ),
                ]);
            });

            for (const [description, properties] of [
                [
                    "a closing paren in a string",
                    "match: /hi\\s/, render: () => 'a :) x'",
                ],
                [
                    "an opening paren in a string",
                    "match: /hi\\s/, render: () => 'a :( x'",
                ],
                [
                    "a paren in a template literal",
                    "match: /hi\\s/, render: () => `:) ${f(1)} :(`",
                ],
                ["a paren in a regular expression", "match: /^smile\\)\\s/i"],
                ["a paren in a block comment", "/* :) */ match: /hi\\s/"],
                ["a paren in a line comment", "// :(\nmatch: /hi\\s/"],
            ]) {
                for (const [group, kind] of [
                    ["inserts", OChapbookSymbolKind.CustomInsert],
                    ["modifiers", OChapbookSymbolKind.CustomModifier],
                ] as const) {
                    it(`should capture custom ${group} with ${description}`, () => {
                        const { callbacks } = parsePassage(
                            `[javascript]\nengine.extend('2.0.0', () => { engine.template.${group}.add({${properties}}); });\n`,
                            { formatVersion: "2.0.1" },
                        );

                        expect(callbacks.definitions.map((d) => d.kind)).to.eql(
                            [kind],
                        );
                        expect(callbacks.errors).to.be.empty;
                    });
                }
            }

            const insert = "engine.template.inserts.add({match: /hi\\s/});";
            for (const [description, passage] of [
                [
                    "a stray '}' before it",
                    `engine.extend('2.0.0', () => { foo(}); ${insert} });`,
                ],
                [
                    "a missing '{' before it",
                    `engine.extend('2.0.0', () => { a.map(() => b; }); ${insert} });`,
                ],
                [
                    "an unterminated string before it",
                    `engine.extend('2.0.0', () => { let a = 'b;\n${insert} });`,
                ],
                [
                    "an unterminated string after it",
                    `engine.extend('2.0.0', () => { ${insert}\nlet a = 'b;\n});`,
                ],
                [
                    "an unterminated string in an earlier call",
                    `engine.extend('2.0.0', () => { foo('a);\n});\nengine.extend('2.0.0', () => { ${insert} });`,
                ],
                [
                    "an unclosed earlier call",
                    `engine.extend('2.0.0', () => {\nengine.extend('2.0.0', () => { ${insert} });`,
                ],
                [
                    "a syntax error and a paren in a string before it",
                    `engine.extend('2.0.0', () => { foo(a b, ':)'); ${insert} });`,
                ],
                [
                    "an unclosed comment that ends inside an earlier insert",
                    `engine.extend('2.0.0', () => {\n/*\nengine.template.inserts.add({ /* a */ match: /a\\s/, render: () => 'b' });\n${insert} });`,
                ],
                [
                    "an unclosed template literal before it",
                    `engine.extend('2.0.0', () => { engine.template.inserts.add({match: /a\\s/, render: () => \`b});\nengine.template.inserts.add({match: /hi\\s/, render: () => \`c\`});\nengine.template.inserts.add({match: /d\\s/, render: () => \`:) e\`}); });`,
                ],
            ]) {
                it(`should capture a custom insert despite ${description}`, () => {
                    const { callbacks } = parsePassage(
                        `[javascript]\n${passage}\n`,
                        { formatVersion: "2.0.1" },
                    );

                    expect(
                        callbacks.definitions.map((d) => d.contents),
                    ).to.include("hi\\s");
                });
            }

            it("should keep calls apart when strings in them have opposite parens", () => {
                const { callbacks } = parsePassage(
                    "[javascript]\n" +
                        "engine.extend('2.0.0', () => { engine.template.inserts.add({match: /a\\s/, name: ':('}); });\n" +
                        "engine.extend('2.0.0', () => { engine.template.inserts.add({match: /b\\s/, name: ':)'}); });\n",
                    { formatVersion: "2.0.1" },
                );

                expect(callbacks.definitions.map((d) => d.contents)).to.eql([
                    ":(",
                    ":)",
                ]);
                expect(callbacks.errors).to.be.empty;
            });

            it("should capture custom inserts despite unbalanced quotes and parens in prose when only parsing passage names", () => {
                const block = `[javascript]\nengine.extend('2.0.0', () => { ${insert} });\n`;
                const { callbacks } = parsePassage(
                    `It's :(\n${block}[continue]\nIt's \`:)\n${block}`,
                    {
                        formatVersion: "2.0.1",
                        parseLevel: ParseLevel.PassageNames,
                    },
                );

                expect(callbacks.definitions.map((d) => d.contents)).to.eql([
                    "hi\\s",
                    "hi\\s",
                ]);
            });

            for (const value of ["':)'", "':('", "/* :) */ 1", "/* :( */ 1"]) {
                it(`should capture a variable set to ${value} when only parsing passage names`, () => {
                    const { callbacks } = parsePassage(
                        `[javascript]\nengine.state.set('v', ${value});\n`,
                        {
                            formatVersion: "2.0.1",
                            parseLevel: ParseLevel.PassageNames,
                        },
                    );

                    expect(callbacks.references.map((r) => r.contents)).to.eql([
                        "v",
                    ]);
                });
            }
        });
    });

    describe("errors", () => {
        for (const [title, passage, errors] of [
            // Text after an expression
            [
                "should report text after a vars section value as a syntax error",
                "x: 1 2\n--\nhi",
                [
                    "Error@1:5-6 incorrect-javascript: Unexpected text after the expression",
                ],
            ],
            [
                "should report text after a vars section condition as a syntax error",
                "x (a b): 1\n--\nhi",
                [
                    "Error@1:5-6 incorrect-javascript: Unexpected text after the expression",
                ],
            ],
            [
                "should report text after an insert property value as a syntax error",
                "{embed passage: 'x' 2}",
                [
                    "Error@1:20-21 incorrect-javascript: Unexpected text after the expression",
                    "Error@1:16-21 not-passage-string-or-variable: Must be a string or variable containing a passage name or a variable",
                ],
            ],
            [
                "should report text after an [if] condition as a syntax error",
                "[if a b + 1]\nhi",
                [
                    "Error@1:6-11 incorrect-javascript: Unexpected text after the expression",
                ],
            ],
            // Vars section
            [
                "should warn on a missing colon",
                "var0: right\nvar1 = wrong\n--\n",
                [
                    "Warning@2:0-12 missing-colon: Missing colon; this line will be ignored",
                ],
            ],
            [
                "should warn on a missing colon even on Windows",
                "var0: right\r\nvar1 = wrong\r\n--\r\n",
                [
                    "Warning@2:0-12 missing-colon: Missing colon; this line will be ignored",
                ],
            ],
            [
                "should error on spaces before a colon",
                "var1 nope: 17\n--\n",
                [
                    "Error@1:4-5 no-spaces-in-variable-names: Variable names can't have spaces",
                ],
            ],
            [
                "should error on an unclosed parenthesis before a colon",
                "var1(cond: 17\n--\n",
                [
                    "Error@1:9-9 missing-close-paren: Missing a close parenthesis",
                ],
            ],
            [
                "should warn on text after a condition parentheses but before the colon",
                "var1 (cond) ignored: 17\n--\n",
                ["Warning@1:12-19 ignored-text: This will be ignored"],
            ],
            // Modifiers
            [
                "should error on spaces before modifiers",
                "var1: 17\n--\n  [note]\nOther text\n",
                [
                    "Error@3:0-2 no-spaces-before-modifiers: Modifiers can't have spaces before them",
                ],
            ],
            [
                "should error on spaces after modifiers",
                "var1: 17\n--\n [note]  \nOther text\n",
                [
                    "Error@3:0-1 no-spaces-before-modifiers: Modifiers can't have spaces before them",
                    "Error@3:7-9 no-spaces-after-modifiers: Modifiers can't have spaces after them",
                ],
            ],
            [
                "should not error on blank lines before or after modifiers",
                "var1: 17\n--\n\n[note]\nOther text\n",
                [],
            ],
            [
                "should not error on Windows blank lines before or after modifiers",
                "var1: 17\r\n--\r\n\r\n[note]\r\nOther text\r\n",
                [],
            ],
            // Inserts
            [
                "should error on an array dereference in the middle of a var insert",
                "var1: 17\r\n--\r\n {var1[0].color}  \r\n",
                [
                    "Error@3:6-9 no-array-dereferencing-mid-expression: Array dereferencing can only be at the end (that is, myVar[2] is okay but myVar[2].color isn't)",
                ],
            ],
            [
                "should error on a function insert whose property has spaces",
                " {fn insert, bad prop: 1}  \n",
                [
                    "Error@1:13-21 no-spaces-in-insert-properties: Properties can't have spaces",
                ],
            ],
            [
                "should not error on a function insert whose first arg is an array",
                " {fn insert: ['has space', 'as does this', 'and this'], prop: 2}  \n",
                [],
            ],
        ] as [string, string, string[]][]) {
            it(title, () => {
                expect(parsePassage(passage).errors).to.eql(errors);
            });
        }

        // Each row is [story format version, versions when the function was
        // added or removed, error (if any) after its severity and range]
        for (const [formatVersion, versions, error] of [
            [
                "2.1",
                { since: "2.1.1" },
                "not-available-yet: `mock` isn't available until Chapbook version 2.1.1 but your StoryFormat version is 2.1",
            ],
            ["2.1", { since: "2.1" }],
            ["2.2", { since: "2.1" }],
            ["abc", { since: "2.1" }],
            [
                "2.1",
                { removed: "2.1" },
                "removed: `mock` was removed in Chapbook version 2.1 and your StoryFormat version is 2.1",
            ],
        ] as [string, Partial<InsertInfo & ModifierInfo>, string?][]) {
            const description = `${JSON.stringify(versions)} when the story format version is ${formatVersion}`;

            it(`should ${error ? "" : "not "}error on a modifier with ${description}`, () => {
                const modifier = {
                    ...buildModifierInfo({ name: "mock", match: /^mod/ }),
                    ...versions,
                };

                const { errors } = parsePassage(
                    "var1: 17\n--\n[mod]\nOther text\n",
                    { formatVersion, modifiers: [modifier] },
                );

                expect(errors).to.eql(error ? [`Error@3:1-4 ${error}`] : []);
            });

            it(`should ${error ? "" : "not "}error on an insert with ${description}`, () => {
                const insert = {
                    ...buildInsertInfo({
                        name: "mock",
                        match: /^fn\s+insert/i,
                    }),
                    ...versions,
                };

                const { errors } = parsePassage(
                    "var1: 17\n--\nLet's go: {fn insert}\n",
                    { formatVersion, inserts: [insert] },
                );

                expect(errors).to.eql(error ? [`Error@3:11-20 ${error}`] : []);
            });
        }

        for (const [title, info, passage, errors] of [
            [
                "should flag a property with a space",
                {},
                "Insert: {mock insert, prop 1 a: 'arg'}",
                [
                    "Error@1:22-30 no-spaces-in-insert-properties: Properties can't have spaces",
                ],
            ],
            [
                "should flag a missing required first argument",
                { firstArgRequired: ArgumentRequirement.required },
                "Insert: { mock insert }",
                [
                    "Error@1:10-21 function-missing-first-argument: `Mock Insert` requires a first argument",
                ],
            ],
            [
                "should warn about an ignored first argument",
                { firstArgRequired: ArgumentRequirement.ignored },
                "Insert: { mock insert: 'arg' }",
                [
                    "Warning@1:23-28 function-will-ignore-first-argument: `Mock Insert` will ignore this first argument",
                ],
            ],
            [
                "should flag a missing required property",
                { requiredProps: { expected: null, also: null } },
                "Insert: { mock insert }",
                [
                    "Error@1:10-21 insert-missing-properties: Insert {Mock Insert} missing expected properties: expected, also",
                ],
            ],
            [
                "should not flag missing optional properties",
                { optionalProps: { expected: null, also: null } },
                "Insert: { mock insert }",
                [],
            ],
            [
                "should warn about unexpected properties",
                { optionalProps: { unneeded: null } },
                "Insert: { mock insert, nope: 2 }",
                [
                    "Warning@1:23-27 insert-ignored-property: Insert {Mock Insert} will ignore this property",
                ],
            ],
        ] as [
            string,
            Parameters<typeof buildInsertInfo>[0],
            string,
            string[],
        ][]) {
            it(title, () => {
                const inserts = [
                    buildInsertInfo({ match: /^mock insert/, ...info }),
                ];

                expect(parsePassage(passage, { inserts }).errors).to.eql(
                    errors,
                );
            });
        }

        // Each row is [title, story format version, script, errors]
        for (const [title, formatVersion, script, errors] of [
            [
                "should error on engine extensions whose version isn't a number",
                "2.0.1",
                "engine.extend('bork', true);\n",
                [
                    "Error@2:15-19 non-numeric-engine-extension-version: The extension's version must be a number like '2.0.0'",
                ],
            ],
            [
                "should not warn on engine extensions if the story format doesn't have a version",
                undefined,
                "engine.extend('2.0.0', true);\n",
                [],
            ],
            [
                "should warn on engine extensions whose version is greater than the story format's version",
                "2.0.1",
                "engine.extend('2.1.17', true);\n",
                [
                    "Warning@2:15-21 ignored-in-this-version: The current story format version is 2.0.1, so this extension will be ignored",
                ],
            ],
            [
                "should not warn on engine extensions whose version is less than the story format's version",
                "2.1.17",
                "engine.extend('2.1.1', true);\n",
                [],
            ],
            [
                "should warn on engine extensions whose version is greater than and longer than the story format's version",
                "2.0",
                "engine.extend('2.0.1', true);\n",
                [
                    "Warning@2:15-20 ignored-in-this-version: The current story format version is 2.0, so this extension will be ignored",
                ],
            ],
            [
                "should not error on engine extensions if the story format's version isn't a number",
                "abc",
                "engine.extend('2.0.0', true);\n",
                [],
            ],
            [
                "should not warn on engine extensions whose version is less than and shorter than the story format's version",
                "2.0.1",
                "engine.extend('2.0', true);\n",
                [],
            ],
            [
                "should warn on engine extensions that aren't extending inserts or modifiers",
                "2.0.1",
                "engine.extend('2.0.1', () => {\nengine.template.nope.add();\n});\n",
                [
                    "Warning@3:0-20 unknown-engine-template-function: Unrecognized engine template function",
                ],
            ],
            [
                "should error on a custom insert with a non-regex match object",
                "2.0.1",
                addCustom("inserts", "{match: 1}"),
                [
                    "Error@4:8-9 match-is-not-regex: Must be a regular expression",
                ],
            ],
            [
                "should error on a custom insert with no space in its match object",
                "2.0.1",
                addCustom("inserts", "{match: /hi/}"),
                [
                    "Error@4:9-11 no-spaces-in-custom-insert-match: Custom inserts must have a space in their match",
                ],
            ],
            [
                "should warn on a custom insert with a non-string name",
                "2.0.1",
                addCustom("inserts", "{match: /hi\\s+there/, \nname: 1}"),
                ["Warning@5:6-7 property-is-not-string: Must be a string"],
            ],
            [
                "should warn on a custom insert with a non-string description",
                "2.0.1",
                addCustom(
                    "inserts",
                    "{match: /hi\\s+there/, \ndescription: 1}",
                ),
                ["Warning@5:13-14 property-is-not-string: Must be a string"],
            ],
            [
                "should warn on a custom insert with a non-string syntax",
                "2.0.1",
                addCustom("inserts", "{match: /hi\\s+there/, \nsyntax: 1}"),
                ["Warning@5:8-9 property-is-not-string: Must be a string"],
            ],
            [
                "should warn on a custom insert with non-string completions",
                "2.0.1",
                addCustom("inserts", "{match: /hi\\s+there/, completions: 1}"),
                [
                    "Warning@4:35-36 incorrect-completions: Completions must be a string or an array of strings",
                ],
            ],
            [
                "should warn on a custom insert with non-strings in its array of completions",
                "2.0.1",
                addCustom(
                    "inserts",
                    "{match: /hi\\s+there/, completions: [1, 'two']}",
                ),
                [
                    "Warning@4:36-37 incorrect-completions: Completions must be a string or an array of strings",
                ],
            ],
            [
                "should warn on a custom modifier with requiredProps",
                "2.0.1",
                addCustom(
                    "modifiers",
                    "{match: /hi\\s+there/,\narguments: {\nrequiredProps: {\nfoo: null\n}\n}\n}",
                ),
                [
                    "Warning@6:0-13 bad-argument: requiredProps are ignored for a custom modifier",
                ],
            ],
            [
                "should warn on a custom modifier with optionalProps",
                "2.0.1",
                addCustom(
                    "modifiers",
                    "{match: /hi\\s+there/,\narguments: {\noptionalProps: {\nfoo: null\n}\n}\n}",
                ),
                [
                    "Warning@6:0-13 bad-argument: optionalProps are ignored for a custom modifier",
                ],
            ],
        ] as [string, string | undefined, string, string[]][]) {
            it(title, () => {
                expect(
                    parsePassage(`[javascript]\n${script}`, { formatVersion })
                        .errors,
                ).to.eql(errors);
            });
        }
    });
});
