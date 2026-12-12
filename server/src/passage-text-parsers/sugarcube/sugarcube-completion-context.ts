import { Position } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import {
    findHeaderTagList,
    passageHeaderRegex,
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
    areTemplatesAvailable,
    bareUrlPattern,
    templateNamePattern,
} from "./sugarcube-templates";
import { MacroLocationInfo } from "./types";

/**
 * The run of identifier characters and periods (`[\w.$]*`) that ends at the
 * completion position.
 */
export interface Path {
    text: string;
    /** Document offset of the path's start. */
    start: number;
    /**
     * Document offset of the end of the identifier the position is in. The
     * path's text ends at the position, but identifier characters (`[\w$]`)
     * after it run to here. It's the position if none follow.
     */
    identifierEnd: number;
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
 * What a completion position is in.
 */
export type CompletionSite =
    /** On a `::` passage header line */
    | { kind: "header" }
    /** Passage prose */
    | { kind: "markup"; path: Path }
    /**
     * Inside an SVG block & outside the tags SugarCube reads in it, where
     * nothing completes
     */
    | { kind: "svg-block" }
    /** A macro's name after `<<`, from `nameStart` to the end of the word */
    | { kind: "macro-name"; nameStart: number; nameEnd: number }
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
      }
    /** A script passage or a `<<script>>` macro's body */
    | { kind: "script"; language: "javascript" | "twinescript"; path: Path }
    /**
     * TwineScript in markup: a link's setter, or the value of a
     * `data-setter` attribute or an attribute directive (`@attr`,
     * `sc-eval:attr`)
     */
    | {
          kind: "twinescript";
          twineScriptKind: TwineScriptKind;
          start: number;
          in: "expression" | "string" | "comment";
          path: Path;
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
export function pathEndingAt(text: string, offset: number, floor = 0): Path {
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
    return { text: text.slice(start, offset), start, identifierEnd };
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
): { nameStart: number; nameEnd: number } | undefined {
    macroWordNameRegex.lastIndex = nameStart;
    const wordLength = macroWordNameRegex.exec(erased)?.[0].length ?? 0;
    if (at < nameStart || at > nameStart + wordLength) return undefined;
    return {
        nameStart: passageOffset + nameStart,
        nameEnd: passageOffset + nameStart + wordLength,
    };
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

    return {
        kind: "argument",
        in: lexicalSpotAtEnd(text.slice(passageOffset + head.headEnd, offset)),
        path: pathEndingAt(text, offset, passageOffset + head.headEnd),
        macro: head.ref,
        argumentsStart: passageOffset + head.headEnd,
        argumentIndex,
        earlierArguments: tokens.slice(0, argumentIndex),
        currentArgument: tokens.at(argumentIndex),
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

// Square bracket markup's opening: a link's `[[` or an image's `[img[`
const squareBracketOpenRegex = /\[(?:[<>]?img)?\[/gi;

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
 * ends the markup, and the line's offset in the passage text; or undefined
 * if the position isn't in square bracket markup.
 */
function squareBracketMarkupAt(
    erased: string,
    at: number,
):
    | {
          markup: ReturnType<typeof parseSquareBracketedMarkup>;
          line: string;
          lineStart: number;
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
            return { markup, line, lineStart };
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
// An HTML tag up to the position, which may end in an attribute value's
// open quote
const htmlTagPrefixRegex = new RegExp(
    `^<[a-z][^\\s/>]*(?:\\s+${htmlAttrName}(?:\\s*=\\s*${htmlAttrValue})?)*` +
        `(?:\\s+${htmlAttrName}\\s*=\\s*(?:"[^"]*|'[^']*))?\\s*$`,
    "i",
);
// A whole HTML tag where the search starts
const htmlTagAtRegex = new RegExp(htmlTag, "y");

/**
 * Is a position in an HTML tag? SugarCube doesn't wikify a tag's attribute
 * values, so they hold no templates.
 *
 * @param erased Passage text with unparsed text erased.
 * @param at Position in the passage text.
 * @returns True if the position is in an HTML tag.
 */
function isInHtmlTag(erased: string, at: number): boolean {
    // A tag starts at a `<` followed by its name. The position is in it if the
    // tag closes after the position, or if the tag is still being typed: it's
    // unclosed, and starts on the position's line. A stray `<` on an earlier
    // line (`if a <b then`) isn't a tag, as in SugarCube.

    // A `<` operator (`1 < 2`) doesn't start a tag
    let tagStart = erased.lastIndexOf("<", at - 1);
    while (tagStart !== -1 && !/[A-Za-z]/.test(erased[tagStart + 1] ?? "")) {
        tagStart = tagStart > 0 ? erased.lastIndexOf("<", tagStart - 1) : -1;
    }
    if (tagStart === -1) return false;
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
    `^<[a-z][^\\s/>]*(?:\\s+${htmlAttrName}(?:\\s*=\\s*${htmlAttrValue})?)*` +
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
    // A tag starts at a `<` followed by its name, so a `<` operator in a
    // value (`1 < 2`) doesn't
    for (
        let tagStart = erased.lastIndexOf("<", at - 1);
        tagStart !== -1;
        tagStart = tagStart > 0 ? erased.lastIndexOf("<", tagStart - 1) : -1
    ) {
        if (!/[A-Za-z]/.test(erased[tagStart + 1] ?? "")) continue;
        const m = twineScriptAttributeValueRegex.exec(
            erased.slice(tagStart, at),
        );
        if (m === null) return undefined;
        return {
            start: at - (m[2] ?? m[3] ?? m[4]).length,
            twineScriptKind: m[1] === undefined ? "expression" : "setter",
        };
    }
    return undefined;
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
    const twineScript =
        setterStart === undefined
            ? twineScriptAttributeStartAt(erased, at)
            : { start: setterStart, twineScriptKind: "setter" as const };
    if (twineScript === undefined) return undefined;
    const start = passageOffset + twineScript.start;
    return {
        kind: "twinescript",
        twineScriptKind: twineScript.twineScriptKind,
        start,
        in: lexicalSpotAtEnd(text.slice(start, offset)),
        path: pathEndingAt(text, offset, start),
    };
}

/**
 * Find the passage that holds an offset.
 *
 * @param text Document text.
 * @param offset Document offset.
 * @returns The passage's header (if any), whether the offset is on the
 * header line, and the passage text's start and end offsets.
 */
function findPassage(
    text: string,
    offset: number,
): {
    header: string | undefined;
    onHeader: boolean;
    start: number;
    end: number;
} {
    let header: RegExpExecArray | undefined;
    let end = text.length;
    for (const m of text.matchAll(passageHeaderRegex)) {
        if (m.index > offset) {
            end = m.index;
            break;
        }
        header = m as RegExpExecArray;
    }
    if (header === undefined) {
        return { header: undefined, onHeader: false, start: 0, end };
    }
    const headerEnd = header.index + header[0].length;
    return {
        header: header[1],
        onHeader: offset <= headerEnd,
        start: Math.min(headerEnd + 1, text.length),
        end,
    };
}

/**
 * Is a passage header's passage a script passage?
 *
 * @param header Header text after the `::`.
 * @returns True if the header's tags include `script`.
 */
function isScriptPassageHeader(header: string): boolean {
    const tagList = findHeaderTagList(header);
    return (
        tagList?.close !== undefined &&
        tagList.tags.some((t) => unescapeHeaderText(t.text) === "script")
    );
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
    if (passage.header !== undefined && isScriptPassageHeader(passage.header)) {
        return {
            site: { kind: "script", language: "javascript", path },
            ...noContainers,
        };
    }

    const passageText = text.slice(passage.start, passage.end);
    const at = offset - passage.start; // Position in the passage text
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
        site = closeNameSiteAt(erased, passage.start, at, closable) ?? {
            kind: "script",
            language: scriptMacroLanguage(openScript.fullText),
            path,
        };
    } else if (walk.isHiddenInSvgBlock(at)) {
        site = { kind: "svg-block" };
    } else {
        site = markupTwineScriptSiteAt(text, erased, passage.start, offset) ??
            (areTemplatesAvailable(formatVersion)
                ? templateNameSiteAt(erased, passage.start, at)
                : undefined) ?? {
                kind: "markup",
                path,
            };
    }
    return { site, ...containers };
}
