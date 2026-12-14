import { Diagnostic, Location } from "vscode-languageserver";

import { DiagnosticCode } from "@tt3/shared";

/**
 * A label, which has a name and a location.
 */
export interface Label {
    contents: string;
    location: Location;
}

/**
 * Twine diagnostic.
 */
export interface TwineDiagnostic extends Diagnostic {
    code: DiagnosticCode;
}

/**
 * A fix for a diagnostic which replaces the text from `start`
 * to `end` with `newText`.
 */
export interface DiagnosticFix {
    title: string;
    start: number;
    end: number;
    newText: string;
}

/**
 * The fixes a diagnostic offers: at most one preferred fix, which an
 * editor's auto-fix applies, and any others.
 */
export interface DiagnosticFixes<Fix = DiagnosticFix> {
    preferredFix?: Fix;
    otherFixes?: Fix[];
}

/**
 * An identifier and its zero-based index into the containing document.
 */
export interface Token {
    /**
     * Text value of the token.
     */
    text: string;
    /**
     * Index in the document where the token occurs.
     */
    at: number;
}
export namespace Token {
    /**
     * Create a new Token literal.
     * @param text The token's text.
     * @param at The token's index in the document.
     */
    export function create(text: string, at: number): Token {
        return { text: text, at: at };
    }
}
