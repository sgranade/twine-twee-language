import { Position } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import {
    findHeaderTagList,
    privatePassageTag,
    openMetaCharRegex,
    sc2MacroBodyPieces,
    unescapeHeaderText,
} from "@tt3/shared";
import { MacroInfo, TwineScriptKind } from "./macros";
import { splitWidgetArguments } from "./macros/miscellaneous";
import {
    ArgumentToken,
    MacroParse,
    parseSquareBracketedMarkup,
    tokenizeMacroArguments,
} from "./sc2/sc2-lexer-parser";
import {
    htmlAttrName,
    htmlAttrValue,
    htmlTag,
    sc2MacroNamePattern,
} from "./sc2/sc2-patterns";
import {
    MacroWalk,
    resolveMacroName,
    scriptMacroLanguage,
} from "./sugarcube-macro-walk";
import {
    completableNames,
    isNonMarkupPassage,
    isStoryInterface,
    storyInterfaceAttributes,
} from "./sugarcube-special-names";
import {
    areTemplatesAvailable,
    bareUrlPattern,
    templateNamePattern,
} from "./sugarcube-templates";
import {
    DecodedText,
    decodeHtmlEntitiesWithPositions,
} from "./sugarcube-html-entities";
import { eraseHtmlComments, findPassage } from "./sugarcube-utils";
import { MacroLocationInfo } from "./types";

/**
 * The variable or property path that ends at the completion position.
 */
export interface Path {
    text: string;
    /** Document offset of the path's start. */
    start: number;
    /** Document offset of the path's end: the position. */
    end: number;
    /**
     * Document offset of the end of the identifier the position is in. The
     * path's text ends at the position, but identifier characters (`[\w$]`)
     * after it run to here. It's the position if none follow.
     */
    identifierEnd: number;
    /**
     * Document offset of the start of the path's last name, if HTML entities
     * in the path make its text differ from the document's.
     */
    lastNameStart?: number;
}

/**
 * A macro around or before the completion position.
 */
export interface MacroRef {
    /**
     * The macro's name w/o the `/` or `end` that closes a container,
     * or empty if the text after `<<` isn't a macro name.
     */
    name: string;
    info?: MacroInfo;
    /**
     * Document offset of the macro's `<<`.
     */
    start: number;
    /**
     * Whether the macro closes a container (`<</name>>` or `<<endname>>`).
     */
    isClosing: boolean;
}

/**
 * A container macro that's open at the position.
 */
export interface OpenContainer {
    name: string;
    info: MacroInfo;
    /**
     * Document offset of the macro's `<<`.
     */
    start: number;
}

/**
 * A macro's `>>` on the line of its name.
 */
export interface MacroClose {
    /**
     * Document offset just past the `>>`.
     */
    end: number;
    /**
     * Whether only spaces and tabs come between the name and the `>>`.
     */
    followsName: boolean;
}

/**
 * What a completion position is in.
 */
export type CompletionSite =
    /** On a `::` passage header line */
    | { kind: "header" }
    /**
     * In a passage SugarCube doesn't read as markup, like a stylesheet or
     * `StoryData`, where no SugarCube completions apply
     */
    | { kind: "not-markup" }
    /** Passage prose */
    | { kind: "markup"; path: Path }
    /**
     * Inside an SVG block & outside the tags SugarCube reads in it, where
     * nothing completes
     */
    | { kind: "svg-block" }
    /** A macro's name after `<<`, from `nameStart` to the end of the word */
    | {
          kind: "macro-name";
          nameStart: number;
          nameEnd: number;
          /** The macro's `>>`, if it has one on the name's line */
          close: MacroClose | undefined;
      }
    /**
     * A template's name after `?` in markup, from `nameStart` to the end of
     * the name
     */
    | { kind: "template-name"; nameStart: number; nameEnd: number }
    /** A closing macro's name after `<</` */
    | {
          kind: "macro-close-name";
          nameStart: number;
          nameEnd: number;
          /**
           * Open container macros a closing macro here can close, innermost
           * first.
           */
          closable: readonly OpenContainer[];
          /** The macro's `>>`, if it has one on the name's line */
          close: MacroClose | undefined;
      }
    /**
     * A passage name SugarCube reads from markup (a `data-passage`
     * attribute's quoted value or an image's link) or from an attribute in
     * `StoryInterface`. In markup, text that starts w/a variable's sigil is
     * TwineScript instead so it's not a passage reference.
     */
    | {
          kind: "passage-reference";
          /** Document offset of the reference's start */
          start: number;
          /**
           * Document offset of the reference's end: its closing delimiter
           * on the line, or else the position
           */
          end: number;
          /**
           * The quote around the attribute value the reference is in, if
           * any. A passage name's own such quotes are written as HTML
           * entities there.
           */
          attributeQuote?: '"' | "'";
      }
    /** Directly after the `>>` that ends a macro */
    | { kind: "after-macro"; macro: MacroRef }
    /** A macro's arguments */
    | {
          kind: "argument";
          in: "expression" | "string" | "comment";
          path: Path;
          macro: MacroRef;
          /**
           * Document offset of the end of the macro's head (i.e. after its
           * `<<` and name, where its arguments' text starts).
           */
          argumentsStart: number;
          /**
           * Kind of TwineScript the macro's arguments are, if they're
           * TwineScript.
           */
          twineScriptKind: TwineScriptKind | undefined;
          /**
           * Index of the argument the position is in.
           */
          argumentIndex: number;
          /**
           * The argument tokens before it.
           */
          earlierArguments: ArgumentToken[];
          /**
           * The token of the argument the position is in, up to the
           * position, or undefined if the position starts a new argument.
           */
          currentArgument: ArgumentToken | undefined;
          /**
           * Document offset of the end of the argument's value (before a
           * string's closing quote, or else the end of a bareword or other
           * token), or the position if the value is an unclosed string or no
           * argument holds or starts at the position.
           */
          valueEnd: number;
      }
    /** A script passage, a `<<script>>` macro's body, or a script file */
    | {
          kind: "script";
          language: "javascript" | "twinescript";
          path: Path;
          /**
           * Document offsets of the start and end of the script's code.
           */
          code: { start: number; end: number };
          /**
           * Is the code an entire script file, which can be an ES module?
           */
          isWholeFile?: boolean;
      }
    /**
     * TwineScript in markup: a link's setter, or the value of a
     * `data-setter` attribute or an attribute directive (`@attr`,
     * `sc-eval:attr`)
     */
    | {
          kind: "twinescript";
          twineScriptKind: TwineScriptKind;
          /**
           * What the position is in. A `partial-entity` is an HTML entity
           * that's partly typed or that the position splits.
           */
          in: "expression" | "string" | "comment" | "partial-entity";
          path: Path;
          /**
           * The TwineScript before the path, with an attribute's HTML
           * entities decoded.
           */
          codeBefore: string;
      };

