import "mocha";
import { expect } from "chai";
import {
    CompletionList,
    InsertTextFormat,
    Location,
    Range,
    TextEdit,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { buildInsertInfo } from "./inserts/insert-builders";
import { buildModifierInfo } from "./modifiers/modifier-builders";
import { buildDocument, buildPassage } from "../../builders";
import { EmbeddedDocument } from "../../../embedded-languages";
import { Index } from "../../../project-index";
import {
    ChapbookFunctionInfo,
    ChapbookSymbol,
    ChapbookSymbolKind,
    FirstArgument,
    OChapbookSymbolKind,
    InsertInfo,
    ModifierInfo,
} from "../../../passage-text-parsers/chapbook/types";
import {
    ArgumentRequirement,
    ValueType,
} from "../../../passage-text-parsers/chapbook/types";

import * as uut from "../../../passage-text-parsers/chapbook";

/**
 * What the project and the story format around the completion hold.
 */
interface ProjectOptions {
    /**
     * Built-in modifiers, in place of Chapbook's own.
     */
    modifiers?: readonly ModifierInfo[];
    /**
     * Built-in inserts, in place of Chapbook's own.
     */
    inserts?: readonly InsertInfo[];
    /**
     * Custom modifiers another file defines.
     */
    customModifiers?: readonly ChapbookSymbol[];
    /**
     * Custom inserts another file defines.
     */
    customInserts?: readonly ChapbookSymbol[];
    /**
     * References in the passage's document as `[contents, kind, range]`.
     * If omitted, the range defaults to the start of the document.
     */
    references?: readonly (
        | readonly [string, ChapbookSymbolKind]
        | readonly [string, ChapbookSymbolKind, Range]
    )[];
    /**
     * Shape sources as `[path, sources]`. Each is an assignment
     * to the path at the start of the passage's document.
     */
    shapeSources?: readonly (readonly [string, readonly string[]])[];
    /**
     * Embedded documents deferred to the story format, built from the
     * passage's document.
     */
    embedded?: (document: TextDocument) => EmbeddedDocument[];
    /**
     * Name of the passage being completed in. Default "I'm a passage!".
     */
    passageName?: string;
}

/**
 * Completion list at the `|` in a Chapbook passage, by default named
 * "I'm a passage!". (I'm very clever.)
 *
 * Chapbook's own modifiers and inserts are replaced by `modifiers` and
 * `inserts`, which default to none.
 *
 * @param textWithCursor Passage text with `|` at the cursor. A `:: Passage`
 * header goes before it, so the text starts on line 1.
 * @param options What the project and story format hold.
 * @returns The list, if there is one.
 */
function chapbookCompletionsAt(
    textWithCursor: string,
    {
        modifiers = [],
        inserts = [],
        customModifiers = [],
        customInserts = [],
        references = [],
        shapeSources = [],
        embedded = () => [],
        passageName = "I'm a passage!",
    }: ProjectOptions = {},
): CompletionList | null | undefined {
    const fullText = `:: Passage\n${textWithCursor}`;
    const offset = fullText.lastIndexOf("|");
    const doc = buildDocument({
        uri: "fake-uri",
        content: fullText.slice(0, offset) + fullText.slice(offset + 1),
    });
    const index = new Index();
    index.setPassages("fake-uri", [
        buildPassage({
            label: passageName,
            scope: Range.create(0, 0, doc.lineCount, 0),
        }),
    ]);
    index.setDefinitions("source-uri", [...customModifiers, ...customInserts]);
    index.setReferences(
        "fake-uri",
        references.map(([contents, kind, range]) => ({
            contents,
            locations: [
                Location.create("fake-uri", range ?? Range.create(0, 0, 0, 0)),
            ],
            kind,
        })),
    );
    index.setReferences(
        "copies-uri",
        shapeSources.map(([path, sources]) => ({
            contents: path,
            locations: [
                Location.create("copies-uri", Range.create(0, 0, 0, 0)),
            ],
            kind: path.includes(".")
                ? OChapbookSymbolKind.PropertySet
                : OChapbookSymbolKind.VariableSet,
            shapeSources: [...sources],
        })),
    );
    const parser = uut.getChapbookParser(undefined, {
        allModifiers: () => [...modifiers],
        allInserts: () => [...inserts],
    });

    return parser?.generateCompletions(
        doc,
        doc.positionAt(offset),
        embedded(doc),
        index,
    );
}

/**
 * A custom modifier that another file defines.
 *
 * @param name Modifier name, which also gives its match (spaces match any
 * whitespace).
 * @param info Anything else about the modifier.
 * @returns The modifier's symbol.
 */
function customModifierSymbol(
    name: string,
    info: Partial<ChapbookFunctionInfo> = {},
): ChapbookSymbol {
    return customFunctionSymbol(name, OChapbookSymbolKind.CustomModifier, info);
}

/**
 * A custom insert that another file defines.
 *
 * @param name Insert name, which also gives its match (spaces match any
 * whitespace).
 * @param info Anything else about the insert.
 * @returns The insert's symbol.
 */
function customInsertSymbol(
    name: string,
    info: Partial<ChapbookFunctionInfo> = {},
): ChapbookSymbol {
    return customFunctionSymbol(name, OChapbookSymbolKind.CustomInsert, info);
}

/**
 * A custom modifier or insert that another file defines.
 *
 * @param name Its name, which also gives its match.
 * @param kind Custom modifier or custom insert.
 * @param info Anything else about it.
 * @returns Its symbol.
 */
function customFunctionSymbol(
    name: string,
    kind: ChapbookSymbolKind,
    info: Partial<ChapbookFunctionInfo>,
): ChapbookSymbol {
    return {
        name,
        contents: name,
        location: Location.create("source-uri", Range.create(5, 6, 7, 8)),
        kind,
        match: new RegExp(
            `^${name
                .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
                .replace(/\s+/g, "\\s+")}`,
            "i",
        ),
        ...info,
    };
}

/**
 * A built-in modifier named "mod" that completes to its name.
 *
 * @param firstArgument The modifier's first argument, if any.
 * @returns The modifier.
 */
function modModifier(firstArgument?: FirstArgument): ModifierInfo {
    const modifier = buildModifierInfo({ name: "mod", match: /^mod/i });
    modifier.completions = ["mod"];
    if (firstArgument !== undefined) modifier.firstArgument = firstArgument;
    return modifier;
}

/**
 * A built-in insert named "test insert" that completes to its name.
 *
 * @param info Anything else about the insert.
 * @returns The insert.
 */
function testInsert(info: Partial<ChapbookFunctionInfo> = {}): InsertInfo {
    const insert = buildInsertInfo({
        name: "test insert",
        match: /^test\s+insert/i,
    });
    insert.completions = ["test insert"];
    return { ...insert, ...info } as InsertInfo;
}

/**
 * A required first argument with a URL placeholder.
 */
const urlArgument: FirstArgument = {
    required: ArgumentRequirement.required,
    placeholder: "'URL'",
};

/**
 * An optional first argument that takes an expression.
 */
const expressionArgument: FirstArgument = {
    required: ArgumentRequirement.optional,
    type: ValueType.expression,
};

describe("Chapbook Completions", () => {
    describe("Variables", () => {
        const setAndUnsetVariables: readonly (readonly [
            string,
            ChapbookSymbolKind,
        ])[] = [
            ["var1", OChapbookSymbolKind.Variable],
            ["anotherVar", OChapbookSymbolKind.VariableSet],
        ];

        // Each item's labels with the range a completion replaces
        const pathRows: readonly (readonly [
            string,
            string,
            ProjectOptions,
            string[],
            Range,
        ])[] = [
            [
                "variables (both set and not) in the vars section",
                "|\n--\nContent",
                { references: setAndUnsetVariables },
                ["var1", "anotherVar"],
                Range.create(1, 0, 1, 0),
            ],
            [
                "only variables that start with the typed name",
                "v|\n--\nContent",
                { references: setAndUnsetVariables },
                ["var1"],
                Range.create(1, 0, 1, 1),
            ],
            [
                "properties (both set and not) that follow a variable in the vars section",
                "var1.|\n--\nContent",
                {
                    references: [
                        ["var1", OChapbookSymbolKind.Variable],
                        ["nope.prop", OChapbookSymbolKind.PropertySet],
                        ["var1.otherprop", OChapbookSymbolKind.Property],
                        ["var1.anotherprop", OChapbookSymbolKind.PropertySet],
                    ],
                },
                ["otherprop", "anotherprop"],
                Range.create(1, 5, 1, 5),
            ],
            [
                "properties through a shape source",
                "{copy.|}",
                {
                    references: [
                        ["player.hp", OChapbookSymbolKind.PropertySet],
                        ["player.str", OChapbookSymbolKind.Property],
                        ["copy.hp", OChapbookSymbolKind.Property],
                    ],
                    shapeSources: [["copy", ["player"]]],
                },
                ["hp", "str"],
                Range.create(1, 6, 1, 6),
            ],
            [
                "only properties one segment past the path",
                "a.|\n--\nContent",
                {
                    references: [
                        ["a.b", OChapbookSymbolKind.PropertySet],
                        ["a.b.c", OChapbookSymbolKind.PropertySet],
                    ],
                },
                ["b"],
                Range.create(1, 2, 1, 2),
            ],
            [
                "variables that replace the whole name the position is in",
                "[ mod va|r1 ",
                {
                    modifiers: [modModifier(expressionArgument)],
                    references: [["var1", OChapbookSymbolKind.VariableSet]],
                },
                ["var1"],
                Range.create(1, 6, 1, 10),
            ],
            [
                "properties that replace the whole name the position is in",
                "Let's try {test insert: var1.ot|her}",
                {
                    inserts: [
                        testInsert({ firstArgument: expressionArgument }),
                    ],
                    references: [
                        ["var1.otherprop", OChapbookSymbolKind.PropertySet],
                    ],
                },
                ["otherprop"],
                Range.create(1, 29, 1, 34),
            ],
            [
                "variables that start with $ after a {",
                "Let's try {$go|}",
                { references: [["$gold", OChapbookSymbolKind.VariableSet]] },
                ["$gold"],
                Range.create(1, 11, 1, 14),
            ],
            [
                "variables that replace a whole name holding $",
                "[ mod $va|r$1 ",
                {
                    modifiers: [modModifier(expressionArgument)],
                    references: [["$var$1", OChapbookSymbolKind.VariableSet]],
                },
                ["$var$1"],
                Range.create(1, 6, 1, 12),
            ],
            [
                "no variable referenced only at the position",
                "Let's try {va|}",
                {
                    references: [
                        [
                            "va",
                            OChapbookSymbolKind.Variable,
                            Range.create(1, 11, 1, 13),
                        ],
                        ["var1", OChapbookSymbolKind.VariableSet],
                    ],
                },
                ["var1"],
                Range.create(1, 11, 1, 13),
            ],
        ];
        for (const [what, text, options, labels, range] of pathRows) {
            it(`should suggest ${what}`, () => {
                const results = chapbookCompletionsAt(text, options);

                expect(results?.items.map((i) => i.label)).to.have.members(
                    labels,
                );
                for (const item of results?.items ?? []) {
                    expect(
                        item.textEdit !== undefined && "range" in item.textEdit
                            ? item.textEdit.range
                            : results?.itemDefaults?.editRange,
                    ).to.eql(range);
                }
            });
        }

        const inStringRows: readonly (readonly [string, string])[] = [
            // A "--" not on its own line doesn't end a vars section, so
            // these are passage text outside any modifier or insert
            [
                "in passage text inside a string, with no vars section",
                'var: "|"--\nContent',
            ],
            [
                "in passage text just past a string, with no vars section",
                'var: ""|--\nContent',
            ],
            ["in a vars-section value's open string", 'v: "ab|\n--\nContent'],
            ["in a modifier argument's open \" string", '[if x === "ab|'],
            ["in a modifier argument's open ' string", "[if x === 'ab|"],
            ["in an insert argument's open \" string", '{ti: "ab|'],
            ["in an insert argument's open ' string", "{ti: 'ab|"],
            ["in an insert argument's closed string", "{ti: 'a|b'}"],
            ["in an insert property's open string", "{ti, p: 'ab|"],
        ];
        for (const [where, text] of inStringRows) {
            it(`should not suggest variables ${where}`, () => {
                const results = chapbookCompletionsAt(text, {
                    modifiers: [
                        {
                            ...buildModifierInfo({ name: "if", match: /^if/i }),
                            firstArgument: expressionArgument,
                        },
                    ],
                    inserts: [
                        testInsert({
                            name: "ti",
                            match: /^ti/i,
                            completions: ["ti"],
                            firstArgument: expressionArgument,
                            optionalProps: {
                                p: {
                                    placeholder: "x",
                                    type: ValueType.expression,
                                },
                            },
                        }),
                    ],
                    references: [
                        ...setAndUnsetVariables,
                        ["abc", OChapbookSymbolKind.VariableSet],
                    ],
                });

                expect(results).to.be.null;
            });
        }
    });

    describe("Modifiers", () => {
        const nameSourceRows: readonly (readonly [
            string,
            ProjectOptions,
            string,
        ])[] = [
            ["built-in", { modifiers: [modModifier()] }, "mod"],
            [
                "custom",
                { customModifiers: [customModifierSymbol("custom modifier")] },
                "custom modifier",
            ],
            [
                "built-in (not a same-named custom)",
                {
                    modifiers: [modModifier()],
                    customModifiers: [customModifierSymbol("mod")],
                },
                "mod",
            ],
        ];
        for (const [source, options, label] of nameSourceRows) {
            it(`should suggest ${source} modifiers after a [ at the start of the line`, () => {
                const results = chapbookCompletionsAt("[ he|re ", options);

                expect(results?.items.map((i) => i.label)).to.eql([label]);
                expect(results?.itemDefaults?.editRange).to.eql(
                    Range.create(1, 2, 1, 7),
                );
            });
        }

        const editRangeRows: readonly (readonly [string, string, Range])[] = [
            ["[ ...;", "[ he|re; not here ", Range.create(1, 2, 1, 6)],
            [
                "[...; here",
                "[ not here; |here \nnot here",
                Range.create(1, 12, 1, 17),
            ],
            ["[...]", "[ he|re ] not here", Range.create(1, 2, 1, 7)],
            [
                "[...; ^here]",
                "[ not here; |here] not here",
                Range.create(1, 12, 1, 16),
            ],
            [
                "[...; here^]",
                "[ not here; here|] not here",
                Range.create(1, 12, 1, 16),
            ],
        ];
        for (const [where, text, range] of editRangeRows) {
            it(`should suggest modifiers within ${where}`, () => {
                const results = chapbookCompletionsAt(text, {
                    modifiers: [modModifier()],
                });

                expect(results?.itemDefaults?.editRange).to.eql(range);
                expect(results?.items[0].textEditText).to.equal("mod");
            });
        }

        const placeholderRows: readonly (readonly [
            string,
            string,
            ProjectOptions,
            string,
            Range,
        ])[] = [
            [
                "built-in",
                "[ mod |",
                { modifiers: [modModifier(urlArgument)] },
                "mod '${1:URL}'",
                Range.create(1, 2, 1, 6),
            ],
            [
                "built-in",
                "[ mod |;",
                { modifiers: [modModifier(urlArgument)] },
                "mod '${1:URL}'",
                Range.create(1, 2, 1, 6),
            ],
            [
                "custom",
                "[ cu|stom mod ",
                {
                    customModifiers: [
                        customModifierSymbol("custom mod", {
                            firstArgument: urlArgument,
                        }),
                    ],
                },
                "custom mod '${1:URL}'",
                Range.create(1, 2, 1, 13),
            ],
        ];
        for (const [source, text, options, edit, range] of placeholderRows) {
            it(`should suggest a ${source} modifier's required first argument's placeholder at ${JSON.stringify(text)}`, () => {
                const results = chapbookCompletionsAt(text, options);

                expect(results?.items[0].textEditText).to.eql(edit);
                expect(results?.itemDefaults?.editRange).to.eql(range);
            });
        }

        it("should suggest variables after a [ and modifier name for a built-in modifier's first argument that takes an expression", () => {
            const results = chapbookCompletionsAt("[ mod |", {
                modifiers: [modModifier(expressionArgument)],
                references: [["var1", OChapbookSymbolKind.VariableSet]],
            });

            expect(results?.items.map((i) => i.label)).to.eql(["var1"]);
        });

        it("should suggest properties after a [, modifier name, and variable for a built-in modifier's first argument that takes an expression", () => {
            const results = chapbookCompletionsAt("[ mod var1.|", {
                modifiers: [modModifier(expressionArgument)],
                references: [
                    ["var1", OChapbookSymbolKind.Variable],
                    ["nope.prop", OChapbookSymbolKind.PropertySet],
                    ["var1.otherprop", OChapbookSymbolKind.PropertySet],
                ],
            });

            expect(results?.items.map((i) => i.label)).to.eql(["otherprop"]);
        });

        const passageArgumentRows: readonly (readonly [
            string,
            ValueType,
            string,
            ProjectOptions,
            Range,
        ])[] = [ValueType.passage, ValueType.urlOrPassage].flatMap((type) => {
            const firstArgument: FirstArgument = {
                required: ArgumentRequirement.optional,
                type,
            };
            return [
                [
                    "built-in",
                    type,
                    "[ mod |",
                    { modifiers: [modModifier(firstArgument)] },
                    Range.create(1, 6, 1, 6),
                ],
                [
                    "custom",
                    type,
                    "[ custom mod| ",
                    {
                        customModifiers: [
                            customModifierSymbol("custom mod", {
                                firstArgument,
                            }),
                        ],
                    },
                    Range.create(1, 13, 1, 13),
                ],
            ] as const;
        });
        for (const [
            source,
            type,
            text,
            options,
            range,
        ] of passageArgumentRows) {
            it(`should suggest passages after a [ and modifier name for a ${source} modifier's first argument that takes a ${ValueType[type]}`, () => {
                const results = chapbookCompletionsAt(text, options);

                expect(results?.items[0].label).to.eql("I'm a passage!");
                expect(results?.items[0].textEditText).to.eql(
                    `"I'm a passage!"`,
                );
                expect(results?.itemDefaults?.editRange).to.eql(range);
            });
        }
    });

    describe("Inserts", () => {
        // A passage name is inserted as plain text with appropriate quote marks
        // and escapes: quoted with ' or, if only ' is in the name, ", or escaped
        // if the argument has both. Each row is [where, passage name text, text
        // the item inserts, edit range].
        for (const [where, name, text, inserted, range] of [
            [
                "$ and \\ in a bare argument",
                "Pay $5 \\o/",
                "{test insert: |}",
                "'Pay $5 \\\\o/'",
                Range.create(1, 14, 1, 14),
            ],
            [
                "$ and \\ in a quoted argument",
                "Pay $5 \\o/",
                "{test insert: 'P|'}",
                "Pay $5 \\\\o/",
                Range.create(1, 15, 1, 16),
            ],
            [
                '" in a bare argument',
                'Say "hi"',
                "{test insert: |}",
                `'Say "hi"'`,
                Range.create(1, 14, 1, 14),
            ],
            [
                "' and \" in a bare argument",
                `I'm "here"`,
                "{test insert: |}",
                `'I\\'m "here"'`,
                Range.create(1, 14, 1, 14),
            ],
            [
                "' typed after an opening '",
                "I'm a passage!",
                "{test insert: '|}",
                "I\\'m a passage!'",
                Range.create(1, 15, 1, 15),
            ],
            [
                "' typed after an opening \"",
                "I'm a passage!",
                '{test insert: "|}',
                `I'm a passage!"`,
                Range.create(1, 15, 1, 15),
            ],
            [
                '" typed in a "-quoted argument',
                'Say "hi"',
                '{test insert: "S|"}',
                'Say \\"hi\\"',
                Range.create(1, 15, 1, 16),
            ],
        ] as const) {
            it(`should insert a passage name holding ${where} as a string Chapbook reads as the name`, () => {
                const results = chapbookCompletionsAt(text, {
                    inserts: [
                        testInsert({
                            firstArgument: {
                                required: ArgumentRequirement.required,
                                type: ValueType.passage,
                            },
                        }),
                    ],
                    passageName: name,
                });

                expect(results?.items[0].textEditText).to.equal(inserted);
                expect(results?.itemDefaults?.editRange).to.eql(range);
                expect(
                    results?.items[0].insertTextFormat ??
                        results?.itemDefaults?.insertTextFormat ??
                        InsertTextFormat.PlainText,
                ).to.equal(InsertTextFormat.PlainText);
            });
        }

        const insertSources: readonly (readonly [
            string,
            string,
            (info?: Partial<ChapbookFunctionInfo>) => ProjectOptions,
        ])[] = [
            [
                "built-in",
                "test insert",
                (info) => ({ inserts: [testInsert(info)] }),
            ],
            [
                "custom",
                "custom insert",
                (info) => ({
                    customInserts: [customInsertSymbol("custom insert", info)],
                }),
            ],
            // The custom insert's required argument would change its edit text
            [
                "built-in (not a same-named custom)",
                "test insert",
                (info) => ({
                    inserts: [testInsert(info)],
                    customInserts: [
                        customInsertSymbol("test insert", {
                            firstArgument: {
                                required: ArgumentRequirement.required,
                            },
                        }),
                    ],
                }),
            ],
        ];

        const nameEditRangeRows: readonly (readonly [string, string, Range])[] =
            [
                [
                    "at the end of the document",
                    "Let's try {t|e",
                    Range.create(1, 11, 1, 13),
                ],
                [
                    "and only replace the word the position is in",
                    "Let's try {t|e nope",
                    Range.create(1, 11, 1, 13),
                ],
                [
                    "and before a ,",
                    "Let's try {t|e, prop: 'yep'",
                    Range.create(1, 11, 1, 13),
                ],
                [
                    "and before a :",
                    "Let's try {t|e: 'first arg'",
                    Range.create(1, 11, 1, 13),
                ],
            ];
        for (const [source, name, project] of insertSources) {
            for (const [where, text, range] of nameEditRangeRows) {
                it(`should suggest ${source} insert names after a { ${where}`, () => {
                    const results = chapbookCompletionsAt(text, project());

                    expect(results?.items.map((i) => i.label)).to.eql([name]);
                    expect(results?.items[0]?.textEditText).to.eql(name);
                    expect(results?.itemDefaults?.editRange).to.eql(range);
                });
            }
        }

        it("should suggest no insert names after a { in a [JavaScript] modifier", () => {
            const results = chapbookCompletionsAt(
                "[JavaScript]\nLet's try {t|e",
                {
                    customInserts: [customInsertSymbol("custom insert")],
                    embedded: (doc) => [
                        EmbeddedDocument.create(
                            "script",
                            "javascript",
                            "Let's try {te",
                            24,
                            doc,
                            false,
                            true,
                        ),
                    ],
                },
            );

            expect(results).to.be.null;
        });

        it("should suggest set variables after a { with no other contents in the insert", () => {
            const results = chapbookCompletionsAt("Let's try {v|a", {
                references: [
                    ["var1", OChapbookSymbolKind.VariableSet],
                    ["var2", OChapbookSymbolKind.Variable],
                ],
            });

            expect(results?.items[0].label).to.eql("var1");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 11, 1, 13),
            );
        });

        it("should suggest set properties after a { and var. with no other contents in the insert", () => {
            const results = chapbookCompletionsAt("Let's try {var1.o|", {
                references: [
                    ["var1", OChapbookSymbolKind.Variable],
                    ["var1.otherprop", OChapbookSymbolKind.PropertySet],
                    ["var1.fakeprop", OChapbookSymbolKind.Property],
                ],
            });

            expect(results?.items[0].label).to.eql("otherprop");
            expect(results?.items[0].textEdit).to.eql(
                TextEdit.replace(Range.create(1, 16, 1, 17), "otherprop"),
            );
        });

        it("should insert variables offered with insert names as plain text, and insert names with placeholders as snippets", () => {
            const results = chapbookCompletionsAt("Let's try {$go|}", {
                inserts: [testInsert({ firstArgument: urlArgument })],
                references: [["$gold", OChapbookSymbolKind.VariableSet]],
            });
            // An item's own format wins over the list's default, with or
            // without client item defaults
            const formatOf = (label: string) => {
                const item = results?.items.find((i) => i.label === label);
                return (
                    item?.insertTextFormat ??
                    results?.itemDefaults?.insertTextFormat ??
                    InsertTextFormat.PlainText
                );
            };

            expect(
                results?.items.find((i) => i.label === "$gold")?.textEditText,
            ).to.equal("$gold");
            expect(formatOf("$gold")).to.equal(InsertTextFormat.PlainText);
            expect(
                results?.items.find((i) => i.label === "test insert")
                    ?.textEditText,
            ).to.equal("test insert: '${1:URL}'");
            expect(formatOf("test insert")).to.equal(InsertTextFormat.Snippet);
        });

        it("should not suggest variables after a { if there are other contents in the insert", () => {
            const results = chapbookCompletionsAt("Let's try {v|a nope", {
                references: [["var1", OChapbookSymbolKind.Variable]],
            });

            expect(results?.items).to.be.empty;
        });

        const requiredArgument: FirstArgument = {
            required: ArgumentRequirement.required,
        };
        const requiredProps = { one: "true", two: "'falsy'" };
        const firstArgumentEditRows: readonly (readonly [
            string,
            string,
            Partial<ChapbookFunctionInfo>,
            string,
            Range,
        ])[] = [
            [
                "add a colon for a required first argument after a { with no colon of its own",
                "Let's try {t|e",
                { firstArgument: requiredArgument },
                ": '${1:arg}'",
                Range.create(1, 11, 1, 13),
            ],
            [
                "add a colon for a required first argument after a { with a comma",
                "Let's try {t|e ,",
                { firstArgument: requiredArgument },
                ": '${1:arg}'",
                Range.create(1, 11, 1, 14),
            ],
            [
                "include a required first argument and properties' placeholders after a {",
                "Let's try {t|e ",
                { firstArgument: urlArgument, requiredProps },
                ": '${1:URL}', one: ${2:true}, two: '${3:falsy}'",
                Range.create(1, 11, 1, 13),
            ],
            [
                "include a required first argument's placeholder but no required properties' placeholders after a { with a comma",
                "Let's try {t|e ,",
                { firstArgument: urlArgument, requiredProps },
                ": '${1:URL}'",
                Range.create(1, 11, 1, 14),
            ],
            [
                "not add a colon for a required first argument after a { with a colon already there",
                "Let's try {t|e :",
                { firstArgument: urlArgument },
                "",
                Range.create(1, 11, 1, 14),
            ],
        ];
        for (const [source, name, project] of insertSources) {
            for (const [
                what,
                text,
                info,
                editSuffix,
                range,
            ] of firstArgumentEditRows) {
                it(`should ${what} for a ${source} insert`, () => {
                    const results = chapbookCompletionsAt(text, project(info));

                    expect(results?.items[0].textEditText).to.eql(
                        name + editSuffix,
                    );
                    expect(results?.itemDefaults?.editRange).to.eql(range);
                });
            }
        }

        it("should suggest variables after a { and a , and a : for a built-in insert's first argument that takes an expression", () => {
            const results = chapbookCompletionsAt(
                "Let's try {test insert: |}",
                {
                    inserts: [
                        testInsert({ firstArgument: expressionArgument }),
                    ],
                    references: [["var1", OChapbookSymbolKind.VariableSet]],
                },
            );

            expect(results?.items.map((i) => i.label)).to.eql(["var1"]);
        });

        it("should suggest properties after a { and a , and a :, and a variable for a built-in insert's first argument that takes an expression", () => {
            const results = chapbookCompletionsAt(
                "Let's try {test insert: var1.|}",
                {
                    inserts: [
                        testInsert({ firstArgument: expressionArgument }),
                    ],
                    references: [
                        ["var1", OChapbookSymbolKind.Variable],
                        ["var1.otherprop", OChapbookSymbolKind.PropertySet],
                    ],
                },
            );

            expect(results?.items.map((i) => i.label)).to.eql(["otherprop"]);
        });

        for (const [source, name, project] of insertSources) {
            for (const type of [ValueType.passage, ValueType.urlOrPassage]) {
                it(`should suggest passages after a { and a , and a : for a ${source} insert's first argument that takes a ${ValueType[type]}`, () => {
                    const text = `Let's try {${name}: |}`;
                    const cursor = text.indexOf("|");
                    const results = chapbookCompletionsAt(
                        text,
                        project({
                            firstArgument: {
                                required: ArgumentRequirement.optional,
                                type,
                            },
                        }),
                    );

                    expect(results?.items[0].label).to.eql("I'm a passage!");
                    expect(results?.items[0].textEditText).to.eql(
                        `"I'm a passage!"`,
                    );
                    expect(results?.itemDefaults?.editRange).to.eql(
                        Range.create(1, cursor, 1, cursor),
                    );
                });
            }
        }

        it("should suggest first argument passages inside existing quote marks", () => {
            const results = chapbookCompletionsAt(
                "Let's try {test insert: 'pl|aceholder' }",
                {
                    inserts: [
                        testInsert({
                            firstArgument: {
                                required: ArgumentRequirement.optional,
                                type: ValueType.passage,
                            },
                        }),
                    ],
                },
            );

            expect(results?.items[0].label).to.eql("I'm a passage!");
            expect(results?.items[0].textEditText).to.eql("I\\'m a passage!");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 25, 1, 36),
            );
        });

        const propertyRows: readonly (readonly [
            string,
            string,
            Partial<ChapbookFunctionInfo>,
            string,
            number,
        ])[] = [
            [
                " with a placeholder in the property's info",
                "| ",
                {
                    requiredProps: { one: null },
                    optionalProps: { two: { placeholder: "'value'" } },
                },
                " two: '${1:value}'",
                0,
            ],
            [
                " with a placeholder string",
                "| ",
                {
                    requiredProps: { one: null },
                    optionalProps: { two: "'value'" },
                },
                " two: '${1:value}'",
                0,
            ],
            [
                " changing only the property at the completion position",
                "| :",
                { requiredProps: { one: null }, optionalProps: { two: null } },
                " two: '${1:arg}'",
                2,
            ],
        ];
        for (const [source, name, project] of insertSources) {
            for (const [
                where,
                after,
                info,
                twoEditText,
                editWidth,
            ] of propertyRows) {
                it(`should suggest ${source} insert properties after a { and a ,${where}`, () => {
                    const text = `Let's try {${name},${after}`;
                    const cursor = text.indexOf("|");
                    const results = chapbookCompletionsAt(text, project(info));

                    expect(results?.items[0].label).to.eql("one");
                    expect(results?.items[0].textEditText).to.eql(
                        " one: '${1:arg}'",
                    );
                    expect(results?.items[1].label).to.eql("two");
                    expect(results?.items[1].textEditText).to.eql(twoEditText);
                    expect(results?.itemDefaults?.editRange).to.eql(
                        Range.create(1, cursor, 1, cursor + editWidth),
                    );
                });
            }
        }

        it("should not suggest built-in insert property values after a { and a , and a : for general properties", () => {
            const results = chapbookCompletionsAt(
                "Let's try {test insert, : 'h|ere'",
                {
                    inserts: [
                        testInsert({
                            requiredProps: { one: null },
                            optionalProps: { two: null },
                        }),
                    ],
                },
            );

            expect(results).to.be.null;
        });

        it("should suggest variables for built-in insert property values that take an expression after a { and a , and a :", () => {
            const results = chapbookCompletionsAt(
                "Let's try {test insert, one: |here,",
                {
                    inserts: [
                        testInsert({
                            requiredProps: {
                                one: {
                                    placeholder: "arg",
                                    type: ValueType.expression,
                                },
                            },
                            optionalProps: { two: null },
                        }),
                    ],
                    references: [["var1", OChapbookSymbolKind.VariableSet]],
                },
            );

            expect(results?.items.map((i) => i.label)).to.eql(["var1"]);
        });

        it("should suggest passages for built-in insert property values that take a passage after a { and a , and a :", () => {
            const results = chapbookCompletionsAt(
                "Let's try {test insert, one: '|here',",
                {
                    inserts: [
                        testInsert({
                            requiredProps: {
                                one: {
                                    placeholder: "arg",
                                    type: ValueType.passage,
                                },
                            },
                            optionalProps: { two: null },
                        }),
                    ],
                },
            );

            expect(results?.items[0].label).to.eql("I'm a passage!");
            expect(results?.items[0].textEditText).to.eql("I\\'m a passage!");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 30, 1, 34),
            );
        });
    });
});
