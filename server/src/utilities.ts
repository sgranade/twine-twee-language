import { Location, Position, Range } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

/**
 * Return contents of an iterable as pairs.
 *
 * @param itr Iterable.
 * @yields Contents of the iterable as pairs.
 */
export function* pairwise<T>(itr: Iterable<T>) {
    let prevEntry;
    for (const item of itr) {
        if (prevEntry !== undefined) {
            yield [prevEntry, item];
        }
        prevEntry = item;
    }
}

/**
 * Is a version a dotted number that `versionCompare()` can compare?
 *
 * @param version Version to check, such as "1.3.2".
 * @returns True if every dotted part of the version is a number.
 */
export function isNumericVersion(version: string): boolean {
    return version.split(".").every((n) => !Number.isNaN(parseInt(n, 10)));
}

/**
 * Compare two dotted version numbers such as "1.3.2".
 *
 * A missing or unparseable (non-numeric) version returns undefined.
 *
 * @param ver1 Version to compare.
 * @param ver2 Version to compare it to.
 * @returns -1 if ver1 < ver2, 0 if ver1 = ver2, and 1 if ver1 > ver2;
 * undefined if either version is missing or doesn't parse as numbers.
 */
export function compareVersions(
    ver1: string | undefined,
    ver2: string,
): number | undefined {
    if (ver1 === undefined) return undefined;
    try {
        const ver1Parts = ver1.split(".").map((n) => parseInt(n, 10));
        const ver2Parts = ver2.split(".").map((n) => parseInt(n, 10));
        const minLength = Math.min(ver1Parts.length, ver2Parts.length);
        for (let i = 0; i < minLength; ++i) {
            if (Number.isNaN(ver1Parts[i])) {
                throw new TypeError(`${ver1} contains non-numeric values`);
            }
            if (Number.isNaN(ver2Parts[i])) {
                throw new TypeError(`${ver2} contains non-numeric values`);
            }
            if (ver1Parts[i] < ver2Parts[i]) return -1;
            if (ver1Parts[i] > ver2Parts[i]) return 1;
        }
        // If we reach here then the versions are equal as far as we've been able to compare
        if (ver1Parts.length < ver2Parts.length) return -1;
        if (ver1Parts.length > ver2Parts.length) return 1;
        return 0;
    } catch {
        return undefined;
    }
}

/**
 * Is a version earlier than another?
 *
 * @param version Version to check, such as a story format version.
 * @param target Version to check against.
 * @returns True if `version` is earlier than `target`; false if it isn't, or
 * if either version is missing or doesn't parse.
 */
export function isVersionBefore(
    version: string | undefined,
    target: string,
): boolean {
    const comparison = compareVersions(version, target);
    return comparison !== undefined && comparison < 0;
}

/**
 * Is a version the same as or later than another?
 *
 * @param version Version to check, such as a story format version.
 * @param target Version to check against.
 * @returns True if `version` is `target` or later; false if it isn't, or if
 * either version is missing or doesn't parse.
 */
export function isVersionAtLeast(
    version: string | undefined,
    target: string,
): boolean {
    const comparison = compareVersions(version, target);
    return comparison !== undefined && comparison >= 0;
}

//#region TYPE NARROWING HELPERS

/**
 * Check if an object has a given property.
 *
 * This function convinces Typescript to narrow the type so we can
 * get access to the property after checking for it.
 *
 * @param obj Object to check.
 * @param prop Property to check for.
 * @returns True if the object has the property.
 */
export function hasOwnProperty<T, K extends PropertyKey>(
    obj: T,
    prop: K,
): obj is T & Record<K, unknown> {
    return Object.prototype.hasOwnProperty.call(obj, prop);
}

//#region TEXT AND STRING MANIPULATION

/**
 * Scan a document's text to find the end of the current line.
 *
 * @param text Document text to scan.
 * @param at Index at which to begin scan.
 * @returns Index corresponding to one past the line's end, including any \r\n
 */
export function nextLineIndex(text: string, at: number): number {
    const newline = text.indexOf("\n", at);

    return newline === -1 ? text.length : newline + 1;
}

