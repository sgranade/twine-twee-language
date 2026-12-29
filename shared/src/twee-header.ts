/**
 * Tag on a passage that builders leave out of the story, whatever its other
 * tags and the story format.
 */
export const privatePassageTag = "Twine.private";

/**
 * Regex to find a Twee 3 passage header line. Group 1 is the header text
 * after the leading `::`. N.B. a line that starts with `:::` isn't a header.
 *
 * The regex is global and multi-line.
 */
export const passageHeaderRegex = /^::(?!:)(.*)$/gm;

// Matches where the next character isn't escaped: after an even number of
// backslashes (or none), since each pair is an escaped backslash
const unescaped = String.raw`(?<=(?<!\\)(?:\\\\)*)`;

/**
 * Regex to find an opening meta character in a Twee 3 header.
 */
export const openMetaCharRegex = new RegExp(String.raw`${unescaped}(\{|\[)`);

/**
 * Regex to find the unescaped `]` that closes a Twee 3 header's tags.
 */
export const closeTagListRegex = new RegExp(String.raw`${unescaped}\]`);

/**
 * Regex to find all closing meta characters in a Twee 3 header.
 *
 * The regex is global and multi-line.
 */
export const closeMetaCharRegex = new RegExp(
    String.raw`${unescaped}(\}|\])`,
    "gm",
);

/**
 * Regex to find a closed tag list anywhere in Twee 3 header text.
 */
export const tagListRegex = new RegExp(
    String.raw`${unescaped}\[.*?${unescaped}\]`,
);

/**
 * Regex to find the metadata portion of a Twee 3 header.
 *
 * The metadata is JSON, so a backslash in it isn't a header escape.
 */
export const metadataRegex = /(\{(.*?)((?<!\\)\}))\s*/;

/**
 * A tag in a header's tag list as written (escapes included).
 */
export interface RawHeaderTag {
    text: string;
    at: number;
}

/**
 * A Twee 3 header's tag list.
 */
export interface HeaderTagList {
    /**
     * Offset of the list's opening `[`.
     */
    open: number;
    /**
     * Offset of the list's closing `]`, or undefined if it has none.
     */
    close: number | undefined;
    /**
     * Offset just past the closing `]` plus any whitespace after it (where
     * the rest of the header starts), or undefined if it has no `]`.
     */
    end: number | undefined;
    /**
     * The list's contents split on whitespace, including repeats. W/o a
     * closing `]` the list runs to the end of the text.
     */
    tags: RawHeaderTag[];
}

/**
 * Remove the escapes from header text such as a passage name or tag.
 *
 * @param text Header text as written.
 * @returns The text with each `\` escape replaced by the character it escapes.
 */
export function unescapeHeaderText(text: string): string {
    return text.replace(/\\(.)/g, "$1");
}

/**
 * Parse the passage name from a Twee 3 header.
 *
 * @param text Header text after the `::`.
 * @returns The passage's name, without escapes.
 */
export function parseHeaderName(text: string): string {
    // The name stops before an unescaped [ (for tags) or { (for metadata)
    const end = openMetaCharRegex.exec(text)?.index;
    return unescapeHeaderText(text.slice(0, end).trim()).trim();
}

/**
 * Escape a tag to go in a passage header.
 *
 * It escapes every bracket, brace and backslash, as Tweego does.
 *
 * @param tag The tag.
 * @returns The tag as written in a header.
 */
export function escapeHeaderTag(tag: string): string {
    return tag.replace(/[\\[\]{}]/g, "\\$&");
}

/**
 * Escape a passage name to go in a passage header.
 *
 * It's escaped like a tag, plus any colon that starts it, as `:::` doesn't
 * start a header.
 *
 * @param name The passage name.
 * @returns The name as written in a header.
 */
export function escapeHeaderName(name: string): string {
    return escapeHeaderTag(name).replace(/^:/, "\\:");
}

/**
 * Find a Twee 3 header's tag list.
 *
 * The list is the first unescaped `[` or `{` after the passage name (if it's
 * a `[`), and runs to the next unescaped `]`.
 *
 * @param text Header text after the `::`, or any part of it that starts
 * after the passage name begins and before the tag list.
 * @returns The tag list, with offsets into `text`, or undefined if the header
 * has none.
 */
export function findHeaderTagList(text: string): HeaderTagList | undefined {
    const openMatch = openMetaCharRegex.exec(text);
    if (openMatch === null || openMatch[0] !== "[") return undefined;
    const open = openMatch.index;
    const closeMatch = closeTagListRegex.exec(text.slice(open + 1));
    const close = closeMatch === null ? undefined : open + 1 + closeMatch.index;
    const contents = text.slice(open + 1, close);
    const tags: RawHeaderTag[] = [...contents.matchAll(/\S+/g)].map((m) => ({
        text: m[0],
        at: open + 1 + m.index,
    }));
    const end =
        close === undefined
            ? undefined
            : close + 1 + (/^\s*/.exec(text.slice(close + 1))?.[0].length ?? 0);
    return { open, close, end, tags };
}
