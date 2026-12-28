import { WrittenIn } from "../../project-index";

// The named entities we decode. (n.b. browsers know over 2,000 more, but
// these are the main ones we care about.)
const namedEntities: Readonly<Record<string, string>> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00a0",
};
// Group 1 is a decimal character code, group 2 a hexadecimal one, and group 3
// a name
const entityPattern = `&(?:#(\\d+)|#[Xx]([\\dA-Fa-f]+)|(${Object.keys(namedEntities).join("|")}));`;
const entityRegex = new RegExp(entityPattern, "g");
// An entity or else a single character
const entityOrCharacterRegex = new RegExp(`${entityPattern}|[^]`, "g");

// The characters browsers use for the codes 0x80-0x9F, from Windows-1252
const windows1252Characters =
    "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
    "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

/**
 * Get the character that a browser decodes a numeric entity to.
 *
 * @param code The entity's character code.
 */
function characterForCode(code: number): string {
    if (code >= 0x80 && code <= 0x9f) return windows1252Characters[code - 0x80];
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
        return "\ufffd";
    return String.fromCodePoint(code);
}

/**
 * Decode the HTML entities in an attribute's value as the browser does
 * before SugarCube reads it.
 *
 * It decodes only numeric entities and the most common named ones, and only
 * if they end in `;`. Others are left as they are.
 *
 * @param text Text of the value, without its quotes.
 * @returns The decoded value.
 */
export function decodeHtmlEntities(text: string): string {
    return text.replace(
        entityRegex,
        (_entity, decimal?: string, hex?: string, name?: string) =>
            name !== undefined
                ? namedEntities[name]
                : characterForCode(
                      decimal !== undefined
                          ? parseInt(decimal, 10)
                          : parseInt(hex!, 16),
                  ),
    );
}

/**
 * Find the part of an attribute's value that's left once the decoded value is
 * trimmed.
 *
 * @param text Text of the value, without its quotes.
 * @returns The undecoded part and its index in the text (zero-based).
 */
export function trimAttributeText(text: string): { text: string; at: number } {
    const pieces = text.match(entityOrCharacterRegex) ?? [];
    const isSpace = (piece: string) => decodeHtmlEntities(piece).trim() === "";
    let first = 0;
    while (first < pieces.length && isSpace(pieces[first])) ++first;
    let end = pieces.length;
    while (end > first && isSpace(pieces[end - 1])) --end;
    return {
        text: pieces.slice(first, end).join(""),
        at: pieces.slice(0, first).join("").length,
    };
}

/**
 * Split an attribute's value from its quotes.
 *
 * @param value The value, including any quotes.
 * @returns The text in the quotes, its index in the value (zero-based), and how it's written.
 */
export function splitAttributeValue(value: string): {
    text: string;
    at: number;
    writtenIn: NonNullable<WrittenIn["writtenIn"]>;
} {
    if (value[0] !== '"' && value[0] !== "'")
        return { text: value, at: 0, writtenIn: "unquoted-attribute" };
    return {
        text: value.slice(1, -1),
        at: 1,
        writtenIn:
            value[0] === '"'
                ? "double-quoted-attribute"
                : "single-quoted-attribute",
    };
}

// HTML entity for each quote an attribute's value can be in
const quoteEntities = { '"': "&quot;", "'": "&#39;" } as const;
// An `&` that starts an entity, whether or not it's one we decode
const entityStartRegex = /&(?=#|[A-Za-z][A-Za-z\d]*;)/g;
// A value that needs no quotes
const unquotedValueRegex = /^[^\s"'=<>`]+$/;

/**
 * Encode a name to go in a quoted attribute value.
 *
 * It encodes only the quotes that would end the value, and each `&` that the
 * browser would otherwise decode.
 *
 * @param name The name.
 * @param quote The quote around the value.
 * @returns The encoded name, without quotes.
 */
export function encodeForAttribute(name: string, quote: '"' | "'"): string {
    return name
        .replace(entityStartRegex, "&amp;")
        .replaceAll(quote, quoteEntities[quote]);
}

/**
 * Get the text that replaces a reference to give it a new name.
 *
 * @param name The new name.
 * @param writtenIn The kind of attribute value the reference is in, if any.
 * @returns The text, which adds quotes to an unquoted value if the name needs them.
 */
export function renamedReferenceText(
    name: string,
    writtenIn: WrittenIn["writtenIn"],
): string {
    switch (writtenIn) {
        case "double-quoted-attribute":
            return encodeForAttribute(name, '"');
        case "single-quoted-attribute":
            return encodeForAttribute(name, "'");
        case "unquoted-attribute": {
            const encoded = encodeForAttribute(name, '"');
            return unquotedValueRegex.test(name) ? encoded : `"${encoded}"`;
        }
        case undefined:
            return name;
    }
}