/**
 * Replace all matching text with blank spaces.
 *
 * @param s String to erase matches from.
 * @param r RegExp to match. Must be a global regex.
 * @param c Optional callback that takes the regex match results.
 * @returns String with all matched text replaced by spaces.
 */
export function eraseMatches(
    s: string,
    r: RegExp,
    c?: (m: RegExpExecArray | null) => void,
): string {
    // For speed, erase the matches by collecting substrings to join at the end
    const substrs: string[] = [];
    let ndx = 0;

    // Unroll these two for speed, since we call this a lot
    if (c !== undefined) {
        for (const m of s.matchAll(r)) {
            c(m);
            substrs.push(s.slice(ndx, m.index), " ".repeat(m[0].length));
            ndx = m.index + m[0].length;
        }
    } else {
        for (const m of s.matchAll(r)) {
            substrs.push(s.slice(ndx, m.index), " ".repeat(m[0].length));
            ndx = m.index + m[0].length;
        }
    }
    substrs.push(s.slice(ndx));

    return substrs.join("");
}

const paddingAndTextRegex = /^(\s*)(.*?)(\s*)$/s;

/**
 * Escape text to go inside a quoted JavaScript string.
 *
 * @param text Text to escape.
 * @param quote The string's quote character.
 * @returns The escaped text.
 */
export function escapeStringText(text: string, quote: string): string {
    return text.replace(/\\/g, "\\\\").replaceAll(quote, `\\${quote}`);
}

/**
 * Remove padding from a string and capture how many pad characters were removed.
 *
 * @param s String to remove leading padding from.
 * @returns Tuple of the un-padded string and the lengths of removed padding on left and right.
 */
export function removeAndCountPadding(s: string): [string, number, number] {
    const m = paddingAndTextRegex.exec(s);
    if (m === null) {
        return ["", 0, 0];
    }
    return [m[2], m[1].length, m[3].length];
}

/**
 * Move a string and its index into a larger string to the first non-space character.
 *
 * For example, calling this function with ("  test", 7) would return ["test", 9].
 *
 * @param s String to remove leading padding from.
 * @param n Index into a larger string.
 * @returns Tuple of the un-padded string and the new index value.
 */
export function skipSpaces(s: string, n: number): [string, number] {
    const [sTrimmed, leftPad] = removeAndCountPadding(s);
    return [sTrimmed, n + leftPad];
}

const doubleQuoteSearch = /(?<!\\)"/g;
const singleQuoteSearch = /(?<!\\)'/g;
const bracketSearch = /[{}]/g;
const parensSearch = /[()]/g;

/**
 * Scan string to find a matching delimiter, skipping escaped delimiters.
 *
 * @param s String to scan.
 * @param openDelimiter Delimiter that opens the group.
 * @param closeDelimiter Delimiter that closes the group.
 * @param startIndex Index inside of text where the delimited contents begin (after the opening delimiter).
 * @returns String contained within the delimiters, not including the closing delimiter.
 */
export function extractToMatchingDelimiter(
    s: string,
    openDelimiter: string,
    closeDelimiter: string,
    startIndex = 0,
): string | undefined {
    let matchEnd: number | undefined = undefined;
    let delimiterCount = 0;
    let m: RegExpExecArray | null;
    let match: RegExp;

    if (closeDelimiter === "}") {
        match = bracketSearch;
    } else if (closeDelimiter === '"') {
        match = doubleQuoteSearch;
    } else if (closeDelimiter === "'") {
        match = singleQuoteSearch;
    } else if (closeDelimiter === ")") {
        match = parensSearch;
    } else if (openDelimiter === closeDelimiter) {
        match = RegExp(`(?<!\\\\)\\${openDelimiter}`, "g");
    } else {
        match = RegExp(
            `(?<!\\\\)(\\${openDelimiter}|\\${closeDelimiter})`,
            "g",
        );
    }

    match.lastIndex = startIndex;

    while ((m = match.exec(s))) {
        if (m[0] === closeDelimiter) {
            if (delimiterCount) delimiterCount--;
            else {
                matchEnd = m.index;
                break;
            }
        } else if (m[0] === openDelimiter) {
            delimiterCount++;
        }
    }
    if (matchEnd === undefined) {
        return undefined;
    }
    return s.slice(startIndex, matchEnd);
}

