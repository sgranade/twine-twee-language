import { renamedStringText } from "../../js-strings";
import { escapeStringText } from "../../utilities";
import { PassageTextWrittenIn } from "../rename-edits";
import { parseSquareBracketedMarkup } from "./sc2/sc2-lexer-parser";
import { encodeForAttribute } from "./sugarcube-html-entities";

// An attribute value that needs no quotes
const unquotedValueRegex = /^[^\s"'=<>`]+$/;

// Words SugarCube reads as something other than a passage name
const nonPassageBarewords = new Set([
    "null",
    "undefined",
    "true",
    "false",
    "NaN",
    "Infinity",
]);

/**
 * Convert a passage name to a macro argument that SugarCube reads as that
 * name.
 *
 * @param name Passage name.
 * @returns The argument text.
 */
export function passageNameArgument(name: string): string {
    // Return the name as a bareword if it's a plain word, or else a string.
    return /^[A-Za-z][\w-]*$/.test(name) && !nonPassageBarewords.has(name)
        ? name
        : `"${escapeStringText(name, '"')}"`;
}

/**
 * Read the passage that a link leads to.
 *
 * SugarCube looks for a passage with the target's name before trying it as
 * TwineScript or a URL, so this doesn't check for those.
 *
 * @param text The link, with its [[ ]].
 * @returns The passage's name, or undefined if the link is malformed.
 */
export function readSugarCubeLink(text: string): string | undefined {
    return parseSquareBracketedMarkup(text, 0).link?.text;
}

/**
 * Get the text that replaces a passage reference to give it a new name.
 *
 * @param name The new name.
 * @param writtenIn How the reference is written, if that affects its text.
 * @returns The text, which adds quotes to an unquoted attribute value or a bareword if the name needs them.
 */
export function renamedReferenceText(
    name: string,
    writtenIn: PassageTextWrittenIn,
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
        case "double-quoted-string":
        case "single-quoted-string":
            return renamedStringText(name, writtenIn);
        case "sugarcube-bareword":
            return passageNameArgument(name);
        // Links can't escape a name (c.f. `refuseBrokenLinks`)
        case "link-target-only":
        case "link-after-bar":
        case "link-after-arrow":
        case "link-before-arrow":
        case undefined:
            return name;
    }
}
