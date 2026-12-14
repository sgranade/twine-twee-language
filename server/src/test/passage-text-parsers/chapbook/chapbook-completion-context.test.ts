import "mocha";
import { expect } from "chai";

import { buildDocument } from "../../builders";
import { buildInsertInfo } from "./inserts/insert-builders";
import { buildModifierInfo } from "./modifiers/modifier-builders";
import { ChapbookFunctionInfo } from "../../../passage-text-parsers/chapbook/types";
import * as uut from "../../../passage-text-parsers/chapbook/chapbook-completion-context";

// Passage header the classified text follows
const header = ":: Passage\n";

const functions: uut.ChapbookFunctions = {
    modifiers: [
        buildModifierInfo({ name: "if", match: /^if/i }),
        buildModifierInfo({ name: "after", match: /^after/i }),
    ],
    inserts: [
        buildInsertInfo({ name: "link to", match: /^link\s+to/i }),
        buildInsertInfo({ name: "ti", match: /^ti/i }),
    ],
};

/**
 * Classify the position marked by `|` in passage text.
 *
 * Offsets in the summary are relative to the start of the passage text.
 *
 * @param textWithCursor Passage text with `|` at the cursor.
 * @returns A one-line summary of the cursor's site.
 */
function classify(textWithCursor: string): string {
    const fullText = header + textWithCursor;
    const offset = fullText.indexOf("|");
    const doc = buildDocument({
        content: fullText.slice(0, offset) + fullText.slice(offset + 1),
    });
    const site = uut.classifyCompletionContext(
        doc,
        doc.positionAt(offset),
        { start: header.length, end: doc.getText().length },
        functions,
    );
    return summarize(site, doc.getText(), header.length);
}

function summarize(
    site: uut.CompletionSite,
    text: string,
    base: number,
): string {
    // The identifier's rest past the cursor, if any, follows a `|`
    const path = (p: uut.Path) => {
        const rest = text.slice(p.end, p.identifierEnd);
        return `"${p.text}${rest !== "" ? `|${rest}` : ""}"@${p.start - base}`;
    };
    // An argument's range with the quotes typed around it
    const argument = (a: uut.ArgumentText) =>
        `${a.hasOpeningQuote ? a.quote : ""}${a.start - base}-${a.end - base}` +
        `${a.hasClosingQuote ? a.quote : ""}`;
    const name = (f: ChapbookFunctionInfo) => f.name ?? "?";
    switch (site.kind) {
        case "none":
            return "none";
        case "vars":
            return `vars ${site.in} ${path(site.path)}`;
        case "modifier-name":
            return (
                `modifier-name ${site.start - base}-${site.end - base}` +
                (site.directlyAfterSemicolon ? " ;" : "")
            );
        case "modifier-argument":
            return (
                `modifier-argument ${name(site.modifier)}` +
                ` ${site.nameStart - base}-${site.end - base}` +
                ` ${argument(site.argument)} ${site.in} ${path(site.path)}`
            );
        case "insert-name":
            return (
                `insert-name ${site.start - base}-${site.end - base}` +
                (site.followedBy !== undefined ? ` ${site.followedBy}` : "") +
                (site.variablePath !== undefined
                    ? ` ${path(site.variablePath)}`
                    : "")
            );
        case "insert-argument":
            return (
                `insert-argument ${name(site.insert)}` +
                ` ${argument(site.argument)} ${site.in} ${path(site.path)}`
            );
        case "insert-property-name":
            return (
                `insert-property-name ${name(site.insert)}` +
                ` ${site.start - base}-${site.end - base}`
            );
        case "insert-property-value":
            return (
                `insert-property-value ${name(site.insert)} ${site.property}` +
                ` ${argument(site.argument)} ${site.in} ${path(site.path)}`
            );
    }
}

