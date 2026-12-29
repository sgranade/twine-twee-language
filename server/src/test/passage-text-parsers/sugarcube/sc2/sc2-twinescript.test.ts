import "mocha";
import { expect } from "chai";
import { TextDocument } from "vscode-languageserver-textdocument";

import { JSPropertyLabel, JSVariableLabel } from "../../../../js-parser";
import { StoryFormatParsingState } from "../../../../passage-text-parsers/types";
import { describePassageTokens, describeRange } from "../../describe-results";
import * as uut from "../../../../passage-text-parsers/sugarcube/sc2/sc2-twinescript";

/**
 * Text before the expression in each test's document so positions are right
 * only if they include the expression's offset.
 */
const PREFIX = "twinescript:\n";

/**
 * Tokenize an expression as it would appear after `PREFIX` in a document.
 *
 * @returns The results, with labels and semantic tokens described as strings,
 * and the text that the error underlines.
 */
function tokenize(expression: string, isSetterContext?: boolean) {
    const textDocument = TextDocument.create(
        "fake-uri",
        "twine",
        1,
        PREFIX + expression,
    );
    const storyState: StoryFormatParsingState = { passageTokens: {} };
    const { variables, properties, error } = uut.tokenizeTwineScript(
        expression,
        PREFIX.length,
        textDocument,
        storyState,
        { isSetterContext },
    );
    return {
        variables: variables.map(describeLabel),
        properties: properties.map(describeLabel),
        tokens: describePassageTokens(storyState.passageTokens),
        error,
        underlined: textDocument.getText().slice(error?.start, error?.end),
    };
}

/**
 * Describe a label as `contents@line:start-end`, then its other properties.
 */
function describeLabel(label: JSVariableLabel | JSPropertyLabel): string {
    const { contents, location, ...rest } = label;
    expect(location.uri).to.equal("fake-uri");
    return [
        `${contents}@${describeRange(location.range)}`,
        ...Object.entries(rest).map(([k, v]) => `${k}=${JSON.stringify(v)}`),
    ].join(" ");
}

