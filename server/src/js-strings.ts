import * as acorn from "acorn";

import { ParseEcmaVersion } from "./ecma-version";
import { WrittenIn } from "./project-index";
import { escapeStringText } from "./utilities";

/**
 * How a name in a quoted JavaScript string is written.
 */
export type StringWrittenIn = Extract<
    WrittenIn["writtenIn"],
    "double-quoted-string" | "single-quoted-string"
>;

/**
 * A quoted JavaScript string.
 */
export interface StringLiteral {
    /**
     * The string's value.
     */
    contents: string;
    /**
     * The source text inside the quotes.
     */
    text: string;
    /**
     * How the string is written.
     */
    writtenIn: StringWrittenIn;
}

/**
 * Read a quoted JavaScript string.
 *
 * @param source Source text of the string, including its quotes.
 * @param options Options.
 * @param options.strict Whether strict-mode code reads the string. If not, it can have legacy octal escapes like `\07`.
 * @returns The string, or undefined if the source isn't a single valid string in single or double quotes.
 */
export function parseStringLiteral(
    source: string,
    { strict = true }: { strict?: boolean } = {},
): StringLiteral | undefined {
    let node: acorn.Expression;
    try {
        node = acorn.parseExpressionAt(source, 0, {
            ecmaVersion: ParseEcmaVersion,
            // Modules are always strict; plain scripts are not
            sourceType: strict ? "module" : "script",
        });
    } catch {
        return undefined;
    }
    if (
        node.type !== "Literal" ||
        typeof node.value !== "string" ||
        node.start !== 0 ||
        node.end !== source.length
    )
        return undefined;
    return {
        contents: node.value,
        text: source.slice(1, -1),
        writtenIn:
            source[0] === '"' ? "double-quoted-string" : "single-quoted-string",
    };
}

/**
 * Get the text that replaces a reference in a quoted JavaScript string to give
 * it a new name.
 *
 * @param name The new name.
 * @param writtenIn The kind of string the reference is in.
 * @returns The text, without quotes.
 */
export function renamedStringText(
    name: string,
    writtenIn: StringWrittenIn,
): string {
    return escapeStringText(
        name,
        writtenIn === "double-quoted-string" ? '"' : "'",
    );
}
