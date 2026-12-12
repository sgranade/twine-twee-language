import * as acorn from "acorn";

import { ParseEcmaVersion } from "./ecma-version";

/**
 * An Acorn token w/extra fields Acorn sets but doesn't declare.
 */
export type LexedToken = acorn.Token & {
    /**
     * The token's value such as a name's text.
     */
    value?: unknown;
    type: acorn.TokenType & {
        /**
         * True if an expression can start after the token, as after `=`
         * or `(`.
         */
        beforeExpr: boolean;
    };
};

/**
 * Tokens from tokenizing text and whether a lexing fault stopped it early.
 */
export interface TokenizeResult {
    /**
     * The tokens produced before any lexing fault in source order,
     * excluding `eof`.
     */
    tokens: LexedToken[];
    /**
     * False if a lexing fault, such as an unterminated string, stopped
     * tokenizing before the end of the text.
     */
    complete: boolean;
}

/**
 * Tokenize `text`, keeping whatever was produced before any lexing fault.
 *
 * @param text Text to tokenize.
 * @param onComment Called with each comment's kind, start and end.
 * @returns The tokens, and whether they reach the end of the text.
 */
export function tokenize(
    text: string,
    onComment?: (isBlock: boolean, start: number, end: number) => void,
): TokenizeResult {
    // Acorn's `getToken()` function throws on a character it can't tokenize,
    // but I want to keep the tokens up to that point as context for improving
    // error messages.
    const tokens: LexedToken[] = [];

    try {
        const tokenizer = acorn.tokenizer(text, {
            ecmaVersion: ParseEcmaVersion,
            onComment:
                onComment !== undefined
                    ? (isBlock, _text, start, end) =>
                          onComment(isBlock, start, end)
                    : undefined,
        });
        // In theory we could tokenize until `eof` or an error, but just in
        // case Acorn ever changes how it works internally, let's make sure
        // we eventually end by setting a ceiling of the number of characters
        // in the string (since each token is at least one character, this is
        // guaranteed to get all of them).
        for (let i = 0; i <= text.length; ++i) {
            const token = tokenizer.getToken();
            if (token.type === acorn.tokTypes.eof) break;
            tokens.push(token as LexedToken);
        }
    } catch (e) {
        // A SyntaxError is a lexing fault, which stops tokenizing
        if (!(e instanceof SyntaxError)) throw e;
        return { tokens, complete: false };
    }

    return { tokens, complete: true };
}
