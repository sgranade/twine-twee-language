import "mocha";
import { expect } from "chai";

import { allMacros } from "../../../passage-text-parsers/sugarcube/macros";
import { buildDocument } from "../../builders";

import * as uut from "../../../passage-text-parsers/sugarcube/sugarcube-completion-context";

// Passage header the classified text follows unless overridden
const header = ":: Passage\n";

/**
 * Classify the position marked by `|` in passage text.
 *
 * Offsets in the summary are relative to the start of the passage text.
 *
 * @param textWithCursor Passage text with `|` at the cursor. Text that
 * starts with `::` brings its own header.
 * @param formatVersion The project's SugarCube version, if known.
 * @returns A one-line summary of the cursor's site.
 */
function classify(
    textWithCursor: string,
    formatVersion?: string,
): uut.CompletionContext & {
    summary: string;
} {
    const fullText = textWithCursor.startsWith("::")
        ? textWithCursor
        : header + textWithCursor;
    const base = textWithCursor.startsWith("::") ? 0 : header.length;
    const offset = fullText.indexOf("|");
    const doc = buildDocument({
        content: fullText.slice(0, offset) + fullText.slice(offset + 1),
    });
    const context = uut.classifyCompletionContext(
        doc,
        doc.positionAt(offset),
        allMacros(),
        formatVersion,
    );
    return {
        ...context,
        summary: summarize(context.site, doc.getText(), base),
    };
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
    // A macro's `>>` on its name's line and the offset past it, after
    // `..` if more than spaces come between the name and it
    const close = (c: { end: number; followsName: boolean } | undefined) =>
        c === undefined ? "" : ` ${c.followsName ? "" : ".."}>>${c.end - base}`;
    switch (site.kind) {
        case "header":
            return "header";
        case "not-markup":
            return "not-markup";
        case "markup":
            return `markup ${path(site.path)}`;
        case "template-name":
            return `${site.kind} ${site.nameStart - base}-${site.nameEnd - base}`;
        case "macro-name":
            return (
                `${site.kind} ${site.nameStart - base}-${site.nameEnd - base}` +
                close(site.close)
            );
        case "macro-close-name":
            return (
                `${site.kind} ${site.nameStart - base}-${site.nameEnd - base}` +
                ` [${site.closable.map((c) => c.name).join(",")}]` +
                close(site.close)
            );
        case "passage-reference":
            return (
                `passage-reference ${site.start - base}-${site.end - base}` +
                (site.attributeQuote !== undefined
                    ? ` ${site.attributeQuote}`
                    : "")
            );
        case "after-macro":
            return `after-macro ${site.macro.isClosing ? "/" : ""}${site.macro.name}`;
        case "argument":
            return (
                `argument ${site.in} ${site.macro.isClosing ? "/" : ""}${site.macro.name}` +
                ` #${site.argumentIndex}` +
                ` [${site.earlierArguments.map((t) => t.text).join(",")}]` +
                ` ${path(site.path)}`
            );
        case "script":
            return `script ${site.language} ${path(site.path)}`;
        case "twinescript":
            return `twinescript ${site.in} ${path(site.path)}`;
    }
    return "this should never happen";
}