describe("SugarCube TwineScript", () => {
    describe("desugar", () => {
        // [title, expression, desugared, `original@start -> newStart-newEnd` of each replacement]
        const replacements: [string, string, string, string[]][] = [
            [
                "should desugar variable sigils",
                "First $permanent then _temp",
                "First Xpermanent then Ytemp",
                ["$@6 -> 6-7", "_@22 -> 22-23"],
            ],
            [
                "should desugar the assignment operator",
                "$var to 17",
                "Xvar = 17",
                ["$@0 -> 0-1", "to@5 -> 5-6"],
            ],
            [
                "should desugar equality operators",
                "(((1 eq 2) neq 3) is 4) isnot 5",
                "(((1 == 2) != 3) === 4) !== 5",
                [
                    "eq@5 -> 5-7",
                    "neq@11 -> 11-13",
                    "is@18 -> 17-20",
                    "isnot@24 -> 24-27",
                ],
            ],
            [
                "should desugar relational operators",
                "(((1 gt 2) gte 3) lt 4) lte 5",
                "(((1 > 2) >= 3) < 4) <= 5",
                [
                    "gt@5 -> 5-6",
                    "gte@11 -> 10-12",
                    "lt@18 -> 16-17",
                    "lte@24 -> 21-23",
                ],
            ],
            [
                "should desugar logical operators",
                "(true or false) and true",
                "(true || false) && true",
                ["or@6 -> 6-8", "and@16 -> 16-18"],
            ],
            [
                "should desugar unary operators",
                "not false && def var1 && ndef var2",
                "! false && ! var1 && ! var2",
                ["not@0 -> 0-1", "def@13 -> 11-12", "ndef@25 -> 21-22"],
            ],
            [
                "should not desugar anything in quote marks",
                "1 \"to\" 2 'eq' 3",
                "1 \"to\" 2 'eq' 3",
                [],
            ],
        ];
        for (const [title, expression, desugared, mappings] of replacements) {
            it(title, () => {
                const result = uut.desugar(expression);

                expect(result.desugared).to.equal(desugared);
                expect(
                    result.positionMapping.map(
                        (m) =>
                            `${m.originalString}@${m.originalStart} -> ${m.newStart}-${m.newEnd}`,
                    ),
                ).to.eql(mappings);
            });
        }

        // [title, expression, desugared]
        const quotesAndTemplates: [string, string, string][] = [
            [
                "should desugar past an unclosed quote",
                "$x.match(/'/) and $y",
                "Xx.match(/'/) && Xy",
            ],
            [
                "should desugar past an unclosed quote",
                "/* it's */ $x is 1",
                "/* it's */ Xx === 1",
            ],
            [
                "should not desugar template literal text",
                "$msg to `costs $x`",
                "Xmsg = `costs $x`",
            ],
            [
                "should desugar code in nested template literals",
                "`a ${`b ${$y is 1}`}`",
                "`a ${`b ${Xy === 1}`}`",
            ],
            [
                "should not end a template literal's code at a brace or quote inside it",
                "`${ {a: '}'}.a } ${$x}`",
                "`${ {a: '}'}.a } ${Xx}`",
            ],
            // SugarCube's desugarer (`src/markup/scripting.js` at ba17b12) ends a
            // template literal at its first unescaped backtick, so it doesn't
            // handle nested template literals or unterminated ones
            [
                "should desugar as SugarCube does",
                "`a ${`costs $x`}`",
                "`a ${`costs Xx`}`",
            ],
            ["should desugar as SugarCube does", "$x to `a $y", "Xx = `a Xy"],
            [
                "should desugar as SugarCube does",
                "$x to `$y is 1",
                "Xx = `$y === 1",
            ],
            ["should desugar as SugarCube does", "`a \\${$x}`", "`a \\${Xx}`"],
            [
                "should desugar an unterminated template literal without throwing",
                "`a ${$x is",
                "`a ${Xx ===",
            ],
            [
                "should desugar an unterminated template literal without throwing",
                "`a ${$x}",
                "`a ${Xx}",
            ],
            [
                "should desugar an unterminated template literal without throwing",
                "$x to `",
                "Xx = `",
            ],
        ];
        for (const [title, expression, desugared] of quotesAndTemplates) {
            it(`${title}: ${expression}`, () => {
                const result = uut.desugar(expression);

                expect(result.desugared).to.equal(desugared);
            });
        }
    });

    describe("is TwineScript", () => {
        // [what the expression is, expression, whether it's TwineScript]
        const testCases: [string, string, boolean][] = [
            ["a sigiled variable", "$bare_var", true],
            ["a story variable with a doubled sigil", "$$x", true],
            ["a bare word", "bareWord", false],
            ["several bare words", "bare word number 2", false],
            ["a complex expression", '$var to (17 + 23) - "text"', true],
            ["a bare word passed to a function", "random(bareWord)", false],
            [
                "a bare word passed to a constructor",
                "new Date(bareWord)",
                false,
            ],
            ["a variable passed to a constructor", "new Date($when)", true],
            [
                "a story-format function called with a variable",
                'either("A", $b)',
                true,
            ],
            [
                "a story-format function call in a comparison",
                'visited("X") > 1 ? "A" : "B"',
                true,
            ],
            ["a bare word as a shorthand property", "{a}", false],
            ["a variable as a shorthand property", "{$a}", true],
            ["a template literal", "$m to `it's ${$x to 1}` + 'a'", true],
            ["a template literal", "$m to `a`is $z", true],
            ["a template literal", "$m to `a ${$x} b`is 1", true],
            ["a template literal", "`a ${`b ${$y is 1}`}`", true],
            ["a template literal", "`${ {a: '}'}.a } ${$x}`", true],
            [
                "a bare word in a template literal's code",
                "`it's ${bareWord}`",
                false,
            ],
        ];
        for (const [what, expression, expected] of testCases) {
            it(`should return ${expected} for ${what}: ${expression}`, () => {
                const result = uut.isTwineScriptExpression(expression);

                expect(result).to.equal(expected);
            });
        }
    });

    describe("tokenize TwineScript", () => {
        // [what the expression has, expression, semantic tokens]
        const tokenCases: [string, string, string[]][] = [
            [
                "variable assignment",
                "$varbl to 'testy'",
                ["$varbl@13 variable", "to@20 operator", "'testy'@23 string"],
            ],
            [
                "equality operators",
                "(((1 eq 2) neq 3) is 4) isnot 5",
                [
                    "1@16 number",
                    "eq@18 operator",
                    "2@21 number",
                    "neq@24 operator",
                    "3@28 number",
                    "is@31 operator",
                    "4@34 number",
                    "isnot@37 operator",
                    "5@43 number",
                ],
            ],
            [
                "relational operators",
                "(((1 gt 2) gte 3) lt 4) lte 5",
                [
                    "1@16 number",
                    "gt@18 operator",
                    "2@21 number",
                    "gte@24 operator",
                    "3@28 number",
                    "lt@31 operator",
                    "4@34 number",
                    "lte@37 operator",
                    "5@41 number",
                ],
            ],
            [
                "logical operators",
                "(_varbl or false) and true",
                [
                    "_varbl@14 variable",
                    "or@21 operator",
                    "false@24 keyword",
                    "and@31 operator",
                    "true@35 keyword",
                ],
            ],
            [
                "unary operators",
                "not $varbl && def _var1 && ndef $var2",
                [
                    "not@13 operator",
                    "$varbl@17 variable",
                    "&&@24 operator",
                    "def@27 operator",
                    "_var1@31 variable",
                    "&&@37 operator",
                    "ndef@40 operator",
                    "$var2@45 variable",
                ],
            ],
        ];
        for (const [what, expression, expected] of tokenCases) {
            it(`should set semantic tokens for ${what}`, () => {
                const { tokens } = tokenize(expression);

                expect(tokens).to.eql(expected);
            });
        }

        // [title, expression, whether it's in a setter context, variables, properties]
        const labelCases: [string, string, boolean, string[], string[]][] = [
            [
                "should not mark a variable as assigned outside a setter context",
                "$varbl to 'testy'",
                false,
                [
                    '$varbl@1:0-6 assigned=false temporaryForm={"start":13,"end":14,"newText":"_"}',
                ],
                [],
            ],
            [
                "should mark a variable as assigned in a setter context",
                "$varbl to 'testy'",
                true,
                [
                    '$varbl@1:0-6 assigned=true temporaryForm={"start":13,"end":14,"newText":"_"}',
                ],
                [],
            ],
            [
                "should mark only the last property in a path as assigned",
                "$varbl['rootprop1'].rootprop2 to 'testy'",
                true,
                [
                    '$varbl@1:0-6 assigned=false temporaryForm={"start":13,"end":14,"newText":"_"}',
                ],
                [
                    'rootprop1@1:8-17 prefix="$varbl" assigned=false',
                    'rootprop2@1:20-29 prefix="$varbl.rootprop1" assigned=true',
                ],
            ],
        ];
        for (const [title, expression, isSetter, ...expected] of labelCases) {
            it(title, () => {
                const { variables, properties } = tokenize(
                    expression,
                    isSetter,
                );

                expect([variables, properties]).to.eql(expected);
            });
        }

        // [expression, message, underlined text]
        const errorCases: [string, string, string][] = [
            ["$var == ", "Incomplete expression after the operator '=='", "=="],
            // The error ends just after a sigil's replacement
            ["$a gt $b to 1", "Invalid assignment target", "$a"],
            // An operator that changed length comes before the error, so its end
            // shifts by a different amount from its start
            ["$aa gt 1 $bb", "Unexpected token '$bb'", "$bb"],
            // The error ends where a sigil's replacement starts
            ["($aa to 1", "Opening '(' is missing a matching ')'", "("],
            // Messages that quote sugar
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
        for (const [expression, message, expected] of errorCases) {
            it(`should name and underline what the author wrote in the error for \`${expression}\``, () => {
                const { error, underlined } = tokenize(expression);

                expect(error?.message).to.equal(message);
                expect(underlined).to.equal(expected);
            });
        }
    });
});
