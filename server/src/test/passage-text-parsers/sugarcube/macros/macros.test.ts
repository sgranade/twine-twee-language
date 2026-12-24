import "mocha";
import { expect } from "chai";
import { DiagnosticSeverity, Location, Range } from "vscode-languageserver";

import {
    Parameters,
    parseMacroParameters,
} from "../../../../passage-text-parsers/sugarcube/sc2/t3lt-parameters";
import {
    buildParsingState,
    buildPassage,
    MockCallbacks,
} from "../../../builders";
import { buildMacroInfo } from "./macro-builders";

import {
    MacroLocationInfo,
    OSugarCubeSymbolKind,
    SugarCubeParserAPI,
} from "../../../../passage-text-parsers/sugarcube/types";

import * as uut from "../../../../passage-text-parsers/sugarcube/macros";

const api: SugarCubeParserAPI = {
    allMacros: uut.allMacros,
    allMacroEnums: uut.allMacroEnums,
};

describe("SugarCube Macros", () => {
    describe("MacroInfo", () => {
        for (const [since, removed, version, availability] of [
            ["2.1.0", "2.3.0", "2.0.0", "not-yet"],
            ["2.1.0", "2.3.0", "2.1.0", "available"],
            ["2.1.0", "2.3.0", "2.2.5", "available"],
            ["2.1.0", "2.3.0", "2.3.0", "removed"],
            ["2.1.0", "2.3.0", "2.4.0", "removed"],
            ["2.1.0", "2.3.0", undefined, "available"],
            ["2.1.0", "2.3.0", "abc", "available"],
            [undefined, undefined, "2.0.0", "available"],
        ] as const) {
            it(`should say a macro with since ${since} and removed ${removed} is ${availability} at ${version ?? "no version"}`, () => {
                const info: uut.MacroInfo = {
                    ...buildMacroInfo({ name: "testy" }),
                    since: since,
                    removed: removed,
                };

                expect(uut.MacroInfo.availability(info, version)).to.equal(
                    availability,
                );
            });
        }

        for (const [deprecated, version, isDeprecated] of [
            ["2.1.0", "2.0.0", false],
            ["2.1.0", "2.1.0", true],
            ["2.1.0", "2.2.0", true],
            ["2.1.0", undefined, false],
            ["2.1.0", "abc", false],
            [true, "2.0.0", true],
            [true, undefined, true],
            [true, "abc", true],
            [undefined, "2.37.3", false],
        ] as const) {
            it(`should say a macro with deprecated ${deprecated} is ${isDeprecated ? "" : "not "}deprecated at ${version ?? "no version"}`, () => {
                const info: uut.MacroInfo = {
                    ...buildMacroInfo({ name: "testy" }),
                    deprecated: deprecated,
                };

                expect(uut.MacroInfo.isDeprecated(info, version)).to.equal(
                    isDeprecated,
                );
            });
        }
    });

    describe("argument parsing", () => {
        Object.values(uut.allMacros())
            .filter((macro) => Array.isArray(macro.arguments))
            .forEach((macro) => {
                it(`should successfully parse ${macro.name} arguments`, () => {
                    // Type checking for TypeScript's sake -- it can't reason about the above filter
                    if (!Array.isArray(macro.arguments)) return;

                    const result = parseMacroParameters(macro.arguments, {});

                    expect((result as Error).message).to.be.undefined;
                });
            });
    });

    describe("built-in macros", () => {
        // Since I managed to copy/paste a macro def and not change its name...
        it("should not have two built-in macros with the same name", () => {
            const names = uut.builtInMacroList().map((m) => m.name);
            const duplicates = names.filter((n, i) => names.indexOf(n) !== i);

            expect(duplicates).to.be.empty;
        });

        describe("widget", () => {
            it("should capture a macro definition symbol", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "0123456789\n123456789\n123456",
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                });
                const storyFormatState = {
                    passageTokens: {},
                    unclosedMacros: [],
                    widgetMacroRanges: [],
                    widgetArgsReferences: [],
                    api,
                    isBuiltInMacro: uut.isBuiltInMacro,
                };
                const macro = uut.allMacros()["widget"];

                macro.parseArgs!("testy", 12, state, storyFormatState);
                const result = callbacks.definitions;

                expect(result).to.eql([
                    {
                        contents: "testy",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 1, 1, 6),
                        ),
                        kind: OSugarCubeSymbolKind.StoryMacro,
                        container: false,
                    },
                ]);
            });

            it("should capture a macro definition symbol with a container flag for a container", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "0123456789\n123456789\n123456",
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                });
                const storyFormatState = {
                    passageTokens: {},
                    unclosedMacros: [],
                    widgetMacroRanges: [],
                    widgetArgsReferences: [],
                    api,
                    isBuiltInMacro: uut.isBuiltInMacro,
                };
                const macro = uut.allMacros()["widget"];

                macro.parseArgs!(
                    "testy  container",
                    12,
                    state,
                    storyFormatState,
                );
                const result = callbacks.definitions;

                expect(result).to.eql([
                    {
                        contents: "testy",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 1, 1, 6),
                        ),
                        kind: OSugarCubeSymbolKind.StoryMacro,
                        container: true,
                    },
                ]);
            });

            it("should warn on passages with a <<widget>> macro but no widget tag", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                });
                const storyFormatState = {
                    passageTokens: {},
                    unclosedMacros: [],
                    widgetMacroRanges: [],
                    widgetArgsReferences: [],
                    api,
                    isBuiltInMacro: uut.isBuiltInMacro,
                };
                const macro = uut.allMacros()["widget"];

                macro.parseArgs!(undefined, 0, state, storyFormatState);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Warning);
                expect(result.message).to.include(
                    `This passage contains <<widget>> macros, so needs a "widget" passage tag`,
                );
                expect(result.range).to.eql(Range.create(1, 2, 3, 4));
            });
        });

        describe("if", () => {
            it("should error on a child <<elseif>> after an <<else>>", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "0123456789\n123456789\n123456789012345",
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                });
                const storyFormatState = {
                    passageTokens: {},
                    unclosedMacros: [],
                    widgetMacroRanges: [],
                    widgetArgsReferences: [],
                    api,
                    isBuiltInMacro: uut.isBuiltInMacro,
                };
                const macro = uut.allMacros()["if"];
                const kids: MacroLocationInfo[] = [
                    { name: "else", at: 11, fullText: "<<else>>", id: 2 },
                    { name: "elseif", at: 25, fullText: "<<elseif>>", id: 3 },
                ];

                macro.parseChildren!(kids, state, storyFormatState);
                const [result] = callbacks.errors;

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    `<<elseif>> can't come after an <<else>>`,
                );
                expect(result.range).to.eql(Range.create(2, 4, 2, 14));
                expect(result.relatedInformation![0].location.range).to.eql(
                    Range.create(1, 0, 1, 8),
                );
            });
        });

        describe("for", () => {
            it("should capture variables in the conditional-only format", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "0123456789\n123456789\n123456",
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                });
                const storyFormatState = {
                    passageTokens: {},
                    unclosedMacros: [],
                    widgetMacroRanges: [],
                    widgetArgsReferences: [],
                    api,
                    isBuiltInMacro: uut.isBuiltInMacro,
                };
                const macro = uut.allMacros()["for"];

                macro.parseArgs!("_v + $q", 12, state, storyFormatState);
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "_v",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 1, 1, 3),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                    {
                        contents: "$q",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 6, 1, 8),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });

            it("should capture variables in the init-conditional-post format", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "0123456789\n123456789\n12345678901234",
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                });
                const storyFormatState = {
                    passageTokens: {},
                    unclosedMacros: [],
                    widgetMacroRanges: [],
                    widgetArgsReferences: [],
                    api,
                    isBuiltInMacro: uut.isBuiltInMacro,
                };
                const macro = uut.allMacros()["for"];

                macro.parseArgs!(
                    "_v to 1; _v < 3; _v++",
                    12,
                    state,
                    storyFormatState,
                );
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "_v",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 1, 1, 3),
                        ),
                        kind: OSugarCubeSymbolKind.VariableSet,
                    },
                    {
                        contents: "_v",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 0, 2, 2),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                    {
                        contents: "_v",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 8, 2, 10),
                        ),
                        kind: OSugarCubeSymbolKind.VariableSet,
                    },
                ]);
            });

            it("should capture variables in the range format", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "0123456789\n123456789\n12345678901234",
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                });
                const storyFormatState = {
                    passageTokens: {},
                    unclosedMacros: [],
                    widgetMacroRanges: [],
                    widgetArgsReferences: [],
                    api,
                    isBuiltInMacro: uut.isBuiltInMacro,
                };
                const macro = uut.allMacros()["for"];

                macro.parseArgs!(
                    "_i, _n range $l",
                    12,
                    state,
                    storyFormatState,
                );
                const result = callbacks.references;

                expect(result).to.eql([
                    {
                        contents: "_i",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 1, 1, 3),
                        ),
                        kind: OSugarCubeSymbolKind.VariableSet,
                    },
                    {
                        contents: "_n",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 5, 1, 7),
                        ),
                        kind: OSugarCubeSymbolKind.VariableSet,
                        opaque: true,
                    },
                    {
                        contents: "$l",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 4, 2, 6),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });

            it("should capture TwineScript variables with doubled sigils in the range format", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "0123456789\n123456789\n12345678901234",
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                });
                const storyFormatState = {
                    passageTokens: {},
                    unclosedMacros: [],
                    widgetMacroRanges: [],
                    widgetArgsReferences: [],
                    api,
                    isBuiltInMacro: uut.isBuiltInMacro,
                };
                const macro = uut.allMacros()["for"];

                macro.parseArgs!(
                    "__i, $$v range $l",
                    12,
                    state,
                    storyFormatState,
                );

                expect(callbacks.errors).to.be.empty;
                expect(callbacks.references).to.eql([
                    {
                        contents: "__i",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 1, 1, 4),
                        ),
                        kind: OSugarCubeSymbolKind.VariableSet,
                    },
                    {
                        contents: "$$v",
                        location: Location.create(
                            "fake-uri",
                            Range.create(1, 6, 1, 9),
                        ),
                        kind: OSugarCubeSymbolKind.VariableSet,
                        opaque: true,
                    },
                    {
                        contents: "$l",
                        location: Location.create(
                            "fake-uri",
                            Range.create(2, 6, 2, 8),
                        ),
                        kind: OSugarCubeSymbolKind.Variable,
                    },
                ]);
            });

            it("should error on invalid range form syntax", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "0123456789\n123456789\n12345678901234",
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                });
                const storyFormatState = {
                    passageTokens: {},
                    unclosedMacros: [],
                    widgetMacroRanges: [],
                    widgetArgsReferences: [],
                    api,
                    isBuiltInMacro: uut.isBuiltInMacro,
                };
                const macro = uut.allMacros()["for"];

                macro.parseArgs!(
                    "not even range format",
                    12,
                    state,
                    storyFormatState,
                );
                const result = callbacks.errors[0];

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    "Range format syntax is `[[index,] value] range collection`",
                );
                expect(result.range).to.eql(Range.create(1, 1, 2, 12));
            });

            it("should error on for...in syntax", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "0123456789\n1234567890\n12345678901234",
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                });
                const storyFormatState = {
                    passageTokens: {},
                    unclosedMacros: [],
                    widgetMacroRanges: [],
                    widgetArgsReferences: [],
                    api,
                    isBuiltInMacro: uut.isBuiltInMacro,
                };
                const macro = uut.allMacros()["for"];

                macro.parseArgs!("_i in $l", 12, state, storyFormatState);
                const result = callbacks.errors[0];

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    "`for...in` syntax isn't supported; try `for...range`",
                );
                expect(result.range).to.eql(Range.create(1, 1, 1, 9));
            });

            it("should error on for...of syntax", () => {
                const callbacks = new MockCallbacks();
                const state = buildParsingState({
                    content: "0123456789\n1234567890\n12345678901234",
                    callbacks: callbacks,
                });
                state.currentPassage = buildPassage({
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 2, 3, 4),
                    ),
                });
                const storyFormatState = {
                    passageTokens: {},
                    unclosedMacros: [],
                    widgetMacroRanges: [],
                    widgetArgsReferences: [],
                    api,
                    isBuiltInMacro: uut.isBuiltInMacro,
                };
                const macro = uut.allMacros()["for"];

                macro.parseArgs!("_i of $l", 12, state, storyFormatState);
                const result = callbacks.errors[0];

                expect(callbacks.errors.length).to.equal(1);
                expect(result.severity).to.eql(DiagnosticSeverity.Error);
                expect(result.message).to.include(
                    "`for...of` syntax isn't supported; try `for...range`",
                );
                expect(result.range).to.eql(Range.create(1, 1, 1, 9));
            });
        });
    });

    describe("custom macros and enums", () => {
        describe("add/delete", () => {
            // Custom macros are global
            afterEach(() => {
                for (const uri of ["uri-1", "uri-2", "uri-3"]) {
                    uut.removeCustomMacroDocument(uri);
                }
            });

            it("should make available custom macros from all documents in the all() function", () => {
                const firstMacro = buildMacroInfo({ name: "first" });
                const secondMacro = buildMacroInfo({
                    name: "second",
                    container: true,
                });

                uut.setCustomMacrosAndEnums("uri-1", {
                    macros: [firstMacro],
                    enums: {},
                });
                uut.setCustomMacrosAndEnums("uri-2", {
                    macros: [secondMacro],
                    enums: {},
                });
                const result = uut.allMacros();

                expect(result["first"]).to.eql(firstMacro);
                expect(result["second"]).to.eql(secondMacro);
            });

            it("should make available custom macro enums from all documents in the all() function", () => {
                // No arrange

                uut.setCustomMacrosAndEnums("uri-1", {
                    macros: [],
                    enums: { one: "un" },
                });
                uut.setCustomMacrosAndEnums("uri-2", {
                    macros: [],
                    enums: { two: "deux" },
                });
                const result = uut.allMacroEnums();

                expect(result["one"]).to.eql("un");
                expect(result["two"]).to.eql("deux");
            });

            it("should parse a custom macro's argument", () => {
                const macro = buildMacroInfo({ name: "first" });
                macro.arguments = ["text"];

                uut.setCustomMacrosAndEnums("uri-1", {
                    macros: [macro],
                    enums: {},
                });
                const result = uut.allMacros()["first"];

                expect(result.parsedArguments).is.instanceOf(Parameters);
            });

            it("should not parse a custom macro's malformed argument", () => {
                const macro = buildMacroInfo({ name: "first" });
                macro.arguments = ["this-is-not-a-thing"];

                uut.setCustomMacrosAndEnums("uri-1", {
                    macros: [macro],
                    enums: {},
                });
                const result = uut.allMacros()["first"];

                expect(result.parsedArguments).to.be.undefined;
            });

            it("should parse all custom macro arguments if enums change", () => {
                const firstMacro = buildMacroInfo({ name: "first" });
                firstMacro.arguments = undefined; // Start with no arguments
                const secondMacro = buildMacroInfo({
                    name: "second",
                    container: true,
                });
                uut.setCustomMacrosAndEnums("uri-1", {
                    macros: [firstMacro],
                    enums: {},
                });

                firstMacro.arguments = ["text"];
                uut.setCustomMacrosAndEnums("uri-2", {
                    macros: [secondMacro],
                    enums: { one: '"un"|"uno"' },
                });
                const result = uut.allMacros()["first"];

                expect(result.parsedArguments).is.instanceOf(Parameters);
            });

            it("should delete custom macros from a document when requested", () => {
                const firstMacro = buildMacroInfo({ name: "first" });
                const secondMacro = buildMacroInfo({
                    name: "second",
                    container: true,
                });

                uut.setCustomMacrosAndEnums("uri-1", {
                    macros: [firstMacro],
                    enums: {},
                });
                uut.setCustomMacrosAndEnums("uri-2", {
                    macros: [secondMacro],
                    enums: {},
                });
                uut.removeCustomMacroDocument("uri-1");
                const result = uut.allMacros();

                expect(result["first"]).to.be.undefined;
                expect(result["second"]).to.eql(secondMacro);
            });

            const removeNumEnum: [string, () => void][] = [
                [
                    "is edited away",
                    () =>
                        uut.setCustomMacrosAndEnums("uri-1", {
                            macros: [],
                            enums: {},
                        }),
                ],
                [
                    "goes away with its document",
                    () => uut.removeCustomMacroDocument("uri-1"),
                ],
            ];
            for (const [how, removeEnum] of removeNumEnum) {
                it(`should re-resolve other documents' parameters when an enum ${how}`, () => {
                    uut.setCustomMacrosAndEnums("uri-1", {
                        macros: [],
                        enums: { num: "number" },
                    });
                    uut.setCustomMacrosAndEnums("uri-2", {
                        macros: [{ name: "first", arguments: ["%num%"] }],
                        enums: {},
                    });
                    const before = uut.allMacros()["first"].parsedArguments;

                    removeEnum();

                    expect(before).to.be.instanceOf(Parameters);
                    expect(uut.allMacros()["first"].parsedArguments).to.be
                        .undefined;
                });
            }

            it("should re-resolve a macro that another document's macro was overriding", () => {
                const macro = { name: "first", arguments: ["%num%"] };
                uut.setCustomMacrosAndEnums("uri-1", {
                    macros: [macro],
                    enums: {},
                });
                uut.setCustomMacrosAndEnums("uri-2", {
                    macros: [{ name: "first" }],
                    enums: {},
                });
                uut.setCustomMacrosAndEnums("uri-3", {
                    macros: [],
                    enums: { num: "number" },
                });

                uut.removeCustomMacroDocument("uri-2");

                expect(
                    uut.allMacros()["first"].parsedArguments,
                ).to.be.instanceOf(Parameters);
            });
        });

        describe("yaml conversion", () => {
            it("should return an error if there's no `sugarcube-2` header", () => {
                const yaml = `
nope:
    macros:
        ctp:
            name: ctp`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true);

                expect(result.macrosAndEnums).to.be.undefined;
                expect(result.errors.length).to.equal(1);
                expect(result.errors[0]).to.include(
                    "No `sugarcube-2` key found",
                );
            });

            it("should return an empty macro array if there are no macros", () => {
                const yaml = `
sugarcube-2:
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true);

                expect(result.macrosAndEnums?.macros).to.be.empty;
                expect(result.errors).to.be.empty;
            });

            it("should capture a macro's name even if it differs from the object name", () => {
                const yaml = `
sugarcube-2:
    macros:
        macroname:
            name: othername
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "othername",
                    },
                ]);
            });

            it("should capture a macro's description", () => {
                const yaml = `
sugarcube-2:
    macros:
        macroname:
            description: |-
                Oh hi there!
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "macroname",
                        description: "Oh hi there!",
                    },
                ]);
            });

            it("should capture a macro's container value", () => {
                const yaml = `
sugarcube-2:
    macros:
        macroname:
            container: true
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "macroname",
                        container: true,
                    },
                ]);
            });

            it("should capture a macro's deprecation value", () => {
                const yaml = `
sugarcube-2:
    macros:
        macroname:
            deprecated: true
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "macroname",
                        deprecated: true,
                    },
                ]);
            });

            it("should capture a macro's parameters", () => {
                const yaml = `
sugarcube-2:
    macros:
        macroname:
            parameters:
                - text &+ ...text
                - passageNoSetter
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "macroname",
                        arguments: ["text &+ ...text", "passageNoSetter"],
                    },
                ]);
            });

            it("should turn a macro's string-based child info to the child's parent info", () => {
                const yaml = `
sugarcube-2:
    macros:
        parentmacro:
            container: true
            children:
                - childmacro
        childmacro: {}
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "parentmacro",
                        container: true,
                    },
                    {
                        name: "childmacro",
                        parents: ["parentmacro"],
                    },
                ]);
            });

            it("should turn a macro's object-based child info to the child's parent info", () => {
                const yaml = `
sugarcube-2:
    macros:
        parentmacro:
            container: true
            children:
                - childmacro
                - name: otherchild
                  max: 7
        childmacro: {}
        otherchild: {}
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "parentmacro",
                        container: true,
                    },
                    {
                        name: "childmacro",
                        parents: ["parentmacro"],
                    },
                    {
                        name: "otherchild",
                        parents: [{ name: "parentmacro", max: 7 }],
                    },
                ]);
            });

            it("should return an empty enum object if there are no enums", () => {
                const yaml = `
sugarcube-2:
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true);

                expect(result.macrosAndEnums?.enums).to.be.empty;
                expect(result.errors).to.be.empty;
            });

            it("should capture an enum name and value", () => {
                const yaml = `
sugarcube-2:
    enums:
        first: '"one"|"un"|"uno"'
        second: '"two"|"deux"|"dos"'
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true)
                    .macrosAndEnums?.enums;

                expect(result).to.eql({
                    first: '"one"|"un"|"uno"',
                    second: '"two"|"deux"|"dos"',
                });
            });

            it("should ignore illegal enum names", () => {
                const yaml = `
sugarcube-2:
    enums:
        first: '"one"|"un"|"uno"'
        second%: '"two"|"deux"|"dos"'
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true)
                    .macrosAndEnums?.enums;

                expect(result).to.eql({
                    first: '"one"|"un"|"uno"',
                });
            });

            it("should ignore non-string enum values", () => {
                const yaml = `
sugarcube-2:
    enums:
        first: '"one"|"un"|"uno"'
        two: 17
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(yaml, true)
                    .macrosAndEnums?.enums;

                expect(result).to.eql({
                    first: '"one"|"un"|"uno"',
                });
            });

            it("should report illegal enum names", () => {
                const yaml = `
sugarcube-2:
    enums:
        first: '"one"|"un"|"uno"'
        second%: '"two"|"deux"|"dos"'
        th'ird: '"two"|"deux"|"dos"'
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(
                    yaml,
                    true,
                ).errors;

                expect(result[0]).to.include([
                    "names have illegal characters: second%, th'ird",
                ]);
            });

            it("should report non-string enum values", () => {
                const yaml = `
sugarcube-2:
    enums:
        first: '"one"|"un"|"uno"'
        two: 17
        three:
            - arr
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(
                    yaml,
                    true,
                ).errors;

                expect(result[0]).to.include([
                    "values aren't strings: two, three",
                ]);
            });

            it("should report all enum errors that are found", () => {
                const yaml = `
sugarcube-2:
    enums:
        first: '"one"|"un"|"uno"'
        second%: '"two"|"deux"|"dos"'
        three:
            - arr
`.trimStart();

                const result = uut.tweeConfigFileToMacrosAndEnums(
                    yaml,
                    true,
                ).errors;

                expect(result[0]).to.include([
                    "names have illegal characters: second%",
                ]);
                expect(result[0]).to.include(["values aren't strings: three"]);
            });
        });

        describe("json conversion", () => {
            it("should return an error if there's no `sugarcube-2` header", () => {
                const json = `{
                      "nope": {
                          "macros": {
                              "ctp": {
                                  "name": "ctp"
                              }
                          }
                      }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, false);

                expect(result.macrosAndEnums).to.be.undefined;
                expect(result.errors.length).to.equal(1);
                expect(result.errors[0]).to.include(
                    "No `sugarcube-2` key found",
                );
            });

            it("should return an empty array if there are no macros", () => {
                const json = `{
                    "sugarcube-2": {
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true)
                    .macrosAndEnums?.macros;

                expect(result instanceof Error).to.be.false;
                expect(result).to.be.empty;
            });

            it("should capture a macro's name even if it differs from the object name", () => {
                const json = `{
                    "sugarcube-2": {
                        "macros": {
                            "macroname": {
                                "name": "othername"
                            }
                        }
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "othername",
                    },
                ]);
            });

            it("should capture a macro's description", () => {
                const json = `{
                    "sugarcube-2": {
                        "macros": {
                            "macroname": {
                                "description": "Oh hi there!"
                            }
                        }
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "macroname",
                        description: "Oh hi there!",
                    },
                ]);
            });

            it("should capture a macro's container value", () => {
                const json = `{
                    "sugarcube-2": {
                        "macros": {
                            "macroname": {
                                "container": true
                            }
                        }
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "macroname",
                        container: true,
                    },
                ]);
            });

            it("should capture a macro's deprecation value", () => {
                const json = `{
                    "sugarcube-2": {
                        "macros": {
                            "macroname": {
                                "deprecated": true
                            }
                        }
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "macroname",
                        deprecated: true,
                    },
                ]);
            });

            it("should capture a macro's parameters", () => {
                const json = `{
                    "sugarcube-2": {
                        "macros": {
                            "macroname": {
                                "parameters": [
                                    "text &+ ...text",
                                    "passageNoSetter"
                                ]
                            }
                        }
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "macroname",
                        arguments: ["text &+ ...text", "passageNoSetter"],
                    },
                ]);
            });

            it("should turn a macro's string-based child info to the child's parent info", () => {
                const json = `{
                    "sugarcube-2": {
                        "macros": {
                            "parentmacro": {
                                "container": true,
                                "children": [
                                    "childmacro"
                                ]
                            },
                            "childmacro": {}
                        }
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "parentmacro",
                        container: true,
                    },
                    {
                        name: "childmacro",
                        parents: ["parentmacro"],
                    },
                ]);
            });

            it("should turn a macro's object-based child info to the child's parent info", () => {
                const json = `{
                    "sugarcube-2": {
                        "macros": {
                            "parentmacro": {
                                "container": true,
                                "children": [
                                    "childmacro",
                                    {
                                        "name": "otherchild",
                                        "max": 7
                                    }
                                ]
                            },
                            "childmacro": {},
                            "otherchild": {}
                        }
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true)
                    .macrosAndEnums?.macros;

                expect(result).to.eql([
                    {
                        name: "parentmacro",
                        container: true,
                    },
                    {
                        name: "childmacro",
                        parents: ["parentmacro"],
                    },
                    {
                        name: "otherchild",
                        parents: [{ name: "parentmacro", max: 7 }],
                    },
                ]);
            });

            it("should return an empty enum object if there are no enums", () => {
                const json = `{
                    "sugarcube-2": {
                        "enums": {
                        }
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true);

                expect(result.macrosAndEnums?.enums).to.be.empty;
                expect(result.errors).to.be.empty;
            });

            it("should capture an enum name and value", () => {
                const json = `{
                  "sugarcube-2": {
                      "enums": {
                          "first": '"one"|"un"|"uno"',
                          "second": '"two"|"deux"|"dos"'
                      }
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true)
                    .macrosAndEnums?.enums;

                expect(result).to.eql({
                    first: '"one"|"un"|"uno"',
                    second: '"two"|"deux"|"dos"',
                });
            });

            it("should ignore illegal enum names", () => {
                const json = `{
                    "sugarcube-2": {
                        "enums": {
                            "first": '"one"|"un"|"uno"',
                            "second%": '"two"|"deux"|"dos"'
                        }
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true)
                    .macrosAndEnums?.enums;

                expect(result).to.eql({
                    first: '"one"|"un"|"uno"',
                });
            });

            it("should ignore non-string enum values", () => {
                const json = `{
                    "sugarcube-2": {
                        "enums": {
                            "first": '"one"|"un"|"uno"',
                            "second": 17
                        }
                    }
                }`;

                const result = uut.tweeConfigFileToMacrosAndEnums(json, true)
                    .macrosAndEnums?.enums;

                expect(result).to.eql({
                    first: '"one"|"un"|"uno"',
                });
            });
        });
    });
});
