import { expect } from "chai";
import "mocha";
import { Location, Range } from "vscode-languageserver";

import { buildParsingState, MockCallbacks } from "./builders";
import { ETokenType } from "../semantic-tokens";
import { browserGlobals } from "../passage-text-parsers/host-globals";
import { sugarCubeExcludedGlobals } from "../passage-text-parsers/sugarcube/sc2/sc2-twinescript";
import { StoryFormatParsingState } from "../passage-text-parsers/types";
import * as uut from "../js-parser";

/**
 * Text before the input in each test's document, so positions are right only
 * if they include the input's offset.
 */
const PREFIX = "0123456789\n1";

/**
 * Tokenize `input` as it would appear after `PREFIX` in a document.
 *
 * @returns The tokenized JavaScript, plus the semantic tokens that were set.
 */
function tokenize(
    input: string,
    {
        isProgram = true,
        isAssignmentContext,
        hostGlobals,
    }: {
        isProgram?: boolean;
        isAssignmentContext?: boolean;
        hostGlobals?: ReadonlySet<string>;
    } = {},
) {
    const state = buildParsingState({
        uri: "fake-uri",
        content: PREFIX + input,
        callbacks: new MockCallbacks(),
    });
    const storyState: StoryFormatParsingState = {
        passageTokens: {},
        hostGlobals,
    };
    const result = uut.tokenizeJavaScript(
        isProgram,
        input,
        PREFIX.length,
        state.textDocument,
        storyState,
        { isAssignmentContext },
    );
    return { ...result, semanticTokens: storyState.passageTokens };
}

