import { Position } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { IndexedPath } from "../../completion-list";
import { tokenize } from "../../js-tokenize";
import { removeAndCountPadding } from "../../utilities";
import {
    InsertSection,
    divideChapbookPassage,
    divideInsert,
    findEndOfPartialInsert,
    findEndOfPartialModifier,
    findStartOfModifierOrInsert,
    splitModifiers,
    tokenizeModifier,
} from "./chapbook-parser";
import { ChapbookFunctionInfo } from "./types";

/**
 * The variable or property path that ends at the completion position.
 */
export interface Path extends IndexedPath {
    /**
     * Document offset of the path's start.
     */
    start: number;
}

/**
 * The text of a modifier's or insert's argument or an insert property's
 * value, past spaces and the quotes typed around it.
 */
export interface ArgumentText {
    /**
     * Document offset of the text's start after spaces and any opening
     * quote.
     */
    start: number;
    /**
     * Document offset of the text's end before spaces and any closing
     * quote.
     */
    end: number;
    /**
     * The quote typed around the text, if any.
     */
    quote?: '"' | "'";
    /**
     * Whether the text starts with a quote.
     */
    hasOpeningQuote: boolean;
    /**
     * Whether the text ends with a quote. A lone quote is only an opening
     * one.
     */
    hasClosingQuote: boolean;
}

/**
 * Whether the position is in a string in an expression, or elsewhere in
 * the expression.
 */
export type ExpressionSpot = "expression" | "string";

/**
 * A modifier's or insert's argument or an insert property's value, and
 * where.
 */
export interface ValueSite {
    argument: ArgumentText;
    in: ExpressionSpot;
    /** The path ending at the position */
    path: Path;
}

/**
 * Known modifiers and inserts, both built-in and custom.
 */
export interface ChapbookFunctions {
    modifiers: readonly ChapbookFunctionInfo[];
    inserts: readonly ChapbookFunctionInfo[];
}

/**
 * What a completion position is in.
 */
export type CompletionSite =
    /** Nowhere Chapbook completes */
    | { kind: "none" }
    /** The vars section: a variable's name or a value expression */
    | { kind: "vars"; in: ExpressionSpot; path: Path }
    /** A modifier's name, from `start` to the end of the modifier */
    | {
          kind: "modifier-name";
          start: number;
          end: number;
          /** Whether the name comes right after a `;`, with no space */
          directlyAfterSemicolon: boolean;
      }
    /**
     * A known modifier, at or after its name. The position can be in the
     * name, as the modifier is matched from the name's start.
     */
    | ({
          kind: "modifier-argument";
          modifier: ChapbookFunctionInfo;
          /** Document offset of the modifier's name */
          nameStart: number;
          /** Document offset of the modifier's end */
          end: number;
      } & ValueSite)
    /** An insert's name, from `start` to `end` */
    | {
          kind: "insert-name";
          start: number;
          end: number;
          /** The separator right after the name, if any */
          followedBy: ":" | "," | undefined;
          /**
           * The path ending at the position, if the name is one word with
           * nothing after it so could also be a variable.
           */
          variablePath: Path | undefined;
      }
    /** A known insert's first argument */
    | ({
          kind: "insert-argument";
          insert: ChapbookFunctionInfo;
      } & ValueSite)
    /**
     * A known insert's property's name, from just after its `,` to `end`,
     * which is past the `:` after the name if there is one.
     */
    | {
          kind: "insert-property-name";
          insert: ChapbookFunctionInfo;
          start: number;
          end: number;
      }
    /** A known insert's property's value */
    | ({
          kind: "insert-property-value";
          insert: ChapbookFunctionInfo;
          /** The property's name */
          property: string;
      } & ValueSite);

const pathRegex = /(?:[\w$]+\.)*[\w$]*$/;
const identifierRestRegex = /^[\w$]*/;

/**
 * Get the path that ends at an offset and where the identifier the offset
 * is in ends.
 *
 * @param text Text containing the path.
 * @param offset Offset where the path ends.
 * @param floor Offset before which the path can't start.
 * @returns The path.
 */
function pathEndingAt(text: string, offset: number, floor: number): Path {
    const pathText = pathRegex.exec(text.slice(floor, offset))![0];
    const rest = identifierRestRegex.exec(text.slice(offset))![0];
    return {
        text: pathText,
        start: offset - pathText.length,
        end: offset,
        identifierEnd: offset + rest.length,
    };
}

/**
 * Find whether the end of an expression's text is in a string.
 *
 * @param expression Expression text up to the position.
 * @returns What the end of the text is in.
 */
function expressionSpotAtEnd(expression: string): ExpressionSpot {
    const { tokens, complete } = tokenize(expression);
    if (complete) return "expression";
    // Tokenizing stops at an unterminated string, or in an unterminated
    // template literal, whose backquotes are tokens
    const rest = expression.slice(tokens.at(-1)?.end ?? 0).trimStart();
    const backQuotes = tokens.filter((t) => t.type.label === "`").length;
    return rest.startsWith('"') || rest.startsWith("'") || backQuotes % 2 === 1
        ? "string"
        : "expression";
}

