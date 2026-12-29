import "mocha";
import { expect } from "chai";

import { DiagnosticCode, DiagnosticCodes } from "@tt3/shared";
import { OSugarCubeSymbolKind } from "../../../passage-text-parsers/sugarcube/types";
import { diagnose, TestSymbol } from "../diagnose";

import * as uut from "../../../passage-text-parsers/sugarcube";

const parser = uut.getSugarCubeParser(undefined);

describe("SugarCube Diagnostics", () => {
    describe("variables", () => {
        const { Property, PropertySet, Variable, VariableSet } =
            OSugarCubeSymbolKind;

        // [what's referenced, reference, set in another file, whether it warns]
        const neverSetCases: [
            string,
            TestSymbol,
            TestSymbol | undefined,
            boolean,
        ][] = [
            [
                "a variable that's never set",
                ["var1", Variable],
                undefined,
                true,
            ],
            [
                "a variable that's set",
                ["var1", Variable],
                ["var1", VariableSet],
                false,
            ],
            [
                "a built-in SugarCube variable",
                ["State", Variable],
                undefined,
                false,
            ],
            [
                "a SugarCube object's property",
                ["State.bottom", Property],
                undefined,
                false,
            ],
            // Only instance properties, and methods that are called, are exempt as built-in
            ["$player.name", ["$player.name", Property], undefined, true],
            [
                "$item.description",
                ["$item.description", Property],
                undefined,
                true,
            ],
            [
                "$inventory.length",
                ["$inventory.length", Property],
                undefined,
                false,
            ],
            [
                "$player.stats.length",
                ["$player.stats.length", Property],
                undefined,
                false,
            ],
            [
                "$arr.push when called",
                ["$arr.push", Property, { isCallee: true }],
                undefined,
                false,
            ],
            ["$quest.find", ["$quest.find", Property], undefined, true],
            [
                "$quest.find when called",
                ["$quest.find", Property, { isCallee: true }],
                undefined,
                false,
            ],
            ["$player.keys", ["$player.keys", Property], undefined, true],
            [
                "a property of an opaque variable",
                ["_r.isError", Property],
                ["_r", VariableSet, { opaque: true }],
                false,
            ],
            [
                "a nested property beneath an opaque variable",
                ["_r.a.b", Property],
                ["_r", VariableSet, { opaque: true }],
                false,
            ],
            [
                "a property beneath an opaque property path",
                ["$a.b.c", Property],
                ["$a.b", PropertySet, { opaque: true }],
                false,
            ],
            [
                "a never-set sibling of an opaque property path",
                ["$a.x", Property],
                ["$a.b", PropertySet, { opaque: true }],
                true,
            ],
            [
                "a property of a variable whose only write isn't opaque",
                ["$x.foo", Property],
                ["$x", VariableSet],
                true,
            ],
        ];
        for (const [what, reference, set, warns] of neverSetCases) {
            it(`should ${warns ? "" : "not "}warn on ${what}`, () => {
                const results = diagnose(parser, {
                    references: [reference],
                    otherReferences: set && [set],
                });

                expect(results).to.eql(
                    warns
                        ? [
                              "Warning@1:2-3:4 variable-never-set: This isn't set in any <<set>> macro, setter link, or JavaScript section; make sure you've spelled it correctly.",
                          ]
                        : [],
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

    describe("macros", () => {
        const { StoryMacro } = OSugarCubeSymbolKind;

        const thisMacro: TestSymbol = ["this", StoryMacro];
        const w: TestSymbol = ["w", StoryMacro, { container: false }];
        const wContainer: TestSymbol = ["w", StoryMacro, { container: true }];
        const endw: TestSymbol = ["endw", StoryMacro, { container: false }];
        // [macro used, what's defined, definitions in this document, definitions
        // in another file, whether it warns as an unknown macro]
        const useCases: [
            string,
            string,
            TestSymbol[],
            TestSymbol[],
            boolean,
        ][] = [
            ["this", "nothing is defined", [], [], true],
            ["this", "it's defined", [], [thisMacro], false],
            ["endw", "<<w>> is a container", [], [wContainer], false],
            [
                "endw",
                "<<w>> is a container in the same document",
                [wContainer],
                [],
                false,
            ],
            ["endw", "<<w>> isn't a container", [], [w], true],
            ["endw", "nothing is defined", [], [], true],
            [
                "endw",
                "it's defined and <<w>> isn't a container",
                [],
                [w, endw],
                false,
            ],
            [
                "endw",
                "it's defined and <<w>> is a container",
                [],
                [wContainer, endw],
                false,
            ],
        ];
        for (const [
            used,
            defined,
            definitions,
            otherDefinitions,
            warns,
        ] of useCases) {
            it(`should ${warns ? "" : "not "}warn on <<${used}>> if ${defined}`, () => {
                const results = diagnose(parser, {
                    references: [[used, StoryMacro]],
                    definitions,
                    otherDefinitions,
                });

                expect(results).to.eql(
                    warns
                        ? ["Warning@1:2-3:4 unknown-macro: Unrecognized macro"]
                        : [],
                );
            });
        }

        it("should support disabling the warning on an unrecognized macro", () => {
            const results = diagnose(parser, {
                references: [["this", StoryMacro]],
                disabled: DiagnosticCodes.SugarCubeUnknownMacro,
            });

            expect(results).to.be.empty;
        });

        const { SugarCubeNoMacroNamedAfterBuiltIn: BuiltInName } =
            DiagnosticCodes;
        const { SugarCubeNoMultipleMacroDefinitions: Duplicate } =
            DiagnosticCodes;
        const describeDefinitionError = (name: string, code: DiagnosticCode) =>
            code === BuiltInName
                ? `Error@1:2-3:4 ${code}: Macros can't have the same name as a built-in macro`
                : `Error@1:2-3:4 ${code}: Macros can't be defined more than once (Other definition of "${name}"@other-uri 5:6-7:8)`;

        // [name, whether this document's definition is a child tag, the same
        // for another document's (undefined if it has none), code reported in
        // this document]
        const definitionCases: [string, boolean, boolean?, DiagnosticCode?][] =
            [
                ["if", false, undefined, BuiltInName],
                ["testy", false, false, Duplicate],
                ["kid", true, true],
                ["kid", true, false, Duplicate],
                ["kid", false, true, Duplicate],
                // SugarCube defines <<case>> as a child tag...
                ["case", true, true],
                ["case", false, undefined, BuiltInName],
                ["print", true, undefined, BuiltInName],
                // ...but <<break>>, <<continue>> and <<stop>> as macros
                ["break", true, undefined, BuiltInName],
                ["continue", true, undefined, BuiltInName],
                ["stop", true, undefined, BuiltInName],
                // A property that every JavaScript object has isn't a macro
                ["constructor", false],
            ];
        for (const [name, isChild, otherIsChild, code] of definitionCases) {
            const describeDef = (childTag: boolean) =>
                childTag ? "child tag" : "macro";
            const other =
                otherIsChild === undefined
                    ? ""
                    : ` that's also a ${describeDef(otherIsChild)} elsewhere`;
            it(`should report ${code ?? "nothing"} on a ${describeDef(isChild)} "${name}"${other}`, () => {
                const results = diagnose(parser, {
                    definitions: [[name, StoryMacro, { childTag: isChild }]],
                    otherDefinitions:
                        otherIsChild === undefined
                            ? []
                            : [[name, StoryMacro, { childTag: otherIsChild }]],
                });

                expect(results).to.eql(
                    code ? [describeDefinitionError(name, code)] : [],
                );
            });
        }

        for (const [name, code] of [
            ["if", BuiltInName],
            ["testy", Duplicate],
        ] as const) {
            it(`should support disabling ${code} on a macro`, () => {
                const results = diagnose(parser, {
                    definitions: [[name, StoryMacro]],
                    otherDefinitions:
                        code === Duplicate ? [[name, StoryMacro]] : [],
                    disabled: code,
                });

                expect(results).to.be.empty;
            });
        }
    });
});
