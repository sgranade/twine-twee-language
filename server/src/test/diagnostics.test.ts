import "mocha";
import { expect } from "chai";

import {
    DiagnosticSeverity,
    DiagnosticTag,
    Location,
    Range,
} from "vscode-languageserver";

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
        it("should make deprecated-api a Warning tagged deprecated", () => {
            const doc = buildDocument({ content: "UI.jumpto()" });

            const result = uut.createDiagnostic("deprecated-api", 3, 9, doc);

            expect(result.severity).to.eql(DiagnosticSeverity.Warning);
            expect(result.tags).to.eql([DiagnosticTag.Deprecated]);
        });

        it("should make deprecated-api-removed an untagged Error", () => {
            const doc = buildDocument({ content: "Config.saves.slots" });

            const result = uut.createDiagnostic(
                "deprecated-api-removed",
                13,
                18,
                doc,
            );

            expect(result.severity).to.eql(DiagnosticSeverity.Error);
            expect(result).not.to.have.property("tags");
        });

        it("should leave tags off diagnostics whose code has none", () => {
            const doc = buildDocument({ content: "UI.jumpto()" });

            const result = uut.createDiagnostic("api-not-available", 3, 9, doc);

            expect(result).not.to.have.property("tags");
        });
    });
});