//#region EMBEDDED DOCUMENTS

/**
 * Convert a position in an embedded document to one in its containing document.
 *
 * @param embeddedDocument The embedded document.
 * @param embeddedPosition Position within the embedded document.
 * @param document Document that contains the embedded document.
 * @param embeddedDocumentOffset Offset of the embedded document in the containing document.
 * @returns Position relative to the containing document.
 */
export function containingPosition(
    embeddedDocument: TextDocument,
    embeddedPosition: Position,
    document: TextDocument,
    embeddedDocumentOffset: number,
): Position {
    return document.positionAt(
        embeddedDocument.offsetAt(embeddedPosition) + embeddedDocumentOffset,
    );
}

/**
 * Convert a range in an embedded document to one in its containing document.
 *
 * @param embeddedDocument The embedded document.
 * @param embeddedRange Range within the embedded document.
 * @param document Document that contains the embedded document.
 * @param embeddedDocumentOffset Offset of the embedded document in the containing document.
 * @returns Position relative to the containing document.
 */
export function containingRange(
    embeddedDocument: TextDocument,
    embeddedRange: Range,
    document: TextDocument,
    embeddedDocumentOffset: number,
): Range {
    return Range.create(
        containingPosition(
            embeddedDocument,
            embeddedRange.start,
            document,
            embeddedDocumentOffset,
        ),
        containingPosition(
            embeddedDocument,
            embeddedRange.end,
            document,
            embeddedDocumentOffset,
        ),
    );
}

//#region POSITION AND RANGE UTILITIES

/**
 * Compare two positions.
 * @param pos1 First position.
 * @param pos2 Second position.
 * @returns -1 if pos1 is before pos2, 0 if they're equal, 1 if pos1 is after pos2.
 */
export function comparePositions(pos1: Position, pos2: Position): number {
    if (pos1.line == pos2.line && pos1.character == pos2.character) {
        return 0;
    }
    return pos1.line > pos2.line ||
        (pos1.line == pos2.line && pos1.character > pos2.character)
        ? 1
        : -1;
}

/**
 * Determine if a position is inside a range.
 * @param position Position to test.
 * @param range Range.
 */
export function positionInRange(position: Position, range: Range): boolean {
    return (
        comparePositions(position, range.start) >= 0 &&
        comparePositions(position, range.end) <= 0
    );
}

/**
 * Determine if a range is inside another range.
 * @param range Range to test.
 * @param containingRange Range that may contain the other range.
 */
export function rangeInRange(range: Range, containingRange: Range): boolean {
    return (
        positionInRange(range.start, containingRange) &&
        positionInRange(range.end, containingRange)
    );
}

//#region Locations and Ranges

/**
 * Create a range between two document offsets.
 *
 * @param start Offset where the range starts.
 * @param end Offset where the range ends.
 * @param document Document the offsets are in.
 * @returns The range.
 */
export function rangeOf(
    start: number,
    end: number,
    document: TextDocument,
): Range {
    return Range.create(document.positionAt(start), document.positionAt(end));
}

/**
 * Create a location for text in a document.
 *
 * @param text Document text to create the location for.
 * @param at Index where the text occurs in the document (zero-based).
 * @param doc Text document.
 * @returns The location containing the text.
 */
export function createLocationFor(
    text: string,
    at: number,
    doc: TextDocument,
): Location {
    return Location.create(doc.uri, createRangeFor(text, at, doc));
} /**
 * Create a range for text in a document.
 *
 * @param text Document text to create the range for.
 * @param at Index where the text occurs in the document (zero-based).
 * @param doc Text document.
 * @returns The range containing the text.
 */

export function createRangeFor(
    text: string,
    at: number,
    doc: TextDocument,
): Range {
    return rangeOf(at, at + text.length, doc);
}
