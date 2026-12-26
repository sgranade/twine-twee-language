import "mocha";
import { expect } from "chai";
import { Location, Range } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { StoryFormatParsingState } from "../../../../passage-text-parsers/types";
import { ETokenType } from "../../../../semantic-tokens";
import * as uut from "../../../../passage-text-parsers/sugarcube/sc2/sc2-twinescript";

describe("SugarCube TwineScript", () => {
    describe("desugar", () => {
        it("should desugar variable sigils", () => {
            // Arrange

            const result = uut.desugar("First $permanent then _temp");

            expect(result.desugared).to.eql("First Xpermanent then Ytemp");
            expect(result.positionMapping).to.eql([
                {
                    originalStart: 6,
                    originalString: "$",
                    newStart: 6,
                    newEnd: 7,
                },
                {
                    originalStart: 22,
                    originalString: "_",
                    newStart: 22,
                    newEnd: 23,
                },
            ]);
        });

        it("should desugar the assignment operator", () => {
            // Arrange

            const result = uut.desugar("$var to 17");

            expect(result.desugared).to.eql("Xvar = 17");
            expect(result.positionMapping).to.eql([
                {
                    originalStart: 0,
                    originalString: "$",
                    newStart: 0,
                    newEnd: 1,
                },
                {
                    originalStart: 5,
                    originalString: "to",
                    newStart: 5,
                    newEnd: 6,
                },
            ]);
        });

        it("should desugar equality operators", () => {
            // Arrange

            const result = uut.desugar("(((1 eq 2) neq 3) is 4) isnot 5");

            expect(result.desugared).to.eql("(((1 == 2) != 3) === 4) !== 5");
            expect(result.positionMapping).to.eql([
                {
                    originalStart: 5,
                    originalString: "eq",
                    newStart: 5,
                    newEnd: 7,
                },
                {
                    originalStart: 11,
                    originalString: "neq",
                    newStart: 11,
                    newEnd: 13,
                },
                {
                    originalStart: 18,
                    originalString: "is",
                    newStart: 17,
                    newEnd: 20,
                },
                {
                    originalStart: 24,
                    originalString: "isnot",
                    newStart: 24,
                    newEnd: 27,
                },
            ]);
        });

        it("should desugar relational operators", () => {
            // Arrange

            const result = uut.desugar("(((1 gt 2) gte 3) lt 4) lte 5");

            expect(result.desugared).to.eql("(((1 > 2) >= 3) < 4) <= 5");
            expect(result.positionMapping).to.eql([
                {
                    originalStart: 5,
                    originalString: "gt",
                    newStart: 5,
                    newEnd: 6,
                },
                {
                    originalStart: 11,
                    originalString: "gte",
                    newStart: 10,
                    newEnd: 12,
                },
                {
                    originalStart: 18,
                    originalString: "lt",
                    newStart: 16,
                    newEnd: 17,
                },
                {
                    originalStart: 24,
                    originalString: "lte",
                    newStart: 21,
                    newEnd: 23,
                },
            ]);
        });

        it("should desugar logical operators", () => {
            // Arrange

            const result = uut.desugar("(true or false) and true");

            expect(result.desugared).to.eql("(true || false) && true");
            expect(result.positionMapping).to.eql([
                {
                    originalStart: 6,
                    originalString: "or",
                    newStart: 6,
                    newEnd: 8,
                },
                {
                    originalStart: 16,
                    originalString: "and",
                    newStart: 16,
                    newEnd: 18,
                },
            ]);
        });

        it("should desugar unary operators", () => {
            // Arrange

            const result = uut.desugar("not false && def var1 && ndef var2");

            expect(result.desugared).to.eql("! false && ! var1 && ! var2");
            expect(result.positionMapping).to.eql([
                {
                    originalStart: 0,
                    originalString: "not",
                    newStart: 0,
                    newEnd: 1,
                },
                {
                    originalStart: 13,
                    originalString: "def",
                    newStart: 11,
                    newEnd: 12,
                },
                {
                    originalStart: 25,
                    originalString: "ndef",
                    newStart: 21,
                    newEnd: 22,
                },
            ]);
        });

        it("should not desugar anything in quote marks", () => {
            // Arrange

            const result = uut.desugar("1 \"to\" 2 'eq' 3");

            expect(result.desugared).to.eql("1 \"to\" 2 'eq' 3");
            expect(result.positionMapping).to.be.empty;
        });

        for (const [expression, desugared] of [
            ["$x.match(/'/) and $y", "Xx.match(/'/) && Xy"],
            ["/* it's */ $x is 1", "/* it's */ Xx === 1"],
        ]) {
            it(`should desugar past an unclosed quote in ${expression}`, () => {
                // No arrange

                const result = uut.desugar(expression);

                expect(result.desugared).to.eql(desugared);
            });
        }

        it("should not desugar template literal text", () => {
            // No arrange

            const result = uut.desugar("$msg to `costs $x`");

            expect(result.desugared).to.eql("Xmsg = `costs $x`");
        });

        it("should desugar code in nested template literals", () => {
            // No arrange

            const result = uut.desugar("`a ${`b ${$y is 1}`}`");

            expect(result.desugared).to.eql("`a ${`b ${Xy === 1}`}`");
        });

        // SugarCube's desugarer (`src/markup/scripting.js` at ba17b12) ends a
        // template literal at its first unescaped backtick, so it doesn't
        // handle nested template literals or unterminated ones
        for (const [expression, desugared] of [
            ["`a ${`costs $x`}`", "`a ${`costs Xx`}`"],
            ["$x to `a $y", "Xx = `a Xy"],
            ["$x to `$y is 1", "Xx = `$y === 1"],
            ["`a \\${$x}`", "`a \\${Xx}`"],
        ]) {
            it(`should desugar ${expression} as SugarCube does`, () => {
                // No arrange

                const result = uut.desugar(expression);

                expect(result.desugared).to.eql(desugared);
            });
        }

        it("should not end a template literal's code at a brace or quote inside it", () => {
            // No arrange

            const result = uut.desugar("`${ {a: '}'}.a } ${$x}`");

            expect(result.desugared).to.eql("`${ {a: '}'}.a } ${Xx}`");
        });

        for (const expression of ["`a ${$x is", "`a ${$x}", "$x to `"]) {
            it(`should desugar an unterminated template literal in ${expression} without throwing`, () => {
                // No arrange

                const result = uut.desugar(expression);

                expect(result.desugared).to.include("Xx");
            });
        }
    });

    describe("is TwineScript", () => {
        it("should return true for sigiled variables", () => {
            // No arrange

            const result = uut.isTwineScriptExpression("$bare_var");

            expect(result).to.be.true;
        });

        it("should return true for a story variable with a doubled sigil", () => {
            // No arrange

            const result = uut.isTwineScriptExpression("$$x");

            expect(result).to.be.true;
        });

        it("should return false for bare words", () => {
            // No arrange

            const result = uut.isTwineScriptExpression("bareWord");

            expect(result).to.be.false;
        });

        it("should return false for several bare words", () => {
            // No arrange

            const result = uut.isTwineScriptExpression("bare word number 2");

            expect(result).to.be.false;
        });

        it("should return true for a complex TwineScript expression", () => {
            // No arrange

            const result = uut.isTwineScriptExpression(
                '$var to (17 + 23) - "text"',
            );

            expect(result).to.be.true;
        });

        it("should return false for a bare word passed to a function", () => {
            // No arrange

            const result = uut.isTwineScriptExpression("random(bareWord)");

            expect(result).to.be.false;
        });

        it("should return false for a bare word passed to a constructor", () => {
            // No arrange

            const result = uut.isTwineScriptExpression("new Date(bareWord)");

            expect(result).to.be.false;
        });

        it("should return true for a SugarCube variable passed to a constructor", () => {
            // No arrange

            const result = uut.isTwineScriptExpression("new Date($when)");

            expect(result).to.be.true;
        });

        it("should return true for a story-format function called with SugarCube variables", () => {
            // No arrange

            const result = uut.isTwineScriptExpression('either("A", $b)');

            expect(result).to.be.true;
        });

        it("should return true for a story-format function call in a comparison", () => {
            // No arrange

            const result = uut.isTwineScriptExpression(
                'visited("X") > 1 ? "A" : "B"',
            );

            expect(result).to.be.true;
        });

        it("should return false for a bare word as a shorthand property", () => {
            // No arrange

            const result = uut.isTwineScriptExpression("{a}");

            expect(result).to.be.false;
        });

        it("should return true for a SugarCube variable as a shorthand property", () => {
            // No arrange

            const result = uut.isTwineScriptExpression("{$a}");

            expect(result).to.be.true;
        });

        for (const expression of [
            "$m to `it's ${$x to 1}` + 'a'",
            "$m to `a`is $z",
            "$m to `a ${$x} b`is 1",
            "`a ${`b ${$y is 1}`}`",
            "`${ {a: '}'}.a } ${$x}`",
        ]) {
            it(`should return true for template literals in ${expression}`, () => {
                // No arrange

                const result = uut.isTwineScriptExpression(expression);

                expect(result).to.be.true;
            });
        }

        it("should return false for a bare word in a template literal's code", () => {
            // No arrange

            const result = uut.isTwineScriptExpression("`it's ${bareWord}`");

            expect(result).to.be.false;
        });
    });

    describe("tokenize TwineScript", () => {
        it("should set semantic tokens for variable assignment", () => {
            const expression = "$varbl to 'testy'";
            const offset = 13;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript: ${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
            );
            const result = storyState.passageTokens;

            expect(result).to.eql({
                13: {
                    text: "$varbl",
                    at: 13,
                    type: ETokenType.variable,
                    modifiers: [],
                },
                20: {
                    text: "to",
                    at: 20,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                23: {
                    text: "'testy'",
                    at: 23,
                    type: ETokenType.string,
                    modifiers: [],
                },
            });
        });

        it("should return apparent variables for variable reference", () => {
            const expression = "$varbl to 'testy'";
            const offset = 13;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript:\n${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            const result = uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
            );

            expect(result.variables).to.eql([
                {
                    contents: "$varbl",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 0, 1, 6),
                    ),
                    assigned: false,
                    temporaryForm: { start: 13, end: 14, newText: "_" },
                },
            ]);
            expect(result.properties).to.be.empty;
        });

        it("should return apparent variables for variable assignment", () => {
            const expression = "$varbl to 'testy'";
            const offset = 13;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript:\n${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            const result = uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
                { isSetterContext: true },
            );

            expect(result.variables).to.eql([
                {
                    contents: "$varbl",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 0, 1, 6),
                    ),
                    assigned: true,
                    temporaryForm: { start: 13, end: 14, newText: "_" },
                },
            ]);
            expect(result.properties).to.be.empty;
        });

        it("should return apparent properties for variable assignment", () => {
            const expression = "$varbl['rootprop1'].rootprop2 to 'testy'";
            const offset = 13;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript:\n${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            const result = uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
                { isSetterContext: true },
            );

            expect(result.properties).to.eql([
                {
                    contents: "rootprop1",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 8, 1, 17),
                    ),
                    prefix: "$varbl",
                    assigned: false,
                },
                {
                    contents: "rootprop2",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 20, 1, 29),
                    ),
                    prefix: "$varbl.rootprop1",
                    assigned: true,
                },
            ]);
        });

        it("should set semantic tokens for equality operators", () => {
            const expression = "(((1 eq 2) neq 3) is 4) isnot 5";
            const offset = 13;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript: ${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
            );
            const result = storyState.passageTokens;

            expect(result).to.eql({
                16: {
                    text: "1",
                    at: 16,
                    type: ETokenType.number,
                    modifiers: [],
                },
                18: {
                    text: "eq",
                    at: 18,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                21: {
                    text: "2",
                    at: 21,
                    type: ETokenType.number,
                    modifiers: [],
                },
                24: {
                    text: "neq",
                    at: 24,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                28: {
                    text: "3",
                    at: 28,
                    type: ETokenType.number,
                    modifiers: [],
                },
                31: {
                    text: "is",
                    at: 31,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                34: {
                    text: "4",
                    at: 34,
                    type: ETokenType.number,
                    modifiers: [],
                },
                37: {
                    text: "isnot",
                    at: 37,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                43: {
                    text: "5",
                    at: 43,
                    type: ETokenType.number,
                    modifiers: [],
                },
            });
        });

        it("should set semantic tokens for relational operators", () => {
            const expression = "(((1 gt 2) gte 3) lt 4) lte 5";
            const offset = 13;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript: ${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
            );
            const result = storyState.passageTokens;

            expect(result).to.eql({
                16: {
                    text: "1",
                    at: 16,
                    type: ETokenType.number,
                    modifiers: [],
                },
                18: {
                    text: "gt",
                    at: 18,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                21: {
                    text: "2",
                    at: 21,
                    type: ETokenType.number,
                    modifiers: [],
                },
                24: {
                    text: "gte",
                    at: 24,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                28: {
                    text: "3",
                    at: 28,
                    type: ETokenType.number,
                    modifiers: [],
                },
                31: {
                    text: "lt",
                    at: 31,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                34: {
                    text: "4",
                    at: 34,
                    type: ETokenType.number,
                    modifiers: [],
                },
                37: {
                    text: "lte",
                    at: 37,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                41: {
                    text: "5",
                    at: 41,
                    type: ETokenType.number,
                    modifiers: [],
                },
            });
        });

        it("should set semantic tokens for logical operators", () => {
            const expression = "(_varbl or false) and true";
            const offset = 13;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript: ${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
            );
            const result = storyState.passageTokens;

            expect(result).to.eql({
                14: {
                    text: "_varbl",
                    at: 14,
                    type: ETokenType.variable,
                    modifiers: [],
                },
                21: {
                    text: "or",
                    at: 21,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                24: {
                    text: "false",
                    at: 24,
                    type: ETokenType.keyword,
                    modifiers: [],
                },
                31: {
                    text: "and",
                    at: 31,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                35: {
                    text: "true",
                    at: 35,
                    type: ETokenType.keyword,
                    modifiers: [],
                },
            });
        });

        it("should set semantic tokens for unary operators", () => {
            const expression = "not $varbl && def _var1 && ndef $var2";
            const offset = 13;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript: ${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
            );
            const result = storyState.passageTokens;

            expect(result).to.eql({
                13: {
                    text: "not",
                    at: 13,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                17: {
                    text: "$varbl",
                    at: 17,
                    type: ETokenType.variable,
                    modifiers: [],
                },
                24: {
                    text: "&&",
                    at: 24,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                27: {
                    text: "def",
                    at: 27,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                31: {
                    text: "_var1",
                    at: 31,
                    type: ETokenType.variable,
                    modifiers: [],
                },
                37: {
                    text: "&&",
                    at: 37,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                40: {
                    text: "ndef",
                    at: 40,
                    type: ETokenType.operator,
                    modifiers: [],
                },
                45: {
                    text: "$var2",
                    at: 45,
                    type: ETokenType.variable,
                    modifiers: [],
                },
            });
        });

        it("should capture diagnostic errors", () => {
            const expression = "$var == ";
            const offset = 133;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript: ${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            const result = uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
            ).error;

            expect(result?.start).to.equal(138);
            expect(result?.end).to.equal(140);
        });

        it("should map a diagnostic's end position that falls after a variable sigil substitution", () => {
            const expression = "$a gt $b to 1";
            const offset = 133;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript: ${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            const result = uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
            ).error;

            // The span covers `$a`, whose sugared width differs from the
            // width of the `$` sigil substitution its start lands on.
            expect(result?.start).to.equal(133);
            expect(result?.end).to.equal(135);
        });

        it("should map a diagnostic's end position that falls after a length-changing substitution", () => {
            const expression = "$aa gt 1 $bb";
            const offset = 133;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript: ${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            const result = uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
                { isProgram: true },
            ).error;

            // The span covers `$bb`, which sits after the `gt` -> `>`
            // substitution, so the desugared-to-sugared delta at the span's
            // end differs from the one at its start.
            expect(result?.start).to.equal(142);
            expect(result?.end).to.equal(145);
        });

        it("should map a diagnostic's end position that falls on the start of a substitution", () => {
            const expression = "($aa to 1";
            const offset = 133;
            const textDocument = TextDocument.create(
                "fake-uri",
                "twine",
                1,
                `twinescript: ${expression}`,
            );
            const storyState: StoryFormatParsingState = {
                passageTokens: {},
            };

            const result = uut.tokenizeTwineScript(
                expression,
                offset,
                textDocument,
                storyState,
            ).error;

            // The span covers the unclosed `(`, so its (exclusive) end sits
            // exactly on the start of the `$` sigil substitution.
            expect(result?.start).to.equal(133);
            expect(result?.end).to.equal(134);
        });

        // [expression, message, underlined text]
        const errorMessages: [string, string, string][] = [
            ["$a to 1 $b", "Unexpected token '$b'", "$b"],
            ["_a to 1 _b", "Unexpected token '_b'", "_b"],
            ["$$a to 1 $$b", "Unexpected token '$$b'", "$$b"],
            ["is $a", "Unexpected token 'is'", "is"],
            [
                "$a gte gte 1",
                "Incomplete expression after the operator 'gte'",
                "gte",
            ],
            // Text the author wrote that looks desugared
            ["$a to 1 Xb", "Unexpected token 'Xb'", "Xb"],
            [
                "$a gte >= 1",
                "Incomplete expression after the operator 'gte'",
                "gte",
            ],
            [
                "$a >= gte 1",
                "Incomplete expression after the operator '>='",
                ">=",
            ],
            // JavaScript tokens that start or end inside a word operator's replacement
            ["1<eq 2", "Incomplete expression after the operator '<eq'", "<eq"],
            [
                "$a !is 2",
                "Incomplete expression after the operator '!is'",
                "!is",
            ],
            // Acorn's own messages that quote the code
            [
                "let $a = 1; let $a = 2",
                "Identifier '$a' has already been declared",
                "$a",
            ],
            [
                "let Xa = 1; let Xa = 2",
                "Identifier 'Xa' has already been declared",
                "Xa",
            ],
            ["_a: _a: 1", "Label '_a' is already declared", "_a"],
            [
                "$b to /$a to [b-a]/",
                "Invalid regular expression: /$a to [b-a]/: Range out of order in character class",
                "$a to [b-a]/",
            ],
        ];
        for (const [expression, message, underlined] of errorMessages) {
            it(`should name what the author wrote in the error for \`${expression}\``, () => {
                const offset = 13;
                const textDocument = TextDocument.create(
                    "fake-uri",
                    "twine",
                    1,
                    `twinescript: ${expression}`,
                );

                const { error } = uut.tokenizeTwineScript(
                    expression,
                    offset,
                    textDocument,
                    { passageTokens: {} },
                );

                expect(error?.message).to.equal(message);
                expect(
                    textDocument.getText().slice(error?.start, error?.end),
                ).to.equal(underlined);
            });
        }
    });
});