/**
 * Find where an argument's text is, past spaces and typed quotes.
 *
 * @param text Document text.
 * @param start Document offset of the argument's section.
 * @param end Document offset of the section's end.
 * @returns The argument's text.
 */
function argumentTextIn(
    text: string,
    start: number,
    end: number,
): ArgumentText {
    const [section, padLeft, padRight] = removeAndCountPadding(
        start < end ? text.slice(start, end) : "",
    );
    const argument: ArgumentText = {
        start: start + padLeft,
        end: Math.max(start, end) - padRight,
        hasOpeningQuote: false,
        hasClosingQuote: false,
    };
    const first = section[0];
    if (first === "'" || first === '"') {
        argument.quote = first;
        argument.hasOpeningQuote = true;
        argument.start++;
    }
    const last = section.slice(-1);
    // A lone quote is an opening quote, not also the closing one
    if (
        (last === "'" || last === '"') &&
        (!argument.hasOpeningQuote || section.length > 1)
    ) {
        argument.quote ??= last;
        argument.hasClosingQuote = true;
        argument.end--;
    }
    return argument;
}

/**
 * Find the end of the line an offset is on.
 *
 * @param text Text containing the offset.
 * @param at The offset.
 * @param limit Offset the line can't run past.
 * @returns Offset of the line's `\r\n` or `\n`, or the limit.
 */
function lineEndAt(text: string, at: number, limit: number): number {
    const newline = text.indexOf("\n", at);
    const end = newline === -1 || newline > limit ? limit : newline;
    return text[end - 1] === "\r" && end > at ? end - 1 : end;
}

/**
 * Find the end of the word the position is in.
 *
 * @param text Text containing the position.
 * @param at The position.
 * @param end Offset the word can't run past.
 * @returns Offset of the first whitespace at or after the position, or
 * `end`.
 */
function wordEndAt(text: string, at: number, end: number): number {
    const space = text.slice(at, end).search(/\s/);
    return space === -1 ? end : at + space;
}

/**
 * Classify a position in a modifier.
 *
 * @param text Document text.
 * @param bracketAt Document offset of the modifier's `[`.
 * @param at Position's document offset.
 * @param passageEnd Document offset of the passage's end.
 * @param modifiers Known modifiers.
 * @returns The position's site.
 */
function classifyInModifier(
    text: string,
    bracketAt: number,
    at: number,
    passageEnd: number,
    modifiers: readonly ChapbookFunctionInfo[],
): CompletionSite {
    const contentStart = bracketAt + 1;
    const end = Math.min(
        findEndOfPartialModifier(text, bracketAt) ?? passageEnd,
        passageEnd,
    );
    if (at > end) return { kind: "none" };

    const raw = text.slice(contentStart, end);
    const segments = splitModifiers(raw);
    const segmentIndex = segments.findIndex(
        (s: any) => contentStart + s.start <= at && at <= contentStart + s.end,
    );
    const segment = segments[segmentIndex];
    const segmentText = raw.slice(segment.start, segment.end);
    const segmentEnd = contentStart + segment.end;
    // Skip spaces before the name, unless there's nothing else
    const leadingSpaces = /^ */.exec(segmentText)![0].length;
    const nameStart =
        contentStart +
        segment.start +
        (leadingSpaces < segmentText.length ? leadingSpaces : 0);

    const modifierText = text.slice(nameStart, segmentEnd);
    const modifier = modifiers.find((m) => m.match.test(modifierText));
    const tokens = tokenizeModifier(modifierText, nameStart, modifier);
    if (modifier === undefined || tokens === undefined) {
        return {
            kind: "modifier-name",
            start: nameStart,
            end: segmentEnd,
            directlyAfterSemicolon:
                segmentIndex > 0 && !segmentText.startsWith(" "),
        };
    }

    const argumentStart = tokens.name.at + tokens.name.text.length;
    return {
        kind: "modifier-argument",
        modifier,
        nameStart,
        end: segmentEnd,
        argument: argumentTextIn(text, argumentStart, segmentEnd),
        in:
            argumentStart <= at
                ? expressionSpotAtEnd(text.slice(argumentStart, at))
                : "expression",
        path: pathEndingAt(text, at, nameStart),
    };
}

/**
 * Classify a position in an insert.
 *
 * @param text Document text.
 * @param braceAt Document offset of the insert's `{`.
 * @param at Position's document offset.
 * @param passageEnd Document offset of the passage's end.
 * @param inserts Known inserts.
 * @returns The position's site.
 */