/**
 * A completion position's site plus the container macros open around it.
 */
export interface CompletionContext {
    site: CompletionSite;
    /**
     * Open container macros, innermost first.
     */
    openContainers: OpenContainer[];
    /**
     * Kind of the innermost open `<<widget>>`, if any.
     */
    widget: "plain" | "container" | undefined;
}

/**
 * Get the path that ends at an offset.
 *
 * @param text Text containing the path.
 * @param offset Offset where the path ends.
 * @param floor Offset before which the path can't start.
 * @returns The path.
 */
function pathEndingAt(text: string, offset: number, floor = 0): Path {
    // The path can a call w/o arguments that a member follows if it's e.g.
    // `variables().x`
    let start = offset;
    for (;;) {
        while (start > floor && /[\w.$]/.test(text[start - 1])) --start;
        if (
            start < offset &&
            text[start] === "." &&
            start - 3 >= floor &&
            text.slice(start - 2, start) === "()" &&
            /[\w$]/.test(text[start - 3])
        )
            start -= 2;
        else break;
    }
    let identifierEnd = offset;
    while (identifierEnd < text.length && /[\w$]/.test(text[identifierEnd]))
        ++identifierEnd;
    return {
        text: text.slice(start, offset),
        start,
        end: offset,
        identifierEnd,
    };
}

const macroBodyPieceRegexes = Object.values(sc2MacroBodyPieces).map(
    (piece) => new RegExp(piece, "y"),
);

/**
 * Get the length of a macro body piece (comment, string, or `[[...]]`) at an
 * offset.
 *
 * @param text Text to look in.
 * @param at Offset to look at.
 * @returns The piece's length, or undefined if no complete piece starts there.
 */
function macroBodyPieceLengthAt(text: string, at: number): number | undefined {
    for (const regex of macroBodyPieceRegexes) {
        regex.lastIndex = at;
        const m = regex.exec(text);
        if (m !== null) return m[0].length;
    }
    return undefined;
}

/**
 * Find the end of a macro by stepping through its body as
 * `sc2MacroBody` does: pieces are skipped whole, and the first other `>>`
 * ends the macro.
 *
 * @param text Text containing the macro.
 * @param bodyAt Offset of the macro's body.
 * @returns Offset just past the macro's `>>`, or undefined if it's unclosed.
 */
function findMacroEnd(text: string, bodyAt: number): number | undefined {
    let at = bodyAt;
    while (at < text.length) {
        // A self-closing `/>>` ends at the same place
        if (text.startsWith(">>", at)) return at + 2;
        at += macroBodyPieceLengthAt(text, at) ?? 1;
    }
    return undefined;
}

/**
 * Is the end of text inside a template string's `${...}` substitution?
 *
 * @param text Template string text after its opening backtick.
 * @returns True if the text ends inside a substitution.
 */