describe("Chapbook Completion Context", () => {
    // Each row is [text, summary]
    for (const [text, summary] of [
        // Vars section
        ["v|\n--\nContent", 'vars expression "v"@0'],
        ["a: 1\nb: var1.pr|op\n--\n", 'vars expression "var1.pr|op"@8'],
        ['v: "ab|\n--\n', 'vars string "ab"@4'],
        ["v: 'ab|\n--\n", 'vars string "ab"@4'],
        ["v: 'a' + b|\n--\n", 'vars expression "b"@9'],
        // Nowhere
        ["Plain te|xt", "none"],
        ["{ti} after|", "none"],
        ["[if x] after|", "none"],
        ["|[if x]", "none"],
        ["{unknown: va|}", "none"],
        // Modifier names
        ["[|", "modifier-name 1-1"],
        ["[ he|re ", "modifier-name 2-7"],
        ["[ he|re; not here ", "modifier-name 2-6"],
        ["[ he|re ] not here", "modifier-name 2-7"],
        ["[a;|", "modifier-name 3-3 ;"],
        ["[ not here; |here] not", "modifier-name 12-16"],
        ['[a "x;y";|', "modifier-name 9-9 ;"],
        // Modifier arguments
        ["[if x|", 'modifier-argument if 1-5 4-5 expression "x"@4'],
        ["[ i|f ", 'modifier-argument if 2-5 5-5 expression "i|f"@2'],
        [
            "[if var1.pr|op]",
            'modifier-argument if 1-13 4-13 expression "var1.pr|op"@4',
        ],
        ['[if x === "ab|', 'modifier-argument if 1-13 4-13 string "ab"@11'],
        ["[if x === 'ab|", 'modifier-argument if 1-13 4-13 string "ab"@11'],
        ["[if x === `ab|", 'modifier-argument if 1-13 4-13 string "ab"@11'],
        [
            '[if x === "a" + b|',
            'modifier-argument if 1-17 4-17 expression "b"@16',
        ],
        [
            "[after 'pl|ace']",
            "modifier-argument after 1-14 '8-13' string \"pl|ace\"@8",
        ],
        [
            "[if a; after |",
            'modifier-argument after 7-13 13-13 expression ""@13',
        ],
        // Insert names
        ["{|", 'insert-name 1-1 ""@1'],
        ["{t|e", 'insert-name 1-3 "t|e"@1'],
        ["{t|e nope", "insert-name 1-3"],
        ["{t|e nope}", "insert-name 1-8"],
        ["{t|e ,", "insert-name 1-4 ,"],
        ["{t|e: 'x'", "insert-name 1-3 :"],
        ["{$go|}", 'insert-name 1-4 "$go"@1'],
        ["{var1.o|", 'insert-name 1-7 "var1.o"@1'],
        ["{te| {x}", "insert-name 1-3"],
        // Insert first arguments
        ["{ti: |}", 'insert-argument ti 5-5 expression ""@5'],
        ["{ti: var1.|}", 'insert-argument ti 5-10 expression "var1."@5'],
        ["{ti: '|}", 'insert-argument ti \'6-6 string ""@6'],
        ["{ti: 'pl|ace' }", "insert-argument ti '6-11' string \"pl|ace\"@6"],
        ['{ti: "ab|', 'insert-argument ti "6-8 string "ab"@6'],
        ["{ti: 'a, b|', c: 1}", "insert-argument ti '6-10' string \"b\"@9"],
        ["{ti: pl|ace more", 'insert-argument ti 5-10 expression "pl|ace"@5'],
        ["{ti: x |}", 'insert-argument ti 5-6 expression ""@7'],
        [
            "{ti, p: 'a' |}",
            "insert-property-value ti p '9-10' expression \"\"@12",
        ],
        ["{link to: va|}", 'insert-argument link to 10-12 expression "va"@10'],
        // Insert property names
        ["{ti,| ", "insert-property-name ti 4-4"],
        ["{ti,| }", "insert-property-name ti 4-5"],
        ["{ti,| :", "insert-property-name ti 4-6"],
        ["{ti: 1, on|e: 2}", "insert-property-name ti 7-12"],
        // Insert property values
        [
            "{ti, one: |here,",
            'insert-property-value ti one 10-14 expression "|here"@10',
        ],
        [
            "{ti, one: '|here',",
            "insert-property-value ti one '11-15' string \"|here\"@11",
        ],
        [
            "{ti: 1, one: x.|}",
            'insert-property-value ti one 13-15 expression "x."@13',
        ],
    ] as const) {
        it(`should classify ${JSON.stringify(text)} as ${summary}`, () => {
            expect(classify(text)).to.equal(summary);
        });
    }
});