describe("SugarCube Completion Context", () => {
    // Each row is [text, summary] (unknown story version)
    // or [text, summary, version]
    for (const row of [
        // Markup
        ["It's a $_v|", 'markup "$_v"@7'],
        ["Plain wor|d", 'markup "wor|d"@6'],
        ["$go|ld.", 'markup "$go|ld"@0'],
        // TwineScript in link setters and attributes
        ["[[go->Next][$x to Sa|]]", 'twinescript expression "Sa"@18'],
        ["[[Next][Sa|", 'twinescript expression "Sa"@8'],
        ['[[Next][$x to "Sa|"]]', 'twinescript string "Sa"@15'],
        ["[[Next][setup.f(Sa|", 'twinescript expression "Sa"@16'],
        ["[[Next][$x to [Sa|", 'twinescript expression "Sa"@15'],
        ["[img[a.png][Next][Sa|]]", 'twinescript expression "Sa"@18'],
        ["[[Next][$x]] Sa|", 'markup "Sa"@13'],
        ["[[go->Ne|][$x]]", "passage-reference 6-8"],
        ['<a data-setter="$x to Sa|">', 'twinescript expression "Sa"@22'],
        ['<a data-setter="1 < 2 && Sa|">', 'twinescript expression "Sa"@25'],
        ['<span @title="Sa|">', 'twinescript expression "Sa"@14'],
        ["<span sc-eval:title='Sa|'>", 'twinescript expression "Sa"@21'],
        ["<span @title=Sa|>", 'twinescript expression "Sa"@13'],
        ["<span @title=\"'Sa|'\">", 'twinescript string "Sa"@15'],
        // Entities are decoded there, but not in a link's setter
        ['<span @title="&quot;Sa|&quot;">', 'twinescript string "Sa"@20'],
        [
            "<a data-setter='$x to &quot;a&quot; + Sa|'>",
            'twinescript expression "Sa"@38',
        ],
        ["<span @title='&#47;* Sa|'>", 'twinescript comment "Sa"@21'],
        [
            '<span @title="$x &gt; &#36;g|o">',
            'twinescript expression "$g|o"@22',
        ],
        ["[[Next][$x to &quot;Sa|]]", 'twinescript expression "Sa"@20'],
        // A partly typed entity
        ['<span @title="$x &n|">', 'twinescript partial-entity "n"@18'],
        ['<span @title="$x &#x2|">', 'twinescript partial-entity "x2"@19'],
        ['<span @title="$x &am|p; 1">', 'twinescript partial-entity "am|p"@18'],
        ['<span @title="$x &|gt; 1">', 'twinescript partial-entity "|gt"@18'],
        ['<span @title="$x &| 1">', 'twinescript expression ""@18'],
        ['<span @title="$x &&n|">', 'twinescript expression "n"@19'],
        ['<span @title="$x & n|">', 'twinescript expression "n"@19'],
        ['<span @title="$x &amp; n|">', 'twinescript expression "n"@23'],
        ["[[Next][$x &n|]]", 'twinescript expression "n"@12'],
        ['<span title="Sa|">', 'markup "Sa"@13'],
        // Passage references
        ['<a data-passage="Sa|', 'passage-reference 17-19 "'],
        ['<a data-passage="Sa|y" title="x">', 'passage-reference 17-20 "'],
        ["<a DATA-PASSAGE='It|'>", "passage-reference 17-19 '"],
        ['<a title="1 < 2" data-passage="Sa|', 'passage-reference 31-33 "'],
        ['<a data-passage="$x|', 'markup "$x"@17'],
        ['/* <a data-passage="Sa| */', 'markup "Sa"@20'],
        ["[img[a.png][Ne|", "passage-reference 12-14"],
        ["[img[a.png][Ne|xt]]", "passage-reference 12-16"],
        ["[img[a.png][$x|", 'markup "$x"@12'],
        ["<<link [img[a.png][Ne|", "passage-reference 19-21"],
        ["<<link [img[a.png][Ne|xt]]>>", "passage-reference 19-23"],
        // A link's target
        ["[[ Ne|", "passage-reference 2-5"],
        ["[[$d|]]", 'markup "$d"@2'],
        ["<<link [[go->Ne|]]>>", "passage-reference 13-15"],
        // The leftmost divider of any kind wins
        ["[[a -> b -> c|]]", "passage-reference 6-13"],
        ["[[ a| <- b -> c]]", "passage-reference 2-5"],
        ["[[ a <- b -> Te|]]", 'markup "Te"@13'],
        // A divider in a double-quoted string doesn't divide the link, but
        // one in brackets does
        ['[[ "a->b" Te|]]', "passage-reference 2-12"],
        ["[[ a[b->c] Te|]]", "passage-reference 8-13"],
        // The first [[ can't close before the line ends, so the second one
        // opens the link
        ["[[x [[b|", "passage-reference 6-7"],
        // A malformed setter still ends the target
        ["[[ Te|st][a][b]]", "passage-reference 2-7"],
        // An unclosed link's target ends before a later link opens, at a
        // malformed closing, or at its macro's >>
        ["[[Te| [[c]]", "passage-reference 2-5"],
        ['[[go->Te|"]]', "passage-reference 6-9"],
        ['<<link "x" [[Ne|>>', "passage-reference 13-15"],
        ["<<link [img[a.png][Ne|>>", "passage-reference 19-21"],
        // SugarCube's link opens at the [[ that a [ doesn't follow
        ["[[[Te|]]]", "passage-reference 3-5"],
        // Macro names
        ["<<|", "macro-name 2-2"],
        ["Let's try <<te|", "macro-name 12-14"],
        ["<<te|sty>>", "macro-name 2-7 >>9"],
        ["<<if| $x>>", "macro-name 2-4 ..>>9"],
        ['<<if| "a>>b">>', "macro-name 2-4 ..>>13"],
        ["<<if|\n>>", "macro-name 2-4"],
        ["<<my-wi|", "macro-name 2-7"],
        ["<<<se|", "macro-name 3-5"],
        ["<<endi|", "macro-name 2-6"],
        ["<</|", "macro-close-name 3-3 []"],
        ["<</if|>>", "macro-close-name 3-5 [] >>7"],
        ["<</if| >>", "macro-close-name 3-5 [] >>8"],
        ["<<if $x>><<for _i range 3>><</|", "macro-close-name 30-30 [for,if]"],
        // Arguments
        ["<<=|", 'argument expression = #0 [] ""@3'],
        ["<<= Sa|", 'argument expression = #0 [] "Sa"@4'],
        ["<<=Sa|", 'argument expression = #0 [] "Sa"@3'],
        ["<<= Sa|ve.browser>>", 'argument expression = #0 [] "Sa|ve"@4'],
        [
            "<<= Save.b|rowser>>",
            'argument expression = #0 [] "Save.b|rowser"@4',
        ],
        [
            "<<= Save.|browser>>",
            'argument expression = #0 [] "Save.|browser"@4',
        ],
        ["<<= Sa|$x>>", 'argument expression = #0 [] "Sa|$x"@4'],
        ["<<= Sa| + x>>", 'argument expression = #0 [] "Sa"@4'],
        ["It's a << set|", 'argument expression  #0 [] "set"@10'],
        ["<<set $x|", 'argument expression set #0 [] "$x"@6'],
        ["<<set $x |", 'argument expression set #1 [$x] ""@9'],
        ['<<link "go" "Ne|', 'argument string link #1 ["go"] "Ne"@13'],
        ['<<link "go" Ne|>>', 'argument expression link #1 ["go"] "Ne"@12'],
        ["<<link 'go' |", "argument expression link #1 ['go'] \"\"@12"],
        ["<<if $x>><</if $y|", 'argument expression /if #0 [] "$y"@15'],
        ["<<endif $y|", 'argument expression /if #0 [] "$y"@8'],
        // Quotes and comments
        ['<<= ">>" + Sa|', 'argument expression = #2 [">>",+] "Sa"@11'],
        ['<<= ">>" + Sa|>>', 'argument expression = #2 [">>",+] "Sa"@11'],
        ['<<goto "|">>', 'argument string goto #0 [] ""@8'],
        ["<<goto 'Sa|", 'argument string goto #0 [] "Sa"@8'],
        // A quoted string can span lines
        ['<<= "a\nSa|', 'argument string = #0 [] "Sa"@7'],
        ["<<= /* Sa|", 'argument comment = #1 [/*] "Sa"@7'],
        // A comment in a complete tag is part of the tag, so the arguments
        // are lexed as in an unclosed comment
        ["<<= /* Sa| */>>", 'argument comment = #1 [/*] "Sa"@7'],
        ["<<= $x\n// Sa|\n>>", 'argument comment = #2 [$x,//] "Sa"@10'],
        ["<<= `a ${Sa|", 'argument expression = #0 [] "Sa"@9'],
        ["<<= `a Sa|", 'argument string = #0 [] "Sa"@7'],
        ['<<= `${"}" + Sa|', 'argument expression = #0 [] "Sa"@13'],
        ['<<= "<<set" + Sa|', 'argument expression = #2 ["<<set",+] "Sa"@14'],
        // Multi-line macros
        ["<<=\n\nclon|\n", 'argument expression = #0 [] "clon"@5'],
        ["<<= >>clon|", 'markup "clon"@6'],
        ["<<=\n\n:: Next Passage\nclon|", 'markup "clon"@21'],
        // After a macro
        ["<<set $x to 1>>|", "after-macro set"],
        ["<<if $x>>|", "after-macro if"],
        ["<<if $x>><</if>>|", "after-macro /if"],
        ["<<if $x>><<endif>>|", "after-macro /if"],
        ["<< set>>|", "after-macro "],
        ["<<if $x>> |", 'markup ""@10'],
        // Header lines and script code
        [":: P $x|", "header"],
        [":: P [tag|", "header"],
        [":: P [script]\n<<set $x|", 'script javascript "$x"@20'],
        [":: P [a script]\nSa|", 'script javascript "Sa"@16'],
        [":: P [annotation script]\nSa|", 'script javascript "Sa"@25'],
        [":: P [Twine.private script]\nSa|", "not-markup"],
        [":: P [script\nSa|", 'markup "Sa"@13'],
        ["<<script>>\nSa|", 'script javascript "Sa"@11'],
        ["<<script TwineScript>>\nSa|", 'script twinescript "Sa"@23'],
        ["<<script javascript>><<set $x|", 'script javascript "$x"@27'],
        ["<<script>>a << b; Sa|", 'script javascript "Sa"@18'],
        [
            "<<script>><</script>> <<= Sa|",
            'argument expression = #0 [] "Sa"@26',
        ],
        ["<<script>>|", "after-macro script"],
        // A closing name in a `<<script>>` body, even in a JS string
        ["<<script>>x<</|", "macro-close-name 14-14 [script]"],
        ["<<script>>x<</sc|ri", "macro-close-name 14-18 [script]"],
        ['<<script>>"<</|"', "macro-close-name 14-14 [script]"],
        ["<<if $x>><<script>>x<</|", "macro-close-name 23-23 [script]"],
        [
            "<<if $x>><<script>>x<</|script>>",
            "macro-close-name 23-29 [script] >>31",
        ],
        [":: P [script]\n<</|", 'script javascript ""@17'],
        // Blocks that hide macros
        ["/* <<se| */", 'markup "se"@5'],
        ["{{{ <<se| }}}", 'markup "se"@6'],
        ['""" <<se| """', 'markup "se"@6'],
        ["<nowiki><<se|</nowiki>", 'markup "se"@10'],
        ["<html><<se|</html>", 'markup "se"@8'],
        ["<script><<se|</script>", 'markup "se"@10'],
        ["<style><<se|</style>", 'markup "se"@9'],
        ["<!-- <<se| -->", 'markup "se"@7'],
        ["/* $fo| */", 'markup "$fo"@3'],
        // Template names, from 2.29.0 on
        ["?yo|", "template-name 1-3"],
        ["Really?|", "template-name 7-7"],
        ["?yo|lo-x there", "template-name 1-7"],
        ["?yo|", "template-name 1-3", "2.29.0"],
        ["?yo|", 'markup "yo"@1', "2.28.0"],
        ["?9|", 'markup "9"@1'],
        ["? yo|", 'markup "yo"@2'],
        ["[[?yo|", "passage-reference 2-5"],
        ["[[?yo|->P]]", 'markup "yo"@3'],
        ["[[P]] ?yo|", "template-name 7-9"],
        ["/* ?yo| */", 'markup "yo"@4'],
        ["http://example.com/?yo|", 'markup "yo"@20'],
        ['<span title="?yo|">', 'markup "yo"@14'],
        ['<a href="page.html?yo|', 'markup "yo"@19'],
        ['<span title="x">?yo|', "template-name 17-19"],
        ["a < b ?yo|", "template-name 7-9"],
        ["If a <b then\n?yo|", "template-name 14-16"],
        ['<span title="x\n?yo|">', 'markup "yo"@16'],
        ['<SPAN TITLE="?yo|">', 'markup "yo"@14'],
        ['<span DATA-SETTER="$x to ?yo|">', 'twinescript expression "yo"@26'],
        ["[[$a ?yo|", 'markup "yo"@6'],
        [
            "<<set $x to true ?yo|",
            'argument expression set #3 [$x,to,true] "yo"@18',
        ],
        ["[[P][$x to $y ?yo|]]", 'twinescript expression "yo"@15'],
    ] as const) {
        const [text, summary] = row;
        const version = row.length === 3 ? row[2] : undefined;
        it(`should classify ${JSON.stringify(text)} as ${summary}${version ? ` at ${version}` : ""}`, () => {
            expect(classify(text, version).summary).to.equal(summary);
        });
    }

    for (const [text, containers, widget] of [
        ["Sa|", [], undefined],
        ["<<if $x>><<for _i range 3>>|", ["for", "if"], undefined],
        ["<<if $x>><<for _i range 3>><</for>>|", ["if"], undefined],
        ["<<if $x>>\n<<if $y>>\n<</if>>|", ["if"], undefined],
        ["<<if $x>><<endif>>\n|", [], undefined],
        ["<<if $x>><</for>>\n|", ["if"], undefined],
        ["<<nope>><<set $x>>|", [], undefined],
        ["<<if $x>> <<= Sa|", ["if"], undefined],
        ['<<= "<<if $x>>"|', [], undefined],
        ["<<script>><<if $x>>|", ["script"], undefined],
        ['<<widget "w">>|', ["widget"], "plain"],
        ['<<widget "w" container>>\n<<if $x>>|', ["if", "widget"], "container"],
        ['<<widget "w" container>><</widget>>|', [], undefined],
        [
            '<<widget "a" container>><<widget "b">>|',
            ["widget", "widget"],
            "plain",
        ],
    ] as const) {
        it(`should find open containers ${JSON.stringify(containers)} and widget ${widget} at ${JSON.stringify(text)}`, () => {
            const context = classify(text);

            expect(context.openContainers.map((c) => c.name)).to.eql(
                containers,
            );
            expect(context.widget).to.equal(widget);
        });
    }

    for (const [text, valueEnd] of [
        ['<<goto "Fo|o">>', 11],
        ['<<goto "Fo|o', 10],
        ["<<playlist p|l play>>", 13],
        ["<<audio tr|ack>>", 13],
        ["<<audio |track>>", 13],
        ["<<audio | track>>", 8],
    ] as const) {
        it(`should end the argument's value at ${valueEnd} in ${JSON.stringify(text)}`, () => {
            const context = classify(text);

            expect(context.site.kind).to.equal("argument");
            if (context.site.kind !== "argument") return;
            expect(context.site.valueEnd - header.length).to.equal(valueEnd);
        });
    }

    it("should give an argument's macro its information and document offsets", () => {
        const context = classify("<<if $x>><<link 'a' |");

        expect(context.site.kind).to.equal("argument");
        if (context.site.kind !== "argument") return;
        expect(context.site.macro.info?.name).to.equal("link");
        expect(context.site.macro.start).to.equal(header.length + 9);
        expect(context.site.earlierArguments[0].at).to.equal(
            header.length + 16,
        );
        expect(context.openContainers[0].start).to.equal(header.length);
        expect(context.openContainers[0].info.name).to.equal("if");
    });
});