function endsInTemplateSubstitution(text: string): boolean {
    let depth = 0;
    for (let i = 0; i < text.length; ++i) {
        if (text[i] === "\\") {
            ++i;
        } else if (depth > 0 && /["'`]/.test(text[i])) {
            // Skip a string in the substitution, braces and all
            const close = text.indexOf(text[i], i + 1);
            if (close === -1) return true;
            i = close;
        } else if (depth === 0) {
            if (text.startsWith("${", i)) {
                depth = 1;
                ++i;
            }
        } else if (text[i] === "{") {
            ++depth;
        } else if (text[i] === "}") {
            --depth;
        }
    }
    return depth > 0;
}

/**
 * Find what the end of a macro body's text is in.
 *
 * @param text Macro body text up to the position.
 * @returns What the end of the text is in.
 */
function lexicalSpotAtEnd(text: string): "expression" | "string" | "comment" {
    // Complete pieces are skipped. A piece that opens and isn't closed by the
    // end of the text holds it.
    let at = 0;
    while (at < text.length) {
        const pieceLength = macroBodyPieceLengthAt(text, at);
        if (pieceLength !== undefined) {
            at += pieceLength;
            continue;
        }
        const c = text[at];
        if (c === '"' || c === "'") {
            return "string";
        } else if (c === "`") {
            return endsInTemplateSubstitution(text.slice(at + 1))
                ? "expression"
                : "string";
        } else if (text.startsWith("/*", at) || text.startsWith("//", at)) {
            return "comment";
        }
        ++at;
    }
    return "expression";
}

// Head of a macro after its `<<`
const macroHeadRegex = new RegExp(`(/|end)?(${sc2MacroNamePattern})`, "y");
const macroWordNameRegex = /[A-Za-z][\w-]*/y;

/**
 * Head of a macro
 */
interface MacroHead {
    ref: MacroRef;
    /**
     * Offset of the end of the head (after any name).
     */
    headEnd: number;
    /**
     * Offset of the body after any space following the name.
     */
    bodyAt: number;
}

/**
 * Read the head of the macro whose `<<` is at an offset.
 *
 * @param text Text containing the macro.
 * @param at Offset of the macro's `<<`.
 * @param textOffset Document offset of the text.
 * @param macros Known macros.
 * @returns The macro's head.
 */
function readMacroHead(
    text: string,
    at: number,
    textOffset: number,
    macros: Readonly<Record<string, MacroInfo>>,
): MacroHead {
    macroHeadRegex.lastIndex = at + 2;
    const m = macroHeadRegex.exec(text);
    let ref: MacroRef;
    let headEnd: number;
    if (m !== null) {
        const resolved = resolveMacroName(m[1], m[2], macros);
        ref = {
            name: resolved.name,
            info: macros[resolved.name],
            start: textOffset + at,
            isClosing: !resolved.isOpen,
        };
        headEnd = at + 2 + m[0].length;
    } else {
        const isClosing = text[at + 2] === "/";
        ref = { name: "", start: textOffset + at, isClosing };
        headEnd = at + 2 + (isClosing ? 1 : 0);
    }
    const space = /\s*/y;
    space.lastIndex = headEnd;
    const bodyAt = headEnd + (space.exec(text)?.[0].length ?? 0);
    return { ref, headEnd, bodyAt };
}

/**
 * Get the document offsets of the macro name that starts at an offset.
 *
 * @param erased Passage text with unparsed text erased.
 * @param passageOffset Document offset of the passage text.
 * @param nameStart Offset of the name in the passage text.
 * @param at Position in the passage text.
 * @returns The name's start and end, or undefined if the position isn't in
 * the name.
 */
function macroNameSpanAt(
    erased: string,
    passageOffset: number,
    nameStart: number,
    at: number,
):
    | { nameStart: number; nameEnd: number; close: MacroClose | undefined }
    | undefined {
    macroWordNameRegex.lastIndex = nameStart;
    const wordLength = macroWordNameRegex.exec(erased)?.[0].length ?? 0;
    if (at < nameStart || at > nameStart + wordLength) return undefined;
    const nameEnd = nameStart + wordLength;
    return {
        nameStart: passageOffset + nameStart,
        nameEnd: passageOffset + nameEnd,
        close: macroCloseOnLine(erased, passageOffset, nameEnd),
    };
}

/**
 * Find the `>>` of the macro whose name ends at an offset if the macro
 * closes on the name's line.
 *
 * @param erased Passage text with unparsed text erased.
 * @param passageOffset Document offset of the passage text.
 * @param nameEnd Offset of the end of the macro's name in the passage text.
 * @returns The macro's `>>`, or undefined if it isn't on the name's line.
 */
function macroCloseOnLine(
    erased: string,
    passageOffset: number,
    nameEnd: number,
): MacroClose | undefined {
    const closeAt = macroCloseOnLineAt(erased, nameEnd, nameEnd);
    if (closeAt === undefined) return undefined;
    return {
        end: passageOffset + closeAt + 2,
        followsName: /^[ \t]*$/.test(erased.slice(nameEnd, closeAt)),
    };
}

/**
 * Find the `>>` that ends a macro if it's on the line of an offset.
 *
 * @param erased Passage text with unparsed text erased.
 * @param bodyAt Offset in the passage text where the search through the
 * macro's body starts.
 * @param at Offset on the line.
 * @returns Offset of the `>>` in the passage text, or undefined if the
 * macro doesn't close by the end of the line.
 */
function macroCloseOnLineAt(
    erased: string,
    bodyAt: number,
    at: number,
): number | undefined {
    const end = findMacroEnd(erased.slice(0, lineEndAt(erased, at)), bodyAt);
    return end === undefined ? undefined : end - ">>".length;
}

/**
 * Get the end of the line an offset is on.
 *
 * @param text Text containing the line.
 * @param at Offset on the line.
 * @returns Offset of the line's newline, or the end of the text.
 */
function lineEndAt(text: string, at: number): number {
    const lineEnd = text.indexOf("\n", at);
    return lineEnd === -1 ? text.length : lineEnd;
}

/**
 * Find where the value of the macro argument at an offset ends.
 *
 * The argument is lexed through the end of its line or the macro's `>>`,
 * whichever comes first.
 *
 * @param erased Passage text with unparsed text erased.
 * @param from Offset of the argument's start in the passage text.
 * @param at Position in the passage text.
 * @param bodyAt Offset of the macro's body in the passage text.
 * @returns Offset in the passage text of the value's end: before a string's
 * closing quote, or the end of another token. The position if the value is
 * an unclosed string or no token starts at `from`.
 */
function argumentValueEndAt(
    erased: string,
    from: number,
    at: number,
    bodyAt: number,
): number {
    const bound =
        macroCloseOnLineAt(erased, bodyAt, at) ?? lineEndAt(erased, at);
    const token = tokenizeMacroArguments(erased.slice(from, bound), 0).at(0);
    if (
        token === undefined ||
        token.at !== 0 ||
        token.type === MacroParse.Item.Error
    )
        return at;
    const length =
        token.type === MacroParse.Item.String
            ? token.text.length - 1
            : token.text.length;
    return Math.max(at, from + length);
}

/**
 * Classify a position inside a macro after its `<<`.
 *
 * @param text Document text.
 * @param erased Passage text with unparsed text erased.
 * @param passageOffset Document offset of the passage text.
 * @param macroAt Offset of the macro's `<<` in the passage text.
 * @param offset Document offset of the position.
 * @param macros Known macros.
 * @param closable Container macros a closing macro at the position can
 * close, innermost first.
 * @returns The position's site.
 */
function classifyInMacro(
    text: string,
    erased: string,
    passageOffset: number,
    macroAt: number,
    offset: number,
    macros: Readonly<Record<string, MacroInfo>>,
    closable: readonly OpenContainer[],
): CompletionSite {
    const at = offset - passageOffset; // Position in the passage text
    const isClosingName = erased[macroAt + 2] === "/";
    const nameSpan = macroNameSpanAt(
        erased,
        passageOffset,
        macroAt + 2 + (isClosingName ? 1 : 0),
        at,
    );
    if (nameSpan !== undefined) {
        return isClosingName
            ? {
                  kind: "macro-close-name",
                  ...nameSpan,
                  closable,
              }
            : { kind: "macro-name", ...nameSpan };
    }

    const head = readMacroHead(erased, macroAt, passageOffset, macros);
    const bodyText = erased.slice(head.bodyAt, Math.max(head.bodyAt, at));
    const tokens = tokenizeMacroArguments(
        bodyText,
        passageOffset + head.bodyAt,
    );
    const lastToken = tokens.at(-1);
    let argumentIndex: number;
    if (lastToken === undefined) argumentIndex = 0;
    else if (lastToken.type === MacroParse.Item.Error)
        argumentIndex = tokens.length - 1;
    else if (/\s/.test(bodyText.at(-1) ?? "")) argumentIndex = tokens.length;
    else argumentIndex = tokens.length - 1;

    const currentArgument = tokens.at(argumentIndex);

    // Link or image markup that's still open (e.g. `<<link [img[x.png][Ne`)
    if (currentArgument?.text.startsWith("[")) {
        const markupSite = squareBracketSiteAt(
            erased,
            passageOffset,
            at,
            macroCloseOnLineAt(erased, head.bodyAt, at),
        );
        if (markupSite !== undefined) return markupSite;
    }

    return {
        kind: "argument",
        in: lexicalSpotAtEnd(text.slice(passageOffset + head.headEnd, offset)),
        path: pathEndingAt(text, offset, passageOffset + head.headEnd),
        macro: head.ref,
        argumentsStart: passageOffset + head.headEnd,
        twineScriptKind: head.ref.info?.twineScriptArguments,
        argumentIndex,
        earlierArguments: tokens.slice(0, argumentIndex),
        currentArgument,
        valueEnd:
            passageOffset +
            argumentValueEndAt(
                erased,
                (currentArgument?.at ?? offset) - passageOffset,
                at,
                head.bodyAt,
            ),
    };
}

/**
 * Get the closing macro name site at a position in a `<<script>>` body.
 *
 * @param erased Passage text with unparsed text erased.
 * @param passageOffset Document offset of the passage text.
 * @param at Position in the passage text.
 * @param closable Container macros a closing macro at the position can
 * close.
 * @returns The site, or undefined if the position isn't in a name after `<</`.
 */
function closeNameSiteAt(
    erased: string,
    passageOffset: number,
    at: number,
    closable: readonly OpenContainer[],
): CompletionSite | undefined {
    // SugarCube ends the body at the first `<</script>>`, even in a string or
    // comment, so any `<</` before the position's name counts.
    let nameStart = at;
    while (nameStart > 0 && /[\w-]/.test(erased[nameStart - 1])) --nameStart;
    if (!erased.startsWith("<</", nameStart - 3)) return undefined;
    const nameSpan = macroNameSpanAt(erased, passageOffset, nameStart, at);
    return nameSpan === undefined
        ? undefined
        : { kind: "macro-close-name", ...nameSpan, closable };
}

// Square bracket markup's opening: a link's `[[`, which SugarCube matches
// only where a third `[` doesn't follow, or an image's `[img[`
const squareBracketOpenRegex = /\[\[(?!\[)|\[[<>]?img\[/gi;

// Text that closes square bracket markup at a position: any string the
// position is in, any `[` it's in, and then the markup's `]]`
const squareBracketClosings = ["", '"', "'", "`"].flatMap((quote) => [
    `${quote}]]`,
    `${quote}]]]`,
]);

/**
 * Find where the TwineScript of the link setter a position is in starts.
 *
 * The markup up to the position is parsed as if it closed there, so the
 * position is in the setter if that closing ends the markup.
 *
 * @param erased Passage text with unparsed text erased.
 * @param at Position in the passage text.
 * @returns Offset in the passage text of the setter's start, or undefined
 * if the position isn't in a link setter.
 */
function linkSetterStartAt(erased: string, at: number): number | undefined {
    const held = squareBracketMarkupAt(erased, at);
    const setter = held?.markup.setter;
    if (held === undefined || setter === undefined) return undefined;
    // The setter starts after the last `][` before its text
    return held.lineStart + held.line.lastIndexOf("][", setter.at) + 2;
}

/**
 * Find the square bracket markup (a link or an image) a position is in.
 *
 * @param erased Passage text with unparsed text erased.
 * @param at Position in the passage text.
 * @returns The markup, the line up to the position w/the closing that
 * ends the markup, the line's offset in the passage text, and the markup's
 * offset in the line; or undefined if the position isn't in square bracket
 * markup.
 */
function squareBracketMarkupAt(
    erased: string,
    at: number,
):
    | {
          markup: ReturnType<typeof parseSquareBracketedMarkup>;
          line: string;
          lineStart: number;
          /** Offset in the line of the markup's opening */
          open: number;
      }
    | undefined {
    // The markup up to the position is parsed as if it closed there.
    const lineStart = erased.lastIndexOf("\n", at - 1) + 1;
    const lineText = erased.slice(lineStart, at);
    // The innermost markup that opens before the position holds it
    const opens = [...lineText.matchAll(squareBracketOpenRegex)].reverse();
    for (const m of opens) {
        for (const closing of squareBracketClosings) {
            const line = lineText + closing;
            const markup = parseSquareBracketedMarkup(line, m.index);
            if (markup.error !== undefined) continue;
            // Markup that closes before the position doesn't hold it
            if (markup.endPosition !== line.length) break;
            return { markup, line, lineStart, open: m.index };
        }
    }
    return undefined;
}

// A partial template name (`?yo`) that ends the text
const partialTemplateNameRegex = new RegExp(`\\?(?:${templateNamePattern})?$`);
// The rest of a template name after the position
const templateNameRestRegex = /^[\w-]*/;
// A bare URL that ends the text, which SugarCube matches before a template
const urlEndRegex = new RegExp(`${bareUrlPattern}$`);
// The start of an HTML tag, including its name and any complete attributes
const htmlTagHeadPattern = `^<[a-z][^\\s/>]*(?:\\s+${htmlAttrName}(?:\\s*=\\s*${htmlAttrValue})?)*`;
// An HTML tag up to the position, which may end in an attribute value's
// open quote
const htmlTagPrefixRegex = new RegExp(
    htmlTagHeadPattern +
        `(?:\\s+${htmlAttrName}\\s*=\\s*(?:"[^"]*|'[^']*))?\\s*$`,
    "i",
);
// A whole HTML tag where the search starts
const htmlTagAtRegex = new RegExp(htmlTag, "y");

/**
 * Find the start of the HTML tag a position may be in.
 *
 * n.b. a `<` operator (`1 < 2`) doesn't start a tag.
 *
 * @param erased Passage text with unparsed text erased.
 * @param at Position in the passage text.
 * @returns Offset of the tag's `<`, or undefined if there's none.
 */
function tagStartBefore(erased: string, at: number): number | undefined {
    for (
        let tagStart = at > 0 ? erased.lastIndexOf("<", at - 1) : -1;
        tagStart !== -1;
        tagStart = tagStart > 0 ? erased.lastIndexOf("<", tagStart - 1) : -1
    ) {
        if (/[A-Za-z]/.test(erased[tagStart + 1] ?? "")) return tagStart;
    }
    return undefined;
}

/**
 * Is a position in an HTML tag? SugarCube doesn't wikify a tag's attribute
 * values, so they hold no templates.
 *
 * @param erased Passage text with unparsed text erased.
 * @param at Position in the passage text.
 * @returns True if the position is in an HTML tag.
 */
function isInHtmlTag(erased: string, at: number): boolean {
    const tagStart = tagStartBefore(erased, at);
    if (tagStart === undefined) return false;
    const prefix = erased.slice(tagStart, at);
    if (!htmlTagPrefixRegex.test(prefix)) return false;
    htmlTagAtRegex.lastIndex = tagStart;
    const tag = htmlTagAtRegex.exec(erased);
    if (tag !== null) return tagStart + tag[0].length > at;
    return !prefix.includes("\n");
}

/**
 * Get the template-name site of a position in markup, if it's in a `?name`.
 * Link text, HTML tags and bare URLs hold no templates.
 *
 * @param erased Passage text with unparsed text erased.
 * @param passageOffset Document offset of the passage text.
 * @param at Position in the passage text.
 * @returns The site, or undefined if the position isn't in a template name.
 */
function templateNameSiteAt(
    erased: string,
    passageOffset: number,
    at: number,
): CompletionSite | undefined {
    const lineStart = erased.lastIndexOf("\n", at - 1) + 1;
    const lineText = erased.slice(lineStart, at);
    const m = partialTemplateNameRegex.exec(lineText);
    if (
        m === null ||
        urlEndRegex.test(lineText.slice(0, m.index)) ||
        isInHtmlTag(erased, at) ||
        squareBracketMarkupAt(erased, at) !== undefined
    )
        return undefined;
    const nameStart = lineStart + m.index + 1;
    const nameEnd =
        at + templateNameRestRegex.exec(erased.slice(at))![0].length;
    return {
        kind: "template-name",
        nameStart: passageOffset + nameStart,
        nameEnd: passageOffset + nameEnd,
    };
}

// An HTML tag up to the position in the value of an attribute SugarCube
// evaluates as TwineScript. Group 1 is set for a `datta-setter` attribute,
// and group 2, 3, or 4 is the value up to the position.
const twineScriptAttributeValueRegex = new RegExp(
    htmlTagHeadPattern +
        `\\s+(?:(data-setter)|(?:@|sc-eval:)${htmlAttrName})\\s*=\\s*` +
        `(?:"([^"]*)|'([^']*)|([^\\s"'=<>\`]*))$`,
    "i", // The browser lowercases attribute names so we don't care about case
);

/**
 * Find where the TwineScript of the attribute value a position is in
 * starts for a `data-setter` attribute or an attribute directive.
 *
 * @param erased Passage text with unparsed text erased.
 * @param at Position in the passage text.
 * @returns Offset in the passage text of the value's start and the value's
 * kind of TwineScript, or undefined if the position isn't in such a value.
 */
function twineScriptAttributeStartAt(
    erased: string,
    at: number,
): { start: number; twineScriptKind: TwineScriptKind } | undefined {
    const tagStart = tagStartBefore(erased, at);
    if (tagStart === undefined) return undefined;
    const m = twineScriptAttributeValueRegex.exec(erased.slice(tagStart, at));

    if (m === null) return undefined;
    return {
        start: at - (m[2] ?? m[3] ?? m[4]).length,
        twineScriptKind: m[1] === undefined ? "expression" : "setter",
    };
}

// An HTML tag up to the position in the quoted value of an attribute.
// Group 1 is the attribute's name and group 2 or 3 is the value up to the
// position in double or single quotes.
const passageAttributeRegex = new RegExp(
    htmlTagHeadPattern + `\\s+(${htmlAttrName})\\s*=\\s*(?:"([^"]*)|'([^']*))$`,
    // The browser lowercases attribute names, so SugarCube honors any case
    "i",
);

/**
 * Does text SugarCube reads as a passage name start with a variable's sigil?
 *
 * @param text Text up to the completion position.
 * @returns True if the text starts with a variable sigil after any whitespace.
 */
function startsWithVariableSigil(text: string): boolean {
    //  SugarCube evaluates a link's passage, an image's source and link, and a
    // `data-passage` value as TwineScript if no passage has that name, so a
    // sigil there starts a variable rather than a passage name. A passage whose
    // name starts with a sigil gets no completion there: variables win.
    return /^\s*[$_]/.test(text);
}

/**
 * How SugarCube reads the attributes that name a passage.
 */
interface PassageAttributes {
    /**
     * The attributes' lowercase names.
     */
    names: readonly string[];
    /**
     * Whether a value can be a variable instead of a passage name.
     */
    canBeVariable: boolean;
}

const markupPassageAttributes: PassageAttributes = {
    names: ["data-passage"],
    canBeVariable: true,
};

/**
 * Get the passage-reference site of a position in the quoted value of an
 * attribute that names a passage.
 *
 * @param erased Passage text with unparsed text erased.
 * @param passageOffset Document offset of the passage text.
 * @param at Position in the passage text.
 * @param attributes The attributes that name a passage.
 * @returns The site, or undefined if the position isn't in such a value.
 */
function passageAttributeSiteAt(
    erased: string,
    passageOffset: number,
    at: number,
    attributes: PassageAttributes,
): CompletionSite | undefined {
    const tagStart = tagStartBefore(erased, at);
    if (tagStart === undefined) return undefined;
    const m = passageAttributeRegex.exec(erased.slice(tagStart, at));
    if (m === null || !attributes.names.includes(m[1].toLowerCase()))
        return undefined;
    const value = m[2] ?? m[3];
    if (attributes.canBeVariable && startsWithVariableSigil(value))
        return undefined;
    const quote = m[2] !== undefined ? '"' : "'";
    // An attribute value has no escapes, so its quote closes it
    const closingQuote = erased.indexOf(quote, at);
    return {
        kind: "passage-reference",
        start: passageOffset + at - value.length,
        end:
            passageOffset +
            (closingQuote !== -1 && closingQuote < lineEndAt(erased, at)
                ? closingQuote
                : at),
        attributeQuote: quote,
    };
}

/**
 * Get the passage-reference site of a position in an image's link
 * (`[img[source][link]]`).
 *
 * @param erased Passage text with unparsed text erased.
 * @param passageOffset Document offset of the passage text.
 * @param at Position in the passage text.
 * @param lineEnd Offset in the passage text where the markup's line ends
 * for the markup.
 * @returns The site, or undefined if the position isn't in an image's link.
 */
function imageLinkSiteAt(
    erased: string,
    passageOffset: number,
    at: number,
    lineEnd: number,
): CompletionSite | undefined {
    const image = squareBracketMarkupAt(erased, at);
    const markup = image?.markup;
    if (
        !markup?.isImage ||
        markup.link === undefined ||
        markup.setter !== undefined ||
        markup.innerMeta === undefined
    )
        return undefined;
    const { lineStart, open } = image!;
    // The link starts after its `][`, spaces and all
    const start = lineStart + markup.innerMeta.at + 2;
    if (startsWithVariableSigil(erased.slice(start, at))) return undefined;
    // The link ends where it does in the markup parsed through its line, or
    // else at the position if that markup doesn't parse
    const throughLine = parseSquareBracketedMarkup(
        erased.slice(lineStart, lineEnd),
        open,
    );
    const end =
        throughLine.error === undefined && throughLine.link !== undefined
            ? lineStart + throughLine.link.at + throughLine.link.text.length
            : at;
    return {
        kind: "passage-reference",
        start: passageOffset + start,
        end: passageOffset + Math.max(at, end),
    };
}

// A `]` that may end a link's target: one before a `[` or a `]`
const targetEndRegex = /\](?=[[\]])/g;

/**
 * Parse the link markup that holds a position through its target.
 *
 * @param line Text of the position's line.
 * @param open Offset in the line of the markup's opening.
 * @param at Offset in the line of the position.
 * @returns The markup and the offset in the line where its text ends, or
 * undefined if no reading of it parses.
 */
function parseLinkThroughTarget(
    line: string,
    open: number,
    at: number,
):
    | { markup: ReturnType<typeof parseSquareBracketedMarkup>; end: number }
    | undefined {
    // The markup is parsed through the rest of its line. If that fails, like
    // w/a malformed setter, the target ends at the first `][` or `]]`
    // after the position where the markup up to it parses. If none does, the
    // markup is closed before the first `][`, `]]` or markup opening after the
    // position, or at the line's end.
    const whole = parseSquareBracketedMarkup(line, open);
    if (whole.error === undefined) return { markup: whole, end: line.length };
    const targetEnds = [...line.matchAll(targetEndRegex)]
        .map((m) => m.index)
        .filter((i) => i >= at);
    for (const i of targetEnds) {
        const markup = parseSquareBracketedMarkup(
            line.slice(0, i) + "]]",
            open,
        );
        if (markup.error === undefined && markup.endPosition === i + 2)
            return { markup, end: line.length };
    }
    const nextOpen = [...line.matchAll(squareBracketOpenRegex)].find(
        (m) => m.index >= at,
    )?.index;
    const end = Math.min(targetEnds[0] ?? line.length, nextOpen ?? line.length);
    for (const closing of squareBracketClosings) {
        const markup = parseSquareBracketedMarkup(
            line.slice(0, end) + closing,
            open,
        );
        if (markup.error === undefined) return { markup, end };
    }
    return undefined;
}

/**
 * Get the passage-reference site of a position in a link's target
 * (`[[target]]`, `[[text|target]]`, `[[target<-text]]`).
 *
 * @param erased Passage text with unparsed text erased.
 * @param passageOffset Document offset of the passage text.
 * @param at Position in the passage text.
 * @param lineEnd Offset in the passage text where the markup's line ends
 * for the markup.
 * @returns The site, or undefined if the position isn't in a link's target.
 */
function linkTargetSiteAt(
    erased: string,
    passageOffset: number,
    at: number,
    lineEnd: number,
): CompletionSite | undefined {
    // SugarCube's markup lexer ends the text at the leftmost `|`, `->` or `<-`
    // outside a double-quoted string, and ends the target at the first `][` or
    // `]]` outside brackets.
    const held = squareBracketMarkupAt(erased, at);
    if (!held?.markup.isLink || held.markup.setter !== undefined)
        return undefined;
    const { lineStart, open } = held;
    const atInLine = at - lineStart;
    const reparsed = parseLinkThroughTarget(
        erased.slice(lineStart, lineEnd),
        open,
        atInLine,
    );
    const markup = reparsed?.markup ?? held.markup;

    // The target runs from the `[[` or a `|` or `->` to a `<-`, `][` or
    // `]]`, spaces and all, or to the position if the link doesn't parse
    const delim = markup.delim;
    let start =
        delim !== undefined && delim.text !== "<-"
            ? delim.at + delim.text.length
            : open + 2;
    if (markup.forceInternal && markup.link !== undefined)
        start = markup.link.at;
    let end: number;
    if (delim?.text === "<-") end = delim.at;
    else if (reparsed === undefined) end = atInLine;
    else
        end = Math.min(
            markup.innerMeta?.at ?? markup.endPosition - 2,
            reparsed.end,
        );
    if (atInLine < start || atInLine > end) return undefined;
    if (startsWithVariableSigil(erased.slice(lineStart + start, at)))
        return undefined;
    return {
        kind: "passage-reference",
        start: passageOffset + lineStart + start,
        end: passageOffset + lineStart + end,
    };
}

/**
 * Get the passage-reference site of a position in square bracket markup (a
 * link's target or an image's link).
 *
 * @param erased Passage text with unparsed text erased.
 * @param passageOffset Document offset of the passage text.
 * @param at Position in the passage text.
 * @param lineEnd Offset in the passage text where the markup's line ends
 * for the markup: the line's end, or a macro's `>>` on the line.
 * @returns The site, or undefined if the position isn't in either.
 */
function squareBracketSiteAt(
    erased: string,
    passageOffset: number,
    at: number,
    lineEnd = lineEndAt(erased, at),
): CompletionSite | undefined {
    return (
        linkTargetSiteAt(erased, passageOffset, at, lineEnd) ??
        imageLinkSiteAt(erased, passageOffset, at, lineEnd)
    );
}

// An HTML entity up to the position. A `&&` is an operator.
const partialEntityRegex = /(?<!&)&[A-Za-z\d#]+$/;
// The `&` of an HTML entity up to the position, and the rest of it after
const entityStartRegex = /(?<!&)&$/;
const entityRestRegex = /#?[A-Za-z\d]+;/y;

/**
 * Is a position in an HTML entity that's partly typed or whole?
 *
 * @param text Document text.
 * @param start Document offset of the attribute's value.
 * @param offset Document offset of the position.
 * @returns True if it is.
 */
function isInEntity(text: string, start: number, offset: number): boolean {
    const before = text.slice(start, offset);
    if (partialEntityRegex.test(before)) return true;
    entityRestRegex.lastIndex = offset;
    return entityStartRegex.test(before) && entityRestRegex.test(text);
}

/**
 * Get the path that ends at a position in an attribute's TwineScript.
 *
 * @param text Document text.
 * @param start Document offset of the TwineScript's start.
 * @param offset Document offset of the position.
 * @param decoded The TwineScript up to the position, decoded.
 * @returns The path, whose text is decoded and whose offsets are in the
 * document, and the decoded TwineScript before it.
 */
function decodedPathEndingAt(
    text: string,
    start: number,
    offset: number,
    decoded: DecodedText,
): { path: Path; codeBefore: string } {
    const path = pathEndingAt(decoded.text, decoded.text.length);
    const toDocument = (at: number) => start + decoded.sourceSpan(at, at).start;
    const pathStart = toDocument(path.start);
    const isEncoded = offset - pathStart !== path.text.length;
    return {
        path: {
            text: path.text,
            start: pathStart,
            end: offset,
            identifierEnd: pathEndingAt(text, offset, start).identifierEnd,
            ...(isEncoded && {
                lastNameStart: toDocument(
                    path.start + path.text.lastIndexOf(".") + 1,
                ),
            }),
        },
        codeBefore: decoded.text.slice(0, path.start),
    };
}

/**
 * Get the TwineScript site of a position in markup if it's in a link
 * setter or an attribute value SugarCube evaluates.
 *
 * @param text Document text.
 * @param erased Passage text with unparsed text erased.
 * @param passageOffset Document offset of the passage text.
 * @param offset Document offset of the position.
 * @returns The site, or undefined if the position isn't in such TwineScript.
 */
function markupTwineScriptSiteAt(
    text: string,
    erased: string,
    passageOffset: number,
    offset: number,
): CompletionSite | undefined {
    const at = offset - passageOffset;
    const setterStart = linkSetterStartAt(erased, at);
    if (setterStart !== undefined) {
        const start = passageOffset + setterStart;
        const path = pathEndingAt(text, offset, start);
        return {
            kind: "twinescript",
            twineScriptKind: "setter",
            in: lexicalSpotAtEnd(text.slice(start, offset)),
            path,
            codeBefore: text.slice(start, path.start),
        };
    }

    const attribute = twineScriptAttributeStartAt(erased, at);
    if (attribute === undefined) return undefined;
    // The browser decodes the value before SugarCube evaluates it
    const start = passageOffset + attribute.start;
    const decoded = decodeHtmlEntitiesWithPositions(text.slice(start, offset));
    return {
        kind: "twinescript",
        twineScriptKind: attribute.twineScriptKind,
        in: isInEntity(text, start, offset)
            ? "partial-entity"
            : lexicalSpotAtEnd(decoded.text),
        ...decodedPathEndingAt(text, start, offset, decoded),
    };
}

/**
 * Get the passage name and tags in a passage header.
 *
 * @param header Header text after the `::`.
 * @returns The name and tags, unescaped. There are no tags if the tag list
 * isn't closed.
 */
function readPassageHeader(header: string): { name: string; tags: string[] } {
    const nameEnd = openMetaCharRegex.exec(header)?.index;
    const tagList = findHeaderTagList(header);
    return {
        name: unescapeHeaderText(header.slice(0, nameEnd).trim()).trim(),
        tags:
            tagList?.close === undefined
                ? []
                : tagList.tags.map((t) => unescapeHeaderText(t.text)),
    };
}

/**
 * Get the script site of a completion position in a script file.
 *
 * @param document Script file containing the position.
 * @param position Completion position.
 * @returns The position's site.
 */
export function scriptFileSiteAt(
    document: TextDocument,
    position: Position,
): Extract<CompletionSite, { kind: "script" }> {
    const text = document.getText();
    return {
        kind: "script",
        language: "javascript",
        path: pathEndingAt(text, document.offsetAt(position)),
        code: { start: 0, end: text.length },
        isWholeFile: true,
    };
}

/**
 * Classify what a completion position in a SugarCube passage is in.
 *
 * @param document Document containing the position.
 * @param position Completion position.
 * @param macros Known macros (`SugarCubeParserAPI.allMacros()`).
 * @param formatVersion The project's SugarCube version, if known.
 * @returns The position's context.
 */
export function classifyCompletionContext(
    document: TextDocument,
    position: Position,
    macros: Readonly<Record<string, MacroInfo>>,
    formatVersion?: string,
): CompletionContext {
    const text = document.getText();
    const offset = document.offsetAt(position);
    const passage = findPassage(text, offset);
    const noContainers = { openContainers: [], widget: undefined };

    if (passage.onHeader) return { site: { kind: "header" }, ...noContainers };
    const path = pathEndingAt(text, offset, passage.start);
    const { name, tags } = readPassageHeader(passage.header ?? "");
    if (tags.includes("script") && !tags.includes(privatePassageTag)) {
        return {
            site: {
                kind: "script",
                language: "javascript",
                path,
                code: { start: passage.start, end: passage.end },
            },
            ...noContainers,
        };
    }

    const passageText = text.slice(passage.start, passage.end);
    const at = offset - passage.start; // Position in the passage text
    if (isNonMarkupPassage(name, tags)) {
        // SugarCube does show the passages that attributes name in
        // `StoryInterface`, but it never evaluates the names as TwineScript
        const site = isStoryInterface(name, tags)
            ? passageAttributeSiteAt(
                  eraseHtmlComments(passageText),
                  passage.start,
                  at,
                  {
                      names: completableNames(
                          storyInterfaceAttributes,
                          formatVersion,
                      ),
                      canBeVariable: false,
                  },
              )
            : undefined;
        return { site: site ?? { kind: "not-markup" }, ...noContainers };
    }

    // A closing tag being typed ends the open containers' bodies
    const typedClose = /<<\/[\w-]*$/.exec(passageText.slice(0, at))?.index;
    const walk = new MacroWalk(macros);
    const widgetArguments = new Map<number, string>(); // Open widgets' arguments by ID
    let markupFrom = 0; // Where the markup after the last complete macro starts
    let macroAt: number | undefined; // Where the macro the position is in starts
    let afterMacro: MacroRef | undefined;

    // Complete macros before the position open and close containers
    for (const walked of walk.macros(passageText, typedClose)) {
        const macroStart = walked.match.index;
        if (macroStart + 2 > at) break; // At or past the position
        const macroEnd = macroStart + walked.match[0].length;
        // A tag SugarCube never runs only counts for nesting
        if (walked.inert) {
            if (macroEnd > at) break;
            walk.update(walked);
            continue;
        }
        if (walked.inScriptBody) continue;
        // The pattern can end a macro inside a string when it finds no
        // other end. The position is in a macro its body doesn't close.
        const bodyEnd = findMacroEnd(walk.erasedText, walked.bodyIndex);
        if (macroEnd > at || bodyEnd === undefined || bodyEnd > at) {
            macroAt = macroStart;
            break;
        }
        const opening = walk.update(walked);
        if (opening !== undefined && walked.isOpen && opening.name === "widget")
            widgetArguments.set(opening.id, walked.match[4]);
        markupFrom = macroEnd;
        afterMacro =
            macroEnd === at
                ? {
                      name: walked.name,
                      info: walked.info,
                      start: passage.start + macroStart,
                      isClosing: !walked.isOpen,
                  }
                : undefined;
    }

    const openScript = walk.openScript;
    const erased = walk.erasedText;
    // Passage text erased, except after the `<<` of a tag being
    // typed -- this is what the macro the position is in sees
    let macroText = erased;

    // Any other `<<` opens a macro, even one the pattern doesn't match
    // as it has no name (`<< set`), unless it's in complete claimed markup.
    // (p.s. a failed link's opener doesn't count)
    if (macroAt === undefined && openScript === undefined) {
        for (
            let start = erased.indexOf("<<", markupFrom);
            start !== -1 && start + 2 <= at;
            start = erased.indexOf("<<", markupFrom)
        ) {
            const claimed = walk.completeClaimedMarkup(start);
            if (claimed !== undefined) {
                markupFrom = claimed.at + claimed.length;
                continue;
            }
            // In a run of `<`, the macro opens at the last two, as
            // SugarCube's pattern finds it
            while (erased[start + 2] === "<" && start + 3 <= at) ++start;
            const head = readMacroHead(erased, start, passage.start, macros);
            const end = findMacroEnd(erased, head.bodyAt);
            if (end === undefined || end > at) {
                macroAt = start;
                // A named tag being typed is taken whole once it's
                // complete, so unparsed text it opens doesn't count
                if (head.ref.name !== "")
                    macroText =
                        erased.slice(0, start) + passageText.slice(start);
                break;
            }
            markupFrom = end;
            afterMacro = end === at ? head.ref : undefined;
        }
    }

    const toContainer = (m: MacroLocationInfo): OpenContainer => ({
        name: m.name,
        info: macros[m.name],
        start: passage.start + m.at,
    });
    const liveMacros = walk.liveOpenMacros;
    const openContainers = liveMacros.map(toContainer).reverse();
    // In a `<<script>>` body, a closing macro can close only the script
    const closable =
        openScript !== undefined ? [toContainer(openScript)] : openContainers;
    const innermostWidget = liveMacros.findLast((m) => m.name === "widget");
    const widget =
        innermostWidget === undefined
            ? undefined
            : splitWidgetArguments(
                    widgetArguments.get(innermostWidget.id) ?? "",
                ).isContainer
              ? "container"
              : "plain";
    const containers = { openContainers, widget } as const;

    let site: CompletionSite;
    if (macroAt !== undefined) {
        site = classifyInMacro(
            text,
            macroText,
            passage.start,
            macroAt,
            offset,
            macros,
            closable,
        );
    } else if (afterMacro !== undefined) {
        site = { kind: "after-macro", macro: afterMacro };
    } else if (openScript !== undefined) {
        // The body ends at a closing tag
        const bodyEnd = /<<(?:\/|end)script>>/.exec(passageText.slice(at));
        site = closeNameSiteAt(erased, passage.start, at, closable) ?? {
            kind: "script",
            language: scriptMacroLanguage(openScript.fullText),
            path,
            code: {
                start:
                    passage.start + openScript.at + openScript.fullText.length,
                end: bodyEnd === null ? passage.end : offset + bodyEnd.index,
            },
        };
    } else if (walk.isHiddenInSvgBlock(at)) {
        site = { kind: "svg-block" };
    } else {
        site = markupTwineScriptSiteAt(text, erased, passage.start, offset) ??
            passageAttributeSiteAt(
                erased,
                passage.start,
                at,
                markupPassageAttributes,
            ) ??
            squareBracketSiteAt(erased, passage.start, at) ??
            (areTemplatesAvailable(formatVersion)
                ? templateNameSiteAt(erased, passage.start, at)
                : undefined) ?? {
                kind: "markup",
                path,
            };
    }
    return { site, ...containers };
}
