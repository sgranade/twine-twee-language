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
export const passageHeaderRegex = /^::([^:].*?|)$/gm;

/**
 * Regex to find an opening meta character in a Twee 3 header.
 */
export const openMetaCharRegex = /(?<!\\)(\{|\[)/;

/**
 * Regex to find the unescaped `]` that closes a Twee 3 header's tags.
 */
export const closeTagListRegex = /(?<!\\)\]/;

/**
 * Regex to find all closing meta characters in a Twee 3 header.
 *
 * The regex is global and multi-line.
 */
export const closeMetaCharRegex = /(?<!\\)(\}|\])/gm;

/**
 * Regex to find the metadata portion of a Twee 3 header.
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
