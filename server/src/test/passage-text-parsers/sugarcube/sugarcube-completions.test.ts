import "mocha";
import { expect } from "chai";
import {
    CompletionItemKind,
    CompletionList,
    Location,
    Position,
    Range,
    TextEdit,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { updateProjectIndex } from "../../../indexer";
import { ParseLevel } from "../../../parser-types";
import { Index } from "../../../project-index";
import { MacroInfo } from "../../../passage-text-parsers/sugarcube/macros";
import { OSugarCubeSymbolKind } from "../../../passage-text-parsers/sugarcube/types";
import { buildPassage } from "../../builders";
import {
    buildMacroInfo,
    buildMacroInfoWithArgs,
} from "./macros/macro-builders";

import * as uut from "../../../passage-text-parsers/sugarcube";

/**
 * Completions at the `|` in a passage w/SugarCube's macros.
 *
 * Another file sets `$x`, `$gold`, `$player.name`, `_tmpOther`, and
 * `setup.difficulty`, and adds the templates `yolo` and `yodel`, the audio
 * track `bgm`, the audio group `:ui` and the playlist `pl`.
 *
 * @param textWithCursor Document text with `|` at the cursor. A `:: Passage`
 * header goes before it unless it starts with `::`.
 * @param formatVersion SugarCube version.
 * @returns The passage's document and the completions list, if there is one.
 */
function completionListAt(
    textWithCursor: string,
    formatVersion: string | undefined,
): { doc: TextDocument; list: CompletionList | null | undefined } {
    const fullText = textWithCursor.startsWith("::")
        ? textWithCursor
        : `:: Passage\n${textWithCursor}`;
    const offset = fullText.indexOf("|");
    const doc = TextDocument.create(
        "file:///passage.tw",
        "twee3",
        0,
        fullText.slice(0, offset) + fullText.slice(offset + 1),
    );
    const storyData = JSON.stringify({
        ifid: "ifid",
        format: "SugarCube",
        "format-version": formatVersion,
    });
    const story = TextDocument.create(
        "file:///story.tw",
        "twee3",
        0,
        `:: StoryData\n${storyData}\n\n` +
            ":: StoryInit\n<<set $x to 1>><<set $gold to 0>>" +
            '<<set $player to {}>><<set $player.name to "Pat">>\n\n' +
            ":: Other\n<<set _tmpOther to 1>><<set setup.difficulty to 1>>\n\n" +
            ':: Audio\n<<cacheaudio "bgm" "a.mp3">>' +
            '<<createaudiogroup ":ui">><<track "bgm">><</createaudiogroup>>' +
            '<<createplaylist "pl">><<track "bgm">><</createplaylist>>\n\n' +
            ':: Templates [script]\nTemplate.add(["yolo", "yodel"], "YO");\n',
    );
    const index = new Index();
    updateProjectIndex(story, ParseLevel.Full, index);
    updateProjectIndex(doc, ParseLevel.Full, index);
    const list = uut
        .getSugarCubeParser(formatVersion)
        ?.generateCompletions(doc, doc.positionAt(offset), [], index);
    return { doc, list };
}

/**
 * Completions at the `|` in a passage.
 *
 * @param textWithCursor Document text with `|` at the cursor.
 * @param formatVersion SugarCube version.
 * @returns The completions, or undefined if there are none.
 */
function completionsAt(
    textWithCursor: string,
    formatVersion: string | undefined,
): [string, CompletionItemKind | undefined][] | undefined {
    return completionListAt(textWithCursor, formatVersion).list?.items.map(
        (item) => [item.label, item.kind],
    );
}

/**
 * Document text after accepting a completion at the `|`.
 *
 * @param textWithCursor Document text with `|` at the cursor.
 * @param label Label of the completion to accept.
 * @param formatVersion SugarCube version.
 * @returns The document text, without any header `completionListAt` added,
 * or undefined if there's no completion with that label.
 */
function textAfterCompleting(
    textWithCursor: string,
    label: string,
    formatVersion: string | undefined,
): string | undefined {
    const { doc, list } = completionListAt(textWithCursor, formatVersion);
    const item = list?.items.find((i) => i.label === label);
    const range = list?.itemDefaults?.editRange;
    if (item === undefined || range === undefined || !Range.is(range))
        return undefined;
    const completed = TextDocument.applyEdits(doc, [
        TextEdit.replace(range, item.textEditText ?? item.label),
    ]);
    // Leave out the header `completionListAt` added
    return textWithCursor.startsWith("::")
        ? completed
        : completed.slice(completed.indexOf("\n") + 1);
}

/**
 * Labels of the completions at the `|` in a passage.
 *
 * @param textWithCursor Document text with `|` at the cursor.
 * @param formatVersion SugarCube version.
 * @returns The labels, or undefined if there are no completions.
 */
function completionLabelsAt(
    textWithCursor: string,
    formatVersion: string | undefined,
): string[] | undefined {
    return completionsAt(textWithCursor, formatVersion)?.map(
        ([label]) => label,
    );
}

// What an audio selector offers in the test project
const audioSelectorLabels = [
    "bgm",
    ":ui",
    ":all",
    ":looped",
    ":muted",
    ":paused",
    ":playing",
    ":stopped",
    ":not(",
];

describe("SugarCube Completions", () => {
    describe("Variables", () => {
        it("should suggest variables after a $", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nIt's a $_v\n",
            );
            const position = Position.create(1, 10);
            const index = new Index();
            index.setReferences("other-uri", [
                {
                    contents: "$_var1",
                    locations: [
                        Location.create("other-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
                {
                    contents: "_var2",
                    locations: [
                        Location.create("other-uri", Range.create(5, 6, 7, 8)),
                    ],
                    kind: OSugarCubeSymbolKind.Variable,
                },
                {
                    contents: "$_var_3",
                    locations: [
                        Location.create(
                            "other-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items.length).to.equal(2);
            expect(results?.items[0]?.label).to.eql("$_var1");
            expect(results?.items[1]?.label).to.eql("$_var_3");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 7, 1, 10),
            );
        });

        it("should suggest variables after a $$ in TwineScript", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\n<<set $$",
            );
            const position = Position.create(1, 8);
            const index = new Index();
            index.setReferences("other-uri", [
                {
                    contents: "$$var1",
                    locations: [
                        Location.create("other-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
                {
                    contents: "$var2",
                    locations: [
                        Location.create("other-uri", Range.create(5, 6, 7, 8)),
                    ],
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items.map((i) => i.label)).to.eql(["$$var1"]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 6, 1, 8),
            );
        });

        it("should suggest variables after a _", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nIt's a _$v\n",
            );
            const position = Position.create(1, 10);
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "$var1",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Variable,
                },
                {
                    contents: "_$var2",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                    ],
                    kind: OSugarCubeSymbolKind.VariableSet,
                },
                {
                    contents: "_$var3",
                    locations: [
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: OSugarCubeSymbolKind.Variable,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items.length).to.equal(2);
            expect(results?.items[0]?.label).to.eql("_$var2");
            expect(results?.items[1]?.label).to.eql("_$var3");
        });

        it("should suggest SugarCube built-in objects in a macro even with an empty index", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nIt's a << set\n",
            );
            const position = Position.create(1, 13);
            const index = new Index();
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items?.map((item) => item.label)).to.eql([
                "setPageElement", // We get the API function as well
                "setup",
                "settings",
            ]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 10, 1, 13),
            );
        });

        // If a row's [text, labels] then it's at SugarCube v2.37.3.
        // If it's [text, labels, version], then it's at that version, or unknwon
        // if version is `undefined`
        for (const row of [
            // Not the reference being typed
            ["$go|", ["$gold"]],
            ["<<= _t|", ["_tmpOther"]],
            ["$player.na|", ["name"]],
            ["$xy|z", []],
            ["<<= $player.na|", ["name"]],
            // A name referenced elsewhere stays
            ["<<= $go>> <<= $go|", ["$gold", "$go"]],
            ["<<= $go| $go", ["$gold", "$go"]],
            ["$player.na <<= $player.na|", ["name", "na"]],
            // Through a state root, without the sigil
            ["<<= State.variables.|", ["x", "gold", "player"]],
            ["<<= State.variables.go|", ["gold"]],
            ["<<= State.variables.player.|", ["name"]],
            ["<<= State.temporary.|", ["tmpOther"]],
            ["<<= variables().go|", ["gold"]],
            ["<<= temporary().|", ["tmpOther"]],
            ["<<= SugarCube.State.variables.go|", ["gold"]],
            ["<<= window.SugarCube.State.variables.go|", ["gold"]],
            ["<<= SugarCube.setup.d|", ["difficulty"]],
            ["<<= setup.d|", ["difficulty"]],
            // Not a state root
            ["<<= State.v|", ["State.variables"]],
            // Widget special variables, only inside a widget
            ['<<widget "w">><<= _ar|', ["_args"]],
            ['<<widget "w" container>><<= _co|', ["_contents"]],
            ['<<widget "w">><<= _co|', []],
            ["<<= _ar|", []],
            ['<<widget "w">><</widget>><<= _ar|', []],
            ['<<widget "w">>_ar|', ["_args"]],
            ['<<widget "w">>\nText\n<<= _ar|', ["_args"]],
            ['<<widget "w">><<= State.temporary.ar|', ["args"]],
            [
                '<<widget "w" container>><<= temporary().|',
                ["args", "contents", "tmpOther"],
            ],
            // `_args` and `_contents` arrived, and `$args` was deprecated, in
            // 2.36.0
            ['<<widget "w">><<= $ar|', []],
            ['<<widget "w">><<= $ar|', ["$args"], "2.35.0"],
            ['<<widget "w">><<= _ar|', [], "2.35.0"],
            ['<<widget "w">><<= _ar|', ["_args"], "2.36.0"],
            ['<<widget "w">><<= State.variables.ar|', ["args"], "2.35.0"],
            ['<<widget "w">><<= $ar|', ["$args"], undefined],
            ['<<widget "w">><<= _ar|', ["_args"], undefined],
            // Templates, from 2.29.0
            ["?yo|", ["yolo", "yodel"]],
            // The client filters them
            ["?yol|", ["yolo", "yodel"]],
            ["Really?|", ["yolo", "yodel"]],
            ["?yo|", [], "2.28.0"],
            ["?yo|", ["yolo", "yodel"], undefined],
            ["[[?yo|", []],
            ["/* ?yo| */", []],
            // Audio IDs. A selector also offers the reserved groups and
            // `:not(`, and the client filters them.
            ['<<audio "b|', audioSelectorLabels],
            ['<<audio "|', audioSelectorLabels],
            ['<<audio ":ui:not(b|', audioSelectorLabels],
            ['<<audio "bgm :u|i" play>>', audioSelectorLabels],
            ['<<createplaylist "x">><<track "|', ["bgm"]],
            ['<<playlist "|', ["pl"]],
            ["<<removeplaylist '|", ["pl"]],
            ['<<removeaudiogroup "|', [":ui"]],
            // Not where an ID is defined, or in an action
            ['<<cacheaudio "|', []],
            ['<<audio "bgm" "|', []],
        ] as const) {
            const [text, labels] = row;
            const version = row.length === 3 ? row[2] : "2.37.3";
            it(`should suggest ${labels.join(", ") || "nothing"} at ${JSON.stringify(text)} in ${version ?? "an unknown version"}`, () => {
                expect(completionLabelsAt(text, version) ?? []).to.have.members(
                    labels,
                );
            });
        }

        // Each row is [text, label, kind, completed text], at SugarCube
        // 2.37.3, or with a version after them
        for (const row of [
            ["$go|", "$gold", "Variable", "$gold"],
            ["$player.na|", "name", "Property", "$player.name"],
            ["Say ?yo|l there", "yolo", "Constant", "Say ?yolo there"],
            ["?yo|-ho", "yolo", "Constant", "?yolo"],
            [
                '<<audio "b|gm" play>>',
                "bgm",
                "Constant",
                '<<audio "bgm" play>>',
            ],
            ['<<audio ":ui:not(b|', "bgm", "Constant", '<<audio ":ui:not(bgm'],
            [
                '<<audio "bgm :u|i:all">>',
                ":ui",
                "Constant",
                '<<audio "bgm :ui:all">>',
            ],
            ['<<audio ":ui:|', ":not(", "Keyword", '<<audio ":ui:not('],
            ["<<audio b|", "bgm", "Constant", "<<audio bgm"],
            ["<<playlist p|l play>>", "pl", "Constant", "<<playlist pl play>>"],
            [
                "<<= State.variables.go|",
                "gold",
                "Variable",
                "<<= State.variables.gold",
            ],
            [
                "<<= variables().player.|",
                "name",
                "Property",
                "<<= variables().player.name",
            ],
            [
                "<<= SugarCube.setup.d|",
                "difficulty",
                "Property",
                "<<= SugarCube.setup.difficulty",
            ],
            [
                '<<widget "w">><<= _ar|',
                "_args",
                "Variable",
                '<<widget "w">><<= _args',
            ],
            // The whole identifier at the cursor is replaced
            ["<<= Sa|ve.browser>>", "Save", "Module", "<<= Save.browser>>"],
            [
                "<<= Save.b|rowser>>",
                "Save.browser",
                "Module",
                "<<= Save.browser>>",
            ],
            ["<<= Sa|", "Save", "Module", "<<= Save"],
            [
                "<<= Save.|browser>>",
                "Save.browser",
                "Module",
                "<<= Save.browser>>",
            ],
            ["$go|ld", "$gold", "Variable", "$gold"],
            ["<<= $go|ld>>", "$gold", "Variable", "<<= $gold>>"],
            ["$player.na|me.", "name", "Property", "$player.name."],
            [
                "<<= State.variables.go|ld>>",
                "gold",
                "Variable",
                "<<= State.variables.gold>>",
            ],
            // In script code
            [
                ":: S [script]\nState.variables.go|",
                "gold",
                "Variable",
                ":: S [script]\nState.variables.gold",
            ],
            [
                ":: S [script]\nprer|",
                "prerender",
                "Variable",
                ":: S [script]\nprerender",
                "2.30.0",
            ],
            [
                ":: S [script]\nJSON.re|",
                "JSON.reviveWrapper",
                "Method",
                ":: S [script]\nJSON.reviveWrapper",
                "2.36.0",
            ],
        ] as const) {
            const [text, label, kindName, completed] = row;
            const version = row.length === 5 ? row[4] : "2.37.3";
            it(`should complete ${JSON.stringify(text)} to ${JSON.stringify(completed)} with a ${kindName} in ${version}`, () => {
                expect(completionsAt(text, version)).to.deep.include([
                    label,
                    CompletionItemKind[kindName],
                ]);
                expect(textAfterCompleting(text, label, version)).to.equal(
                    completed,
                );
            });
        }

        it("should suggest properties that follow a sigiled variable", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\n$var_1.",
            );
            const position = Position.create(1, 7);
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "$var_1",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Variable,
                },
                {
                    contents: "_nope.prop",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
                {
                    contents: "$var_1.otherprop",
                    locations: [
                        Location.create(
                            "fake-uri",
                            Range.create(9, 10, 11, 12),
                        ),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
                {
                    contents: "$var_1.anotherprop",
                    locations: [
                        Location.create(
                            "fake-uri",
                            Range.create(13, 14, 15, 16),
                        ),
                    ],
                    kind: OSugarCubeSymbolKind.PropertySet,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items.length).to.equal(2);
            expect(results?.items[0]?.label).to.eql("anotherprop");
            expect(results?.items[1]?.label).to.eql("otherprop");
        });

        it("should suggest properties that follow a built-in SugarCube object", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\n<< setup.d",
            );
            const position = Position.create(1, 10);
            const index = new Index();
            index.setReferences("fake-uri", [
                {
                    contents: "setup.abc",
                    locations: [
                        Location.create("fake-uri", Range.create(1, 2, 3, 4)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
                {
                    contents: "setup.def",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 7, 8)),
                    ],
                    kind: OSugarCubeSymbolKind.Property,
                },
                {
                    contents: "setup.def.dark",
                    locations: [
                        Location.create("fake-uri", Range.create(5, 6, 9, 10)),
                    ],
                    kind: OSugarCubeSymbolKind.PropertySet,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined);

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items.map((item) => item.label)).to.eql(["def"]);
        });
    });

    describe("Macros", () => {
        it("should suggest macro names after a <<", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nLet's try <<te",
            );
            const position = Position.create(1, 12);
            const index = new Index();
            const macro = buildMacroInfo({ name: "testy" });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items[0].label).to.eql("testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 12, 1, 14),
            );
        });

        it("should suggest defined macros (widgets) after a <<", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nLet's try <<te",
            );
            const position = Position.create(1, 12);
            const index = new Index();
            index.setDefinitions("other-uri", [
                {
                    contents: "testy",
                    location: Location.create(
                        "other-uri",
                        Range.create(5, 6, 7, 8),
                    ),
                    kind: OSugarCubeSymbolKind.KnownMacro,
                },
            ]);
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return {};
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items[0].label).to.eql("testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 12, 1, 14),
            );
        });

        it("should suggest macro names after a << with no duplication between known macros and widgets", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nLet's try <<te",
            );
            const position = Position.create(1, 12);
            const index = new Index();
            index.setDefinitions("other-uri", [
                {
                    contents: "testy",
                    location: Location.create(
                        "other-uri",
                        Range.create(5, 6, 7, 8),
                    ),
                    kind: OSugarCubeSymbolKind.KnownMacro,
                },
            ]);
            const macro = buildMacroInfo({ name: "testy" });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0].label).to.eql("testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 12, 1, 14),
            );
        });

        it("should only replace macro names after a << up to any space or non-word character", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nLet's try <<te>>",
            );
            const position = Position.create(1, 12);
            const index = new Index();
            const macro = buildMacroInfo({ name: "testy" });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items[0].label).to.eql("testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 12, 1, 14),
            );
        });

        it("should include a tab stop and closing container macro after a << with no other text and no arguments", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nLet's try <<te",
            );
            const position = Position.create(1, 14);
            const index = new Index();
            const macro = buildMacroInfo({ name: "testy", container: true });
            macro.arguments = undefined;
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items[0].label).to.eql("testy");
            expect(results?.items[0].textEdit).to.eql(
                TextEdit.replace(
                    Range.create(1, 12, 1, 14),
                    "testy>>${0}<</testy>>",
                ),
            );
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 12, 1, 14),
            );
        });

        it("should include a tab stop inside the opening macro and a closing container macro after a << with no other text for macros with boolean true arguments", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nLet's try <<te",
            );
            const position = Position.create(1, 14);
            const index = new Index();
            const macro = buildMacroInfo({ name: "testy", container: true });
            macro.arguments = true;
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items[0].label).to.eql("testy");
            expect(results?.items[0].textEdit).to.eql(
                TextEdit.replace(
                    Range.create(1, 12, 1, 14),
                    "testy ${0}>><</testy>>",
                ),
            );
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 12, 1, 14),
            );
        });

        it("should include a tab stop inside the opening macro and a closing container macro after a << with no other text for macros with string array arguments", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nLet's try <<te",
            );
            const position = Position.create(1, 14);
            const index = new Index();
            const macro = buildMacroInfo({ name: "testy", container: true });
            macro.arguments = ["text"];
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items[0].label).to.eql("testy");
            expect(results?.items[0].textEdit).to.eql(
                TextEdit.replace(
                    Range.create(1, 12, 1, 14),
                    "testy ${0}>><</testy>>",
                ),
            );
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 12, 1, 14),
            );
        });

        it("should include closing container macro names and a tab stop after a << with no other text before a >>", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nLet's try <<te  >>",
            );
            const position = Position.create(1, 14);
            const index = new Index();
            const macro = buildMacroInfo({ name: "testy", container: true });
            macro.arguments = false;
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items[0].label).to.eql("testy");
            expect(results?.items[0].textEdit).to.eql(
                TextEdit.replace(
                    Range.create(1, 12, 1, 18),
                    "testy>>${0}<</testy>>",
                ),
            );
        });

        it("should include closing container macro names and a tab stop after a << with following text but no >>", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nLet's try <<te other stuff",
            );
            const position = Position.create(1, 14);
            const index = new Index();
            const macro = buildMacroInfo({ name: "testy", container: true });
            macro.arguments = undefined;
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items[0].label).to.eql("testy");
            expect(results?.items[0].textEdit).to.eql(
                TextEdit.replace(
                    Range.create(1, 12, 1, 14),
                    "testy>>${0}<</testy>>",
                ),
            );
        });

        it("should include no closing container macro after a << with following text and a >>", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nLet's try <<te other arguments>> stuff",
            );
            const position = Position.create(1, 14);
            const index = new Index();
            const macro = buildMacroInfo({ name: "testy", container: true });
            macro.arguments = false;
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items[0].label).to.eql("testy");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 12, 1, 14),
            );
        });

        it("should include closing macros for container macros after a >>", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\nLet's try <<other>> <<testy fooble nope>>",
            );
            const position = Position.create(1, 41);
            const index = new Index();
            const macro = buildMacroInfo({ name: "testy", container: true });
            const parser = uut.getSugarCubeParser(undefined, {
                allMacros: () => {
                    return { testy: macro };
                },
                allMacroEnums: () => {
                    return {};
                },
            });

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items[0].label).to.eql("<</testy>>");
        });

        // Each row is [text, labels], at SugarCube 2.37.3, or
        // [text, labels, version]
        for (const row of [
            ["<<if $x>>|", ["<</if>>"]],
            ['<<link "go">>|', ["<</link>>"]],
            // Only after an opening container macro
            ["<<set $x to 1>>|", undefined],
            ["<<if $x>><</if>>|", undefined],
            ["<<if $x>><<endif>>|", undefined],
            // Child macros only inside an open parent
            ["<<els|", undefined],
            ["<<if true>><<els|", ["elseif", "else"]],
            ["<<cas|", undefined],
            ["<<switch $x>><<cas|", ["case"]],
            ["<<opt|", undefined],
            ["<<if true>><</if>><<els|", undefined],
            ["<<if true>><<endif>><<els|", undefined],
            ["<<for _i to 0; _i lt 3; _i++>><<bre|", ["break"]],
            ["<<bre|", undefined],
            ["<<createplaylist 'p'>><<tra|", ["track"]],
            ["<<if true>>\ntext\n<<els|", ["elseif", "else"]],
            ['<<if true>><<link "go">><<els|', ["elseif", "else"]],
            // Open containers' names after `<</`, innermost first
            ["<<if true>>x<</|", ["if"]],
            ["<<if true>><<for _i range 3>>x<</|", ["for", "if"]],
            ["<<if true>>x<</i|", ["if"]],
            ["<</|", undefined],
            ['<<widget "w">>x<</|', ["widget"]],
            ["<<if true>>\nx\n<</|", ["if"]],
            ["<<if true>><<if false>>x<</|", ["if"]],
            ["<<if true>><</if>>x<</|", undefined],
            // Only `<</script>>` closes anything in a `<<script>>` body
            ["<<script>>x<</|", ["script"]],
            ["<<if true>><<script>>x<</|", ["script"]],
            ["<<if true>><<script>>x<</|script>>", ["script"]],
            ["<<script>>x<</sc|", ["script"]],
            ["<<script>>x<</i|", undefined],
            ['<<script>>"<</|"', ["script"]],
            ["<<script>>x<</s|", ["script"]],
            // A closing tag being typed ends the body, so a comment it's in
            // is plain text
            ["<<script>>/* <</| */", ["script"]],
            ["<<if true>>/* <</| */", ["if"]],
            ["/* <</| */", undefined],
            // Closing name comes before script completions
            ["<<script>>x<</s|", ["script"]],
            // A script passage has no macros to close
            [":: P [script]\n<</setu|", ["setup"]],
            // SugarCube wikifies a link's text, so a string still gets
            // variables, but a `<<` in it doesn't open a macro
            ['<<link "$x|', ["$x"]],
            // A variable can name the passage
            ["<<goto $x|", ["$x"]],
            ['<<= "<<se|', undefined],
            // A `<<` in a comment or a block SugarCube doesn't parse
            ["/* <<se| */", undefined],
            ["/% <<se| %/", undefined],
            ["<!-- <<se| -->", undefined],
            ["{{{ <<se| }}}", undefined],
            ['""" <<se| """', undefined],
            ["<nowiki><<se|</nowiki>", undefined],
            ["<html><<se|</html>", undefined],
            ["<script><<se|</script>", undefined],
            ["<style><<se|</style>", undefined],
            // An opener inside a macro tag, complete or being typed, is
            // part of the tag
            ['<<set $z to "/*">> <<pr| */', ["print", "prepend"]],
            ['<<set $z to "/*" + $go|>> */', ["$gold"]],
            ['<<set $z to "/*" + $go| */', ["$gold"]],
            // A quoted string in a macro tag can span newlines
            ['<<set $x to "a\n>> <<pr|">>', undefined],
            [
                '<<link "/*" "Oth|">> */',
                [
                    "Audio",
                    "Other",
                    "Passage",
                    "StoryData",
                    "StoryInit",
                    "Templates",
                ],
            ],
            [
                '<<link "/*" "Oth| */',
                [
                    "Audio",
                    "Other",
                    "Passage",
                    "StoryData",
                    "StoryInit",
                    "Templates",
                ],
            ],
            ["/* <<pr| */", undefined],
            // Complete markup that starts first takes openers and macro
            // tags; a link being typed doesn't
            ["[[a/*b->P]] <<pr| */", ["print", "prepend"]],
            ['<a title="<<pr|">', undefined],
            ["[[<<pr|", ["print", "prepend"]],
            // An SVG block hides all but the <a> and <image> tags SugarCube
            // reads
            ["<svg><<pr|</svg>", undefined],
            [
                '<svg><a data-passage="|"></a></svg>',
                [
                    "Audio",
                    "Other",
                    "Passage",
                    "StoryData",
                    "StoryInit",
                    "Templates",
                ],
            ],
            ['<svg><a data-passage="P" @title="$go|"></a></svg>', ["$gold"]],
            ['<svg><rect @title="$go|"/></svg>', undefined],
            ['<svg><rect data-passage="|"/></svg>', undefined],
            // Script code gets APIs
            [":: S [script]\nSa|", ["Save"]],
            [":: S [script]\nSave.b|", ["Save.base64", "Save.browser"]],
            ["<<script>>\nSa|\n<</script>>", ["Save"]],
            [':: S [script]\nconst a = "<<";\nSa|', ["Save"]],
            [":: S [script]\nSave.sl|", undefined], // Deprecated in 2.37.0
            [":: S [script]\nSave.sl|", ["Save.slots"], "2.36.0"],
            [":: S [script]\ntrig|", undefined, "2.36.0"],
            // Story variables through a state root and story data objects'
            // properties, but sigils aren't variables in JavaScript
            [":: S [script]\nState.variables.go|", ["gold"]],
            [":: S [script]\nsetup.d|", ["difficulty"]],
            [":: S [script]\n$go|", undefined],
            ["<<script>>$go|", undefined],
            // A TwineScript body has sigiled variables
            ["<<script TwineScript>>$go|", ["$gold"]],
            ["<<script TwineScript>>$player.na|", ["name"]],
            ["<<script TwineScript>>Sa|", ["Save"]],
            // Task objects and SugarCube's members of host objects only in
            // script code
            [":: S [script]\nprer|", ["prerender"], "2.30.0"],
            [":: S [script]\nprer|", undefined, "2.31.0"],
            ["<<script>>prer|", ["prerender"], "2.30.0"],
            ["<<= prer|", undefined, "2.30.0"],
            [":: S [script]\nJSON.re|", ["JSON.reviveWrapper"], "2.36.0"],
            [":: S [script]\nJSON.re|", undefined, "2.37.0"],
            [":: S [script]\nJSON.p|", undefined, "2.36.0"],
            [":: S [script]\nJS|", undefined, "2.36.0"],
            ["<<= JSON.re|", undefined, "2.36.0"],
            // A passage header
            [":: P $x|", undefined],
            // A string or comment in a macro's arguments
            ["<<print 'Sa|", undefined],
            ["<<= /* Sa|", undefined],
            ["<<= $x\n// Sa|\n>>", undefined],
        ] as const) {
            const [text, labels] = row;
            const version = row.length === 3 ? row[2] : "2.37.3";
            it(`should suggest ${labels?.join(", ") ?? "nothing"} at ${JSON.stringify(text)} in ${version}`, () => {
                expect(completionLabelsAt(text, version)).to.eql(labels);
            });
        }

        it("should offer audio IDs before variables and APIs in a bareword selector", () => {
            const items = completionListAt("<<audio B|", "2.37.3").list?.items;

            const sorted = items
                ?.toSorted((a, b) =>
                    (a.sortText ?? a.label).localeCompare(
                        b.sortText ?? b.label,
                    ),
                )
                .map((item) => item.label);
            expect(
                sorted?.slice(0, audioSelectorLabels.length),
            ).to.have.members(audioSelectorLabels);
            expect(sorted).to.include("Browser");
        });

        it("should sort the closing names after <</, innermost first", () => {
            const items = completionListAt(
                "<<if true>><<for _i range 3>>x<</|",
                "2.37.3",
            ).list?.items;

            const sorted = items
                ?.toSorted((a, b) =>
                    (a.sortText ?? a.label).localeCompare(
                        b.sortText ?? b.label,
                    ),
                )
                .map((item) => item.label);
            expect(sorted).to.eql(["for", "if"]);
        });

        // The closing name's replaced columns on the passage's line
        for (const [text, newText, start, end] of [
            ["<<if true>>x<</|", "if>>", 15, 15],
            ["<<if true>>x<</|>>", "if", 15, 15],
            ["<<if true>>x<</i|f>>", "if", 15, 17],
            ["<<if true>>x<</|  >>", "if", 15, 15],
        ] as const) {
            it(`should insert ${JSON.stringify(newText)} for the closing name at ${JSON.stringify(text)}`, () => {
                const item = completionListAt(text, "2.37.3").list?.items[0];

                expect(item?.textEdit).to.eql(
                    TextEdit.replace(Range.create(1, start, 1, end), newText),
                );
            });
        }

        // Labels of the macro name completions for the text after `<<` in a
        // project at `formatVersion` (which can be undefined), with
        // any `widgets` defined in the project.
        const macroNameLabels = (
            text: string,
            formatVersion: string | undefined,
            {
                widgets = [],
                macros,
            }: { widgets?: string[]; macros?: MacroInfo[] } = {},
        ): string[] | undefined => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                `:: Passage\n<<${text}`,
            );
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "ifid",
                    storyFormat: { format: "SugarCube", formatVersion },
                },
                "file:///story.tw",
            );
            index.setDefinitions(
                "file:///widgets.tw",
                widgets.map((name) => ({
                    contents: name,
                    location: Location.create(
                        "file:///widgets.tw",
                        Range.create(1, 0, 1, 0),
                    ),
                    kind: OSugarCubeSymbolKind.KnownMacro,
                })),
            );
            const parser = uut.getSugarCubeParser(
                formatVersion,
                macros === undefined
                    ? undefined
                    : {
                          allMacros: () =>
                              Object.fromEntries(
                                  macros.map((info) => [info.name, info]),
                              ),
                          allMacroEnums: () => ({}),
                      },
            );
            return parser
                ?.generateCompletions(
                    doc,
                    Position.create(1, 2 + text.length),
                    [],
                    index,
                )
                ?.items.map((item) => item.label);
        };

        for (const [text, version, labels, widgets] of [
            ["do", "2.36.0", ["done"]],
            ["do", "2.37.3", ["do", "done"]],
            ["act", "2.37.3", undefined],
            ["act", "2.36.0", ["actions"]],
            ["do", undefined, ["do", "done"]],
            ["act", undefined, ["actions"]],
            // Hyphenated names complete as macro names
            ["my-wi", "2.37.3", ["my-widget"], ["my-widget", "widget"]],
        ] as [string, string | undefined, string[] | undefined, string[]?][]) {
            it(`should suggest ${labels?.join(", ") ?? "no macros"} for <<${text} at ${version ?? "no format version"}`, () => {
                const results = macroNameLabels(text, version, { widgets });
                if (labels === undefined) expect(results).to.be.undefined;
                else expect(results).to.have.members(labels);
            });
        }

        for (const version of ["2.0.0", "2.37.3"]) {
            it(`should suggest a widget defined in the project at ${version}`, () => {
                expect(
                    macroNameLabels("myW", version, { widgets: ["myWidget"] }),
                ).to.eql(["myWidget"]);
            });
        }

        // T3LT custom macros. `deprecated: true` is deprecated in every version
        const customMacros: MacroInfo[] = [
            buildMacroInfo({ name: "customPlain" }),
            { ...buildMacroInfo({ name: "customSince" }), since: "2.37.0" },
            { ...buildMacroInfo({ name: "customRemoved" }), removed: "2.37.0" },
            {
                ...buildMacroInfo({ name: "customDeprecated" }),
                deprecated: true,
            },
        ];

        for (const [version, labels] of [
            ["2.36.0", ["customPlain", "customRemoved"]],
            ["2.37.0", ["customPlain", "customSince"]],
            [undefined, ["customPlain", "customSince", "customRemoved"]],
        ] as const) {
            it(`should suggest the custom macros ${labels.join(", ")} at ${version ?? "no format version"}`, () => {
                expect(
                    macroNameLabels("custom", version, {
                        macros: customMacros,
                    }),
                ).to.have.members(labels);
            });
        }

        // The text a passage name's completion inserts at the `|` in a
        // project with that passage, with SugarCube's macros or else `macros`
        const insertedPassageText = (
            textWithCursor: string,
            name: string,
            macros?: MacroInfo[],
        ): string | undefined => {
            const fullText = `:: Passage\n${textWithCursor}`;
            const offset = fullText.indexOf("|");
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                fullText.replace("|", ""),
            );
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "ifid",
                    storyFormat: {
                        format: "SugarCube",
                        formatVersion: "2.37.3",
                    },
                },
                "file:///story.tw",
            );
            index.setPassages("file:///story.tw", [
                buildPassage({ label: name }),
            ]);
            const parser = uut.getSugarCubeParser(
                "2.37.3",
                macros === undefined
                    ? undefined
                    : {
                          allMacros: () =>
                              Object.fromEntries(
                                  macros.map((info) => [info.name, info]),
                              ),
                          allMacroEnums: () => ({}),
                      },
            );
            const item = parser
                ?.generateCompletions(doc, doc.positionAt(offset), [], index)
                ?.items.find((i) => i.label === name);
            return item?.textEdit?.newText ?? item?.textEditText;
        };

        for (const [text, name, inserted, macros] of [
            // A string escapes its quote and backslashes
            ['<<goto "Sa|', 'Say "hi"', 'Say \\"hi\\"', undefined],
            ["<<goto 'Sa|", 'Say "hi"', 'Say "hi"', undefined],
            ["<<goto 'It|", "It's", "It\\'s", undefined],
            ['<<goto "a|', "a\\b", "a\\\\b", undefined],
            // A bareword that isn't a plain word becomes a string
            ["<<goto Ne|", "Next Room", '"Next Room"', undefined],
            ["<<goto Sa|", 'Say "hi"', '"Say \\"hi\\""', undefined],
            ["<<goto tr|", "true", '"true"', undefined],
            // An HTML attribute escapes its quote as an entity
            [
                '<a data-passage="Sa|',
                'Say "hi"',
                "Say &quot;hi&quot;",
                undefined,
            ],
            ["<a data-passage='It|", "It's", "It&#39;s", undefined],
            // A T3LT custom macro's `passage` parameter
            [
                '<<mygo "go" "Ne|',
                "Next",
                "Next",
                [
                    buildMacroInfoWithArgs({
                        name: "mygo",
                        args: ["text &+ passage"],
                    }),
                ],
            ],
        ] as const) {
            it(`should insert ${JSON.stringify(inserted)} for passage ${JSON.stringify(name)} at ${JSON.stringify(text)}`, () => {
                expect(
                    insertedPassageText(text, name, macros && [...macros]),
                ).to.equal(inserted);
            });
        }

        // A T3LT custom macro's literal parameters at the `|`
        for (const [text, keywords] of [
            ["<<pace x |", ["fast", "slow"]],
            ["<<pace x f|", ["fast"]],
            // The first argument is text
            ["<<pace |", []],
        ] as const) {
            it(`should suggest a custom macro's keywords ${JSON.stringify(keywords)} at ${JSON.stringify(text)}`, () => {
                const fullText = `:: Passage\n${text}`;
                const offset = fullText.indexOf("|");
                const doc = TextDocument.create(
                    "fake-uri",
                    "",
                    0,
                    fullText.replace("|", ""),
                );
                const pace = buildMacroInfoWithArgs({
                    name: "pace",
                    args: ["text |+ 'fast'|'slow'"],
                });
                const parser = uut.getSugarCubeParser("2.37.3", {
                    allMacros: () => ({ pace }),
                    allMacroEnums: () => ({}),
                });

                const results = parser?.generateCompletions(
                    doc,
                    doc.positionAt(offset),
                    [],
                    new Index(),
                );

                expect(
                    results?.items
                        .filter((i) => i.kind === CompletionItemKind.Keyword)
                        .map((i) => i.label) ?? [],
                ).to.have.members(keywords);
            });
        }

        it("should replace a passage argument's text up to its closing quote", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ':: Passage\n<<goto "Nex">>',
            );
            const index = new Index();
            index.setPassages("file:///story.tw", [
                buildPassage({ label: "Next" }),
            ]);

            const results = uut
                .getSugarCubeParser("2.37.3")
                ?.generateCompletions(doc, Position.create(1, 9), [], index);

            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 8, 1, 11),
            );
        });
    });

    describe("API", () => {
        it("should suggest built-in functions", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\n<<= clon\n",
            );
            const position = Position.create(1, 8);
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "ifid",
                    storyFormat: {
                        format: "SugarCube",
                        formatVersion: "2.35.0",
                    },
                },
                "file:///story.tw",
            );

            // This version should return `Save.ok` but not `Save.onLoad` or `Save.onSave`
            const parser = uut.getSugarCubeParser("2.35.0");

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0]?.label).to.eql("clone");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 4, 1, 8),
            );
        });

        it("should suggest built-in functions in a multi-line macro", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\n<<=\n\nclon\n",
            );
            const position = Position.create(3, 4);
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "ifid",
                    storyFormat: {
                        format: "SugarCube",
                        formatVersion: "2.35.0",
                    },
                },
                "file:///story.tw",
            );

            // This version should return `Save.ok` but not `Save.onLoad` or `Save.onSave`
            const parser = uut.getSugarCubeParser("2.35.0");

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items.map((item) => item.label)).to.eql(["clone"]);
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(3, 0, 3, 4),
            );
        });

        it("should not suggest anything outside a closed macro", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\n<<= >>clon",
            );
            const position = Position.create(1, 10);
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "ifid",
                    storyFormat: {
                        format: "SugarCube",
                        formatVersion: "2.35.0",
                    },
                },
                "file:///story.tw",
            );
            const parser = uut.getSugarCubeParser("2.35.0");

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results).to.be.null;
        });

        it("should not suggest anything if the open macro is in a previous passage", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\n<<=\n\n:: Next Passage\nclon",
            );
            const position = Position.create(4, 4);
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "ifid",
                    storyFormat: {
                        format: "SugarCube",
                        formatVersion: "2.35.0",
                    },
                },
                "file:///story.tw",
            );
            const parser = uut.getSugarCubeParser("2.35.0");

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results).to.be.null;
        });

        it("should suggest APIs that are available for a given version", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\n<<= Save.o\n",
            );
            const position = Position.create(1, 10);
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "ifid",
                    storyFormat: {
                        format: "SugarCube",
                        formatVersion: "2.35.0",
                    },
                },
                "file:///story.tw",
            );

            // This version should return `Save.ok` but not `Save.onLoad` or `Save.onSave`
            const parser = uut.getSugarCubeParser("2.35.0");

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items.length).to.equal(1);
            expect(results?.items[0]?.label).to.eql("Save.ok");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 4, 1, 10),
            );
        });

        it("should suggest not suggest APIs that are deprecated for a given version", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\n<<= Save.o\n",
            );
            const position = Position.create(1, 10);
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "ifid",
                    storyFormat: {
                        format: "SugarCube",
                        formatVersion: "2.37.0",
                    },
                },
                "file:///story.tw",
            );
            // This version should return `Save.onLoad` and `Save.onSave` but not `Save.ok` or the sub-properties of `onLoad` or `onSave`
            const parser = uut.getSugarCubeParser("2.37.0");

            const results = parser?.generateCompletions(
                doc,
                position,
                [],
                index,
            );

            expect(results?.items.length).to.equal(2);
            expect(results?.items[0]?.label).to.eql("Save.onLoad");
            expect(results?.items[1]?.label).to.eql("Save.onSave");
            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 4, 1, 10),
            );
        });

        // API completions for the text after `<<= ` in a project at
        // `formatVersion` (which can be undefined)
        const apiCompletions = (
            text: string,
            formatVersion: string | undefined,
        ): [string, CompletionItemKind | undefined][] | undefined => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                `:: Passage\n<<= ${text}\n`,
            );
            const index = new Index();
            index.setStoryData(
                {
                    ifid: "ifid",
                    storyFormat: { format: "SugarCube", formatVersion },
                },
                "file:///story.tw",
            );
            const parser = uut.getSugarCubeParser(formatVersion);
            return parser
                ?.generateCompletions(
                    doc,
                    Position.create(1, 4 + text.length),
                    [],
                    index,
                )
                ?.items.map((item) => [item.label, item.kind]);
        };

        // Labels of the API completions for the text after `<<= ` in a
        // project at `formatVersion` (which can be undefined)
        const apiCompletionLabels = (
            text: string,
            formatVersion: string | undefined,
        ): string[] | undefined =>
            apiCompletions(text, formatVersion)?.map(([label]) => label);

        it("should not suggest Config.debug before 2.2.0", () => {
            expect(apiCompletionLabels("Config.d", "2.1.0")).to.be.undefined;
        });

        it("should suggest Config.debug as of 2.2.0", () => {
            expect(apiCompletionLabels("Config.d", "2.2.0")).to.eql([
                "Config.debug",
            ]);
        });

        it("should suggest Config.ui.updateStoryElements as of 2.0.0", () => {
            expect(apiCompletionLabels("Config.ui.u", "2.0.0")).to.eql([
                "Config.ui.updateStoryElements",
            ]);
        });

        it("should suggest an API object's available members after its name and a trailing dot", () => {
            expect(apiCompletionLabels("Save.", "2.36.0")).to.have.members([
                "Save.Type",
                "Save.clear",
                "Save.deserialize",
                "Save.export",
                "Save.get",
                "Save.import",
                "Save.ok",
                "Save.serialize",
                "Save.autosave",
                "Save.onLoad",
                "Save.onSave",
                "Save.slots",
            ]);
        });

        it("should suggest only an API object's non-deprecated members after its name and a trailing dot", () => {
            // The deprecated `clear`, `deserialize`, `export`, `get`, `import`,
            // `ok` and `serialize` drop out, as do `autosave` and `slots`,
            // whose members are all deprecated
            expect(apiCompletionLabels("Save.", "2.37.0")).to.have.members([
                "Save.Type",
                "Save.base64",
                "Save.browser",
                "Save.disk",
                "Save.onLoad",
                "Save.onSave",
            ]);
        });

        it("should suggest a namespace's members after its path and a trailing dot", () => {
            expect(
                apiCompletionLabels("Save.browser.", "2.37.0"),
            ).to.have.members([
                "Save.browser.size",
                "Save.browser.clear",
                "Save.browser.continue",
                "Save.browser.isEnabled",
                "Save.browser.auto",
                "Save.browser.slot",
            ]);
        });

        it("should suggest top-level API objects from a partial name", () => {
            expect(apiCompletionLabels("Sa", "2.37.0")).to.eql(["Save"]);
        });

        it("should suggest an API object's members from a partial member name", () => {
            expect(apiCompletionLabels("Save.b", "2.37.0")).to.have.members([
                "Save.base64",
                "Save.browser",
            ]);
        });

        it("should suggest a namespace from a partial path as a module", () => {
            expect(apiCompletions("Save.br", "2.37.0")).to.eql([
                ["Save.browser", CompletionItemKind.Module],
            ]);
        });

        it("should give each member after a trailing dot its own kind", () => {
            expect(apiCompletions("Save.", "2.37.0")).to.have.deep.members([
                ["Save.Type", CompletionItemKind.Property],
                ["Save.base64", CompletionItemKind.Module],
                ["Save.browser", CompletionItemKind.Module],
                ["Save.disk", CompletionItemKind.Module],
                ["Save.onLoad", CompletionItemKind.Module],
                ["Save.onSave", CompletionItemKind.Module],
            ]);
        });

        for (const [text, version, label, kindName] of [
            ["Sa", "2.37.0", "Save", "Module"],
            ["Config.u", "2.0.0", "Config.ui", "Module"],
            ["Save.browser.sl", "2.37.0", "Save.browser.slot", "Module"],
            ["Save.browser.cl", "2.37.0", "Save.browser.clear", "Method"],
            ["Save.browser.si", "2.37.0", "Save.browser.size", "Property"],
            [
                "Config.ui.u",
                "2.0.0",
                "Config.ui.updateStoryElements",
                "Property",
            ],
            // API objects w/o members
            ["Browse", "2.37.0", "Browser", "Module"],
            ["DebugBa", "2.37.0", "DebugBar", "Module"],
            ["Ha", "2.37.0", "Has", "Module"],
            ["L10", "2.37.0", "L10n", "Module"],
            ["Passag", "2.37.0", "Passage", "Module"],
            ["Scriptin", "2.37.0", "Scripting", "Module"],
            ["Uti", "2.37.0", "Util", "Module"],
            ["Visibilit", "2.37.0", "Visibility", "Module"],
            ["Wikifie", "2.37.0", "Wikifier", "Module"],
            ["l10nString", "2.37.0", "l10nStrings", "Module"],
            ["sessio", "2.37.0", "session", "Module"],
            ["storag", "2.37.0", "storage", "Module"],
            ["versio", "2.37.0", "version", "Module"],
            ["clon", "2.0.0", "clone", "Function"],
            ["clon", "2.37.0", "clone", "Function"],
            ["setu", "2.37.0", "setup", "Variable"],
            ["settin", "2.37.0", "settings", "Variable"],
            // SugarCube's exports on the `SugarCube` global
            ["Sug", "2.37.3", "SugarCube", "Module"],
            ["SugarCube.Sa", "2.37.3", "SugarCube.Save", "Module"],
            ["SugarCube.Save.br", "2.37.3", "SugarCube.Save.browser", "Module"],
            ["SugarCube.setu", "2.37.3", "SugarCube.setup", "Variable"],
            ["SugarCube.Uti", "2.37.3", "SugarCube.Util", "Module"],
            [
                "window.SugarCube.Sa",
                "2.37.3",
                "window.SugarCube.Save",
                "Module",
            ],
        ] as const) {
            it(`should suggest ${label} as a ${kindName}`, () => {
                expect(apiCompletions(text, version)).to.eql([
                    [label, CompletionItemKind[kindName]],
                ]);
            });
        }

        for (const [text, label, before, since] of [
            ["Engine.st", "Engine.state", "2.6.0", "2.7.0"],
            ["Engine.S", "Engine.State", "2.36.0", "2.37.0"],
            ["Config.saves.me", "Config.saves.metadata", "2.36.0", "2.37.0"],
            // Only `Config.navigation.override`, from 2.13.0, makes it available
            ["Config.n", "Config.navigation", "2.12.0", "2.13.0"],
            ["trig", "triggerEvent", "2.36.0", "2.37.0"],
            ["forg", "forget", "2.28.0", "2.29.0"],
            // An API object without members
            ["l10n", "l10nStrings", "2.9.0", "2.10.0"],
            // On the `SugarCube` object
            ["SugarCube.Save.br", "SugarCube.Save.browser", "2.36.0", "2.37.0"],
        ]) {
            it(`should suggest ${label} as of ${since} but not at ${before}`, () => {
                expect(apiCompletionLabels(text, before)).to.be.undefined;
                expect(apiCompletionLabels(text, since)).to.eql([label]);
            });
        }

        for (const [text, version, labels] of [
            // Without a format version, completions don't gate by version or
            // drop deprecated APIs
            ["Save.o", undefined, ["Save.ok", "Save.onLoad", "Save.onSave"]],
            ["Save.b", undefined, ["Save.base64", "Save.browser"]],
            [
                "Config.saves.a",
                undefined,
                ["Config.saves.autoload", "Config.saves.autosave"],
            ],
            ["Story.t", undefined, ["Story.title"]],
            ["trig", undefined, ["triggerEvent"]],
            // After the `SugarCube.` prefix, only what SugarCube exports
            [
                "SugarCube.Save.b",
                "2.37.3",
                ["SugarCube.Save.base64", "SugarCube.Save.browser"],
            ],
            ["SugarCube.Save.ok", "2.37.3", undefined], // Deprecated in 2.37.0
            ["SugarCube.Lo", "2.37.3", undefined], // `LoadScreen` isn't exported
            ["SugarCube.Templ", "2.37.3", undefined], // Nor is `Template`
            ["SugarCube.l10n", "2.37.3", undefined], // Nor is `l10nStrings`
            ["SugarCube.cl", "2.37.3", undefined], // Nor are global functions
            ["SugarCube.prer", "2.37.3", undefined], // Nor are task objects
            ["SugarCube.Sug", "2.37.3", undefined],
            // A `>>` inside a string doesn't end the macro, and a `<<` in a
            // string doesn't open one
            ['">>" + Sa', "2.37.3", ["Save"]],
            ['"<<" + Sa', "2.37.3", ["Save"]],
            // After a closed string & in a template substitution (which
            // is an expression)
            ['"a" + Sa', "2.37.3", ["Save"]],
            ["`${Sa", "2.37.3", ["Save"]],
        ] as const) {
            it(`should suggest ${labels?.join(", ") ?? "nothing"} for ${text} at ${version ?? "no format version"}`, () => {
                const results = apiCompletionLabels(text, version);
                if (labels === undefined) expect(results).to.be.undefined;
                else expect(results).to.have.members(labels);
            });
        }

        it("should replace the whole path, prefix included, after window.SugarCube.", () => {
            const doc = TextDocument.create(
                "fake-uri",
                "",
                0,
                ":: Passage\n<<= window.SugarCube.Sa\n",
            );
            const parser = uut.getSugarCubeParser("2.37.3");

            const results = parser?.generateCompletions(
                doc,
                Position.create(1, 23),
                [],
                new Index(),
            );

            expect(results?.itemDefaults?.editRange).to.eql(
                Range.create(1, 4, 1, 23),
            );
        });

        it("should suggest each exported top-level name after SugarCube.", () => {
            const results = apiCompletionLabels("SugarCube.", "2.37.3");

            expect(results).to.include.members([
                "SugarCube.Config",
                "SugarCube.Save",
                "SugarCube.Util",
                "SugarCube.setup",
                "SugarCube.settings",
            ]);
            expect(results).not.to.include.members(["SugarCube.LoadScreen"]);
            expect(results).not.to.include.members(["SugarCube.clone"]);
            expect(results).not.to.include.members(["SugarCube.SugarCube"]);
            expect(results?.every((r) => r.split(".").length === 2)).to.be.true;
        });
    });
});
