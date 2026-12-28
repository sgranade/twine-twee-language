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
 * A passage with SugarCube's macros, in a project.
 *
 * @param textWithCursor Document text with `|` at the cursor. A `:: Passage`
 * header goes before it unless it starts with `::`.
 * @param formatVersion SugarCube version.
 * @param options What the project holds.
 * @returns The passage's document, the cursor's position, the project's index,
 * and the SugarCube parser.
 */
function projectAt(
    textWithCursor: string,
    formatVersion: string | undefined,
    {
        project = "fixture",
        macros,
        widgets = [],
        passages = [],
        references = [],
    }: ProjectOptions = {},
) {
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
            kind: OSugarCubeSymbolKind.StoryMacro,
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
    return { doc, position: doc.positionAt(offset), index, parser };
}

/**
 * Completions at the `|` in a passage w/SugarCube's macros.
 *
 * @param textWithCursor Document text with `|` at the cursor.
 * @param formatVersion SugarCube version.
 * @param options What the project holds.
 * @returns The passage's document and the list, if there is one.
 */
function completionListAt(
    textWithCursor: string,
    formatVersion: string | undefined,
    options?: ProjectOptions,
): { doc: TextDocument; list: CompletionList | null | undefined } {
    const { doc, position, index, parser } = projectAt(
        textWithCursor,
        formatVersion,
        options,
    );
    return {
        doc,
        list: parser?.generateCompletions(doc, position, [], index),
    };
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

// A passage that defines a `<<box>>` story macro, up to the start of the next
// passage's text
const boxWidget = (container: string) =>
    `:: Box [widget]\n<<widget "box" ${container}>>x<</widget>>\n\n:: Passage\n`;
const boxMacro = (tags: string) =>
    `:: Box [script]\nMacro.add("box", { ${tags} handler() {} });\n\n:: Passage\n`;

// A project with only the story data
const emptyProject = { project: "empty" } as const;

// A MacroContext's members as of SugarCube 2.37.0 w/o the deprecated
// `contextHas`, `contextSelect`, `contextSelectAll` and `createShadowWrapper`
const macroContextMembers = [
    "args",
    "name",
    "output",
    "parent",
    "parser",
    "payload",
    "self",
    "error",
    "contextFilter",
    "contextFind",
    "contextSome",
    "shadowHandler",
];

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

// Passages the fixture project offers in `StoryInterface`
const interfaceNames = [
    "Audio",
    "Other",
    "StoryData",
    "StoryInit",
    "StoryInterface",
    "Templates",
];

describe("SugarCube Completions", () => {
    // If a row's [text, labels] then it's at SugarCube v2.37.3.
    // If it's [text, labels, version], then it's at that version, or unknown
    // if version is `undefined`. Labels can be in any order. An empty list
    // means no list or an empty one.
    for (const [group, rows] of Object.entries({
        "Variables, templates and audio IDs": [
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
            ["<<= State.active.variables.go|", ["gold"]],
            ["<<= SugarCube.State.active.variables.go|", ["gold"]],
            ["<<= State.active.temporary.|", []],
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
            ["[[?yo|->P]]", []],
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
        ],
        "Macros and blocks": [
            ["<<if $x>>|", ["<</if>>"]],
            ['<<link "go">>|', ["<</link>>"]],
            // Only after an opening container macro
            ["<<set $x to 1>>|", []],
            ["<<if $x>><</if>>|", []],
            ["<<if $x>><<endif>>|", []],
            // Only if the container is unclosed
            ["<<if $a>>|x<</if>>", []],
            ["<<if $a>>|<<endif>>", []],
            ["<<if $a>><<if $b>>|<</if>>", ["<</if>>"]],
            ["<<if $a>><<if $b>>|<</if>><</if>>", []],
            ["<<if $a>>|x<</if>> <<if $c>>y", []],
            ["<<if $a>>|<<if $b>>x<</if>>", ["<</if>>"]],
            ['<<link "a">><<if $x>>|<</link>>', ["<</if>>"]],
            ["<<if $x>>|\n\n:: Next\n<</if>>", ["<</if>>"]],
            // SugarCube counts tags in unparsed text inside a container's body
            ["<<if $a>>|<<if $b>>/* <</if>> */<</if>>", []],
            ["<<if $a>>/* <</if>> */<<if $b>>|<</if>>", []],
            ["<<if $a>><<if $b>>|/* <</if>> */<</if>>", []],
            [
                "<<if $a>>|<<if $b>><!-- <<if $c>> --><</if>><</if>>",
                ["<</if>>"],
            ],
            // But a closing tag there doesn't stop the offer if there's no
            // other for the container and the offered tag leaves none over
            ["<<if $x>>|/* <</if>> */", ["<</if>>"]],
            ["<<if $x>>|<!-- <</if>> -->", ["<</if>>"]],
            ["<<if $x>>|{{{ <</if>> }}}", ["<</if>>"]],
            ["<<if $x>>|a /* <</if>> */ b<</if>>", []],
            ["<<if $x>>|<!-- <</if>> --><</if>>", []],
            ["/* <<if $a>> */<<if $b>>|<</if>>", []],
            ["<<if $x>>|<nowiki><</if>></nowiki>", ["<</if>>"]],
            // Tags in macro arguments and script bodies don't count
            // A URL runs into the tag after it, but SugarCube still finds the tag
            ["<<if $x>>|https://example.com<</if>>", []],
            ["<<if $a>>https://a.com<</if>><<if $b>>|<</if>>", []],
            ["<<if $a>>|https://a.com<<if $b>>x<</if>>", ["<</if>>"]],
            ['<<if $x>>|<<print "<</if>>">>', ["<</if>>"]],
            ["<<if $x>>|<<script>><</if>><</script>>", ["<</if>>"]],
            // A script body is code, not markup
            ["<<script>>/* <<if $a>> */<</script>><<if $b>>|<</if>>", []],
            ["<<script>>|x", ["<</script>>"]],
            ["<<script>>|let s = '[[a'; // <!-- \n<</script>>", []],
            ["<<script>>|<</script>><<script>>x", []],
            // Container story macros
            [`${boxWidget("container")}<<box 1>>|`, ["<</box>>"]],
            [`${boxWidget("container")}<<box 1>>|<</box>>`, []],
            [`${boxWidget("container")}<<box 1>>|<<endbox>>`, []],
            [`${boxWidget("container")}<<box>><<box>>|<</box>>`, ["<</box>>"]],
            [`${boxWidget("container")}<<box>><</box>>|`, []],
            [`${boxWidget("container")}<<box>><<endbox>>|`, []],
            [`${boxWidget("")}<<box 1>>|`, []],
            [`${boxMacro("tags: null,")}<<box 1>>|`, ["<</box>>"]],
            [`${boxMacro("")}<<box 1>>|`, []],
            // Child macros only inside an open parent
            ["<<els|", []],
            ["<<if true>><<els|", ["elseif", "else"]],
            ["<<cas|", []],
            ["<<switch $x>><<cas|", ["case"]],
            ["<<if true>><</if>><<els|", []],
            ["<<if true>><<endif>><<els|", []],
            ["<<for _i to 0; _i lt 3; _i++>><<bre|", ["break"]],
            ["<<createplaylist 'p'>><<tra|", ["track"]],
            ["<<if true>>\ntext\n<<els|", ["elseif", "else"]],
            ['<<if true>><<link "go">><<els|', ["elseif", "else"]],
            // Open containers' names after `<</` (the sort test below pins their
            // order)
            ["<<if true>>x<</|", ["if"]],
            ["<<if true>><<for _i range 3>>x<</|", ["for", "if"]],
            ["<<if true>>x<</i|", ["if"]],
            ["<</|", []],
            ['<<widget "w">>x<</|', ["widget"]],
            ["<<if true>>\nx\n<</|", ["if"]],
            ["<<if true>><<if false>>x<</|", ["if"]],
            ["<<if true>><</if>>x<</|", []],
            // Only `<</script>>` closes anything in a `<<script>>` body
            ["<<script>>x<</|", ["script"]],
            ["<<if true>><<script>>x<</|", ["script"]],
            ["<<if true>><<script>>x<</|script>>", ["script"]],
            ["<<script>>x<</i|", []],
            ['<<script>>"<</|"', ["script"]],
            // A closing tag being typed ends the body, so a comment it's in
            // is plain text
            ["<<script>>/* <</| */", ["script"]],
            ["<<if true>>/* <</| */", ["if"]],
            ["/* <</| */", []],
            // Closing name comes before script completions
            ["<<script>>x<</s|", ["script"]],
            // A script passage has no macros to close
            [":: P [script]\n<</setu|", ["setup"]],
            // Nothing in passages SugarCube doesn't read as markup
            [":: S [stylesheet]\n<<if $x>>|", []],
            [":: S [a stylesheet]\n<<pr|", []],
            [":: S [stylesheet]\n<<if $x>>x<</|", []],
            [":: S [stylesheet]\n$go|", []],
            [":: S [stylesheet]\n<<= $go|", []],
            [":: S [stylesheet]\n?yo|", []],
            [":: S [stylesheet]\n<<script>>Sa|", []],
            [":: StoryData\n<<if $x>>|", []],
            [":: StoryInterface\n<<pr|", []],
            [':: StoryInterface {"position":"1,2"}\n$go|', []],
            [":: StoryTitle\n?yo|", []],
            [":: S [Twine.image]\n<<pr|", []],
            [":: S [Twine.audio]\n$go|", []],
            [":: S [Twine.private]\n<<pr|", []],
            [":: S [annotation]\n<<pr|", []],
            // SugarCube does read this attribute in `StoryInterface`
            [':: StoryInterface\n<div data-passage="|"></div>', interfaceNames],
            [':: StoryInterface\n<!-- <div data-passage="|"></div> -->', []],
            [
                ":: StoryInterface\n<div data-passage='Oth|'></div>",
                interfaceNames,
            ],
            [
                ':: StoryInterface\n<div data-init-passage="|"></div>',
                interfaceNames,
            ],
            [
                ":: StoryInterface\n<div DATA-INIT-PASSAGE='Oth|'></div>",
                interfaceNames,
            ],
            [
                ':: StoryInterface\n<!-- <div data-init-passage="|"></div> -->',
                [],
            ],
            // A sigil doesn't start a variable there
            [
                ':: StoryInterface\n<div data-passage="$|"></div>',
                interfaceNames,
            ],
            [
                ':: StoryInterface\n<div data-init-passage="_t|"></div>',
                interfaceNames,
            ],
            // Each attribute's first version
            [':: StoryInterface\n<div data-passage="|"></div>', [], "2.27.0"],
            [
                ':: StoryInterface\n<div data-passage="|"></div>',
                interfaceNames,
                "2.28.0",
            ],
            [
                ':: StoryInterface\n<div data-init-passage="|"></div>',
                [],
                "2.35.0",
            ],
            [
                ':: StoryInterface\n<div data-init-passage="|"></div>',
                interfaceNames,
                "2.36.0",
            ],
            [
                ':: StoryInterface\n<div data-init-passage="|"></div>',
                interfaceNames,
                undefined,
            ],
            // SugarCube doesn't load this passage
            [
                ':: StoryInterface [annotation]\n<div data-passage="|"></div>',
                [],
            ],
            // Only `StoryInterface` has this attribute
            ['<div data-init-passage="|"></div>', []],
            // Other special passages are markup
            [":: StoryCaption\n<<if $x>>|", ["<</if>>"]],
            [":: StoryCaption\n$go|", ["$gold"]],
            [":: StoryInit [nobr]\n<<pr|", ["print", "prepend"]],
            [":: stylesheet\n<<pr|", ["print", "prepend"]],
            // SugarCube wikifies a link's text, so a string still gets
            // variables, but a `<<` in it doesn't open a macro
            ['<<link "$x|', ["$x"]],
            // A variable can name the passage
            ["<<goto $x|", ["$x"]],
            ['<<= "<<se|', []],
            // A `<<` in a comment or a block SugarCube doesn't parse
            ["/% <<se| %/", []],
            ["<!-- <<se| -->", []],
            ["{{{ <<se| }}}", []],
            ['""" <<se| """', []],
            ["<nowiki><<se|</nowiki>", []],
            ["<html><<se|</html>", []],
            ["<script><<se|</script>", []],
            ["<style><<se|</style>", []],
            // An opener inside a macro tag, complete or being typed, is
            // part of the tag
            ['<<set $z to "/*">> <<pr| */', ["print", "prepend"]],
            ['<<set $z to "/*" + $go|>> */', ["$gold"]],
            ['<<set $z to "/*" + $go| */', ["$gold"]],
            // A quoted string in a macro tag can span newlines
            ['<<set $x to "a\n>> <<pr|">>', []],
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
            ["/* <<pr| */", []],
            // Complete markup that starts first takes openers and macro
            // tags; a link being typed doesn't
            ["[[a/*b->P]] <<pr| */", ["print", "prepend"]],
            ['<a title="<<pr|">', []],
            ["[[<<pr|", ["print", "prepend"]],
            // An SVG block hides everything but the <a> and <image> tags
            ["<svg><<pr|</svg>", []],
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
            ['<svg><rect @title="$go|"/></svg>', []],
            // HTML entities in TwineScript attributes
            ['<b @title="$gold &gt; $go|">', ["$gold"]],
            ['<b @title="&quot;a&quot; ne|">', ["neq"]],
            // One that's partly typed
            ['<b @title="$gold &n|">', []],
            ['<b @title="$gold &amp;&n|">', []],
            ['<b @title="$gold &&n|">', ["not", "ndef"]],
            ['<svg><rect data-passage="|"/></svg>', []],
            // A malformed attribute before `data-passage` breaks the tag
            ['<a "x" data-passage="Sa|', []],
            // Script code gets APIs
            [":: S [script]\nSa|", ["Save"]],
            [":: S [script]\nSave.b|", ["Save.base64", "Save.browser"]],
            ["<<script>>\nSa|\n<</script>>", ["Save"]],
            [':: S [script]\nconst a = "<<";\nSa|', ["Save"]],
            [":: S [script]\nSave.sl|", []], // Deprecated in 2.37.0
            [":: S [script]\nSave.sl|", ["Save.slots"], "2.36.0"],
            [":: S [script]\ntrig|", [], "2.36.0"],
            // Story variables through a state root and story data objects'
            // properties (but sigils aren't variables in JavaScript)
            [":: S [script]\nState.variables.go|", ["gold"]],
            [":: S [script]\nsetup.d|", ["difficulty"]],
            [":: S [script]\n$go|", []],
            ["<<script>>$go|", []],
            // Through an alias
            [
                ":: S [script]\nconst v = State.variables; v.|",
                ["x", "gold", "player"],
            ],
            [":: S [script]\nconst v = State.variables; v.go|", ["gold"]],
            [":: S [script]\nconst v = State.variables; v.player.|", ["name"]],
            [
                ":: S [script]\nconst v = State.variables; v?.player?.|",
                ["name"],
            ],
            [":: S [script]\nconst t = State.temporary; t.|", ["tmpOther"]],
            [":: S [script]\nconst v = variables(); v.go|", ["gold"]],
            [":: S [script]\nconst t = temporary(); t.|", ["tmpOther"]],
            [
                ":: S [script]\nconst v = SugarCube.State.variables; v.go|",
                ["gold"],
            ],
            [
                ":: S [script]\nconst v = window.SugarCube.State.variables; v.go|",
                ["gold"],
            ],
            [
                ":: S [script]\nconst v = State.active.variables; v.go|",
                ["gold"],
            ],
            [
                ":: S [script]\nconst m = State.active; m.variables.go|",
                ["gold"],
            ],
            [
                ":: S [script]\nconst { variables } = State; variables.go|",
                ["gold"],
            ],
            [
                ":: S [script]\nconst a = State.variables, b = a; b.go|",
                ["gold"],
            ],
            [":: S [script]\nconst $v = State.variables; $v.go|", ["gold"]],
            [":: S [script]\nconst s = setup; s.|", ["difficulty"]],
            [":: S [script]\nconst s = SugarCube.setup; s.|", ["difficulty"]],
            [
                ':: S [script]\nSetting.addToggle("hints", {}); const s = settings; s.|',
                ["hints"],
            ],
            [
                ":: S [script]\nconst setup = State.variables; setup.go|",
                ["gold"],
            ],
            // Of a variable
            [":: S [script]\nconst p = State.variables.player; p.|", ["name"]],
            [":: S [script]\nconst p = State.getVar('$player'); p.|", ["name"]],
            [
                ":: S [script]\nconst { player } = State.variables; player.|",
                ["name"],
            ],
            // In half-typed code
            [
                ":: S [script]\nconst v = State.variables;\nif (v.|",
                ["x", "gold", "player"],
            ],
            [":: S [script]\nconst v = State.variables;\nif (v.go|", ["gold"]],
            [
                ":: S [script]\nconst v = State.variables;\n$(document).on('x', () => { v.|",
                ["x", "gold", "player"],
            ],
            [
                ":: S [script]\nconst v = State.variables;\nif (v.|) {\n    f();\n}\nconst w = 1;",
                ["x", "gold", "player"],
            ],
            [
                ":: S [script]\nconst v = State.variables;\nv.|\nconst w = 1;",
                ["x", "gold", "player"],
            ],
            [
                ":: S [script]\nconst v = State.variables;\nv.player?.|",
                ["name"],
            ],
            // Names that aren't aliases, or are reassigned or shadowed
            [":: S [script]\nlet v = State.variables; v = {}; v.|", []],
            [
                ":: S [script]\nconst v = State.variables; function f(v) { v.| }",
                [],
            ],
            [":: S [script]\nconst v = {}; v.|", []],
            [":: S [script]\nconst m = State.active; m.temporary.|", []],
            [
                ":: S [script]\nfunction f(State) { State.variables.go| }",
                ["gold"],
            ],
            ["<<script>>const v = State.variables; v.go|<</script>>", ["gold"]],
            ["<<script>>const v = State.variables;\nif (v.go|", ["gold"]],
            [
                '<<widget "w">><<script>>const t = State.temporary; t.ar|<</script>>',
                ["args"],
            ],
            // Not at TwineScript sites
            ["<<script TwineScript>>const v = State.variables; v.|", []],
            // A TwineScript body has sigiled variables
            ["<<script TwineScript>>$go|", ["$gold"]],
            ["<<script TwineScript>>$player.na|", ["name"]],
            ["<<script TwineScript>>Sa|", ["Save"]],
            // Task objects and SugarCube's members of host objects only in
            // script code
            [":: S [script]\nprer|", ["prerender"], "2.30.0"],
            [":: S [script]\nprer|", [], "2.31.0"],
            ["<<script>>prer|", ["prerender"], "2.30.0"],
            ["<<= prer|", [], "2.30.0"],
            [":: S [script]\nJSON.re|", ["JSON.reviveWrapper"], "2.36.0"],
            [":: S [script]\nJSON.re|", [], "2.37.0"],
            [":: S [script]\nJSON.p|", [], "2.36.0"],
            [":: S [script]\nJS|", [], "2.36.0"],
            ["<<= JSON.re|", [], "2.36.0"],
            // A passage header
            [":: P $x|", []],
            // A string or comment in a macro's arguments
            ["<<print 'Sa|", []],
            ["<<= /* Sa|", []],
            ["<<= $x\n// Sa|\n>>", []],
        ],
        API: [
            ["<<= clon|", ["clone"], "2.35.0"],
            ["<<= Sa|", ["Save"], "2.37.0"],
            ["<<= Sug|", ["SugarCube"]],
            ["<<= Config.ui.u|", ["Config.ui.updateStoryElements"], "2.0.0"],
            // `Save.ok` until 2.37.0, `Save.onLoad` and `Save.onSave` from then on
            ["<<= Save.o|", ["Save.ok"], "2.35.0"],
            ["<<= Save.o|", ["Save.onLoad", "Save.onSave"], "2.37.0"],
            ["<<= Save.b|", ["Save.base64", "Save.browser"], "2.37.0"],
            // Without a format version, completions don't gate by version or
            // drop deprecated APIs
            [
                "<<= Save.o|",
                ["Save.ok", "Save.onLoad", "Save.onSave"],
                undefined,
            ],
            ["<<= Save.b|", ["Save.base64", "Save.browser"], undefined],
            [
                "<<= Config.saves.a|",
                ["Config.saves.autoload", "Config.saves.autosave"],
                undefined,
            ],
            ["<<= Story.t|", ["Story.title"], undefined],
            ["<<= trig|", ["triggerEvent"], undefined],
            // After the `SugarCube.` prefix, only what SugarCube exports
            [
                "<<= SugarCube.Save.b|",
                ["SugarCube.Save.base64", "SugarCube.Save.browser"],
            ],
            ["<<= SugarCube.Save.ok|", []], // Deprecated in 2.37.0
            ["<<= SugarCube.Lo|", []], // `LoadScreen` isn't exported
            ["<<= SugarCube.Templ|", []], // Nor is `Template`
            ["<<= SugarCube.l10n|", []], // Nor is `l10nStrings`
            ["<<= SugarCube.cl|", []], // Nor are global functions
            ["<<= SugarCube.prer|", []], // Nor are task objects
            ["<<= SugarCube.Sug|", []],
            // A `>>` inside a string doesn't end the macro and a `<<` in a
            // string doesn't open one
            ['<<= ">>" + Sa|', ["Save"]],
            ['<<= "<<" + Sa|', ["Save"]],
            // After a closed string, and in a template substitution, which
            // is an expression
            ['<<= "a" + Sa|', ["Save"]],
            ["<<= `${Sa|", ["Save"]],
            // A macro handler's MacroContext in script code
            [
                ':: S [script]\nMacro.add("m", { handler() { this.| } });',
                macroContextMembers,
                "2.37.0",
            ],
            [
                "<<script>>Macro.add('m', { handler: function () { this.| } });<</script>>",
                [
                    "args",
                    "name",
                    "output",
                    "parent",
                    "parser",
                    "payload",
                    "self",
                    "error",
                    "contextHas",
                    "contextSelect",
                    "contextSelectAll",
                    "createShadowWrapper",
                ],
                "2.36.0",
            ],
            [
                ':: S [script]\nMacro.add("m", { handler() { [1].forEach(() => this.|); } });',
                macroContextMembers,
                "2.37.0",
            ],
            [
                ':: S [script]\nMacro.add("m", { handler() { function f() { this.| } } });',
                [],
            ],
            [":: S [script]\nthis.|", []],
            [
                ':: S [script]\nMacro.add("m", { handler() { this.args.| } });',
                ["full", "raw"],
            ],
            [
                ':: S [script]\nMacro.add("m", { handler() { const self = this; self.con| } });',
                ["contextFilter", "contextFind", "contextSome"],
            ],
            // While the rest of the script is broken
            [
                ':: S [script]\nMacro.add("m", { handler() { this.| } });\nconst = ;',
                macroContextMembers,
                "2.37.0",
            ],
            // A Passage object
            [
                ':: S [script]\nconst p = Story.get("A"); p.|',
                ["id", "name", "tags", "text", "processText"],
                "2.37.0",
            ],
            [
                ":: S [script]\nStory.find(p => p.tags.length).|",
                [
                    "domId",
                    "title",
                    "tags",
                    "text",
                    "description",
                    "processText",
                ],
                "2.36.0",
            ],
            [':: S [script]\nStory.get("A")?.ta|', ["tags"]],
            [
                ':: S [script]\nStory.get("A")?.|',
                ["id", "name", "tags", "text", "processText"],
                "2.37.0",
            ],
            [':: S [script]\nconst $p = Story.get("A"); $p.ta|', ["tags"]],
            // Not at TwineScript sites
            ['<<script TwineScript>>Story.get("A").|', []],
            ['<<= Story.get("A").|', []],
        ],
    } as const)) {
        describe(group, () => {
            for (const row of rows) {
                const [text, labels] = row;
                const version = row.length === 3 ? row[2] : "2.37.3";
                it(`should suggest ${labels.join(", ") || "nothing"} at ${JSON.stringify(text)} in ${version ?? "an unknown version"}`, () => {
                    expect(
                        completionLabelsAt(text, version) ?? [],
                    ).to.have.members(labels);
                });
            }
        });
    }

    // The browser decodes HTML entities in an attribute before SugarCube
    // evaluates it. Each row is [TwineScript with entities up to the position,
    // the same decoded, whether it has completions].
    for (const [encoded, decoded, hasCompletions] of [
        ["&quot;Sa", "'Sa", false],
        ["&quot;a&quot; ", "'a' ", true],
        ["&quot;a&quot; n", "'a' n", true],
        ["&quot;a&quot; + Sa", "'a' + Sa", true],
        ["$gold &gt; $go", "$gold gt $go", true],
        ["$gold &amp;&amp; n", "$gold and n", true],
        ["$n to &quot;a&quot; ", "$n to 'a' ", true],
    ] as const) {
        for (const attribute of ["@title", "data-setter"]) {
            it(`should suggest the same at ${encoded} as at ${decoded} in ${attribute}`, () => {
                const labelsAt = (code: string) =>
                    completionLabelsAt(
                        `<a ${attribute}="${code}|">`,
                        "2.37.3",
                    ) ?? [];

                const result = labelsAt(encoded);

                expect(result).to.have.members(labelsAt(decoded));
                expect(result.length > 0).to.equal(hasCompletions);
            });
        }
    }

    // Each row is [text, label, kind, completed text], at SugarCube 2.37.3,
    // or with a version after them
    for (const [group, rows] of Object.entries({
        // The completed text has the snippet's tab stops
        "Container names": [
            // If there's already a closing tag, a macro that can take arguments
            // gets only its name
            ["<<i|>>x<</if>>", "if", "Function", "<<if >>x<</if>>"],
            ["<<i|>>x<<endif>>", "if", "Function", "<<if >>x<<endif>>"],
            ["<<i|\nx<</if>>", "if", "Function", "<<if \nx<</if>>"],
            ["<<i| $x>>y<</if>>", "if", "Function", "<<if $x>>y<</if>>"],
            ["<<d|>>x<</do>>", "do", "Function", "<<do>>x<</do>>"],
            ["<<d|\nx<</do>>", "do", "Function", "<<do\nx<</do>>"],
            // One that can't still gets its `>>`
            [
                "<<nob|>>x<</nobr>>",
                "nobr",
                "Function",
                "<<nobr>>${0}x<</nobr>>",
            ],
            [
                "<<nob|\nx<</nobr>>",
                "nobr",
                "Function",
                "<<nobr>>${0}\nx<</nobr>>",
            ],
            [
                "<<scrip|>>'[[a';<</script>>",
                "script",
                "Function",
                "<<script>>${0}'[[a';<</script>>",
            ],
            // It belongs to a container that's already open
            [
                "<<if $a>><<i|>><</if>>",
                "if",
                "Function",
                "<<if $a>><<if ${1}>>${0}<</if>><</if>>",
            ],
            [
                "<<if $a>><<i|>><</if>><</if>>",
                "if",
                "Function",
                "<<if $a>><<if >><</if>><</if>>",
            ],
            // It's in a comment
            [
                "<<i|>>/* <</if>> */",
                "if",
                "Function",
                "<<if ${1}>>${0}<</if>>/* <</if>> */",
            ],
            // Container story macros
            [
                `${boxWidget("container")}<<bo|>>x`,
                "box",
                "Function",
                `${boxWidget("container")}<<box\${1}>>\${0}<</box>>x`,
            ],
            [
                `${boxWidget("container")}<<bo|>>x<</box>>`,
                "box",
                "Function",
                `${boxWidget("container")}<<box>>x<</box>>`,
            ],
        ],
        "Variables, templates and audio IDs": [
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
            // An unclosed string's value ends at the position
            ['<<audio "b|gm', "bgm", "Constant", '<<audio "bgmgm'],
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
            // The edit is to the source, not the decoded text
            [
                '<b @title="1 &lt; $go|ld &gt; 2">',
                "$gold",
                "Variable",
                '<b @title="1 &lt; $gold &gt; 2">',
            ],
            [
                '<b @title="1 &lt; &#36;go|">',
                "$gold",
                "Variable",
                '<b @title="1 &lt; $gold">',
            ],
            [
                '<b @title="&#36;player.n&#97;|">',
                "name",
                "Property",
                '<b @title="&#36;player.name">',
            ],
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
                ":: S [script]\nconst v = State.variables; v.go|ld;",
                "gold",
                "Variable",
                ":: S [script]\nconst v = State.variables; v.gold;",
            ],
            [
                ":: S [script]\nconst v = State.variables; v.player.|",
                "name",
                "Property",
                ":: S [script]\nconst v = State.variables; v.player.name",
            ],
            [
                ":: S [script]\nconst s = setup; s.d|",
                "difficulty",
                "Property",
                ":: S [script]\nconst s = setup; s.difficulty",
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
            // A MacroContext or Passage object's member replaces only the
            // name after the dot
            [
                ':: S [script]\nMacro.add("m", { handler() { this.con|t } });',
                "contextSome",
                "Method",
                ':: S [script]\nMacro.add("m", { handler() { this.contextSome } });',
                "2.37.0",
            ],
            [
                ':: S [script]\nStory.get("A").ta|',
                "tags",
                "Property",
                ':: S [script]\nStory.get("A").tags',
                "2.37.0",
            ],
        ],
        API: [
            [
                "<<= Save.br|",
                "Save.browser",
                "Module",
                "<<= Save.browser",
                "2.37.0",
            ],
            ["<<= Config.u|", "Config.ui", "Module", "<<= Config.ui", "2.0.0"],
            [
                "<<= Save.browser.sl|",
                "Save.browser.slot",
                "Module",
                "<<= Save.browser.slot",
                "2.37.0",
            ],
            [
                "<<= Save.browser.cl|",
                "Save.browser.clear",
                "Method",
                "<<= Save.browser.clear",
                "2.37.0",
            ],
            [
                "<<= Save.browser.si|",
                "Save.browser.size",
                "Property",
                "<<= Save.browser.size",
                "2.37.0",
            ],
            [
                "<<= Config.ui.u|",
                "Config.ui.updateStoryElements",
                "Property",
                "<<= Config.ui.updateStoryElements",
                "2.0.0",
            ],
            // API objects without members
            ["<<= Browse|", "Browser", "Module", "<<= Browser", "2.37.0"],
            ["<<= DebugBa|", "DebugBar", "Module", "<<= DebugBar", "2.37.0"],
            ["<<= Ha|", "Has", "Module", "<<= Has", "2.37.0"],
            ["<<= L10|", "L10n", "Module", "<<= L10n", "2.37.0"],
            ["<<= Passag|", "Passage", "Module", "<<= Passage", "2.37.0"],
            ["<<= Scriptin|", "Scripting", "Module", "<<= Scripting", "2.37.0"],
            ["<<= Uti|", "Util", "Module", "<<= Util", "2.37.0"],
            [
                "<<= Visibilit|",
                "Visibility",
                "Module",
                "<<= Visibility",
                "2.37.0",
            ],
            ["<<= Wikifie|", "Wikifier", "Module", "<<= Wikifier", "2.37.0"],
            [
                "<<= l10nString|",
                "l10nStrings",
                "Module",
                "<<= l10nStrings",
                "2.37.0",
            ],
            ["<<= sessio|", "session", "Module", "<<= session", "2.37.0"],
            ["<<= storag|", "storage", "Module", "<<= storage", "2.37.0"],
            ["<<= versio|", "version", "Module", "<<= version", "2.37.0"],
            ["<<= clon|", "clone", "Function", "<<= clone", "2.0.0"],
            ["<<= clon|", "clone", "Function", "<<= clone", "2.37.0"],
            ["<<= setu|", "setup", "Variable", "<<= setup", "2.37.0"],
            ["<<= settin|", "settings", "Variable", "<<= settings", "2.37.0"],
            // SugarCube's exports on the `SugarCube` global
            ["<<= Sug|", "SugarCube", "Module", "<<= SugarCube"],
            [
                "<<= SugarCube.Sa|",
                "SugarCube.Save",
                "Module",
                "<<= SugarCube.Save",
            ],
            [
                "<<= SugarCube.Save.br|",
                "SugarCube.Save.browser",
                "Module",
                "<<= SugarCube.Save.browser",
            ],
            [
                "<<= SugarCube.setu|",
                "SugarCube.setup",
                "Variable",
                "<<= SugarCube.setup",
            ],
            [
                "<<= SugarCube.Uti|",
                "SugarCube.Util",
                "Module",
                "<<= SugarCube.Util",
            ],
            [
                "<<= window.SugarCube.Sa|",
                "window.SugarCube.Save",
                "Module",
                "<<= window.SugarCube.Save",
            ],
        ],
    } as const)) {
        describe(group, () => {
            for (const row of rows) {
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
        });
    }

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

        // Each row is [description, text, expected labels]
        for (const [description, text, expected] of [
            [
                "a copy's shape source",
                "<<set setup.vars.tempy.descs to 1>><<set setup.vars.tempy.dark to 1>><<set setup.vars.tempy.x to 1>>\n" +
                    "<<set _v to setup.vars.tempy>><<set $tempy.descs to _v.d|",
                ["dark", "descs"],
            ],
            [
                "a copy's shape source, listing a name it shares once",
                "<<set $player.hp to 1>><<print $player.mp>>\n" +
                    "<<set _p to $player>><<set _p.hp to 2>><<set _p.extra to 1>><<print _p.|",
                ["extra", "hp", "mp"],
            ],
            [
                "a chain of shape sources",
                "<<set $player.hp to 1>><<set _p to $player>><<set _q to _p>><<print _q.|",
                ["hp"],
            ],
            [
                "a cycle of shape sources",
                "<<set _a to _b>><<set _b to _a>><<set _b.x to 1>><<print _a.|",
                ["x"],
            ],
            [
                "an ancestor's shape source",
                "<<set setup.vars.tempy.descs.long to 1>>\n" +
                    "<<set _v to setup.vars.tempy>><<print _v.descs.|",
                ["long"],
            ],
            [
                "a property's own shape source",
                "<<set $x.y to 1>><<set _v to setup.vars.tempy>><<set _v.descs to $x>><<print _v.descs.|",
                ["y"],
            ],
            [
                "clone() and object spread",
                "<<set $a.one to 1>><<set $b.two to 1>>\n" +
                    "<<set _c to clone($a)>><<set _c to {...$b}>><<print _c.|",
                ["one", "two"],
            ],
            [
                "an opaque shape source",
                "<<set $player to fn()>><<set $player.hp to 1>><<set _p to $player>><<print _p.|",
                ["hp"],
            ],
            [
                "a shape source in script code",
                "<<set $player.hp to 1>><<set _p to $player>><<run State.temporary.p.|",
                ["hp"],
            ],
            [
                "a story variable's shape source in script code",
                "<<set $player.hp to 1>><<set $p to $player>><<run State.variables.p.|",
                ["hp"],
            ],
        ] as const) {
            it(`should suggest properties through ${description}`, () => {
                expect(
                    completionLabelsAt(text, undefined, emptyProject),
                ).to.have.members(expected);
            });
        }

        // Each row is [description, text]
        for (const [description, text] of [
            [
                "a copy's properties",
                "<<set $player.hp to 1>><<set _p to $player>><<set _p.extra to 1>><<print $player.|",
            ],
            [
                "a sibling copy's shape source",
                "<<set $player.hp to 1>><<set $enemy.sword to 1>><<set _p to $player>><<set _p to $enemy>><<print $player.|",
            ],
        ] as const) {
            it(`shouldn't suggest properties through ${description}`, () => {
                expect(
                    completionLabelsAt(text, undefined, emptyProject),
                ).to.have.members(["hp"]);
            });
        }
    });

    describe("Macros", () => {
        const testy = buildMacroInfo({ name: "testy" });
        // A container macro with the given arguments
        const testyContainer = (
            args: boolean | readonly string[] | undefined,
        ): MacroInfo =>
            typeof args === "object"
                ? buildMacroInfoWithArgs({
                      name: "testy",
                      container: true,
                      args: [...args],
                  })
                : {
                      ...buildMacroInfo({ name: "testy", container: true }),
                      arguments: args,
                  };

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
                const options = { ...emptyProject, ...extraOptions };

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
        // replaces], or no inserted text or end column for no snippet. The
        // replaced text starts after the `<<`, at column 12; the list's
        // default edit range covers only the name.
        for (const [text, args, newText, end] of [
            // No other text
            ["Let's try <<te|", undefined, "testy${1}>>${0}<</testy>>", 14],
            ["Let's try <<te|", true, "testy ${1}>>${0}<</testy>>", 14],
            ["Let's try <<te|", false, "testy>>${0}<</testy>>", 14],
            // Parameters that need an argument
            ["Let's try <<te|", ["text"], "testy ${1}>>${0}<</testy>>", 14],
            [
                "Let's try <<te|",
                ["text |+ number", "number"],
                "testy ${1}>>${0}<</testy>>",
                14,
            ],
            // Parameters that can all be left out
            [
                "Let's try <<te|",
                ["|+ text |+ number"],
                "testy${1}>>${0}<</testy>>",
                14,
            ],
            ["Let's try <<te|", ["...text"], "testy${1}>>${0}<</testy>>", 14],
            [
                "Let's try <<te|",
                ["...(|+ text)"],
                "testy${1}>>${0}<</testy>>",
                14,
            ],
            // Parameters that only one form needs
            [
                "Let's try <<te|",
                ["text", "|+ number"],
                "testy${1}>>${0}<</testy>>",
                14,
            ],
            ["Let's try <<te|", ["text", ""], "testy${1}>>${0}<</testy>>", 14],
            // Parameters that accept no arguments
            ["Let's try <<te|", [], "testy>>${0}<</testy>>", 14],
            // Parameters that can't be read
            ["Let's try <<te|", ["nope"], "testy${1}>>${0}<</testy>>", 14],
            // Up to a following >>
            ["Let's try <<te|  >>", false, "testy>>${0}<</testy>>", 18],
            ["Let's try <<te|>>", true, "testy ${1}>>${0}<</testy>>", 16],
            ["Let's try <<te|>>", undefined, "testy${1}>>${0}<</testy>>", 16],
            // Following text but no >>
            [
                "Let's try <<te| other stuff",
                undefined,
                "testy${1}>>${0}<</testy>>",
                14,
            ],
            // A >> in a string isn't the tag's end
            [
                'Let\'s try <<te| "a>>b"',
                undefined,
                "testy${1}>>${0}<</testy>>",
                14,
            ],
            // Following text and a >>
            [
                "Let's try <<te| other arguments>> stuff",
                false,
                undefined,
                undefined,
            ],
        ] as const) {
            it(`should insert ${JSON.stringify(newText) ?? "no snippet"} for a container macro with arguments ${JSON.stringify(args)} at ${JSON.stringify(text)}`, () => {
                const list = completionListAt(text, undefined, {
                    ...emptyProject,
                    macros: [testyContainer(args)],
                }).list;

                expect(list?.items[0].label).to.eql("testy");
                expect(list?.items[0].textEdit).to.eql(
                    newText === undefined
                        ? undefined
                        : TextEdit.replace(
                              Range.create(1, 12, 1, end),
                              newText,
                          ),
                );
                expect(list?.itemDefaults?.editRange).to.eql(
                    Range.create(1, 12, 1, 14),
                );
            });
        }

        it("should insert the right snippet for every built-in container", () => {
            const inserted = (
                completionListAt("<<|", undefined).list?.items ?? []
            )
                .filter((item) => item.textEdit !== undefined)
                .map((item) => item.textEdit?.newText);

            const expected = [
                "append",
                "button",
                "capture",
                "createaudiogroup",
                "createplaylist",
                "cycle",
                "for",
                "if",
                "link",
                "linkappend",
                "linkprepend",
                "linkreplace",
                "listbox",
                "prepend",
                "repeat",
                "replace",
                "switch",
                "timed",
                "type",
                "widget",
            ];
            const none = ["done", "nobr", "script", "silent", "silently"];
            expect(inserted).to.have.members([
                ...expected.map((name) => `${name} \${1}>>\${0}<</${name}>>`),
                "do${1}>>${0}<</do>>",
                ...none.map((name) => `${name}>>\${0}<</${name}>>`),
            ]);
        });

        // Labels at the `|` in the order an editor shows them
        const sortedLabelsAt = (text: string) =>
            completionListAt(text, "2.37.3")
                .list?.items.toSorted((a, b) =>
                    (a.sortText ?? a.label).localeCompare(
                        b.sortText ?? b.label,
                    ),
                )
                .map((item) => item.label) ?? [];

        it("should sort the closing names after <</ innermost first", () => {
            // n.b. innermost first isn't the label order here
            expect(sortedLabelsAt("<<for _i range 3>><<if true>>x<</|")).to.eql(
                ["if", "for"],
            );
        });

        it("should sort the closing tag after << ahead of the other macros by name", () => {
            const [first, ...others] = sortedLabelsAt("<<for _i range 3>>x<<|");

            expect(first).to.equal("/for");
            expect(others).to.include.members(["for", "if", "break"]);
            expect(others).to.eql(
                others.toSorted((a, b) => a.localeCompare(b)),
            );
        });

        // Each row is [text, completed text], or only the text if there's no
        // closing tag to offer
        for (const [text, completed] of [
            ["<<for _i range 3>>x<<|", "<<for _i range 3>>x<</for>>"],
            ["<<for _i range 3>>x<<|>>", "<<for _i range 3>>x<</for>>"],
            [
                "<<for _i range 3>>x<<| <<= $x>>",
                "<<for _i range 3>>x<</for>> <<= $x>>",
            ],
            // Only for the innermost container
            [
                "<<for _i range 3>><<if $x>>y<<|",
                "<<for _i range 3>><<if $x>>y<</if>>",
            ],
            ["<<for _i range 3>><<if $x>>y<<|<</if>>"],
            [
                "<<for _i range 3>><<if $x>>y<</if>><<|",
                "<<for _i range 3>><<if $x>>y<</if>><</for>>",
            ],
            [
                "<<if $a>><<if $b>>y<<|<</if>>",
                "<<if $a>><<if $b>>y<</if>><</if>>",
            ],
            ["<<if $x>>y<<|>>z<</if>>"],
            ["<<if $x>>y<<|<<endif>>"],
            ["<<if $x>>y<<else>>z<<|", "<<if $x>>y<<else>>z<</if>>"],
            // Tags in the body before the cursor count, even in a comment
            [
                "<<if $a>>/* <<if $b>> */y<<|<</if>>",
                "<<if $a>>/* <<if $b>> */y<</if>><</if>>",
            ],
            ["<<if $a>>/* <</if>> */y<<|"],
            ["<<if $x>>y<<|>>/* <</if>> */", "<<if $x>>y<</if>>/* <</if>> */"],
            // No container's open
            ["<<|"],
            ["<<if $x>>y<</if>><<|"],
            ["<<if $x>>y\n\n:: Next\n<<|"],
            // Not once there's a name
            ["<<for _i range 3>>x<<f|"],
            ["<<for _i range 3>>x<<|if $x>>"],
            // Container story macros
            [
                `${boxWidget("container")}<<if $x>><<box 1>>y<<|`,
                `${boxWidget("container")}<<if $x>><<box 1>>y<</box>>`,
            ],
            [`${boxWidget("container")}<<if $x>><<box 1>>y<<|<</box>>`],
            [
                `${boxMacro("tags: null,")}<<box 1>>y<<|`,
                `${boxMacro("tags: null,")}<<box 1>>y<</box>>`,
            ],
        ] as [string, string?][]) {
            it(`should ${completed === undefined ? "not offer a closing tag" : `offer a closing tag that gives ${JSON.stringify(completed)}`} after << at ${JSON.stringify(text)}`, () => {
                const labels = sortedLabelsAt(text);
                const closing = labels.filter((l) => l.startsWith("/"));

                // The other macros are still there
                expect(labels.length).to.be.above(closing.length);
                expect(
                    closing.map((l) => textAfterCompleting(text, l, "2.37.3")),
                ).to.eql(completed === undefined ? [] : [completed]);
            });
        }

        // Each row is [text, closing tag to insert], [text, ""] to remove an
        // extra `>>`, or only the text if there's nothing to change
        for (const [text, closingTag] of [
            ["<<for _i range 3>>|", "<</for>>"],
            ["<<if $a > 1>>|", "<</if>>"],
            ["<<script>>|", "<</script>>"],
            [`${boxWidget("container")}<<box 1>>|`, "<</box>>"],
            [`${boxMacro("tags: null,")}<<box 1>>|`, "<</box>>"],
            // Only for an unclosed container's opening tag
            ["<<if $a>>|<</if>>"],
            ["<<if $a>>|\nx\n<</if>>"],
            ["<<if $a>><<if $b>>|<</if>>", "<</if>>"],
            ["<<set $x to 1>>|"],
            ["<<if $x>><<else>>|"],
            [`${boxWidget("")}<<box 1>>|`],
            ["<<if $x>><</if>>|"],
            ["<<if $x>><<endif>>|"],
            ["<</if>>|"],
            ["<<if $x>|"],
            ["<<if $x>>y|"],
            // Not in text SugarCube doesn't read as a tag
            ["/* <<if $x>>| */"],
            ["<!-- <<if $x>>| -->"],
            ["{{{<<if $x>>| }}}"],
            ['<<set $x to "<<if $y>>| ">>'],
            ["<<script>><<if $x>>|\n<</script>>"],
            [":: S [script]\n<<if $x>>|"],
            [":: S <<if $x>>|"],
            // Not in passages SugarCube doesn't read as markup
            [":: S [stylesheet]\n<<if $x>>|"],
            [":: StoryInterface\n<<if $x>>|"],
            [":: StoryData\n<<if $x>>|"],
            [":: StoryTitle\n<<if $x>>|"],
            [":: S [Twine.image]\n<<if $x>>|"],
            [":: S [annotation]\n<<if $x>>|"],
            [":: StoryCaption\n<<if $x>>|", "<</if>>"],
            // An unclosed comment is plain text
            ["/* <<if $x>>|", "<</if>>"],
            // Only before whitespace, the end of the line, or a tag
            ["<<if $x>>| y", "<</if>>"],
            ["<<if $x>>|\ty", "<</if>>"],
            ["<<if $x>>|\ny", "<</if>>"],
            ["<<if $x>>|\r\ny", "<</if>>"],
            ["<<if $x>>|<<set $y to 1>>", "<</if>>"],
            ["<<nobr>><<if $x>>|<</nobr>>", "<</if>>"],
            ["<<if $x>>|y"],
            ["<<if $x>>|<b>y</b>"],
            ["<<if $x>>|>>"],
            // An extra `>>` before the container's own closing tag
            ["<<for x>>|>><</for>>", ""],
            ["<<nobr>>|>><</nobr>>", ""],
            ["<<if $x>>|>><<endif>>", ""],
            ["<<if $a>><<if $b>>|>><</if>>", ""],
            ["<<if $a>><<if $b>>|>><</if>><</if>>", ""],
            [`${boxWidget("container")}<<box 1>>|>><</box>>`, ""],
            ["<<if $x>>|>><</for>>"],
            ["<<if $x>>|>> <</if>>"],
            ["<<if $x>>|><</if>>", ""],
            ["<<if $x>>|><</for>>"],
            ["<<if $x>>|>>><</if>>"],
            ["<<if $x>>>>|>><</if>>"],
            ["<<if $x>>y>>|>><</if>>"],
            ["<<if $x>><<else>>|>><</if>>"],
            ["<<if $x>><<set $y to 1>>|>><</if>>"],
            ["<<if $x>><</if>>|>><</if>>"],
            ["/* <<if $x>>|>><</if>> */"],
            [":: S [stylesheet]\n<<if $x>>|>><</if>>"],
        ] as [string, string?][]) {
            const change =
                closingTag === ""
                    ? "remove the extra >>"
                    : `insert ${closingTag ?? "no closing tag"}`;
            it(`should ${change} after an opening tag's typed at ${JSON.stringify(text)}`, () => {
                const { doc, position, index, parser } = projectAt(
                    text,
                    "2.37.3",
                );

                const { line, character } = position;
                const extra = /\|(>*)/.exec(text)![1];
                const extraRange = Range.create(
                    position,
                    Position.create(line, character + extra.length),
                );
                expect(parser?.closingTagEdit?.(doc, position, index)).to.eql(
                    closingTag === undefined
                        ? undefined
                        : closingTag === ""
                          ? TextEdit.del(extraRange)
                          : TextEdit.insert(position, closingTag),
                );
            });
        }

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
            // Widgets don't depend on the version
            ["myW", "2.0.0", ["myWidget"], ["myWidget"]],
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
            // It replaces the whole bareword
            ["<<goto Fo|o>>", "Foo Bar", '<<goto "Foo Bar">>', undefined],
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
            // It also escapes an `&` that would be decoded, and no others
            [
                '<a data-passage="A|',
                "A&amp;B",
                '<a data-passage="A&amp;amp;B',
                undefined,
            ],
            ['<a data-passage="R|', "R&D", '<a data-passage="R&D', undefined],
            [
                ":: StoryInterface\n<p data-passage='A|'></p>",
                "A&#39;'B",
                ":: StoryInterface\n<p data-passage='A&amp;#39;&#39;B'></p>",
                undefined,
            ],
            // A `<` operator in an earlier value doesn't start a tag
            [
                '<a title="1 < 2" data-passage="Sa|',
                "Say",
                '<a title="1 < 2" data-passage="Say',
                undefined,
            ],
            // An image's link takes the name as it is, through the link's end
            [
                "[img[a.png][Ne|xt]]",
                "Next Room",
                "[img[a.png][Next Room]]",
                undefined,
            ],
            // A source can hold nested brackets
            [
                "[img[a[1].png][Ne|xt]]",
                "Next Room",
                "[img[a[1].png][Next Room]]",
                undefined,
            ],
            // Markup that doesn't parse ends the link at the position
            [
                "[img[a.png][Ne|xt]",
                "Next Room",
                "[img[a.png][Next Roomxt]",
                undefined,
            ],
            [
                "[img[a.png][Ne|xt] more]]",
                "Next Room",
                "[img[a.png][Next Roomxt] more]]",
                undefined,
            ],
            [
                "<<link [img[a.png][Ne|",
                "Next Room",
                "<<link [img[a.png][Next Room",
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

        for (const [text, range] of [
            // Up to the closing quote
            ['<<goto "N|ex">>', Range.create(1, 8, 1, 11)],
            // The whole bareword
            ["<<goto N|ex>>", Range.create(1, 7, 1, 10)],
            // No argument yet
            ["<<goto |>>", Range.create(1, 7, 1, 7)],
        ] as const) {
            it(`should replace a passage argument's value at ${JSON.stringify(text)}`, () => {
                expect(
                    editRangeAt(text, "2.37.3", {
                        ...emptyProject,
                        passages: ["Next"],
                    }),
                ).to.eql(range);
            });
        }
    });

    describe("API", () => {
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

        // The deprecated `clear`, `deserialize`, `export`, `get`, `import`,
        // `ok` and `serialize` drop out, as do `autosave` and `slots`, whose
        // members are all deprecated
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

        for (const [text, label, before, since] of [
            ["Config.d", "Config.debug", "2.1.0", "2.2.0"],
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