function classifyInInsert(
    text: string,
    braceAt: number,
    at: number,
    passageEnd: number,
    inserts: readonly ChapbookFunctionInfo[],
): CompletionSite {
    const contentStart = braceAt + 1;
    const lineEnd = lineEndAt(text, contentStart, passageEnd);
    const partialEnd = findEndOfPartialInsert(text, braceAt);
    // Another `{` outside a string ends what's typed of this insert
    const interruptedAt =
        partialEnd === undefined ? text.indexOf("{", contentStart) : -1;
    let end = Math.min(
        partialEnd ?? (interruptedAt !== -1 ? interruptedAt : lineEnd),
        lineEnd,
    );
    let isClosed = text[end] === "}";
    // A string being typed can hold the `}` that closes the insert, like when
    // an editor adds the `}` after the author types `{`
    if (!isClosed && partialEnd !== undefined) {
        const brace = text.indexOf("}", at);
        if (brace !== -1 && brace < end) {
            end = brace;
            isClosed = true;
        }
    }
    if (at > end) return { kind: "none" };

    const sections = divideInsert(text.slice(contentStart, end), contentStart);
    const properties = sections.properties;
    // An unclosed insert's last section ends at the end of the word the
    // position is in, as what follows on the line may not belong to it
    const endOf = (section: InsertSection, isLast: boolean): number =>
        isLast && !isClosed ? wordEndAt(text, at, section.end) : section.end;
    const contains = (section: InsertSection) =>
        section.start <= at && at <= section.end;

    const name = sections.name;
    if (contains(name)) {
        const isLast =
            sections.firstArgument === undefined && properties.length === 0;
        const nameEnd = endOf(name, isLast);
        const follower = text[nameEnd];
        const isOneWord = !/\s/.test(text.slice(name.start, name.end).trim());
        return {
            kind: "insert-name",
            start: name.start,
            end: nameEnd,
            followedBy:
                follower === ":" || follower === "," ? follower : undefined,
            variablePath:
                isLast && isOneWord && (isClosed || end === lineEnd)
                    ? pathEndingAt(text, at, name.start)
                    : undefined,
        };
    }

    const insertName = text.slice(name.start, name.end).trim();
    const insert = inserts.find((i) => i.match.test(insertName));
    if (insert === undefined) return { kind: "none" };

    const valueAt = (section: InsertSection, isLast: boolean): ValueSite => ({
        argument: argumentTextIn(text, section.start, endOf(section, isLast)),
        in: expressionSpotAtEnd(text.slice(section.start, at)),
        path: pathEndingAt(text, at, section.start),
    });

    const firstArgument = sections.firstArgument;
    if (firstArgument !== undefined && contains(firstArgument)) {
        return {
            kind: "insert-argument",
            insert,
            ...valueAt(firstArgument, properties.length === 0),
        };
    }

    for (const [i, property] of properties.entries()) {
        const isLast = i === properties.length - 1;
        if (contains(property.name)) {
            return {
                kind: "insert-property-name",
                insert,
                start: property.name.start,
                // Include the `:` after the name
                end:
                    property.value !== undefined
                        ? property.name.end + 1
                        : endOf(property.name, isLast),
            };
        }
        if (property.value !== undefined && contains(property.value)) {
            return {
                kind: "insert-property-value",
                insert,
                property: text
                    .slice(property.name.start, property.name.end)
                    .trim(),
                ...valueAt(property.value, isLast),
            };
        }
    }

    return { kind: "none" };
}

/**
 * Classify a completion position in a Chapbook passage.
 *
 * @param document Document containing the position.
 * @param position Completion position.
 * @param passage Document offsets of the start and end of the text of the
 * passage the position is in, after its header line.
 * @param functions Known modifiers and inserts.
 * @returns The position's site.
 */
export function classifyCompletionContext(
    document: TextDocument,
    position: Position,
    passage: { start: number; end: number },
    functions: ChapbookFunctions,
): CompletionSite {
    const text = document.getText();
    const at = document.offsetAt(position);
    const passageText = text.slice(passage.start, passage.end);
    const atInPassage = at - passage.start;

    // The vars section holds variables' names and values' expressions
    if (atInPassage < divideChapbookPassage(passageText).contentIndex) {
        const lineStart = passageText.lastIndexOf("\n", atInPassage - 1) + 1;
        const line = passageText.slice(lineStart, atInPassage);
        const colon = line.indexOf(":");
        return {
            kind: "vars",
            in:
                colon === -1
                    ? "expression"
                    : expressionSpotAtEnd(line.slice(colon + 1)),
            path: pathEndingAt(text, at, passage.start),
        };
    }

    // The search starts before the position, so a `[` or `{` right after
    // it doesn't count
    const start = findStartOfModifierOrInsert(passageText, atInPassage - 1);
    if (start === undefined) return { kind: "none" };
    if (passageText[start] === "[") {
        return classifyInModifier(
            text,
            passage.start + start,
            at,
            passage.end,
            functions.modifiers,
        );
    }
    return classifyInInsert(
        text,
        passage.start + start,
        at,
        passage.end,
        functions.inserts,
    );
}
