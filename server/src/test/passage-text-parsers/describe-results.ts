import { expect } from "chai";
import {
    Diagnostic,
    DiagnosticSeverity,
    DiagnosticTag,
    Range,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { StoryFormatParsingState } from "../../passage-text-parsers/types";
import { ProjSymbol, TwineSymbolKind } from "../../project-index";
import {
    ETokenModifier,
    ETokenType,
    SemanticToken,
} from "../../semantic-tokens";

// Describe parsing results as strings, so that tests can list them in tables

function nameOf(names: Record<string, unknown>, value: unknown): string {
    return Object.keys(names).find((k) => names[k] === value) ?? `${value}`;
}

/**
 * Describe a range as `line:start-end`, or `line:start-line:end` if it spans lines.
 */
export function describeRange({ start, end }: Range): string {
    const endLine = end.line === start.line ? "" : `${end.line}:`;
    return `${start.line}:${start.character}-${endLine}${end.character}`;
}

/**
 * Describe a reference as `contents@line:start-end Kind`, then any other properties.
 *
 * @param reference Reference in the document `fake-uri`.
 * @param formatKinds The story format's symbol kinds.
 */
export function describeReference(
    reference: ProjSymbol,
    formatKinds: Record<string, number>,
): string {
    const { contents, location, kind, ...rest } = reference;
    expect(location.uri).to.equal("fake-uri");
    return [
        `${contents}@${describeRange(location.range)}`,
        nameOf({ ...TwineSymbolKind, ...formatKinds }, kind),
        ...Object.entries(rest).map(([k, v]) => (v === true ? k : `${k}=${v}`)),
    ].join(" ");
}

/**
 * Describe a semantic token as `text@line:start type`, then any modifiers.
 */
export function describeToken(
    token: SemanticToken,
    document: TextDocument,
): string {
    const { line, char, length, tokenType, tokenModifiers } = token;
    const text = document.getText(
        Range.create(line, char, line, char + length),
    );
    // A token that runs past the end of its line would lose text here
    expect(text.length).to.equal(length);
    return [
        `${text}@${line}:${char}`,
        nameOf(ETokenType, tokenType),
        ...tokenModifiers.map((m) => nameOf(ETokenModifier, m)),
    ].join(" ");
}

/**
 * Describe a passage's captured tokens in document order as `text@index type`,
 * then any modifiers.
 */
export function describePassageTokens(
    passageTokens: StoryFormatParsingState["passageTokens"],
): string[] {
    return Object.entries(passageTokens).map(
        ([key, { text, at, type, modifiers }]) => {
            expect(key).to.equal(`${at}`);
            return [
                `${text}@${at}`,
                nameOf(ETokenType, type),
                ...modifiers.map((m) => nameOf(ETokenModifier, m)),
            ].join(" ");
        },
    );
}

/**
 * Describe an error as `Severity@line:start-end code: message`, with any tags after the code.
 */
export function describeError(error: Diagnostic): string {
    const { severity, range, code, message, tags = [] } = error;
    return (
        [
            `${nameOf(DiagnosticSeverity, severity)}@${describeRange(range)}`,
            code,
            ...tags.map((t) => `[${nameOf(DiagnosticTag, t)}]`),
        ].join(" ") + `: ${message}`
    );
}
