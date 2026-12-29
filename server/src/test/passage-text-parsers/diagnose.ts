import { expect } from "chai";
import { Location, Range } from "vscode-languageserver";

import { DiagnosticCode } from "@tt3/shared";
import { StoryFormatParser } from "../../passage-text-parsers/types";
import { Index } from "../../project-index";
import { buildDocument } from "../builders";
import { describeError, describeRange } from "./describe-results";

/**
 * A symbol's contents and kind, then any other properties. If it has no
 * `range`, it's at 1:2-3:4 in the document or 5:6-7:8 in the other one.
 */
export type TestSymbol = [
    contents: string,
    kind: number,
    rest?: { range?: Range; [property: string]: unknown },
];

function locate(uri: string, range?: Range): Location {
    return Location.create(
        uri,
        range ??
            (uri === "fake-uri"
                ? Range.create(1, 2, 3, 4)
                : Range.create(5, 6, 7, 8)),
    );
}

/**
 * Generate a story format's diagnostics for the document `fake-uri`.
 *
 * @param parser Story format's parser.
 * @param project What's in the document and in `other-uri`, and a diagnostic
 * to disable from 0:1 to 6:1 in the document.
 * @returns The diagnostics as `describeError` describes them, then any related
 * information as ` (message@uri range)`.
 */
export function diagnose(
    parser: StoryFormatParser | undefined,
    {
        content,
        references = [],
        otherReferences = [],
        definitions = [],
        otherDefinitions = [],
        disabled,
    }: {
        content?: string;
        references?: TestSymbol[];
        otherReferences?: TestSymbol[];
        definitions?: TestSymbol[];
        otherDefinitions?: TestSymbol[];
        disabled?: DiagnosticCode;
    },
): string[] {
    const doc = buildDocument({ uri: "fake-uri", content });
    const index = new Index();
    for (const [uri, refs, defs] of [
        ["fake-uri", references, definitions],
        ["other-uri", otherReferences, otherDefinitions],
    ] as const) {
        index.setReferences(
            uri,
            refs.map(([contents, kind, { range, ...rest } = {}]) => ({
                contents,
                locations: [locate(uri, range)],
                kind,
                ...rest,
            })),
        );
        index.setDefinitions(
            uri,
            defs.map(([contents, kind, { range, ...rest } = {}]) => ({
                contents,
                location: locate(uri, range),
                kind,
                ...rest,
            })),
        );
    }
    if (disabled !== undefined) {
        index.setDisabledDiagnosticRanges("fake-uri", {
            [disabled]: [Range.create(0, 1, 6, 1)],
        });
    }

    const results = parser?.generateDiagnostics(doc, index);

    expect(results, "diagnostics").to.exist;
    return results!.map((d) => {
        // `describeError` leaves these out
        expect(d.source).to.equal("Twine");
        expect(d.data).to.be.undefined;
        const related = (d.relatedInformation ?? []).map(
            ({ message, location: { uri, range } }) =>
                ` (${message}@${uri} ${describeRange(range)})`,
        );
        return describeError(d) + related.join("");
    });
}
