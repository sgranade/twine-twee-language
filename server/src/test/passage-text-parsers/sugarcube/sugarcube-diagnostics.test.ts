import "mocha";
import { expect } from "chai";
import {
    Diagnostic,
    DiagnosticRelatedInformation,
    DiagnosticSeverity,
    Location,
    Range,
} from "vscode-languageserver";

import { DiagnosticCodes } from "@tt3/shared";
import { Index } from "../../../project-index";
import {
    OSugarCubeSymbolKind,
    SugarCubeSymbol,
} from "../../../passage-text-parsers/sugarcube/types";
import { buildDocument } from "../../builders";

import * as uut from "../../../passage-text-parsers/sugarcube";

describe("SugarCube Diagnostics", () => {
    describe("variables", () => {
        it("should warn on a variable with no matching variable setting", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try {var1}",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "var1",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.eql([
                Diagnostic.create(
                    Range.create(1, 2, 3, 4),
                    "This isn't set in any <<set>> macro, setter link, or JavaScript section; make sure you've spelled it correctly.",
                    DiagnosticSeverity.Warning,
                    "variable-never-set",
                    "Twine",
                ),
            ]);
        });

        it("should support disabling variable with no matching variable setting warnings", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try {var1}",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "var1",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
            index.setDisabledDiagnosticRanges("fake-uri", {
                [DiagnosticCodes.VariableNeverSet]: [Range.create(1, 1, 6, 1)],
            });
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        it("should not warn on a variable with a matching variable setting", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try {var1}",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "var1",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
            index.setReferences("other-uri", [
                {
                    contents: "var1",
                    locations: [
                        Location.create("other-uri", Range.create(5, 6, 7, 8)),
                    ],
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        it("should not warn on a variable with no matching set variable that is a built-in SugarCube variable", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try {State.passage}",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "State",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        it("should not warn on a property with no matching set property if it matches a built-in JS object's instance property", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try {arrayvar.length}",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "arrayvar.length",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        it("should not warn on a property with no matching set property if it matches a SugarCube object's property", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try {State.bottom}",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "State.bottom",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        it("should warn on `$player.name` that is never set", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "$player.name",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.have.lengthOf(1);
        });

        it("should warn on `$item.description` that is never set", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "$item.description",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.have.lengthOf(1);
        });

        it("should not warn on `$inventory.length` that is never set", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "$inventory.length",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        it("should not warn on `$player.stats.length` that is never set", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "$player.stats.length",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        it("should not warn on `$arr.push` when called that is never set", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "$arr.push",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                    isCallee: true,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        it("should warn on `$quest.find` that is never set", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "$quest.find",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.have.lengthOf(1);
        });

        it("should warn on `$player.keys` that is never set", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "$player.keys",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.have.lengthOf(1);
        });

        it("should not warn on `$quest.find` when called that is never set", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "$quest.find",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                    isCallee: true,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        describe("opaque assignments", () => {
            const read = (contents: string, kind: number) => ({
                contents,
                locations: [
                    Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                ],
                kind,
            });
            const opaqueWrite = (contents: string, kind: number) => ({
                contents,
                locations: [
                    Location.create("other-uri", Range.create(5, 6, 7, 8)),
                ],
                kind,
                opaque: true,
            });

            it("should not warn on a property of an opaque variable set in another file", () => {
                const doc = buildDocument({ uri: "fake-uri" });
                const index = new Index();
                index.setReferences("fake-uri", [
                    read("_r.isError", OSugarCubeSymbolKind.Property),
                ]);
                index.setReferences("other-uri", [
                    opaqueWrite("_r", OSugarCubeSymbolKind.VariableSet),
                ]);
                const parser = uut.getSugarCubeParser(undefined);

                const results = parser?.generateDiagnostics(doc, index);

                expect(results).to.be.empty;
            });

            it("should not warn on a nested property beneath an opaque variable", () => {
                const doc = buildDocument({ uri: "fake-uri" });
                const index = new Index();
                index.setReferences("fake-uri", [
                    read("_r.a.b", OSugarCubeSymbolKind.Property),
                ]);
                index.setReferences("other-uri", [
                    opaqueWrite("_r", OSugarCubeSymbolKind.VariableSet),
                ]);
                const parser = uut.getSugarCubeParser(undefined);

                const results = parser?.generateDiagnostics(doc, index);

                expect(results).to.be.empty;
            });

            it("should not warn on a property beneath an opaque property path", () => {
                const doc = buildDocument({ uri: "fake-uri" });
                const index = new Index();
                index.setReferences("fake-uri", [
                    read("$a.b.c", OSugarCubeSymbolKind.Property),
                ]);
                index.setReferences("other-uri", [
                    opaqueWrite("$a.b", OSugarCubeSymbolKind.PropertySet),
                ]);
                const parser = uut.getSugarCubeParser(undefined);

                const results = parser?.generateDiagnostics(doc, index);

                expect(results).to.be.empty;
            });

            it("should warn on a never-set sibling of an opaque property path", () => {
                const doc = buildDocument({ uri: "fake-uri" });
                const index = new Index();
                index.setReferences("fake-uri", [
                    read("$a.x", OSugarCubeSymbolKind.Property),
                ]);
                index.setReferences("other-uri", [
                    opaqueWrite("$a.b", OSugarCubeSymbolKind.PropertySet),
                ]);
                const parser = uut.getSugarCubeParser(undefined);

                const results = parser?.generateDiagnostics(doc, index);

                expect(results).to.have.lengthOf(1);
            });

            it("should warn on a property of a variable whose only write isn't opaque", () => {
                const doc = buildDocument({ uri: "fake-uri" });
                const index = new Index();
                index.setReferences("fake-uri", [
                    read("$x.foo", OSugarCubeSymbolKind.Property),
                ]);
                index.setReferences("other-uri", [
                    {
                        ...opaqueWrite("$x", OSugarCubeSymbolKind.VariableSet),
                        opaque: undefined,
                    },
                ]);
                const parser = uut.getSugarCubeParser(undefined);

                const results = parser?.generateDiagnostics(doc, index);

                expect(results).to.have.lengthOf(1);
            });
        });
    });

    describe("macros", () => {
        it("should warn on an unrecognized macro", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try <<this>>",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "this",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.StoryMacro,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.eql([
                Diagnostic.create(
                    Range.create(1, 2, 3, 4),
                    "Unrecognized macro",
                    DiagnosticSeverity.Warning,
                    "unknown-macro",
                    "Twine",
                ),
            ]);
        });

        it("should support disabling unrecognized macro warnings", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try <<this>>",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "this",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.StoryMacro,
                },
            ]);
            index.setDisabledDiagnosticRanges("fake-uri", {
                [DiagnosticCodes.SugarCubeUnknownMacro]: [
                    Range.create(1, 1, 6, 1),
                ],
            });
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        it("should not warn on an unrecognized macro if there's a matching macro definition", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Let's try <<this>>",
            });
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "this",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.StoryMacro,
                },
            ]);
            index.setDefinitions("other-uri", [
                {
                    contents: "this",
                    location: Location.create(
                        "other-uri",
                        Range.create(5, 6, 7, 8),
                    ),
                    kind: OSugarCubeSymbolKind.StoryMacro,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        // Each row is [macro used, widget definitions as [name, container?,
        // uri], whether it warns as an unknown macro]
        const endTagRows: [string, [string, boolean, string][], boolean][] = [
            ["endw", [["w", true, "other-uri"]], false],
            ["endw", [["w", true, "fake-uri"]], false],
            ["endw", [["w", false, "other-uri"]], true],
            ["endw", [], true],
            [
                "endw",
                [
                    ["w", false, "other-uri"],
                    ["endw", false, "other-uri"],
                ],
                false,
            ],
            [
                "endw",
                [
                    ["w", true, "other-uri"],
                    ["endw", false, "other-uri"],
                ],
                false,
            ],
        ];
        for (const [used, defs, warns] of endTagRows) {
            it(`should ${warns ? "" : "not "}warn on <<${used}>> with widgets ${JSON.stringify(defs)}`, () => {
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: `<<${used}>>`,
                });
                const index = new Index();
                index.setReferences("fake-uri", [
                    {
                        contents: used,
                        locations: [
                            Location.create(
                                "fake-uri",
                                Range.create(0, 2, 0, 2 + used.length),
                            ),
                        ],
                        kind: OSugarCubeSymbolKind.StoryMacro,
                    },
                ]);
                for (const uri of new Set(defs.map(([, , uri]) => uri))) {
                    index.setDefinitions(
                        uri,
                        defs
                            .filter(([, , u]) => u === uri)
                            .map(([name, container], i) => ({
                                contents: name,
                                location: Location.create(
                                    uri,
                                    Range.create(5 + i, 10, 5 + i, 10),
                                ),
                                kind: OSugarCubeSymbolKind.StoryMacro,
                                container,
                            })),
                    );
                }
                const parser = uut.getSugarCubeParser(undefined);

                const results = parser?.generateDiagnostics(doc, index);

                expect(
                    results?.filter((d) => d.code === "unknown-macro"),
                ).to.have.length(warns ? 1 : 0);
            });
        }

        it("should error on a macro (widget) definition with the same name as a built-in macro", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Placeholder",
            });
            const index = new Index();
            index.setDefinitions("fake-uri", [
                {
                    contents: "if",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: OSugarCubeSymbolKind.StoryMacro,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.eql([
                Diagnostic.create(
                    Range.create(1, 2, 3, 4),
                    `Macros can't have the same name as a built-in macro`,
                    DiagnosticSeverity.Error,
                    "no-macro-named-after-built-in",
                    "Twine",
                ),
            ]);
        });

        it("should support disabling a no-macro-with-same-name-as-a-built-in-one error", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Placeholder",
            });
            const index = new Index();
            index.setDefinitions("fake-uri", [
                {
                    contents: "if",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: OSugarCubeSymbolKind.StoryMacro,
                },
            ]);
            index.setDisabledDiagnosticRanges("fake-uri", {
                [DiagnosticCodes.SugarCubeNoMacroNamedAfterBuiltIn]: [
                    Range.create(1, 1, 6, 1),
                ],
            });
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });

        it("should error on a macro (widget) that's defined twice", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Placeholder",
            });
            const index = new Index();
            index.setDefinitions("fake-uri", [
                {
                    contents: "testy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: OSugarCubeSymbolKind.StoryMacro,
                },
            ]);
            index.setDefinitions("other-uri", [
                {
                    contents: "testy",
                    location: Location.create(
                        "other-uri",
                        Range.create(5, 6, 7, 8),
                    ),
                    kind: OSugarCubeSymbolKind.StoryMacro,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.eql([
                Diagnostic.create(
                    Range.create(1, 2, 3, 4),
                    `Macros can't be defined more than once`,
                    DiagnosticSeverity.Error,
                    "no-multiple-macro-definitions",
                    "Twine",
                    [
                        DiagnosticRelatedInformation.create(
                            Location.create(
                                "other-uri",
                                Range.create(5, 6, 7, 8),
                            ),
                            `Other definition of "testy"`,
                        ),
                    ],
                ),
            ]);
        });

        // Each row is [name, whether this document's definition is a child
        // tag, the same for another document's (undefined if it has none),
        // code reported in this document]
        const childTagRows: [string, boolean, boolean?, string?][] = [
            ["kid", true, true],
            ["kid", true, false, "no-multiple-macro-definitions"],
            ["kid", false, true, "no-multiple-macro-definitions"],
            // SugarCube defines <<case>> as a child tag...
            ["case", true, true],
            ["case", false, undefined, "no-macro-named-after-built-in"],
            ["print", true, undefined, "no-macro-named-after-built-in"],
            // ...but <<break>>, <<continue>> and <<stop>> as macros
            ["break", true, undefined, "no-macro-named-after-built-in"],
            ["continue", true, undefined, "no-macro-named-after-built-in"],
            ["stop", true, undefined, "no-macro-named-after-built-in"],
            // A property that every JavaScript object has isn't a macro
            ["constructor", false],
        ];
        for (const [name, isChild, otherIsChild, code] of childTagRows) {
            const describeDef = (childTag: boolean) =>
                childTag ? "child tag" : "macro";
            const other =
                otherIsChild === undefined
                    ? ""
                    : ` that's also a ${describeDef(otherIsChild)} elsewhere`;
            it(`should report ${code ?? "nothing"} on a ${describeDef(isChild)} "${name}"${other}`, () => {
                const doc = buildDocument({
                    uri: "fake-uri",
                    content: "Placeholder",
                });
                const index = new Index();
                const define = (uri: string, childTag: boolean) =>
                    index.setDefinitions(uri, [
                        {
                            contents: name,
                            location: Location.create(
                                uri,
                                Range.create(1, 2, 3, 4),
                            ),
                            kind: OSugarCubeSymbolKind.StoryMacro,
                            childTag,
                        } as SugarCubeSymbol,
                    ]);
                define("fake-uri", isChild);
                if (otherIsChild !== undefined)
                    define("other-uri", otherIsChild);
                const parser = uut.getSugarCubeParser(undefined);

                const results = parser?.generateDiagnostics(doc, index);

                expect(results?.map((d) => d.code)).to.eql(code ? [code] : []);
                expect(
                    results?.flatMap((d) =>
                        (d.relatedInformation ?? []).map((i) => i.location.uri),
                    ),
                ).to.eql(
                    code === "no-multiple-macro-definitions"
                        ? ["other-uri"]
                        : [],
                );
            });
        }

        it("should support disabling duplicate macro (widget) definition errors", () => {
            const doc = buildDocument({
                uri: "fake-uri",
                content: "Placeholder",
            });
            const index = new Index();
            index.setDefinitions("fake-uri", [
                {
                    contents: "testy",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                    kind: OSugarCubeSymbolKind.StoryMacro,
                },
            ]);
            index.setDefinitions("other-uri", [
                {
                    contents: "testy",
                    location: Location.create(
                        "other-uri",
                        Range.create(5, 6, 7, 8),
                    ),
                    kind: OSugarCubeSymbolKind.StoryMacro,
                },
            ]);
            index.setDisabledDiagnosticRanges("fake-uri", {
                [DiagnosticCodes.SugarCubeNoMultipleMacroDefinitions]: [
                    Range.create(1, 1, 6, 1),
                ],
            });
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateDiagnostics(doc, index);

            expect(results).to.be.empty;
        });
    });
});
