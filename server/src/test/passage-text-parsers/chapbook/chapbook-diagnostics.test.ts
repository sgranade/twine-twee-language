import "mocha";
import { expect } from "chai";
import { Range } from "vscode-languageserver";

import { DiagnosticCode, DiagnosticCodes } from "@tt3/shared";
import {
    ArgumentRequirement,
    OChapbookSymbolKind,
} from "../../../passage-text-parsers/chapbook/types";
import { diagnose, TestSymbol } from "../diagnose";

import * as uut from "../../../passage-text-parsers/chapbook";

const parser = uut.getChapbookParser(undefined);

describe("Chapbook Diagnostics", () => {
    describe("variables", () => {
        const {
            ConditionalReference,
            Property,
            PropertySet,
            Variable,
            VariableSet,
        } = OChapbookSymbolKind;

        // [what's referenced, references, sets in another file, ranges of the never-set warnings]
        const neverSetCases: [string, TestSymbol[], TestSymbol[], string[]][] =
            [
                [
                    "a variable that's never set",
                    [["var1", Variable]],
                    [],
                    ["1:2-3:4"],
                ],
                [
                    "a variable that's set",
                    [["var1", Variable]],
                    [["var1", VariableSet]],
                    [],
                ],
                [
                    "a variable, but not on conditional references",
                    [
                        ["var1", ConditionalReference],
                        [
                            "var2",
                            ConditionalReference,
                            { range: Range.create(5, 2, 5, 4) },
                        ],
                        ["var2", Variable, { range: Range.create(6, 2, 6, 4) }],
                    ],
                    [],
                    ["6:2-4"],
                ],
                ["a built-in lookup variable", [["passage", Variable]], [], []],
                [
                    "a property that's never set, though its variable is",
                    [
                        ["var1", Variable],
                        [
                            "var1.prop",
                            Property,
                            { range: Range.create(5, 6, 7, 8) },
                        ],
                    ],
                    [["var1", VariableSet]],
                    ["5:6-7:8"],
                ],
                [
                    "a property that's set",
                    [
                        ["var1", Variable],
                        [
                            "var1.prop",
                            Property,
                            { range: Range.create(5, 6, 7, 8) },
                        ],
                    ],
                    [
                        ["var1", VariableSet],
                        ["var1.prop", PropertySet],
                    ],
                    [],
                ],
                [
                    "a property beneath an opaque variable",
                    [["r.isError", Property]],
                    [["r", VariableSet, { opaque: true }]],
                    [],
                ],
                // Only instance properties, and methods that are called, are exempt as built-in
                ["$player.name", [["$player.name", Property]], [], ["1:2-3:4"]],
                [
                    "$item.description",
                    [["$item.description", Property]],
                    [],
                    ["1:2-3:4"],
                ],
                [
                    "$inventory.length",
                    [["$inventory.length", Property]],
                    [],
                    [],
                ],
                [
                    "$player.stats.length",
                    [["$player.stats.length", Property]],
                    [],
                    [],
                ],
                [
                    "$arr.push when called",
                    [["$arr.push", Property, { isCallee: true }]],
                    [],
                    [],
                ],
                ["$quest.find", [["$quest.find", Property]], [], ["1:2-3:4"]],
                [
                    "$quest.find when called",
                    [["$quest.find", Property, { isCallee: true }]],
                    [],
                    [],
                ],
                ["$player.keys", [["$player.keys", Property]], [], ["1:2-3:4"]],
            ];
        for (const [
            what,
            references,
            otherReferences,
            ranges,
        ] of neverSetCases) {
            it(`should ${ranges.length ? "" : "not "}warn on ${what}`, () => {
                const results = diagnose(parser, {
                    references,
                    otherReferences,
                });

                expect(results).to.eql(
                    ranges.map(
                        (range) =>
                            `Warning@${range} variable-never-set: This isn't set in any vars or JavaScript section; make sure it's spelled correctly`,
                    ),
                );
            });
        }

        it("should support disabling the warning on a variable that's never set", () => {
            const results = diagnose(parser, {
                references: [["var1", Variable]],
                disabled: DiagnosticCodes.VariableNeverSet,
            });

            expect(results).to.be.empty;
        });
    });

    describe("inserts and modifiers", () => {
        const { CustomInsert, CustomModifier } = OChapbookSymbolKind;
        const { ignored, required } = ArgumentRequirement;

        const insert: TestSymbol = ["custom insert", CustomInsert];
        const modifier: TestSymbol = [
            "mod-me",
            CustomModifier,
            { range: Range.create(0, 1, 0, 7) },
        ];
        const defineInsert = (rest: object): TestSymbol => [
            "custom\\s+insert",
            CustomInsert,
            { name: "custom insert", match: /custom\s+insert/, ...rest },
        ];
        const defineModifier = (rest: object): TestSymbol => [
            "mod-me",
            CustomModifier,
            { name: "mod-me", match: /mod-me/, ...rest },
        ];

        // [what's referenced, passage text, reference, its definition,
        // diagnostic, code to test disabling]
        const functionCases: [
            string,
            string,
            TestSymbol,
            TestSymbol | undefined,
            string?,
            DiagnosticCode?,
        ][] = [
            [
                "an unrecognized insert",
                "Let's try {test insert, one: 'here',",
                insert,
                undefined,
                "Warning@1:2-3:4 unknown-insert: Unrecognized insert",
                DiagnosticCodes.ChapbookUnknownInsert,
            ],
            [
                "an insert that matches a custom insert's definition",
                "Let's try {custom insert, one: 'here',",
                insert,
                defineInsert({}),
            ],
            [
                "an insert with a missing required first argument",
                "Let's try {custom insert ",
                insert,
                defineInsert({ firstArgument: { required } }),
                "Error@0:11-24 function-missing-first-argument: `custom insert` requires a first argument",
                DiagnosticCodes.ChapbookFunctionMissingFirstArgument,
            ],
            [
                "an insert with an ignored first argument",
                "Let's try {custom insert: 'nope' ",
                insert,
                defineInsert({ firstArgument: { required: ignored } }),
                "Warning@0:26-32 function-will-ignore-first-argument: `custom insert` will ignore this first argument",
                DiagnosticCodes.ChapbookFunctionWillIgnoreFirstArgument,
            ],
            [
                "an insert with missing required properties",
                "Let's try { custom insert } ",
                insert,
                defineInsert({
                    firstArgument: { required: ignored },
                    requiredProps: { expected: null, also: null },
                    optionalProps: {},
                }),
                "Error@0:12-25 insert-missing-properties: Insert {custom insert} missing expected properties: expected, also",
                DiagnosticCodes.ChapbookInsertMissingProperties,
            ],
            [
                "an insert with an unexpected property",
                "Let's try { custom insert, prop: 'nope' } ",
                insert,
                defineInsert({ firstArgument: { required: ignored } }),
                "Warning@0:27-31 insert-ignored-property: Insert {custom insert} will ignore this property",
                DiagnosticCodes.ChapbookInsertIgnoredProperty,
            ],
            [
                "an unrecognized modifier",
                "[mod-me]\nI'm modified!",
                modifier,
                undefined,
                "Warning@0:1-7 unknown-modifier: Unrecognized modifier",
                DiagnosticCodes.ChapbookUnknownModifier,
            ],
            [
                "a modifier that matches a custom modifier's definition",
                "[mod-me additional parameters]\nI'm modified!",
                modifier,
                defineModifier({}),
            ],
            [
                "a modifier with a missing required first argument",
                "[mod-me]\nI'm modified!",
                modifier,
                defineModifier({ firstArgument: { required } }),
                "Error@0:1-7 function-missing-first-argument: `mod-me` requires a first argument",
            ],
            [
                "a modifier with an ignored first argument",
                "[mod-me arg]\nI'm modified!",
                modifier,
                defineModifier({ firstArgument: { required: ignored } }),
                "Warning@0:8-11 function-will-ignore-first-argument: `mod-me` will ignore this first argument",
            ],
        ];
        for (const [
            what,
            content,
            reference,
            definition,
            diagnostic,
            code,
        ] of functionCases) {
            const project = {
                content,
                references: [reference],
                otherDefinitions: definition && [definition],
            };

            it(`should report ${diagnostic ? "a problem" : "nothing"} on ${what}`, () => {
                const results = diagnose(parser, project);

                expect(results).to.eql(diagnostic ? [diagnostic] : []);
            });

            if (code !== undefined) {
                it(`should support disabling ${code} on ${what}`, () => {
                    const results = diagnose(parser, {
                        ...project,
                        disabled: code,
                    });

                    expect(results).to.be.empty;
                });
            }
        }
    });
});
