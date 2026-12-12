import "mocha";
import { expect } from "chai";
import {
    CompletionItemKind,
    CompletionList,
    Location,
    Range,
    TextEdit,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { updateProjectIndex } from "../../../indexer";
import { ParseLevel } from "../../../parser-types";
import { Index } from "../../../project-index";
import { MacroInfo } from "../../../passage-text-parsers/sugarcube/macros";
import {
    OSugarCubeSymbolKind,
    SugarCubeSymbolKind,
} from "../../../passage-text-parsers/sugarcube/types";
import { buildPassage } from "../../builders";
import {
    buildMacroInfo,
    buildMacroInfoWithArgs,
} from "./macros/macro-builders";

import * as uut from "../../../passage-text-parsers/sugarcube";

/**
 * What the project around the completion holds.
 */
interface ProjectOptions {
    /**
     * `"fixture"`, the default, adds a story file that sets `$x`, `$gold`,
     * `$player.name`, `_tmpOther`, and `setup.difficulty`, and adds the
     * passages `StoryData`, `StoryInit`, `Other`, `Audio` and `Templates`,
     * the templates `yolo` and `yodel`, the audio track `bgm`, the audio
     * group `:ui` and the playlist `pl`. `"empty"` adds only the story data.
     */
    project?: "fixture" | "empty";
    /**
     * Known macros, in place of SugarCube's own.
     */
    macros?: readonly MacroInfo[];
    /**
     * Names of widgets another file defines.
     */
    widgets?: readonly string[];
    /**
     * Names of passages in another file.
     */
    passages?: readonly string[];
    /**
     * References in another file as `[contents, kind]`.
     */
    references?: readonly (readonly [string, SugarCubeSymbolKind])[];
}

/**
 * Completions at the `|` in a passage w/SugarCube's macros.
 *
 * @param textWithCursor Document text with `|` at the cursor. A `:: Passage`
 * header goes before it unless it starts with `::`.
 * @param formatVersion SugarCube version.
 * @param options What the project holds.
 * @returns The passage's document and the list, if there is one.
 */
function completionListAt(
    textWithCursor: string,
    formatVersion: string | undefined,
    {
        project = "fixture",
        macros,
        widgets = [],
        passages = [],
        references = [],
    }: ProjectOptions = {},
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
    const index = new Index();
    if (project === "fixture") {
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
        updateProjectIndex(story, ParseLevel.Full, index);
    } else {
        index.setStoryData(
            {
                ifid: "ifid",
                storyFormat: { format: "SugarCube", formatVersion },
            },
            "file:///story.tw",
        );
    }
    const otherUri = "file:///other.tw";
    const location = Location.create(otherUri, Range.create(0, 0, 0, 0));
    index.setPassages(
        otherUri,
        passages.map((label) => buildPassage({ label })),
    );
    index.setDefinitions(
        otherUri,
        widgets.map((name) => ({
            contents: name,
            location,
            kind: OSugarCubeSymbolKind.KnownMacro,
        })),
    );
    index.setReferences(
        otherUri,
        references.map(([contents, kind]) => ({
            contents,
            locations: [location],
            kind,
        })),
    );
    updateProjectIndex(doc, ParseLevel.Full, index);
    const list = uut
        .getSugarCubeParser(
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
        )
        ?.generateCompletions(doc, doc.positionAt(offset), [], index);
    return { doc, list };
}

/**
 * Completions at the `|` in a passage.
 *
 * @param textWithCursor Document text with `|` at the cursor.
 * @param formatVersion SugarCube version.
 * @param options What the project holds.
 * @returns The completions, or undefined if there are none.
 */
function completionsAt(
    textWithCursor: string,
    formatVersion: string | undefined,
    options?: ProjectOptions,
): [string, CompletionItemKind | undefined][] | undefined {
    return completionListAt(
        textWithCursor,
        formatVersion,
        options,
    ).list?.items.map((item) => [item.label, item.kind]);
}

/**
 * Labels of the completions at the `|` in a passage.
 *
 * @param textWithCursor Document text with `|` at the cursor.
 * @param formatVersion SugarCube version.
 * @param options What the project holds.
 * @returns The labels, or undefined if there are no completions.
 */
function completionLabelsAt(
    textWithCursor: string,
    formatVersion: string | undefined,
    options?: ProjectOptions,
): string[] | undefined {
    return completionsAt(textWithCursor, formatVersion, options)?.map(
        ([label]) => label,
    );
}

/**
 * The completion list's default edit range at the `|` in a passage.
 *
 * Lines count from the `:: Passage` header `completionListAt` adds, so the
 * passage's first line is line 1.
 *
 * @param textWithCursor Document text with `|` at the cursor.
 * @param formatVersion SugarCube version.
 * @param options What the project holds.
 * @returns The edit range, or undefined if there isn't one.
 */
function editRangeAt(
    textWithCursor: string,
    formatVersion: string | undefined,
    options?: ProjectOptions,
): Range | undefined {
    const range = completionListAt(textWithCursor, formatVersion, options).list
        ?.itemDefaults?.editRange;
    return Range.is(range) ? range : undefined;
}

/**
 * Document text after accepting a completion at the `|`.
 *
 * The completion's own edit applies if it has one, and otherwise its text
 * replaces the list's default edit range.
 *
 * @param textWithCursor Document text with `|` at the cursor.
 * @param label Label of the completion to accept.
 * @param formatVersion SugarCube version.
 * @param options What the project holds.
 * @returns The document text, without any header `completionListAt` added,
 * or undefined if there's no completion with that label.
 */
function textAfterCompleting(
    textWithCursor: string,
    label: string,
    formatVersion: string | undefined,
    options?: ProjectOptions,
): string | undefined {
    const { doc, list } = completionListAt(
        textWithCursor,
        formatVersion,
        options,
    );
    const item = list?.items.find((i) => i.label === label);
    if (item === undefined) return undefined;
    const range = list?.itemDefaults?.editRange;
    let edit: TextEdit;
    if (TextEdit.is(item.textEdit)) edit = item.textEdit;
    else if (Range.is(range))
        edit = TextEdit.replace(range, item.textEditText ?? item.label);
    else return undefined;
    const completed = TextDocument.applyEdits(doc, [edit]);
    // Leave out the header `completionListAt` added
    return textWithCursor.startsWith("::")
        ? completed
        : completed.slice(completed.indexOf("\n") + 1);
}

// A project with only the story data
const emptyProject = { project: "empty" } as const;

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
            const text = "It's a $_v|\n";
            const options: ProjectOptions = {
                ...emptyProject,
                references: [
                    ["$_var1", OSugarCubeSymbolKind.VariableSet],
                    ["_var2", OSugarCubeSymbolKind.Variable],
                    ["$_var_3", OSugarCubeSymbolKind.Variable],
                ],
            };

            expect(completionLabelsAt(text, undefined, options)).to.eql([
                "$_var1",
                "$_var_3",
            ]);
            expect(editRangeAt(text, undefined, options)).to.eql(
                Range.create(1, 7, 1, 10),
            );
        });

        it("should suggest variables after a $$ in TwineScript", () => {
            const text = "<<set $$|";
            const options: ProjectOptions = {
                ...emptyProject,
                references: [
                    ["$$var1", OSugarCubeSymbolKind.VariableSet],
                    ["$var2", OSugarCubeSymbolKind.Variable],
                ],
            };

            expect(completionLabelsAt(text, undefined, options)).to.eql([
                "$$var1",
            ]);
            expect(editRangeAt(text, undefined, options)).to.eql(
                Range.create(1, 6, 1, 8),
            );
        });

        it("should suggest variables after a _", () => {
            expect(
                completionLabelsAt("It's a _$v|\n", undefined, {
                    ...emptyProject,
                    references: [
                        ["$var1", OSugarCubeSymbolKind.Variable],
                        ["_$var2", OSugarCubeSymbolKind.VariableSet],
                        ["_$var3", OSugarCubeSymbolKind.Variable],
                    ],
                }),
            ).to.eql(["_$var2", "_$var3"]);
        });

        it("should suggest SugarCube built-in objects in a macro even with an empty index", () => {
            const text = "It's a << set|\n";

            expect(completionLabelsAt(text, undefined, emptyProject)).to.eql([
                "setPageElement", // We get the API function as well
                "setup",
                "settings",
            ]);
            expect(editRangeAt(text, undefined, emptyProject)).to.eql(
                Range.create(1, 10, 1, 13),
            );
        });

        // If a row's [text, labels] then it's at SugarCube v2.37.3.
        // If it's [text, labels, version], then it's at that version, or unknown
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
            // SugarCube reads a bareword ID as a string, not TwineScript, so
            // it gets only the IDs just like a bareword passage name does
            ["<<audio B|", audioSelectorLabels],
            ["<<audio |", audioSelectorLabels],
            ["<<playlist p|", ["pl"]],
            // A sigil starts a variable, which SugarCube evaluates
            ["<<audio $x|", ["$x"]],
            ["<<playlist $x|", ["$x"]],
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
            expect(
                completionLabelsAt("$var_1.|", undefined, {
                    ...emptyProject,
                    references: [
                        ["$var_1", OSugarCubeSymbolKind.Variable],
                        ["_nope.prop", OSugarCubeSymbolKind.Property],
                        ["$var_1.otherprop", OSugarCubeSymbolKind.Property],
                        [
                            "$var_1.anotherprop",
                            OSugarCubeSymbolKind.PropertySet,
                        ],
                    ],
                }),
            ).to.eql(["anotherprop", "otherprop"]);
        });

        it("should suggest properties that follow a built-in SugarCube object", () => {
            expect(
                completionLabelsAt("<< setup.d|", undefined, {
                    ...emptyProject,
                    references: [
                        ["setup.abc", OSugarCubeSymbolKind.Property],
                        ["setup.def", OSugarCubeSymbolKind.Property],
                        ["setup.def.dark", OSugarCubeSymbolKind.PropertySet],
                    ],
                }),
            ).to.eql(["def"]);
        });
    });

    describe("Macros", () => {
        const testy = buildMacroInfo({ name: "testy" });
        // A container macro with the given arguments
        const testyContainer = (args: MacroInfo["arguments"]): MacroInfo => ({
            ...buildMacroInfo({ name: "testy", container: true }),
            arguments: args,
        });

        // Each row is [description, text, options]
        for (const [description, text, extraOptions] of [
            ["after a <<", "Let's try <<|te", { macros: [testy] }],
            [
                "for defined macros (widgets) after a <<",
                "Let's try <<|te",
                { macros: [], widgets: ["testy"] },
            ],
            [
                "up to any space or non-word character after a <<",
                "Let's try <<|te>>",
                { macros: [testy] },
            ],
        ] as const) {
            it(`should suggest macro names ${description}`, () => {
                const options = {
                    ...emptyProject,
                    ...extraOptions,
                };

                expect(
                    completionLabelsAt(text, undefined, options)?.[0],
                ).to.eql("testy");
                expect(editRangeAt(text, undefined, options)).to.eql(
                    Range.create(1, 12, 1, 14),
                );
            });
        }

        it("should suggest macro names after a << with no duplication between known macros and widgets", () => {
            const text = "Let's try <<|te";
            const options = {
                ...emptyProject,
                macros: [testy],
                widgets: ["testy"],
            };

            expect(completionLabelsAt(text, undefined, options)).to.eql([
                "testy",
            ]);
            expect(editRangeAt(text, undefined, options)).to.eql(
                Range.create(1, 12, 1, 14),
            );
        });

        // A container macro's snippet. Each row is [text, the macro's
        // arguments, inserted text, end column of the text the snippet
        // replaces]. The replaced text starts after the `<<`, at column 12;
        // the list's default edit range covers only the name.
        for (const [text, args, newText, end] of [
            // No other text
            ["Let's try <<te|", undefined, "testy>>${0}<</testy>>", 14],
            ["Let's try <<te|", true, "testy ${0}>><</testy>>", 14],
            ["Let's try <<te|", ["text"], "testy ${0}>><</testy>>", 14],
            // Up to a following >>
            ["Let's try <<te|  >>", false, "testy>>${0}<</testy>>", 18],
            // Following text but no >>
            [
                "Let's try <<te| other stuff",
                undefined,
                "testy>>${0}<</testy>>",
                14,
            ],
        ] as const) {
            it(`should insert ${JSON.stringify(newText)} for a container macro with arguments ${JSON.stringify(args)} at ${JSON.stringify(text)}`, () => {
                const list = completionListAt(text, undefined, {
                    ...emptyProject,
                    macros: [
                        testyContainer(
                            typeof args === "object" ? [...args] : args,
                        ),
                    ],
                }).list;

                expect(list?.items[0].label).to.eql("testy");
                expect(list?.items[0].textEdit).to.eql(
                    TextEdit.replace(Range.create(1, 12, 1, end), newText),
                );
                expect(list?.itemDefaults?.editRange).to.eql(
                    Range.create(1, 12, 1, 14),
                );
            });
        }

        it("should include no closing container macro after a << with following text and a >>", () => {
            const text = "Let's try <<te| other arguments>> stuff";
            const options = {
                ...emptyProject,
                macros: [testyContainer(false)],
            };

            expect(completionLabelsAt(text, undefined, options)?.[0]).to.eql(
                "testy",
            );
            expect(editRangeAt(text, undefined, options)).to.eql(
                Range.create(1, 12, 1, 14),
            );
        });

        it("should include closing macros for container macros after a >>", () => {
            expect(
                completionLabelsAt(
                    "Let's try <<other>> <<testy fooble nope>>|",
                    undefined,
                    {
                        ...emptyProject,
                        macros: [
                            buildMacroInfo({ name: "testy", container: true }),
                        ],
                    },
                )?.[0],
            ).to.eql("<</testy>>");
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
                const results = completionLabelsAt(`<<${text}|`, version, {
                    ...emptyProject,
                    widgets,
                });
                if (labels === undefined) expect(results).to.be.undefined;
                else expect(results).to.have.members(labels);
            });
        }

        for (const version of ["2.0.0", "2.37.3"]) {
            it(`should suggest a widget defined in the project at ${version}`, () => {
                expect(
                    completionLabelsAt("<<myW|", version, {
                        ...emptyProject,
                        widgets: ["myWidget"],
                    }),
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
                    completionLabelsAt("<<custom|", version, {
                        ...emptyProject,
                        macros: customMacros,
                    }),
                ).to.have.members(labels);
            });
        }

        // Each row is [text, passage name, completed text, macros] in a
        // project w/that passage, with SugarCube's macros or else `macros`
        for (const [text, name, completed, macros] of [
            // A string escapes its quote and backslashes
            ['<<goto "Sa|', 'Say "hi"', '<<goto "Say \\"hi\\"', undefined],
            ["<<goto 'Sa|", 'Say "hi"', '<<goto \'Say "hi"', undefined],
            ["<<goto 'It|", "It's", "<<goto 'It\\'s", undefined],
            ['<<goto "a|', "a\\b", '<<goto "a\\\\b', undefined],
            // A bareword that isn't a plain word becomes a string
            ["<<goto Ne|", "Next Room", '<<goto "Next Room"', undefined],
            ["<<goto Sa|", 'Say "hi"', '<<goto "Say \\"hi\\""', undefined],
            ["<<goto tr|", "true", '<<goto "true"', undefined],
            // An HTML attribute escapes its quote as an entity
            [
                '<a data-passage="Sa|',
                'Say "hi"',
                '<a data-passage="Say &quot;hi&quot;',
                undefined,
            ],
            [
                "<a data-passage='It|",
                "It's",
                "<a data-passage='It&#39;s",
                undefined,
            ],
            // A T3LT custom macro's `passage` parameter
            [
                '<<mygo "go" "Ne|',
                "Next",
                '<<mygo "go" "Next',
                [
                    buildMacroInfoWithArgs({
                        name: "mygo",
                        args: ["text &+ passage"],
                    }),
                ],
            ],
        ] as const) {
            it(`should complete ${JSON.stringify(text)} to ${JSON.stringify(completed)} for passage ${JSON.stringify(name)}`, () => {
                expect(
                    textAfterCompleting(text, name, "2.37.3", {
                        ...emptyProject,
                        passages: [name],
                        macros: macros && [...macros],
                    }),
                ).to.equal(completed);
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
                const pace = buildMacroInfoWithArgs({
                    name: "pace",
                    args: ["text |+ 'fast'|'slow'"],
                });

                expect(
                    completionsAt(text, "2.37.3", {
                        ...emptyProject,
                        macros: [pace],
                    })
                        ?.filter(
                            ([, kind]) => kind === CompletionItemKind.Keyword,
                        )
                        .map(([label]) => label) ?? [],
                ).to.have.members(keywords);
            });
        }

        it("should replace a passage argument's text up to its closing quote", () => {
            expect(
                editRangeAt('<<goto "N|ex">>', "2.37.3", {
                    ...emptyProject,
                    passages: ["Next"],
                }),
            ).to.eql(Range.create(1, 8, 1, 11));
        });
    });

    describe("API", () => {
        it("should suggest built-in functions", () => {
            expect(
                completionLabelsAt("<<= clon|\n", "2.35.0", emptyProject),
            ).to.eql(["clone"]);
            expect(editRangeAt("<<= clon|\n", "2.35.0", emptyProject)).to.eql(
                Range.create(1, 4, 1, 8),
            );
        });

        it("should suggest built-in functions in a multi-line macro", () => {
            const text = "<<=\n\nclon|\n";

            expect(completionLabelsAt(text, "2.35.0", emptyProject)).to.eql([
                "clone",
            ]);
            expect(editRangeAt(text, "2.35.0", emptyProject)).to.eql(
                Range.create(3, 0, 3, 4),
            );
        });

        it("should not suggest anything outside a closed macro", () => {
            expect(completionListAt("<<= >>clon|", "2.35.0", emptyProject).list)
                .to.be.null;
        });

        it("should not suggest anything if the open macro is in a previous passage", () => {
            expect(
                completionListAt(
                    "<<=\n\n:: Next Passage\nclon|",
                    "2.35.0",
                    emptyProject,
                ).list,
            ).to.be.null;
        });

        it("should suggest APIs that are available for a given version", () => {
            // This version should return `Save.ok` but not `Save.onLoad` or `Save.onSave`
            expect(
                completionLabelsAt("<<= Save.o|\n", "2.35.0", emptyProject),
            ).to.eql(["Save.ok"]);
            expect(editRangeAt("<<= Save.o|\n", "2.35.0", emptyProject)).to.eql(
                Range.create(1, 4, 1, 10),
            );
        });

        it("should suggest not suggest APIs that are deprecated for a given version", () => {
            // This version should return `Save.onLoad` and `Save.onSave` but not
            // `Save.ok` or the sub-properties of `onLoad` or `onSave`
            expect(
                completionLabelsAt("<<= Save.o|\n", "2.37.0", emptyProject),
            ).to.eql(["Save.onLoad", "Save.onSave"]);
            expect(editRangeAt("<<= Save.o|\n", "2.37.0", emptyProject)).to.eql(
                Range.create(1, 4, 1, 10),
            );
        });

        it("should not suggest Config.debug before 2.2.0", () => {
            expect(completionLabelsAt("<<= Config.d|", "2.1.0", emptyProject))
                .to.be.undefined;
        });

        it("should suggest Config.debug as of 2.2.0", () => {
            expect(
                completionLabelsAt("<<= Config.d|", "2.2.0", emptyProject),
            ).to.eql(["Config.debug"]);
        });

        it("should suggest Config.ui.updateStoryElements as of 2.0.0", () => {
            expect(
                completionLabelsAt("<<= Config.ui.u|", "2.0.0", emptyProject),
            ).to.eql(["Config.ui.updateStoryElements"]);
        });

        it("should suggest an API object's available members after its name and a trailing dot", () => {
            expect(
                completionLabelsAt("<<= Save.|", "2.36.0", emptyProject),
            ).to.have.members([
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
            expect(
                completionLabelsAt("<<= Save.|", "2.37.0", emptyProject),
            ).to.have.members([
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
                completionLabelsAt(
                    "<<= Save.browser.|",
                    "2.37.0",
                    emptyProject,
                ),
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
            expect(
                completionLabelsAt("<<= Sa|", "2.37.0", emptyProject),
            ).to.eql(["Save"]);
        });

        it("should suggest an API object's members from a partial member name", () => {
            expect(
                completionLabelsAt("<<= Save.b|", "2.37.0", emptyProject),
            ).to.have.members(["Save.base64", "Save.browser"]);
        });

        it("should suggest a namespace from a partial path as a module", () => {
            expect(
                completionsAt("<<= Save.br|", "2.37.0", emptyProject),
            ).to.eql([["Save.browser", CompletionItemKind.Module]]);
        });

        it("should give each member after a trailing dot its own kind", () => {
            expect(
                completionsAt("<<= Save.|", "2.37.0", emptyProject),
            ).to.have.deep.members([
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
                expect(
                    completionsAt(`<<= ${text}|`, version, emptyProject),
                ).to.eql([[label, CompletionItemKind[kindName]]]);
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
                expect(completionLabelsAt(`<<= ${text}|`, before, emptyProject))
                    .to.be.undefined;
                expect(
                    completionLabelsAt(`<<= ${text}|`, since, emptyProject),
                ).to.eql([label]);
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
                const results = completionLabelsAt(
                    `<<= ${text}|`,
                    version,
                    emptyProject,
                );
                if (labels === undefined) expect(results).to.be.undefined;
                else expect(results).to.have.members(labels);
            });
        }

        it("should replace the whole path, prefix included, after window.SugarCube.", () => {
            expect(
                editRangeAt(
                    "<<= window.SugarCube.Sa|\n",
                    "2.37.3",
                    emptyProject,
                ),
            ).to.eql(Range.create(1, 4, 1, 23));
        });

        it("should suggest each exported top-level name after SugarCube.", () => {
            const results = completionLabelsAt(
                "<<= SugarCube.|",
                "2.37.3",
                emptyProject,
            );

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
