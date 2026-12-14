import "mocha";
import { expect } from "chai";
import {
    DiagnosticSeverity,
    DiagnosticTag,
    Location,
    Range,
} from "vscode-languageserver";

import { DiagnosticCode } from "@tt3/shared";
import { Label } from "../types";

import { buildDocument } from "./builders";
import * as uut from "../diagnostics";

describe("Diagnostics", () => {
    describe("Disabling", () => {
        it("should return disabled diagnostics from tag labels", () => {
            const tags: Label[] = [
                {
                    contents: "tt3-disable",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 1, 1, 11),
                    ),
                },
                {
                    contents:
                        "incorrect-javascript,missing-passage,incorrect-javascript",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 13, 1, 70),
                    ),
                },
            ];

            const [disabledCodes, _] =
                uut.disabledDiagnosticsFromPassageTagLabels(tags);

            expect(disabledCodes).to.eql(
                new Set(["incorrect-javascript", "missing-passage"]),
            );
        });

        it("should return unrecognized diagnostics from tag labels", () => {
            const tags: Label[] = [
                {
                    contents: "tt3-disable",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 1, 1, 11),
                    ),
                },
                {
                    contents: "incorrect-javascript,nope,missing-passage",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 13, 1, 59),
                    ),
                },
            ];

            const [disabledCodes, badCodes] =
                uut.disabledDiagnosticsFromPassageTagLabels(tags);

            expect(disabledCodes).to.eql(
                new Set(["incorrect-javascript", "missing-passage"]),
            );
            expect(badCodes).to.eql([
                {
                    contents: "nope",
                    location: Location.create(
                        "fake-uri",
                        Range.create(1, 34, 1, 38),
                    ),
                },
            ]);
        });
    });

    describe("Creating", () => {
        const cases: [
            DiagnosticCode,
            string,
            DiagnosticSeverity,
            DiagnosticTag[] | undefined,
        ][] = [
            [
                "deprecated",
                "a Warning tagged deprecated",
                DiagnosticSeverity.Warning,
                [DiagnosticTag.Deprecated],
            ],
            [
                "removed",
                "an untagged Error",
                DiagnosticSeverity.Error,
                undefined,
            ],
            [
                "not-available-yet",
                "an untagged Error",
                DiagnosticSeverity.Error,
                undefined,
            ],
            [
                "ignored-in-this-version",
                "an untagged Warning",
                DiagnosticSeverity.Warning,
                undefined,
            ],
        ];
        for (const [code, description, severity, tags] of cases) {
            it(`should make ${code} ${description}`, () => {
                const doc = buildDocument({ content: "UI.jumpto()" });

                const result = uut.createDiagnostic(code, 3, 9, doc);

                expect(result.severity).to.eql(severity);
                if (tags) {
                    expect(result.tags).to.eql(tags);
                } else {
                    expect(result).not.to.have.property("tags");
                }
            });
        }
    });
});
