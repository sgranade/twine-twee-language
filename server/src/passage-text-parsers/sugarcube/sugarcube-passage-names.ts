import { renamedStringText } from "../../js-strings";
import { WrittenIn } from "../../project-index";
import { escapeStringText } from "../../utilities";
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
 * Get the text that replaces a passage reference to give it a new name.
 *
 * @param name The new name.
 * @param writtenIn How the reference is written, if that affects its text.
 * @returns The text, which adds quotes to an unquoted attribute value or a bareword if the name needs them.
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
        case "double-quoted-string":
        case "single-quoted-string":
            return renamedStringText(name, writtenIn);
        case "sugarcube-bareword":
            return passageNameArgument(name);
        case undefined:
            return name;
    }
}
