import { Position } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import {
    findHeaderTagList,
    passageHeaderRegex,
    sc2MacroBodyPieces,
    unescapeHeaderText,
} from "@tt3/shared";
import { MacroInfo } from "./macros";
import { splitWidgetArguments } from "./macros/miscellaneous";
import {
    ArgumentToken,
    MacroParse,
    tokenizeMacroArguments,
} from "./sc2/sc2-lexer-parser";
import { sc2MacroNamePattern } from "./sc2/sc2-patterns";
import {
    eraseNonParsedText,
    MacroWalk,
    resolveMacroName,
    scriptMacroLanguage,
} from "./sugarcube-macro-walk";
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
    /** A macro's name after `<<`, from `nameStart` to the end of the word */
    | { kind: "macro-name"; nameStart: number; nameEnd: number }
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
    | { kind: "script"; language: "javascript" | "twinescript"; path: Path };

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
    // end of the text holds it, except a `"` or `'` string, which can't span
    // lines.
    let at = 0;
    while (at < text.length) {
        const pieceLength = macroBodyPieceLengthAt(text, at);
        if (pieceLength !== undefined) {
            at += pieceLength;
            continue;
        }
        const c = text[at];
        if (c === '"' || c === "'") {
            if (!/[\r\n]/.test(text.slice(at))) return "string";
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
    // comment, so any `<</` before the position's name counts. One in a
    // block comment doesn't, since block comments are erased before the walk.
    let nameStart = at;
    while (nameStart > 0 && /[\w-]/.test(erased[nameStart - 1])) --nameStart;
    if (!erased.startsWith("<</", nameStart - 3)) return undefined;
    const nameSpan = macroNameSpanAt(erased, passageOffset, nameStart, at);
    return nameSpan === undefined
        ? undefined
        : { kind: "macro-close-name", ...nameSpan, closable };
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
 * @returns The position's context.
 */
export function classifyCompletionContext(
    document: TextDocument,
    position: Position,
    macros: Readonly<Record<string, MacroInfo>>,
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

    const erased = eraseNonParsedText(text.slice(passage.start, passage.end));
    const at = offset - passage.start; // Position in the passage text
    const walk = new MacroWalk(macros);
    const widgetArguments = new Map<number, string>(); // Open widgets' arguments by ID
    let markupFrom = 0; // Where the markup after the last complete macro starts
    let macroAt: number | undefined; // Where the macro the position is in starts
    let afterMacro: MacroRef | undefined;

    // Complete macros before the position open and close containers
    for (const walked of walk.macros(erased)) {
        const macroStart = walked.match.index;
        if (macroStart + 2 > at) break; // At or past the position
        if (walked.inScriptBody) continue;
        const macroEnd = macroStart + walked.match[0].length;
        // The pattern can end a macro inside a string when it finds no
        // other end. The position is in a macro its body doesn't close.
        const bodyEnd = findMacroEnd(erased, walked.bodyIndex);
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

    // Any other `<<` opens a macro, even one the pattern doesn't match
    // as it has no name (`<< set`)
    if (macroAt === undefined && openScript === undefined) {
        for (
            let start = erased.indexOf("<<", markupFrom);
            start !== -1 && start + 2 <= at;
            start = erased.indexOf("<<", markupFrom)
        ) {
            // In a run of `<`, the macro opens at the last two, as
            // SugarCube's pattern finds it
            while (erased[start + 2] === "<" && start + 3 <= at) ++start;
            const head = readMacroHead(erased, start, passage.start, macros);
            const end = findMacroEnd(erased, head.bodyAt);
            if (end === undefined || end > at) {
                macroAt = start;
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
    const openContainers = walk.openMacros.map(toContainer).reverse();
    // In a `<<script>>` body, a closing macro can close only the script
    const closable =
        openScript !== undefined ? [toContainer(openScript)] : openContainers;
    const innermostWidget = walk.openMacros.findLast(
        (m) => m.name === "widget",
    );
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
            erased,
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
    } else {
        site = { kind: "markup", path };
    }
    return { site, ...containers };
}