describe("JS Parser", () => {
    describe("Semantic Tokens", () => {
        /**
         * Return the semantic tokens for `input` as `text@at:type` strings, in
         * position order. `at` is relative to the start of `input`.
         */
        function tokensFor(input: string, isProgram: boolean): string[] {
            const typeNames = Object.fromEntries(
                Object.entries(ETokenType).map(([k, v]) => [v, k]),
            );
            return Object.entries(
                tokenize(input, { isProgram }).semanticTokens,
            ).map(([key, { text, at, type, modifiers }]) => {
                expect(at).to.equal(Number(key));
                expect(modifiers).to.be.empty;
                return `${text}@${at - PREFIX.length}:${typeNames[type]}`;
            });
        }

        // Test title, input, whether it's a program, and expected tokens
        const testCases: [string, string, boolean, string[]][] = [
            [
                "should set a semantic token for a numeric value",
                "17",
                false,
                ["17@0:number"],
            ],
            [
                "should set a semantic token for a string value",
                "'hiya'",
                false,
                ["'hiya'@0:string"],
            ],
            [
                "should set a semantic token for a boolean value",
                "true",
                false,
                ["true@0:keyword"],
            ],
            [
                "should set a semantic token for an assignment operator",
                " var +=",
                false,
                ["var@1:keyword", "+=@5:operator"],
            ],
            [
                "should set a semantic token for a binary operator",
                " 1 +",
                false,
                ["1@1:number", "+@3:operator"],
            ],
            [
                "should set a semantic token for a logical operator",
                " var ||",
                false,
                ["var@1:keyword", "||@5:operator"],
            ],
            [
                "should set a semantic token for a function call",
                " func(true)",
                false,
                ["func@1:function", "true@6:keyword"],
            ],
            [
                "should set a semantic token for an (apparent) variable",
                " var1",
                false,
                ["var1@1:variable"],
            ],
            [
                "should set a semantic token for a variable declaration",
                " let var1 = 7;",
                true,
                ["let@1:keyword", "var1@5:variable", "7@12:number"],
            ],
            [
                "should set a semantic token for a property",
                " var1.prop",
                false,
                ["var1@1:variable", "prop@6:property"],
            ],
            [
                "should set a semantic token for a property of a property",
                " var1.prop1.prop2",
                false,
                ["var1@1:variable", "prop1@6:property", "prop2@12:property"],
            ],
            [
                "should set a semantic token for a computed property",
                " var1[prop]",
                false,
                ["var1@1:variable", "prop@6:variable"],
            ],
            [
                "should set a semantic token for a member function",
                " var1.func()",
                false,
                ["var1@1:variable", "func@6:function"],
            ],
            [
                "should set semantic tokens for a set of properties",
                " {prop1: val1, prop2: 'val2'}",
                false,
                [
                    "prop1@2:property",
                    "val1@9:variable",
                    "prop2@15:property",
                    "'val2'@22:string",
                ],
            ],

            // --- Identifier edge cases ---
            [
                "should set a variable token for an arrow function's parameter",
                "(a) => a",
                false,
                ["a@1:variable", "a@7:variable"],
            ],
            [
                "should not set a variable token for a function expression's parameter",
                "f = function(a){ a }",
                true,
                ["f@0:variable", "=@2:operator", "a@17:variable"],
            ],
            [
                "should set a property token on a member of a function-local variable",
                "function f(o){ o.x }",
                true,
                ["f@9:variable", "o@15:variable", "x@17:property"],
            ],
            [
                "should set a function token for a constructor's callee and a variable token for its argument",
                "new Foo(bar)",
                true,
                ["Foo@4:function", "bar@8:variable"],
            ],
            [
                "should set a function token for a member-expression constructor's callee",
                "new obj.Foo(bar)",
                true,
                ["obj@4:variable", "Foo@8:function", "bar@12:variable"],
            ],
            [
                "should not set a function token for a computed, non-static callee",
                "obj[x](y)",
                true,
                ["obj@0:variable", "x@4:variable", "y@7:variable"],
            ],
            [
                "should set a function token for a computed string-literal callee",
                'obj["m"](x)',
                true,
                [
                    "obj@0:variable",
                    '"m"@4:string',
                    "m@5:function",
                    "x@9:variable",
                ],
            ],
            [
                "should not set tokens for labels",
                "l: while(a){ continue l }",
                true,
                ["a@9:variable"],
            ],
        ];

        for (const [title, input, isProgram, tokens] of testCases) {
            it(title, () => {
                const result = tokensFor(input, isProgram);

                expect(result).to.eql(tokens);
            });
        }
    });

    describe("Returned Variables", () => {
        /**
         * Build the symbol expected at `start` to `end` on the document's
         * second line, where the input's first character is at 1.
         */
        function symbolAt(
            contents: string,
            start: number,
            end: number,
            extra: Partial<uut.TokenizedJS["properties"][number]> = {},
        ) {
            return {
                contents,
                location: Location.create(
                    "fake-uri",
                    Range.create(1, start, 1, end),
                ),
                assigned: false,
                ...extra,
            };
        }

        const testCases: {
            title: string;
            input: string;
            isProgram: boolean;
            isAssignmentContext?: boolean;
            variables?: ReturnType<typeof symbolAt>[]; // Not checked if left out
            properties?: ReturnType<typeof symbolAt>[]; // Not checked if left out
        }[] = [
            {
                title: "should return apparent variables in simple statements",
                input: " var1 = 17;",
                isProgram: true,
                variables: [symbolAt("var1", 2, 6)],
                properties: [],
            },
            {
                title: "should return apparent variables in simple statements as being set if forced to",
                input: " var1 = 17;",
                isProgram: true,
                isAssignmentContext: true,
                variables: [symbolAt("var1", 2, 6, { assigned: true })],
                properties: [],
            },
            {
                title: "should return apparent variables in object assignments",
                input: " var1 = {prop1: val1, prop2: 'val2'}",
                isProgram: false,
                variables: [symbolAt("var1", 2, 6), symbolAt("val1", 17, 21)],
            },
            {
                title: "should return apparent variables in complex statements",
                input: " var1['prop'] = {prop1: val1, prop2: 'val2'}",
                isProgram: false,
                variables: [symbolAt("var1", 2, 6), symbolAt("val1", 25, 29)],
            },
            {
                title: "should return apparent variables in assignment statements with dynamic computed properties",
                input: " var1[var2] = 1",
                isProgram: false,
                variables: [symbolAt("var1", 2, 6), symbolAt("var2", 7, 11)],
            },
            {
                title: "should return properties that trace back to a root variable",
                input: " var1.rootprop1.rootprop2 = {prop1: val1, prop2: 'val2'}",
                isProgram: false,
                isAssignmentContext: true,
                properties: [
                    symbolAt("rootprop1", 7, 16, { prefix: "var1" }),
                    symbolAt("rootprop2", 17, 26, {
                        prefix: "var1.rootprop1",
                        assigned: true,
                    }),
                    symbolAt("prop1", 30, 35, {
                        prefix: "var1.rootprop1.rootprop2",
                        assigned: true,
                        shapeSources: ["val1"],
                    }),
                    symbolAt("prop2", 43, 48, {
                        prefix: "var1.rootprop1.rootprop2",
                        assigned: true,
                    }),
                ],
            },
            {
                title: "should return properties that trace back to a root variable with a static computed property",
                input: ' var1["rootprop1"].rootprop2 = {prop1: val1, prop2: "val2"}',
                isProgram: false,
                isAssignmentContext: true,
                properties: [
                    symbolAt("rootprop1", 8, 17, { prefix: "var1" }),
                    symbolAt("rootprop2", 20, 29, {
                        prefix: "var1.rootprop1",
                        assigned: true,
                    }),
                    symbolAt("prop1", 33, 38, {
                        prefix: "var1.rootprop1.rootprop2",
                        assigned: true,
                        shapeSources: ["val1"],
                    }),
                    symbolAt("prop2", 46, 51, {
                        prefix: "var1.rootprop1.rootprop2",
                        assigned: true,
                    }),
                ],
            },
            {
                title: "should return properties that trace back to a root variable that are before a computed property",
                input: ' var1.rootprop1[var2].rootprop2 = {prop1: val1, prop2: "val2"}',
                isProgram: false,
                properties: [symbolAt("rootprop1", 7, 16, { prefix: "var1" })],
            },
            {
                title: "should return apparent properties that trace back to a root variable even in fragments",
                input: " var1.rootprop1.rootprop2",
                isProgram: false,
                properties: [
                    symbolAt("rootprop1", 7, 16, { prefix: "var1" }),
                    symbolAt("rootprop2", 17, 26, { prefix: "var1.rootprop1" }),
                ],
            },
            {
                title: "should not return an instantiated class as a variable",
                input: " var1 = new Error();",
                isProgram: false,
                variables: [symbolAt("var1", 2, 6)],
            },
            {
                title: "should not return properties from a LHS expression",
                input: ' {prop1: "invalid"} = 17',
                isProgram: false,
                properties: [],
            },
            {
                title: "should not return properties on a built-in JavaScript object",
                input: " Number.EPSILON",
                isProgram: false,
                properties: [],
            },
            {
                title: "should return properties whose names match those of a built-in JavaScript object's instance property",
                input: " var1.length",
                isProgram: false,
                properties: [symbolAt("length", 7, 13, { prefix: "var1" })],
            },
            {
                title: "should return a called function as a variable",
                input: " var1 = funcme();",
                isProgram: false,
                variables: [symbolAt("var1", 2, 6), symbolAt("funcme", 9, 15)],
            },
            {
                title: "should return a member function called on a variables as a property",
                input: " var1 = var2.funcme();",
                isProgram: false,
                variables: [symbolAt("var1", 2, 6), symbolAt("var2", 9, 13)],
                properties: [
                    symbolAt("funcme", 14, 20, {
                        prefix: "var2",
                        isCallee: true,
                    }),
                ],
            },
            {
                title: "should locate a quoted object-literal key at its names",
                input: " obj = {'k': 1, 22: 2}",
                isProgram: true,
                properties: [symbolAt("k", 10, 11, { prefix: "obj" })],
            },
            {
                title: "should not return a read/write variable assignment as a created variable",
                input: " var1++;",
                isProgram: true,
                variables: [symbolAt("var1", 2, 6)],
                properties: [],
            },
            {
                title: "should not return a declared function as a variable",
                input: " function render() {}",
                isProgram: false,
                variables: [],
            },
            {
                title: "should not return a function's parameters as variables",
                input: " function render(arg) {}",
                isProgram: false,
                variables: [],
            },
            {
                title: "should not return a function's block-scoped variables as variables",
                input: " function render(arg) { const v = 1; }",
                isProgram: false,
                variables: [],
            },
            {
                title: "should not return properties set on a function's parameters as variables",
                input: " function render(arg) { arg.prop = 1; }",
                isProgram: false,
                properties: [],
            },
            {
                title: "should return a function's globally-scoped variable references as variables",
                input: " const g = {}; function f() { g.foo = 1; }",
                isProgram: false,
                isAssignmentContext: true,
                variables: [
                    symbolAt("g", 8, 9, { assigned: true }),
                    symbolAt("f", 25, 26, { assigned: true }),
                    symbolAt("g", 31, 32),
                ],
                properties: [
                    symbolAt("foo", 33, 36, { prefix: "g", assigned: true }),
                ],
            },
        ];

        for (const {
            title,
            input,
            isProgram,
            isAssignmentContext,
            variables,
            properties,
        } of testCases) {
            it(title, () => {
                const result = tokenize(input, {
                    isProgram,
                    isAssignmentContext,
                });

                if (variables) expect(result.variables).to.eql(variables);
                if (properties) expect(result.properties).to.eql(properties);
            });
        }
    });

    describe("Returned Variables and Properties", () => {
        /**
         * One variable-extraction test case.
         */
        interface TestCase {
            description: string; // What the test is
            input: string; // Input to `tokenizeJavaScript()`
            isProgram: boolean; // Whether the input is a full program (instead of a snippet)
            isAssignmentContext?: boolean; // Whether we're in an assignment context
            hostGlobals?: ReadonlySet<string>; // Host globals (browser; libraries) that a story format would set
            variables: string[]; // Expected variables
            properties: string[]; // Expected property
            error?: string; // Expected error message, if any
            ignoreError?: boolean; // A test case that's only checking the symbols and doesn't care about the error
        }

        /**
         * Turn tokenized JS into compact lists of strings.
         *
         * Variables are returned as `varname`, or `varname=` if it's being
         * assigned to.
         *
         * Properties are returned as `varname."p.q"`, or `varname."p.q"=` if it's
         * being assigned to.
         */
        function tokensToCompactStrings(result: uut.TokenizedJS) {
            const name = (s: string) =>
                /[.=]/.test(s) ? JSON.stringify(s) : s;
            return {
                variables: result.variables.map(
                    (v) => v.contents + (v.assigned ? "=" : ""),
                ),
                properties: result.properties.map(
                    (p) =>
                        (p.prefix !== undefined ? p.prefix + "." : "") +
                        name(p.contents) +
                        (p.assigned ? "=" : "") +
                        (p.isCallee ? "()" : ""),
                ),
                error: result.error?.message,
            };
        }

        const testCases: TestCase[] = [
            // --- Chains ---
            {
                description: "a.b = 1",
                input: "a.b = 1",
                isProgram: true,
                variables: ["a"],
                properties: ["a.b"],
            },
            {
                description: "a.b = 1, isAssignmentContext",
                input: "a.b = 1",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a"],
                properties: ["a.b="],
            },
            {
                description: "obj.a.b.c = 1",
                input: "obj.a.b.c = 1",
                isProgram: true,
                variables: ["obj"],
                properties: ["obj.a", "obj.a.b", "obj.a.b.c"],
            },
            {
                description: "obj.a.b.c = 1, isAssignmentContext",
                input: "obj.a.b.c = 1",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["obj"],
                properties: ["obj.a", "obj.a.b", "obj.a.b.c="],
            },
            {
                description: "obj?.a?.b",
                input: "obj?.a?.b",
                isProgram: false,
                variables: ["obj"],
                properties: ["obj.a", "obj.a.b"],
            },
            {
                description: "obj['k']",
                input: "obj['k']",
                isProgram: false,
                variables: ["obj"],
                properties: ["obj.k"],
            },
            {
                description: "obj[1]",
                input: "obj[1]",
                isProgram: false,
                variables: ["obj"],
                properties: [],
            },
            {
                description: "obj['a b']",
                input: "obj['a b'] // a key that isn't an identifier is dynamic",
                isProgram: false,
                variables: ["obj"],
                properties: [],
            },
            {
                description: "obj['a.b'] // dotted key would collide w/obj.a.b",
                input: "obj['a.b']",
                isProgram: false,
                variables: ["obj"],
                properties: [],
            },
            {
                description: "obj['a.b'].c // nothing after a dynamic key",
                input: "obj['a.b'].c",
                isProgram: false,
                variables: ["obj"],
                properties: [],
            },
            {
                description: "obj['k=']",
                input: "obj['k=']",
                isProgram: false,
                variables: ["obj"],
                properties: [],
            },
            {
                description: "obj['1']",
                input: "obj['1']",
                isProgram: false,
                variables: ["obj"],
                properties: [],
            },
            {
                description:
                    "obj['\\u0061'] // an escaped key doesn't match its source text",
                input: "obj['\\u0061']",
                isProgram: false,
                variables: ["obj"],
                properties: [],
            },
            {
                description:
                    "obj['class'] // reserved words are valid property names",
                input: "obj['class']",
                isProgram: false,
                variables: ["obj"],
                properties: ["obj.class"],
            },
            {
                description: "obj['café']",
                input: "obj['café']",
                isProgram: false,
                variables: ["obj"],
                properties: ["obj.café"],
            },
            {
                description: "obj['$a_1']",
                input: "obj['$a_1']",
                isProgram: false,
                variables: ["obj"],
                properties: ["obj.$a_1"],
            },
            {
                description: "obj[i].name",
                input: "obj[i].name",
                isProgram: false,
                variables: ["obj", "i"],
                properties: [],
            },
            {
                description: "obj.items[0].name",
                input: "obj.items[0].name",
                isProgram: false,
                variables: ["obj"],
                properties: ["obj.items"],
            },
            {
                description: "obj().a",
                input: "obj().a",
                isProgram: false,
                variables: ["obj"],
                properties: [],
            },
            {
                description: "obj.a.b().c",
                input: "obj.a.b().c",
                isProgram: false,
                variables: ["obj"],
                properties: ["obj.a", "obj.a.b()"],
            },

            // --- Object literals ---
            {
                description: "obj = {a: {b: 1}}",
                input: "obj = {a: {b: 1}}",
                isProgram: true,
                variables: ["obj"],
                properties: ["obj.a", "obj.a.b"],
            },
            {
                description: "obj = {a: {b: 1}}, isAssignmentContext",
                input: "obj = {a: {b: 1}}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["obj="],
                properties: ["obj.a=", "obj.a.b="],
            },
            {
                description:
                    "obj = f({a: 1}), isAssignmentContext // a literal passed to a call isn't the value",
                input: "obj = f({a: 1})",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["obj=", "f"],
                properties: [],
            },
            {
                description: "obj.x = {a: 1}",
                input: "obj.x = {a: 1}",
                isProgram: true,
                variables: ["obj"],
                properties: ["obj.x", "obj.x.a"],
            },
            {
                description: "obj.x = {a: 1}, isAssignmentContext",
                input: "obj.x = {a: 1}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["obj"],
                properties: ["obj.x=", "obj.x.a="],
            },
            {
                description: "obj = c ? {a: 1} : {b: d || {e: 1}}",
                input: "obj = c ? {a: 1} : {b: d || {e: 1}}",
                isProgram: true,
                variables: ["obj", "c", "d"],
                properties: ["obj.a", "obj.b", "obj.b.e"],
            },
            {
                description:
                    "obj = c ? {a: 1} : {b: d || {e: 1}}, isAssignmentContext",
                input: "obj = c ? {a: 1} : {b: d || {e: 1}}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["obj=", "c", "d"],
                properties: ["obj.a=", "obj.b=", "obj.b.e="],
            },
            {
                description:
                    "obj = x = {a: 1}, isAssignmentContext // a key belongs to one path",
                input: "obj = x = {a: 1}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["obj=", "x="],
                properties: ["x.a="],
            },
            {
                description:
                    "obj += {a: 1}, isAssignmentContext // obj doesn't take on the literal",
                input: "obj += {a: 1}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["obj="],
                properties: [],
            },
            {
                description: "var obj = {a: 1}",
                input: "var obj = {a: 1}",
                isProgram: true,
                variables: ["obj="],
                properties: ["obj.a="],
            },
            {
                description:
                    "obj = {a} // shorthand's both the property and a read",
                input: "obj = {a}",
                isProgram: true,
                variables: ["obj", "a"],
                properties: ["obj.a"],
            },
            {
                description: "obj = {a}, isAssignmentContext",
                input: "obj = {a}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["obj=", "a"],
                properties: ["obj.a="],
            },
            {
                description: "obj = {a: b}",
                input: "obj = {a: b}",
                isProgram: true,
                variables: ["obj", "b"],
                properties: ["obj.a"],
            },
            {
                description: "obj = {a: b}, isAssignmentContext",
                input: "obj = {a: b}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["obj=", "b"],
                properties: ["obj.a="],
            },
            {
                description: "obj = {'k': 1}",
                input: "obj = {'k': 1}",
                isProgram: true,
                variables: ["obj"],
                properties: ["obj.k"],
            },
            {
                description: "obj = {1: 'x'} // numeric keys aren't indexed",
                input: "obj = {1: 'x'}",
                isProgram: true,
                variables: ["obj"],
                properties: [],
            },
            {
                description: "obj = {0x10: 1, 1.0: 2}",
                input: "obj = {0x10: 1, 1.0: 2}",
                isProgram: true,
                variables: ["obj"],
                properties: [],
            },
            {
                description: "obj = {'1': 1, 'a.b': 2, 'my key': 3}",
                input: "obj = {'1': 1, 'a.b': 2, 'my key': 3}",
                isProgram: true,
                variables: ["obj"],
                properties: [],
            },
            {
                description: "obj = {'café': 1}",
                input: "obj = {'café': 1}",
                isProgram: true,
                variables: ["obj"],
                properties: ["obj.café"],
            },
            {
                description: "x = {[k]: 1}",
                input: "x = {[k]: 1}",
                isProgram: true,
                variables: ["x", "k"],
                properties: [],
            },
            {
                description: "obj = {get a(){return 1}}",
                input: "obj = {get a(){return 1}}",
                isProgram: true,
                variables: ["obj"],
                properties: ["obj.a"],
            },
            {
                description: "obj = {get a(){return 1}}, isAssignmentContext",
                input: "obj = {get a(){return 1}}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["obj="],
                properties: ["obj.a="],
            },

            // --- Binding forms ---
            {
                description: "let {a, b} = obj",
                input: "let {a, b} = obj",
                isProgram: true,
                variables: ["a=", "b=", "obj"],
                properties: [],
            },
            {
                description: "const {a, b} = obj",
                input: "const {a, b} = obj",
                isProgram: true,
                variables: ["a=", "b=", "obj"],
                properties: [],
            },
            {
                description: "var {a, b} = obj",
                input: "var {a, b} = obj",
                isProgram: true,
                variables: ["a=", "b=", "obj"],
                properties: [],
            },
            {
                description: "function f(){ var o = {a:1} }",
                input: "function f(){ var o = {a:1} }",
                isProgram: true,
                variables: ["f="],
                properties: [],
            },
            {
                description: "for (let i=0;i<n;i++){i}",
                input: "for (let i=0;i<n;i++){i}",
                isProgram: true,
                variables: ["n"],
                properties: [],
            },
            {
                description: "for (var j in obj){j}",
                input: "for (var j in obj){j}",
                isProgram: true,
                variables: ["j=", "obj", "j"],
                properties: [],
            },
            {
                description: "for (const x of xs){x}",
                input: "for (const x of xs){x}",
                isProgram: true,
                variables: ["xs"],
                properties: [],
            },
            {
                description: "for (a of b){}",
                input: "for (a of b){}",
                isProgram: true,
                variables: ["a", "b"],
                properties: [],
            },
            {
                description: "while(a){let b=1;b}",
                input: "while(a){let b=1;b}",
                isProgram: true,
                variables: ["a"],
                properties: [],
            },
            {
                description: "try{a()}catch(e){e.message}",
                input: "try{a()}catch(e){e.message}",
                isProgram: true,
                variables: ["a"], // a's a callee read
                properties: [],
            },
            {
                description: "try{a()}catch({message}){message}",
                input: "try{a()}catch({message}){message}",
                isProgram: true,
                variables: ["a"], // a's a callee read
                properties: [],
            },
            {
                description:
                    "try{}catch({a = b}){a} // a catch param's default value is still a read",
                input: "try{}catch({a = b}){a}",
                isProgram: true,
                variables: ["b"],
                properties: [],
            },
            {
                description:
                    "try{}catch({[k]: v}){v} // a catch param's computed key is still a read",
                input: "try{}catch({[k]: v}){v}",
                isProgram: true,
                variables: ["k"],
                properties: [],
            },
            {
                description:
                    "try{}catch([a, b = a]){} // a catch param's default sees earlier params",
                input: "try{}catch([a, b = a]){}",
                isProgram: true,
                variables: [],
                properties: [],
            },
            {
                description:
                    "class A {} // class names, as a global declaration, counts as a definition",
                input: "class A {}",
                isProgram: true,
                variables: ["A="],
                properties: [],
            },
            {
                description: "class A { foo(){} [bar](){} }",
                input: "class A { foo(){} [bar](){} }",
                isProgram: true,
                variables: ["A=", "bar"],
                properties: [],
            },
            {
                description: "const B = class Named { foo(){ return Named } }",
                input: "const B = class Named { foo(){ return Named } }",
                isProgram: true,
                variables: ["B="],
                properties: [],
            },
            {
                description:
                    "(function(){ on('x', handler); function handler(){} })() // a hoisted function declaration, so an earlier reference binds to it",
                input: "(function(){ on('x', handler); function handler(){} })()",
                isProgram: true,
                variables: ["on"],
                properties: [],
            },
            {
                description:
                    "(function(){ init(); function init(){} })() // a hoisted function called before its declaration, which binds",
                input: "(function(){ init(); function init(){} })()",
                isProgram: true,
                variables: [],
                properties: [],
            },
            {
                description:
                    "(function(){ const cb = () => count; let count = 0; })() // a closure over a later `let` binds to it",
                input: "(function(){ const cb = () => count; let count = 0; })()",
                isProgram: true,
                variables: [],
                properties: [],
            },
            {
                description:
                    "function f(){ if (x) { function g(){} } return g } // a function declared in a block binds only in that block (no sloppy-mode Annex B hoisting)",
                input: "function f(){ if (x) { function g(){} } return g }",
                isProgram: true,
                variables: ["f=", "x", "g"],
                properties: [],
            },
            {
                description:
                    "function f(){ return arguments } // `arguments` is bound implicitly in a function",
                input: "function f(){ return arguments }",
                isProgram: true,
                variables: ["f="],
                properties: [],
            },
            {
                description:
                    "function f(){ return () => arguments } // an arrow sees its enclosing function's `arguments`",
                input: "function f(){ return () => arguments }",
                isProgram: true,
                variables: ["f="],
                properties: [],
            },
            {
                description:
                    "arguments // a top level `arguments` is unbound and so is a story variable",
                input: "arguments",
                isProgram: true,
                variables: ["arguments"],
                properties: [],
            },
            {
                description:
                    "class A { static { let z = 1; var w = 2; z; w } } // a static block is its own function-like scope; neither `let` nor `var` leaks",
                input: "class A { static { let z = 1; var w = 2; z; w } }",
                isProgram: true,
                variables: ["A="],
                properties: [],
            },
            {
                description:
                    "switch (k) { case 1: let y = 2; y } // `switch` cases share one block scope",
                input: "switch (k) { case 1: let y = 2; y }",
                isProgram: true,
                variables: ["k"],
                properties: [],
            },
            {
                description:
                    "const f = function named(){ let x = named; } // a named function expression's name binds inside it",
                input: "const f = function named(){ let x = named; }",
                isProgram: true,
                variables: ["f="],
                properties: [],
            },
            {
                description:
                    "const f = function named(named){ return named } // a param shadows a named function expression's name",
                input: "const f = function named(named){ return named }",
                isProgram: true,
                variables: ["f="],
                properties: [],
            },
            {
                description:
                    "with (obj) { y } // `y` might be `obj.y`; there's no way to know, so it stays a story variable",
                input: "with (obj) { y }",
                isProgram: true,
                variables: ["obj", "y"],
                properties: [],
            },
            {
                description:
                    "function f(a = b){ var b } // params don't see body `var`s",
                input: "function f(a = b){ var b }",
                isProgram: true,
                variables: ["f=", "b"],
                properties: [],
            },
            {
                description:
                    "x; let x = 1 //  hoisting doesn't change the top level, where every name is global",
                input: "x; let x = 1",
                isProgram: true,
                variables: ["x", "x="],
                properties: [],
            },
            {
                description: "a = () => { b = 1 }",
                input: "a = () => { b = 1 }",
                isProgram: true,
                variables: ["a", "b"],
                properties: [],
            },
            {
                description: "foo = function(){ inner = 1 }",
                input: "foo = function(){ inner = 1 }",
                isProgram: true,
                variables: ["foo", "inner"],
                properties: [],
            },

            // --- Writes, w/ & w/o isAssignmentContext ---
            {
                description: "a = b = 1",
                input: "a = b = 1",
                isProgram: true,
                variables: ["a", "b"],
                properties: [],
            },
            {
                description: "a = b = 1, isAssignmentContext",
                input: "a = b = 1",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "b="],
                properties: [],
            },
            {
                description: "a += 1",
                input: "a += 1",
                isProgram: true,
                variables: ["a"],
                properties: [],
            },
            {
                description: "a += 1, isAssignmentContext",
                input: "a += 1",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a="],
                properties: [],
            },
            {
                description: "a++",
                input: "a++",
                isProgram: true,
                variables: ["a"],
                properties: [],
            },
            {
                description: "a++, isAssignmentContext",
                input: "a++",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a="],
                properties: [],
            },
            {
                description: "[a,b] = c",
                input: "[a,b] = c",
                isProgram: true,
                variables: ["a", "b", "c"],
                properties: [],
            },
            {
                description:
                    "[a,b] = c, isAssignmentContext // destructuring counts as a write",
                input: "[a,b] = c",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "b=", "c"],
                properties: [],
            },
            {
                description:
                    "({a} = c) // pattern shorthand yields one variable and no property",
                input: "({a} = c)",
                isProgram: true,
                variables: ["a", "c"],
                properties: [],
            },
            {
                description:
                    "({a} = c), isAssignmentContext // destructuring counts as a write",
                input: "({a} = c)",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "c"],
                properties: [],
            },
            {
                description: "a.b += 1",
                input: "a.b += 1",
                isProgram: true,
                variables: ["a"],
                properties: ["a.b"],
            },
            {
                description: "a.b += 1, isAssignmentContext",
                input: "a.b += 1",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a"],
                properties: ["a.b="],
            },
            {
                description: "var a; a = 1",
                input: "var a; a = 1",
                isProgram: true,
                variables: ["a=", "a"],
                properties: [],
            },
            {
                description: "var a; a = 1, isAssignmentContext",
                input: "var a; a = 1",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "a="],
                properties: [],
            },

            // --- Calls ---
            {
                description: "$utils.greet = function(){}, isAssignmentContext",
                input: "$utils.greet = function(){}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["$utils"],
                properties: ["$utils.greet="],
            },
            {
                description: "$arr.push(x) // a called method name is a callee",
                input: "$arr.push(x)",
                isProgram: true,
                variables: ["$arr", "x"],
                properties: ["$arr.push()"],
            },
            {
                description:
                    "$arr.push = f // a non-called method name isn't a callee",
                input: "$arr.push = f",
                isProgram: true,
                variables: ["$arr", "f"],
                properties: ["$arr.push"],
            },
            {
                description: "y = $arr.push",
                input: "y = $arr.push",
                isProgram: true,
                variables: ["y", "$arr"],
                properties: ["$arr.push"],
            },
            {
                description:
                    "throw new TypeError('x') // built-in constructors aren't story variables",
                input: "throw new TypeError('x')",
                isProgram: true,
                variables: [],
                properties: [],
            },
            {
                description:
                    "requestAnimationFrame(tick) // host callees aren't story variables",
                input: "requestAnimationFrame(tick)",
                isProgram: true,
                hostGlobals: browserGlobals,
                variables: ["tick"],
                properties: [],
            },
            {
                description:
                    "alert(x) // Chapbook: alert is deliberately a story variable",
                input: "alert(x)",
                isProgram: true,
                hostGlobals: browserGlobals,
                variables: ["alert", "x"],
                properties: [],
            },
            {
                description:
                    "const {a} = o // destructuring shorthand isn't a property",
                input: "const {a} = o",
                isProgram: true,
                variables: ["a=", "o"],
                properties: [],
            },
            {
                description: "const {a} = o, isAssignmentContext",
                input: "const {a} = o",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "o"],
                properties: [],
            },
            {
                description:
                    "function f({a}){} // a parameter pattern's shorthand isn't a property",
                input: "function f({a}){}",
                isProgram: true,
                variables: ["f="],
                properties: [],
            },
            {
                description: "function f({a}){}, isAssignmentContext",
                input: "function f({a}){}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["f="],
                properties: [],
            },
            {
                description: "foo(bar)",
                input: "foo(bar)",
                isProgram: true,
                variables: ["foo", "bar"],
                properties: [],
            },
            {
                description:
                    "foo(bar.baz) // inconsistent with foo(bar): the member-expression path still yields `bar`",
                input: "foo(bar.baz)",
                isProgram: true,
                variables: ["foo", "bar"],
                properties: ["bar.baz"],
            },
            {
                description: "a = foo(b)",
                input: "a = foo(b)",
                isProgram: true,
                variables: ["a", "foo", "b"],
                properties: [],
            },
            {
                description: "new Foo(bar)",
                input: "new Foo(bar)",
                isProgram: true,
                variables: ["Foo", "bar"],
                properties: [],
            },
            {
                description:
                    "new a.B(x) // a member-expression constructor's callee is a callee property like a.b(x)'s",
                input: "new a.B(x)",
                isProgram: true,
                variables: ["a", "x"],
                properties: ["a.B()"],
            },
            {
                description:
                    'obj["m"](x) // a string-literal callee is a callee property like obj.m(x)\'s',
                input: 'obj["m"](x)',
                isProgram: true,
                variables: ["obj", "x"],
                properties: ["obj.m()"],
            },
            {
                description: "obj[k](x)",
                input: "obj[k](x)",
                isProgram: true,
                variables: ["obj", "k", "x"],
                properties: [],
            },
            {
                description: "obj.a.method(x)",
                input: "obj.a.method(x)",
                isProgram: true,
                variables: ["obj", "x"],
                properties: ["obj.a", "obj.a.method()"],
            },
            {
                description: "setTimeout(fn, 1)",
                input: "setTimeout(fn, 1)",
                isProgram: true,
                hostGlobals: browserGlobals,
                variables: ["fn"],
                properties: [],
            },
            {
                description: "parseInt(a)",
                input: "parseInt(a)",
                isProgram: true,
                variables: ["a"],
                properties: [],
            },
            {
                description:
                    "$('#x').hide() // jQuery, which SugarCube's hostGlobals suppresses",
                input: "$('#x').hide()",
                isProgram: true,
                hostGlobals: sugarCubeExcludedGlobals,
                variables: [],
                properties: [],
            },

            // --- Built-ins ---
            {
                description: "Math.max(a,b)",
                input: "Math.max(a,b)",
                isProgram: true,
                variables: ["a", "b"],
                properties: [],
            },
            {
                description:
                    "console.log(a) // `console`, which browserGlobals suppresses",
                input: "console.log(a)",
                isProgram: true,
                hostGlobals: browserGlobals,
                variables: ["a"],
                properties: [],
            },
            {
                description: "window.foo = 1",
                input: "window.foo = 1",
                isProgram: true,
                hostGlobals: browserGlobals,
                variables: [],
                properties: [],
            },
            {
                description:
                    "window.foo = 1 // `window` is returned when there are no hostGlobals",
                input: "window.foo = 1",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["window"],
                properties: ["window.foo="],
            },
            {
                description:
                    "location.x = history // allowed by our Chapbook parser",
                input: "location.x = history",
                isProgram: true,
                isAssignmentContext: true,
                hostGlobals: browserGlobals,
                variables: ["location", "history"],
                properties: ["location.x="],
            },
            {
                description:
                    "location.x = history // SugarCube: no bare name is a story variable",
                input: "location.x = history",
                isProgram: true,
                hostGlobals: sugarCubeExcludedGlobals,
                variables: [],
                properties: [],
            },
            {
                description:
                    "jQuery.fx.off = a // SugarCube: doesn't see jQuery",
                input: "jQuery.fx.off = a",
                isProgram: true,
                hostGlobals: sugarCubeExcludedGlobals,
                variables: ["a"],
                properties: [],
            },
            {
                description: "new TypeError(m)",
                input: "new TypeError(m)",
                isProgram: true,
                variables: ["m"],
                properties: [],
            },
            {
                description: "Uint8Array.from(a)",
                input: "Uint8Array.from(a)",
                isProgram: true,
                variables: ["a"],
                properties: [],
            },
            {
                description: "[undefined, NaN, Infinity, x]",
                input: "[undefined, NaN, Infinity, x]",
                isProgram: false,
                variables: ["x"],
                properties: [],
            },
            {
                description: "RegExp.test(a)",
                input: "RegExp.test(a)",
                isProgram: true,
                variables: ["a"],
                properties: [],
            },
            {
                description: "globalThis.z = 1",
                input: "globalThis.z = 1",
                isProgram: true,
                variables: [],
                properties: [],
            },
            {
                description: "this.foo = 1",
                input: "this.foo = 1",
                isProgram: true,
                variables: [],
                properties: [],
            },
            {
                description: "arr.length",
                input: "arr.length",
                isProgram: false,
                variables: ["arr"],
                properties: ["arr.length"],
            },
            {
                description: "State.variables.foo = 1",
                input: "State.variables.foo = 1",
                isProgram: true,
                variables: ["State"],
                properties: ["State.variables", "State.variables.foo"],
            },
            {
                description: "State.variables.foo = 1, isAssignmentContext",
                input: "State.variables.foo = 1",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["State"],
                properties: ["State.variables", "State.variables.foo="],
            },
            {
                description: "setup.x = 1",
                input: "setup.x = 1",
                isProgram: true,
                variables: ["setup"],
                properties: ["setup.x"],
            },
            {
                description: "setup.x = 1, isAssignmentContext",
                input: "setup.x = 1",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["setup"],
                properties: ["setup.x="],
            },

            // --- Member targets, with and without isAssignmentContext ---
            {
                description: "[o.x] = c",
                input: "[o.x] = c",
                isProgram: true,
                variables: ["o", "c"],
                properties: ["o.x"],
            },
            {
                description: "[o.x] = c, isAssignmentContext",
                input: "[o.x] = c",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["o", "c"],
                properties: ["o.x="],
            },
            {
                description: "({k: o.x} = c)",
                input: "({k: o.x} = c)",
                isProgram: true,
                variables: ["o", "c"],
                properties: ["o.x"],
            },
            {
                description: "({k: o.x} = c), isAssignmentContext",
                input: "({k: o.x} = c)",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["o", "c"],
                properties: ["o.x="],
            },
            {
                description: "[o.x = 1] = c",
                input: "[o.x = 1] = c",
                isProgram: true,
                variables: ["o", "c"],
                properties: ["o.x"],
            },
            {
                description: "[o.x = 1] = c, isAssignmentContext",
                input: "[o.x = 1] = c",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["o", "c"],
                properties: ["o.x="],
            },
            {
                description: "[...o.x] = c",
                input: "[...o.x] = c",
                isProgram: true,
                variables: ["o", "c"],
                properties: ["o.x"],
            },
            {
                description: "[...o.x] = c, isAssignmentContext",
                input: "[...o.x] = c",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["o", "c"],
                properties: ["o.x="],
            },
            {
                description: "o.x++",
                input: "o.x++",
                isProgram: true,
                variables: ["o"],
                properties: ["o.x"],
            },
            {
                description: "o.x++, isAssignmentContext",
                input: "o.x++",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["o"],
                properties: ["o.x="],
            },
            {
                description: "for (o.x of y) {}",
                input: "for (o.x of y) {}",
                isProgram: true,
                variables: ["o", "y"],
                properties: ["o.x"],
            },
            {
                description: "for (o.x of y) {}, isAssignmentContext",
                input: "for (o.x of y) {}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["o", "y"],
                properties: ["o.x="],
            },
            {
                description: "for (o.x in y) {}",
                input: "for (o.x in y) {}",
                isProgram: true,
                variables: ["o", "y"],
                properties: ["o.x"],
            },
            {
                description: "for (o.x in y) {}, isAssignmentContext",
                input: "for (o.x in y) {}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["o", "y"],
                properties: ["o.x="],
            },
            {
                description: "[o[i].x] = c",
                input: "[o[i].x] = c",
                isProgram: true,
                variables: ["o", "i", "c"],
                properties: [],
            },
            {
                description: "[o[i].x] = c, isAssignmentContext",
                input: "[o[i].x] = c",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["o", "i", "c"],
                properties: [],
            },

            // --- Broken input (loose parse) ---
            {
                description: "a = ",
                input: "a = ",
                isProgram: true,
                variables: ["a"],
                properties: [],
                error: "Incomplete expression after the operator '='",
            },
            {
                description: "obj.",
                input: "obj.",
                isProgram: false,
                variables: ["obj"],
                properties: [],
                error: "Missing property or method name after '.'",
            },
            {
                description: "a.b.",
                input: "a.b.",
                isProgram: false,
                variables: ["a"],
                properties: ["a.b"],
                error: "Missing property or method name after '.'",
            },
            {
                description: "a ||= 1 // ES2021 or-equals syntax",
                input: "a ||= 1",
                isProgram: true,
                variables: ["a"],
                properties: [],
            },
            {
                description: "n = 1_000 // ES2021 numeric separator",
                input: "n = 1_000",
                isProgram: true,
                variables: ["n"],
                properties: [],
            },
            {
                description: "class A { foo = 1 } // ES2022 class field",
                input: "class A { foo = 1 }",
                isProgram: true,
                variables: ["A="],
                properties: [],
            },
            {
                description: "export const a = 1",
                input: "export const a = 1",
                isProgram: true,
                variables: ["a="],
                properties: [],
                error: "'import' and 'export' may appear only with 'sourceType: module'",
            },
            // --- Default-value scoping ---
            {
                description: "function f(a = b){}",
                input: "function f(a = b){}",
                isProgram: true,
                variables: ["f=", "b"],
                properties: [],
            },
            {
                description: "const {a = b} = c",
                input: "const {a = b} = c",
                isProgram: true,
                variables: ["a=", "b", "c"],
                properties: [],
            },
            {
                description: "const [a = b] = c",
                input: "const [a = b] = c",
                isProgram: true,
                variables: ["a=", "b", "c"],
                properties: [],
            },
            {
                description: "f = (a = b) => a",
                input: "f = (a = b) => a",
                isProgram: true,
                variables: ["f", "b"],
                properties: [],
            },
            {
                description: "const {[k]: v} = o",
                input: "const {[k]: v} = o",
                isProgram: true,
                variables: ["k", "v=", "o"],
                properties: [],
            },
            {
                description: "function f(a, b = a){}",
                input: "function f(a, b = a){}",
                isProgram: true,
                variables: ["f="],
                properties: [],
            },
            {
                description:
                    "class A { static s = A } // the class's inner self-binding resolves to the outer name",
                input: "class A { static s = A }",
                isProgram: true,
                variables: ["A=", "A"],
                properties: [],
            },
            {
                description:
                    "function f(){ var v; eval('x'); return v } // a direct eval doesn't turn locals into story variables",
                input: "function f(){ var v; eval('x'); return v }",
                isProgram: true,
                variables: ["f="],
                properties: [],
            },
            {
                description: "import x from 'y'; x // module syntax is scoped",
                input: "import x from 'y'; x",
                isProgram: true,
                variables: ["x"],
                properties: [],
                error: "'import' and 'export' may appear only with 'sourceType: module'",
            },

            // --- Writes in an assignment context ---
            {
                description: "for (a of b) with isAssignmentContext",
                input: "for (a of b) {}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "b"],
                properties: [],
            },

            // --- Functions ---
            {
                description: "function f(){}",
                input: "function f(){}",
                isProgram: true,
                variables: ["f="],
                properties: [],
            },
            {
                description: "function f(){} with isAssignmentContext",
                input: "function f(){}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["f="],
                properties: [],
            },
            {
                description: "function f(){ function g(){} }",
                input: "function f(){ function g(){} }",
                isProgram: true,
                variables: ["f="],
                properties: [],
            },
            {
                description:
                    "function f(){ function g(){} } with isAssignmentContext",
                input: "function f(){ function g(){} }",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["f="],
                properties: [],
            },
            {
                description: "[a = 1] = c",
                input: "[a = 1] = c",
                isProgram: true,
                variables: ["a", "c"],
                properties: [],
            },
            {
                description: "[a = 1] = c with isAssignmentContext",
                input: "[a = 1] = c",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "c"],
                properties: [],
            },
            {
                description: "[a = b] = c",
                input: "[a = b] = c",
                isProgram: true,
                variables: ["a", "b", "c"],
                properties: [],
            },
            {
                description: "[a = b] = c with isAssignmentContext",
                input: "[a = b] = c",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "b", "c"],
                properties: [],
            },
            {
                description: "({a = 1} = c)",
                input: "({a = 1} = c)",
                isProgram: true,
                variables: ["a", "c"],
                properties: [],
            },
            {
                description: "({a = 1} = c) with isAssignmentContext",
                input: "({a = 1} = c)",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "c"],
                properties: [],
            },
            {
                description: "[...a] = c",
                input: "[...a] = c",
                isProgram: true,
                variables: ["a", "c"],
                properties: [],
            },
            {
                description: "[...a] = c with isAssignmentContext",
                input: "[...a] = c",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "c"],
                properties: [],
            },
            {
                description: "({...a} = c)",
                input: "({...a} = c)",
                isProgram: true,
                variables: ["a", "c"],
                properties: [],
            },
            {
                description: "({...a} = c) with isAssignmentContext",
                input: "({...a} = c)",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "c"],
                properties: [],
            },
            {
                description: "--a",
                input: "--a",
                isProgram: true,
                variables: ["a"],
                properties: [],
            },
            {
                description: "--a with isAssignmentContext",
                input: "--a",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a="],
                properties: [],
            },
            {
                description: "a--",
                input: "a--",
                isProgram: true,
                variables: ["a"],
                properties: [],
            },
            {
                description: "a-- with isAssignmentContext",
                input: "a--",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a="],
                properties: [],
            },
            {
                description: "for (a in b) {}",
                input: "for (a in b) {}",
                isProgram: true,
                variables: ["a", "b"],
                properties: [],
            },
            {
                description: "for (a in b) {} with isAssignmentContext",
                input: "for (a in b) {}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "b"],
                properties: [],
            },
            {
                description: "for ([a, b] of c) {}",
                input: "for ([a, b] of c) {}",
                isProgram: true,
                variables: ["a", "b", "c"],
                properties: [],
            },
            {
                description: "for ([a, b] of c) {} with isAssignmentContext",
                input: "for ([a, b] of c) {}",
                isProgram: true,
                isAssignmentContext: true,
                variables: ["a=", "b=", "c"],
                properties: [],
            },

            // --- Half-typed input never throws ---
            ...(
                [
                    ["foo(", ["foo"], []],
                    ["let = ", ["let"], []],
                    ["for (let i of", [], []],
                    ["class {", [], []],
                    ["{ a: }", [], []],
                    ["function (", [], []],
                    ["obj?.", ["obj"], []],
                    ["`${a ", ["a"], []],
                    ["new ", [], []],
                    ["if (", [], []],
                    ["x = {a:", ["x"], ["x.a"]],
                    ["try{}catch(", [], []],
                    ["import x from", [], []],
                ] as [string, string[], string[]][]
            ).map(([input, variables, properties]): TestCase => ({
                description: `half-typed ${JSON.stringify(input)} doesn't throw`,
                input,
                isProgram: false,
                variables,
                properties,
                ignoreError: true,
            })),

            // --- Labels ---
            {
                description: "l: for(;;){ break l }",
                input: "l: for(;;){ break l }",
                isProgram: true,
                variables: [],
                properties: [],
            },
            {
                description: "l: while(a){ continue l }",
                input: "l: while(a){ continue l }",
                isProgram: true,
                variables: ["a"],
                properties: [],
            },
        ];

        for (const {
            description,
            input,
            isProgram,
            isAssignmentContext,
            hostGlobals,
            variables,
            properties,
            error,
            ignoreError,
        } of testCases) {
            it(`should tokenize: ${description}`, () => {
                const result = tokenize(input, {
                    isProgram,
                    isAssignmentContext,
                    hostGlobals,
                });

                const actual = tokensToCompactStrings(result);
                if (ignoreError) actual.error = undefined;
                expect(actual).to.eql({ variables, properties, error });
            });
        }
    });

    describe("Write parity between identifiers and members", () => {
        // Identifiers are classified by eslint-scope and members by our own
        // check (`isWriteTarget`), so they must agree on every position.
        const templates = [
            "X = c",
            "X += c",
            "X++",
            "--X",
            "[X] = c",
            "[[X]] = c",
            "({k: X} = c)",
            "[X = 1] = c",
            "({k: X = 1} = c)",
            "[...X] = c",
            "({...X} = c)",
            "for (X of y) {}",
            "for (X in y) {}",
            "for ([X] of y) {}",
        ];

        function isWritten(input: string, flag: boolean, member: boolean) {
            const result = tokenize(input, { isAssignmentContext: flag });
            return member
                ? result.properties.find((p) => p.contents === "x")?.assigned
                : result.variables.find((v) => v.contents === "t")?.assigned;
        }

        for (const template of templates) {
            for (const flag of [false, true]) {
                it(`should treat ${template} the same for an identifier and a member${flag ? ", isAssignmentContext" : ""}`, () => {
                    const identifier = isWritten(
                        template.replace("X", "t"),
                        flag,
                        false,
                    );
                    const member = isWritten(
                        template.replace("X", "o.x"),
                        flag,
                        true,
                    );

                    expect(identifier).to.equal(flag);
                    expect(member).to.equal(flag);
                });
            }
        }
    });

    describe("Opaque Assignments", () => {
        it("should mark a property path assigned a call's result as opaque", () => {
            const result = tokenize("a.b = fn()", {
                isAssignmentContext: true,
            });

            expect(result.properties.find((p) => p.contents === "b")?.opaque).to
                .be.true;
        });

        it("should not mark a write outside an assignment context as opaque", () => {
            const result = tokenize("x = fn()");

            expect(result.variables.find((v) => v.contents === "x")?.opaque).to
                .be.undefined;
        });

        for (const [desc, code] of [
            ["a call's result", "x = fn()"],
            ["a local binding", "function f(y) { x = y }"],
            ["a global's property", "x = Math.PI"],
            ["element access", "x = arr[0]"],
            ["a new expression", "x = new Date()"],
            ["this", "function f() { x = this }"],
            ["an await expression", "async function f() { x = await p }"],
            ["a yield expression", "function* f() { x = yield 1 }"],
            ["a tagged template", "x = tag`a`"],
            ["a chained assignment of an opaque value", "x = y = fn()"],
            ["a sequence ending in an opaque value", "x = (1, fn())"],
            ["a conditional with an opaque branch", "x = c ? fn() : 1"],
            ["an || with an opaque operand", "x = 1 || fn()"],
            ["a ?? with an opaque operand", "x = fn() ?? {}"],
            ["an object literal with a spread", "x = {...fn(), a: 1}"],
        ]) {
            it(`should mark a variable assigned ${desc} as opaque`, () => {
                const result = tokenize(code, { isAssignmentContext: true });

                expect(result.variables.find((v) => v.contents === "x")?.opaque)
                    .to.be.true;
            });
        }

        it("should ignore a variable's own value when deciding if its assignment is opaque", () => {
            const result = tokenize("x = x || {}", {
                isAssignmentContext: true,
            });

            expect(
                result.variables.find((v) => v.contents === "x" && v.assigned)
                    ?.opaque,
            ).to.be.undefined;
        });

        it("should ignore a property path's own value when deciding if its assignment is opaque", () => {
            const result = tokenize("a.b = a.b ?? {}", {
                isAssignmentContext: true,
            });

            expect(
                result.properties.find((p) => p.contents === "b" && p.assigned)
                    ?.opaque,
            ).to.be.undefined;
        });

        it("should record a key beside a spread as a known property write", () => {
            const result = tokenize("x = {...y, a: 1}", {
                isAssignmentContext: true,
            });

            expect(
                result.properties
                    .filter((p) => p.contents === "a")
                    .map((p) => [p.prefix, p.assigned, p.opaque]),
            ).to.eql([["x", true, undefined]]);
        });

        it("should mark an object literal's key with an opaque value as opaque", () => {
            const result = tokenize("x = {a: fn(), b: 1}", {
                isAssignmentContext: true,
            });

            expect(result.properties.map((p) => [p.contents, p.opaque])).to.eql(
                [
                    ["a", true],
                    ["b", undefined],
                ],
            );
        });

        it("should mark a nested object literal's key holding a spread as opaque", () => {
            const result = tokenize("x.y = {a: {...z()}}", {
                isAssignmentContext: true,
            });

            expect(
                result.properties
                    .filter((p) => p.prefix === "x.y")
                    .map((p) => [p.contents, p.opaque]),
            ).to.eql([["a", true]]);
        });

        it("should mark each target destructured from an opaque source as opaque", () => {
            const result = tokenize("[a, ...b] = fn(); ({c, d: e.f} = g)", {
                isAssignmentContext: true,
            });

            expect(
                [
                    ...result.variables.filter((v) => v.assigned),
                    ...result.properties.filter((p) => p.assigned),
                ].map((s) => [s.contents, s.opaque]),
            ).to.eql([
                ["a", true],
                ["b", true],
                ["c", true],
                ["f", true],
            ]);
        });

        describe("Shape Sources", () => {
            const shapeOf = (code: string, name = "x") => {
                const result = tokenize(code, { isAssignmentContext: true });
                const label = [...result.variables, ...result.properties].find(
                    (l) => l.contents === name && l.assigned,
                );
                return [label?.opaque, label?.shapeSources];
            };

            for (const [desc, code, source] of [
                ["a story variable", "x = y", "y"],
                ["a story property chain", "x = y.a['b']", "y.a.b"],
                ["a clone of a story variable", "x = clone(y.a)", "y.a"],
            ]) {
                it(`should record ${desc} as a shape source`, () => {
                    expect(shapeOf(code)).to.eql([undefined, [source]]);
                });
            }

            it("should record each spread of a copy as a shape source", () => {
                expect(shapeOf("x = {...y, ...z.a, b: 1}")).to.eql([
                    undefined,
                    ["y", "z.a"],
                ]);
            });

            it("should unite the shape sources of a conditional's branches", () => {
                expect(shapeOf("x = c ? y : z || {}")).to.eql([
                    undefined,
                    ["y", "z"],
                ]);
            });

            it("should record a copy assigned to an object literal's key", () => {
                expect(shapeOf("x = {a: y}", "a")).to.eql([undefined, ["y"]]);
            });

            for (const code of [
                "x = y[i]",
                "x = y[0]",
                "x = {...y, ...fn()}",
                "x = c ? y : fn()",
                "x = clone(fn())",
            ]) {
                it(`should mark \`${code}\` opaque instead of recording a shape source`, () => {
                    expect(shapeOf(code)).to.eql([true, undefined]);
                });
            }

            it("should mark a target destructured from a copy opaque", () => {
                expect(shapeOf("[x] = y")).to.eql([true, undefined]);
            });
        });

        for (const code of [
            "x = 5",
            "x = 'a'",
            "x = null",
            "x = undefined",
            "x = /a/",
            "x = [y]",
            "x = {a: 1}",
            "x = `a${y}`",
            "x = y * 2",
            "x = y < z",
            "x = typeof y",
            "x = !y",
            "x = -y",
            "x = 'a' + y",
            "x = c ? 1 : {}",
            "[x] = [1]",
        ]) {
            it(`should not mark \`${code}\` as opaque`, () => {
                const result = tokenize(code, { isAssignmentContext: true });

                expect(result.variables.find((v) => v.contents === "x")?.opaque)
                    .to.be.undefined;
            });
        }
    });

    describe("Diagnostics", () => {
        // What the error is on, input, expected start and end relative to the input, and expected message
        for (const [desc, input, start, end, message] of [
            [
                "an unterminated string",
                " let v = '1234",
                9,
                14,
                "Unterminated string constant",
            ],
            [
                "an unterminated multi-line string",
                " let v = '1234\\\n56",
                9,
                18,
                "Unterminated string constant",
            ],
            [
                "an unterminated template literal",
                " let v = `1234",
                10,
                14,
                "Unterminated template",
            ],
            [
                "an unbalanced delimiter",
                " let v = { id: 1,",
                9,
                10,
                "Opening '{' is missing a matching '}'",
            ],
            [
                "an incomplete property accessor",
                " v. = 1;",
                2,
                3,
                "Missing property or method name after '.'",
            ],
            [
                "an incomplete optional chaining operator",
                " let v = q?. ?? 0;",
                10,
                12,
                "Missing property, method, or call after '?.'",
            ],
            [
                "an incomplete expression",
                " (v + );",
                4,
                5,
                "Incomplete expression after the operator '+'",
            ],
            [
                "an incomplete property definition",
                " let v = { id : }",
                14,
                15,
                "Missing value after ':'",
            ],
            [
                "an incomplete non-catch control statement",
                " if foo",
                1,
                3,
                "Missing '(' after 'if'",
            ],
            [
                "an incomplete catch statement",
                " try {} catch",
                8,
                13,
                "Missing '{' after 'catch'",
            ],
        ] as [string, string, number, number, string][]) {
            it(`should error on ${desc}`, () => {
                const { error } = tokenize(input);

                expect(error?.start).to.equal(PREFIX.length + start);
                expect(error?.end).to.equal(PREFIX.length + end);
                expect(error?.message).to.equal(message);
            });
        }
    });
});
