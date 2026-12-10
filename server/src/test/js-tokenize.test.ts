import "mocha";
import { expect } from "chai";

import * as uut from "../js-tokenize";

describe("JS Tokenize", () => {
    for (const [text, values, complete] of [
        ["a + 1", ["a", "+", 1], true],
        ["a /* c */", ["a"], true],
        ['a + "b', ["a", "+"], false],
        ["a + `b${c", ["a", "+", "`", "b", "${", "c"], true],
    ] as const) {
        it(`should tokenize ${JSON.stringify(text)}, complete: ${complete}`, () => {
            const result = uut.tokenize(text);

            expect(result.tokens.map((t) => t.value ?? t.type.label)).to.eql(
                values,
            );
            expect(result.complete).to.equal(complete);
        });
    }
});
