import "mocha";
import { expect } from "chai";
import { Diagnostic, Position, Range, TextEdit } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { DiagnosticCodes } from "@tt3/shared";
import { updateProjectIndex, updateScriptFileIndex } from "../indexer";
import { ParseLevel } from "../parser-types";
import { Index } from "../project-index";
import { createDiagnostic } from "../diagnostics";
import { buildDocument } from "./builders";

import * as uut from "../code-actions";

describe("Code Actions", () => {
    /**
     * Index a Twee document and get the code actions for a diagnostic on
     * its second line, which is inside the document's first passage.
     */
    function actionsInTwee(
        text: string,
        code: string = DiagnosticCodes.MissingPassage,
        source = "Twine",
    ) {
        const index = new Index();
        const tw = buildDocument({ content: text });
        updateProjectIndex(tw, ParseLevel.Full, index);
        const diagnostic = Diagnostic.create(
            Range.create(1, 0, 1, 4),
            "error",
            undefined,
            code,
            source,
        );

        return uut.getCodeActionsAt(
            tw.uri,
            Position.create(1, 2),
            [diagnostic],
            index,
        );
    }

    describe("Passage Disabling Diagnostics", () => {
        it("should offer one action for a diagnostic in a Twee passage", () => {
            const result = actionsInTwee(":: passage\nSome text\n");

            expect(result.map((a) => a.title)).to.eql([
                "Disable `missing-passage` for this passage",
            ]);
        });

        it("should ignore non-Twine diagnostics", () => {
            const result = actionsInTwee(
                ":: passage\nSome text\n",
                DiagnosticCodes.MissingPassage,
                "other-source",
            );

            expect(result).to.be.empty;
        });

        it("should ignore diagnostics with unrecognized codes", () => {
            const result = actionsInTwee(
                ":: passage\nSome text\n",
                "fake-code",
            );

            expect(result).to.be.empty;
        });

        it("should create new passage tags if none exist", () => {
            const result = actionsInTwee(":: passage\nSome text\n");

            expect(result[0]?.edit?.changes?.["file:///story.tw"]).to.eql([
                TextEdit.insert(
                    Position.create(0, 10),
                    " [tt3-disable missing-passage]",
                ),
            ]);
        });

        it("should add passage tags if no disabling-specific ones exist", () => {
            const result = actionsInTwee(":: passage [first]\nSome text\n");

            expect(result[0]?.edit?.changes?.["file:///story.tw"]).to.eql([
                TextEdit.insert(
                    Position.create(0, 17),
                    " tt3-disable missing-passage",
                ),
            ]);
        });

        for (const tagList of ["[]", "[  ]"]) {
            it(`should add passage tags inside an empty tag list ${tagList}`, () => {
                const result = actionsInTwee(
                    `:: passage ${tagList} {"position":"1,2"}\nSome text\n`,
                );

                expect(result[0]?.edit?.changes?.["file:///story.tw"]).to.eql([
                    TextEdit.insert(
                        Position.create(0, 12),
                        "tt3-disable missing-passage",
                    ),
                ]);
            });
        }

        it("should add a diagnostic code tag if none exists", () => {
            const result = actionsInTwee(
                ":: passage [tt3-disable]\nSome text\n",
            );

            expect(result[0]?.edit?.changes?.["file:///story.tw"]).to.eql([
                TextEdit.insert(Position.create(0, 23), " missing-passage"),
            ]);
        });

        it("should append a diagnostic code to an existing diagnostic code tag", () => {
            const result = actionsInTwee(
                ":: passage [tt3-disable previous-code]\nSome text\n",
            );

            expect(result[0]?.edit?.changes?.["file:///story.tw"]).to.eql([
                TextEdit.insert(Position.create(0, 37), ",missing-passage"),
            ]);
        });

        it("should offer no actions for a diagnostic in a story script file", () => {
            const index = new Index();
            const script = buildDocument({
                languageId: "javascript",
                content: "State.variables.gold = 2;",
            });
            updateScriptFileIndex(
                script,
                "story-script",
                ParseLevel.Full,
                index,
            );
            const diagnostic = Diagnostic.create(
                Range.create(0, 0, 0, 5),
                "error",
                undefined,
                DiagnosticCodes.NotAvailableYet,
                "Twine",
            );

            const result = uut.getCodeActionsAt(
                script.uri,
                Position.create(0, 2),
                [diagnostic],
                index,
            );

            expect(result).to.be.empty;
        });
    });

    describe("Diagnostic Fixes", () => {
        // A diagnostic's fixes as titles of fixes that replace its first
        // four characters on the passage's second line, then the action
        // titles in order and the preferred one
        const fixCases: [
            { preferredFix?: string; otherFixes?: string[] },
            string[],
            string,
        ][] = [
            [
                { preferredFix: "Fix one", otherFixes: ["Fix two"] },
                [
                    "Fix one",
                    "Fix two",
                    "Disable `missing-passage` for this passage",
                ],
                "Fix one",
            ],
            [
                { otherFixes: ["Fix two"] },
                ["Fix two", "Disable `missing-passage` for this passage"],
                "Disable `missing-passage` for this passage",
            ],
            [
                {},
                ["Disable `missing-passage` for this passage"],
                "Disable `missing-passage` for this passage",
            ],
        ];
        for (const [fixes, titles, preferred] of fixCases) {
            it(`should order and prefer actions for fixes ${JSON.stringify(fixes)}`, () => {
                const index = new Index();
                const tw = buildDocument({
                    content: ":: Start\n$x is here\n",
                });
                updateProjectIndex(tw, ParseLevel.Full, index);
                const asFix = (title: string) => ({
                    title,
                    start: 9,
                    end: 13,
                    newText: "$y",
                });
                const diagnostic = createDiagnostic(
                    DiagnosticCodes.MissingPassage,
                    9,
                    13,
                    tw,
                    undefined,
                    {
                        preferredFix:
                            fixes.preferredFix === undefined
                                ? undefined
                                : asFix(fixes.preferredFix),
                        otherFixes: fixes.otherFixes?.map(asFix),
                    },
                );

                const result = uut.getCodeActionsAt(
                    tw.uri,
                    Position.create(1, 2),
                    [diagnostic],
                    index,
                );

                expect(result.map((a) => a.title)).to.eql(titles);
                expect(
                    result.filter((a) => a.isPreferred).map((a) => a.title),
                ).to.eql([preferred]);
            });
        }
    });

    describe("Deprecated API Fixes", () => {
        const storyData =
            ':: StoryData\n{"ifid": "x", "format": "SugarCube", "format-version": "2.37.0"}\n\n';

        // Code actions for each deprecated diagnostic a document gets,
        // with the text the fix action's edit produces, if any
        function fixesFor(doc: TextDocument, index: Index) {
            return index
                .getParseErrors(doc.uri)
                .filter(
                    (d) =>
                        d.code === DiagnosticCodes.Deprecated ||
                        d.code === DiagnosticCodes.Removed,
                )
                .map((d) => {
                    const actions = uut.getCodeActionsAt(
                        doc.uri,
                        d.range.start,
                        [d],
                        index,
                    );
                    const fix = actions.find(
                        (a) => !a.title.startsWith("Disable"),
                    );
                    const edits = fix?.edit?.changes?.[doc.uri];
                    return {
                        titles: actions.map((a) => a.title),
                        preferred: actions
                            .filter((a) => a.isPreferred)
                            .map((a) => a.title),
                        fixed: edits
                            ? TextDocument.applyEdits(doc, edits)
                            : undefined,
                    };
                });
        }

        function fixesInTwee(passageText: string) {
            const index = new Index();
            const tw = buildDocument({
                content: `${storyData}:: Start\n${passageText}\n`,
            });
            // Index twice so the passage is parsed with the story format
            updateProjectIndex(tw, ParseLevel.Full, index);
            updateProjectIndex(tw, ParseLevel.Full, index);
            return fixesFor(tw, index);
        }

        it("should offer a replacement alongside the disable action in a passage", () => {
            const result = fixesInTwee("<<run Save.slots.save(0)>>");

            expect(result.map((r) => r.titles)).to.eql([
                [
                    "Replace `Save.slots.save` with `Save.browser.slot.save`",
                    "Disable `deprecated` for this passage",
                ],
            ]);
        });

        it("should prefer the replacement over the disable action", () => {
            const result = fixesInTwee("<<run Save.slots.save(0)>>");

            expect(result.map((r) => r.preferred)).to.eql([
                ["Replace `Save.slots.save` with `Save.browser.slot.save`"],
            ]);
        });

        it("should replace the deprecated path in a passage", () => {
            const result = fixesInTwee("<<run Save.slots.save(0)>>");

            expect(result.map((r) => r.fixed)).to.eql([
                `${storyData}:: Start\n<<run Save.browser.slot.save(0)>>\n`,
            ]);
        });

        it("should replace the deprecated path after desugared text", () => {
            const result = fixesInTwee(
                "<<set $x to $y and Save.slots.save(0)>>",
            );

            expect(result.map((r) => r.fixed)).to.eql([
                `${storyData}:: Start\n<<set $x to $y and Save.browser.slot.save(0)>>\n`,
            ]);
        });

        it("should replace a read of a setting whose drop-in reads the same value", () => {
            const result = fixesInTwee("<<set _n to Config.saves.slots + 1>>");

            expect(result).to.eql([
                {
                    titles: [
                        "Replace `Config.saves.slots` with `Config.saves.maxSlotSaves`",
                        "Disable `removed` for this passage",
                    ],
                    preferred: [
                        "Replace `Config.saves.slots` with `Config.saves.maxSlotSaves`",
                    ],
                    fixed: `${storyData}:: Start\n<<set _n to Config.saves.maxSlotSaves + 1>>\n`,
                },
            ]);
        });

        it("should prefer replacing $args with _args in a widget body", () => {
            const result = fixesInTwee(
                '<<widget "w">><<print $args[0]>><</widget>>',
            );

            expect(result).to.eql([
                {
                    titles: [
                        "Replace `$args` with `_args`",
                        "Disable `deprecated` for this passage",
                    ],
                    preferred: ["Replace `$args` with `_args`"],
                    fixed: `${storyData}:: Start\n<<widget "w">><<print _args[0]>><</widget>>\n`,
                },
            ]);
        });

        it("should replace state-root forms of $args with their _args forms in a widget body", () => {
            const result = fixesInTwee(
                '<<widget "w">><<run State.variables.args[0]; variables().args; State.getVar("$args"); State.variables?.args>><</widget>>',
            );

            expect(result.map((r) => r.fixed)).to.eql([
                `${storyData}:: Start\n<<widget "w">><<run State.temporary.args[0]; variables().args; State.getVar("$args"); State.variables?.args>><</widget>>\n`,
                `${storyData}:: Start\n<<widget "w">><<run State.variables.args[0]; temporary().args; State.getVar("$args"); State.variables?.args>><</widget>>\n`,
                `${storyData}:: Start\n<<widget "w">><<run State.variables.args[0]; variables().args; State.getVar("_args"); State.variables?.args>><</widget>>\n`,
                `${storyData}:: Start\n<<widget "w">><<run State.variables.args[0]; variables().args; State.getVar("$args"); State.temporary?.args>><</widget>>\n`,
            ]);
        });

        it("should offer only the disable action for a deprecated API with no drop-in", () => {
            const result = fixesInTwee("<<run Save.slots.load(0)>>");

            expect(result.map((r) => r.titles)).to.eql([
                ["Disable `deprecated` for this passage"],
            ]);
        });

        it("should prefer the disable action for a deprecated API with no drop-in", () => {
            const result = fixesInTwee("<<run Save.slots.load(0)>>");

            expect(result.map((r) => r.preferred)).to.eql([
                ["Disable `deprecated` for this passage"],
            ]);
        });

        it("should replace the deprecated path in a story script file", () => {
            const index = new Index();
            const tw = buildDocument({
                content: `${storyData}:: Start\nHi\n`,
            });
            const script = buildDocument({
                uri: "file:///s.js",
                languageId: "javascript",
                content: "Save.slots.save(1);",
            });
            updateProjectIndex(tw, ParseLevel.Full, index);
            updateScriptFileIndex(
                script,
                "story-script",
                ParseLevel.Full,
                index,
            );

            expect(fixesFor(script, index)).to.eql([
                {
                    titles: [
                        "Replace `Save.slots.save` with `Save.browser.slot.save`",
                    ],
                    preferred: [
                        "Replace `Save.slots.save` with `Save.browser.slot.save`",
                    ],
                    fixed: "Save.browser.slot.save(1);",
                },
            ]);
        });
    });
});
