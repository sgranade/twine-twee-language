import {
    closingDelimiters,
    DelimiterPair,
    LexedToken,
    pairDelimiters,
    tokenize,
} from "../js-tokenize";
import type { ErrorWithParserState, ParserState } from "./parser-state";

/**
 * A token at or around a JS parse failure.
 *
 * This is like `acorn.Token` but doesn't directly use that interface so,
 * if Acorn changes, we can limit changes to this interface (and the rest
 * of this file).
 */
export interface FailureToken {
    /** Acorn's token-type label: `"name"`, `"num"`, `"eof"`, `"}"`, ... */
    label: string;
    /** The token's value (if any). */
    value: unknown;
    /** Start offset in the text being parsed. */
    start: number;
    /** End offset in the text being parsed. */
    end: number;
    /** The source text the token spans. Empty for `eof`. */
    text: string;
}

/**
 * An opening delimiter that was still open when the parse failed.
 */
export interface OpenDelimiter {
    /** The opening delimiter character. */
    open: string;
    /** The closing delimiter that would have matched it. */
    close: string;
    /** Start offset of the opening delimiter in the text being parsed. */
    start: number;
    /** End offset of the opening delimiter in the text being parsed. */
    end: number;
}

/**
 * A range of the text that was parsed.
 *
 * (Not a VS Code Range because I just need two numbers, thanks.)
 */
export interface Span {
    start: number;
    end: number;
}

/**
 * A closing delimiter that doesn't match the delimiter it closes.
 */
export interface MismatchedCloser {
    /** The delimiter the close was matched against. */
    open: OpenDelimiter;
    /** The offending closing token. */
    closer: FailureToken;
}

/**
 * Delimiters that appear both in Acorn's `context` stack and in the token
 * stream, so that the two can be correlated.
 *
 * This is necessary because these delimiters (`(` and `{`) push a `TokContext`,
 * but `[` doesn't. Neither do emplate framer (`` ` ``, `${`).
 */
const contextTrackedDelimiters = new Set(["(", "{"]);

/**
 * Information about a failed parse, including context.
 *
 * This is the corner of the rug where I sweep all of the bits that deal
 * with Acorn internals so, if they change, we only have to adjust this
 * part.
 */
export class ParseFailure {
    /** The text that failed to parse. */
    readonly text: string;
    /** The offset w/in `text` where Acorn reported the failure. */
    readonly pos: number;
    /**
     * Acorn's error message w/no trailing `(line:column)`.
     */
    readonly message: string;

    private readonly parserState: ParserState | undefined;
    private readonly raisedAt: number | undefined;
    private tokenCache: LexedToken[] | undefined;
    private pairCache: DelimiterPair[] | undefined;

    /**
     * @param text Text that failed to parse.
     * @param err Error Acorn threw, optionally carrying parser state.
     */
    constructor(
        text: string,
        err: ErrorWithParserState & { pos?: number; raisedAt?: number },
    ) {
        this.text = text;
        this.pos = err.pos ?? 0;
        this.message = err.message.replace(/\s*\(\d+:\d+\)\s*$/, "");
        this.parserState = err.parserState;
        this.raisedAt = err.raisedAt;
    }

    /**
     * The token the parse failed at.
     *
     * A lexical fault -- an unterminated string or template -- raises from
     * inside the tokenizer, so the parser's own token fields describe the
     * *previous* token at the *current* position: a zero-width token that
     * isn't `eof`, and so isn't a token at all. That state is discarded here
     * rather than reported as a failing token.
     *
     * @returns The failing token, or `undefined` if the failure was at a
     * character that isn't part of any token.
     */
    failingToken(): FailureToken | undefined {
        // A lexical error (untermiated string or template) raises inside the
        // acorn tokenizer, so the parser's own token fields are for the
        // *previous* token at the the *current* position and thus are a
        // zero-width pseudo-token.
        if (this.parserState !== undefined) {
            const { type, value, start, end } = this.parserState;
            if (end > start || type.label === "eof") {
                return {
                    label: type.label,
                    value,
                    start,
                    end,
                    text: this.text.slice(start, end),
                };
            }
        }

        const token = this.tokens().find((t) => t.end > this.pos);
        if (token !== undefined) return this.toFailureToken(token);

        return this.isAtEof()
            ? {
                  label: "eof",
                  value: undefined,
                  start: this.text.length,
                  end: this.text.length,
                  text: "",
              }
            : undefined;
    }

    /**
     * The token immediately before the failure.
     *
     * @returns The preceding token, or `undefined` if the parse failed at the
     * first token.
     */
    tokenBefore(): FailureToken | undefined {
        // If the Acorn parser state is available, it has the last-consumed
        // token (`lastTokEnd`). That's more reliable than trying to find the
        // token before `pos`, as `pos` isn't guaranteed to be at a token
        // boundary when Acorn raises an error.
        const lastTokEnd = this.parserState?.lastTokEnd;
        if (lastTokEnd !== undefined) {
            const token = this.tokens().find((t) => t.end === lastTokEnd);
            return token === undefined ? undefined : this.toFailureToken(token);
        }

        const before = this.tokensBeforeFailure();
        const token = before[before.length - 1];
        return token === undefined ? undefined : this.toFailureToken(token);
    }

    /**
     * The innermost delimiter open when the parse failed, if it's never closed.
     *
     * If that delimiter is closed after the failure, nothing is reported, even
     * if one further out is unclosed, b/c the mistake is at the failing token.
     *
     * @returns The unclosed delimiter, or `undefined` if none is open or the
     * innermost is closed later in the text.
     */
    unclosedDelimiter(): OpenDelimiter | undefined {
        const open = this.innermostOpenDelimiter();
        return open === undefined || open.closer !== undefined
            ? undefined
            : toOpenDelimiter(open);
    }

    /**
     * The innermost delimiter open at the failure, whether or not it's closed
     * later.
     *
     * Positions come from the token stream, since Acorn's `context` stack
     * carries labels but no offsets. The parser state, when present, decides
     * whether a delimiter is genuinely still open: Acorn updates its context
     * as it *reads* each token, so a delimiter it has already matched --
     * `{a: }`, which fails at the closing brace -- is gone from the context
     * even though the token stack, which only counts closers before the
     * failure, still shows it open. Correlation is by delimiter label, innermost first;
     * token-stack entries the parser no longer shows open are skipped.
     *
     * The `${` of a template substitution is skipped too, as no message names
     * it.
     *
     * @returns The innermost open delimiter, or `undefined` if none is open.
     */
    private innermostOpenDelimiter(): DelimiterPair | undefined {
        // Get still-open delimeters before the problem from the token stack
        const stack = this.openDelimiterStack().filter(
            (pair) => pair.opener.type.label !== "${",
        );
        if (this.parserState === undefined) {
            return stack[stack.length - 1];
        }

        // Get the innermost tracked-delimeter frame. Skip element [0]
        // b/c that's implicit context Acorn pushes and that won't have a
        // delimeter. We're gonna drop template frames, too, since they
        // don't have a counterpart in the stack: an unterminated template
        // in a call would hide the call's unclosed parens, f'rex.
        const openFrames = this.parserState.context
            .slice(1) // Get rid of the implicit context
            .filter((token) => contextTrackedDelimiters.has(token));
        const innermostFrame = openFrames[openFrames.length - 1];

        // We're gonna correlate open delimeters between the token stack
        // (tokens before the failure as re-parsed by us) and the frames
        // in the Acorn `context` captured by our `ParserState`. We have to
        // do this b/c the Acorn `context` stack has labels but not offsets,
        // but closed delimeters are removed from the `context` stack even
        // though it can still appear to be open in the token delimeter stack.
        for (let i = stack.length - 1; i >= 0; --i) {
            const delimiter = stack[i];
            const label = delimiter.opener.type.label;
            // Skip ones that won't be in Acorn's context stack, like `[`
            if (!contextTrackedDelimiters.has(label)) return delimiter;
            if (label === innermostFrame) return delimiter;
            // The parser matched this token & removed it from the `context` stack
        }

        return undefined;
    }

    /**
     * Whether the parse failed because the text ran out.
     *
     * @returns True if the failure is at end of input.
     */
    isAtEof(): boolean {
        if (this.parserState !== undefined) {
            return this.parserState.type.label === "eof";
        }
        return this.pos >= this.text.length;
    }

    /**
     * The token immediately before the opening delimiter that the closed delimeter
     * following the failure had matched.
     * 
     * This lets a rule ask "hey what construct just ended?"

    * @returns The token before the matched opener, or `undefined` if the
     * failure doesn't follow a close, the close matched nothing, or the
     * opener is the first token in the text.
     */
    tokenBeforeMatchedOpener(): FailureToken | undefined {
        const closer = this.tokenBefore();
        if (closer === undefined) return undefined;

        const opener = this.delimiterPairs().find(
            (pair) => pair.closer?.start === closer.start,
        )?.opener;
        if (opener === undefined) return undefined;

        const tokens = this.tokens();
        const before = tokens[tokens.indexOf(opener) - 1];
        return before === undefined ? undefined : this.toFailureToken(before);
    }

    /**
     * Get the mismatched close delimeter, assuming parsing failed at a closing
     * delimeter that doesn't match the one it would be closing.
     *
     * @returns The mismatched close and the delimiter it was measured
     * against, or `undefined` if the parse didn't fail on a close, or the
     * close matched, or nothing was open to close.
     */
    mismatchedCloser(): MismatchedCloser | undefined {
        // Compare the token scan's innermost open delimeter b/c, when a close
        // is read, the parser's already dropped the delimeter it matched from
        // its context. This deals with e.g. the case `let x = (1, {a: }`, where
        // `}` actually closes the inner braces but would otherwise be compared
        // to the outer `(`.
        const closer = this.failingToken();
        if (closer === undefined || !closingDelimiters.has(closer.label)) {
            return undefined;
        }

        const stack = this.openDelimiterStack();
        const open = stack[stack.length - 1];
        if (open === undefined || open.closeLabel === closer.label) {
            return undefined;
        }
        // No message names a template's `${`, so leave the error on the closer
        if (open.opener.type.label === "${") return undefined;

        return { open: toOpenDelimiter(open), closer };
    }

    /**
     * The span to underline when no rule matches the failure.
     *
     * @returns The span relative to the parsed text.
     */
    fallbackSpan(): Span {
        // Option one: A token at Acorn's reported position
        const token = this.tokenCoveringFailure();
        if (token !== undefined) {
            return { start: token.start, end: token.end };
        }

        // Option two: At end of the text
        if (this.isAtEof()) {
            return this.lastNonWhitespaceSpan();
        }

        // Option 3: `[pos, raisedAt]` if it's not empty and doesn't cross lines
        const raisedAtSpan = this.raisedAtSpan();
        if (raisedAtSpan !== undefined) return raisedAtSpan;

        // Option 4: The single character at the position
        if (this.pos < this.text.length && !/\s/.test(this.text[this.pos])) {
            return { start: this.pos, end: this.pos + 1 };
        }

        // Option 5: Stick with the zero-width span
        return { start: this.pos, end: this.pos };
    }

    /**
     * The token that Acorn's reported position falls inside.
     */
    private tokenCoveringFailure(): FailureToken | undefined {
        const covers = (start: number, end: number) =>
            start <= this.pos && end > this.pos;

        // Prefer the parser state's token if it contains the position
        const failing = this.failingToken();
        if (failing !== undefined && covers(failing.start, failing.end)) {
            return failing;
        }

        // If not, find our own parsed token that contains the position
        const token = this.tokens().find((t) => covers(t.start, t.end));
        return token === undefined ? undefined : this.toFailureToken(token);
    }

    /**
     * The last non-whitespace character in the text as a span, or a
     * zero-width span at the failure if the text is entirely whitespace.
     */
    private lastNonWhitespaceSpan(): Span {
        for (let i = this.text.length - 1; i >= 0; i--) {
            if (!/\s/.test(this.text[i])) return { start: i, end: i + 1 };
        }
        return { start: this.pos, end: this.pos };
    }

    /**
     * `[pos, raisedAt]`, or `undefined` if it's empty or spans a line break.
     *
     * We don't allow it to span a line break because that means Acorn kept
     * reading across the break. For instance, `x=1;\n\n\n\nreturn` raises
     * with `pos` 8 and `raisedAt` 14, which is mostly blank lines.
     */
    private raisedAtSpan(): Span | undefined {
        if (this.raisedAt === undefined) return undefined;

        const end = Math.min(this.raisedAt, this.text.length);
        if (end <= this.pos) return undefined;
        if (/[\r\n]/.test(this.text.slice(this.pos, end))) return undefined;

        return { start: this.pos, end };
    }

    /**
     * The text's token stream.
     */
    private tokens(): LexedToken[] {
        // We lazy compute this and cache the results.
        if (this.tokenCache === undefined) {
            this.tokenCache = tokenize(this.text).tokens;
        }
        return this.tokenCache;
    }

    /**
     * The tokens before the failure.
     */
    private tokensBeforeFailure(): LexedToken[] {
        // We can't trust tokens at or after the failure position, as Acorn
        // stopped parsing there, and the tokenizer can go wrong past that point.
        return this.tokens().filter((t) => t.start < this.pos);
    }

    /**
     * The text's delimiters, each with the token that closes it.
     *
     * This reads tokens past the failure, which Acorn's parser state can't
     * describe. They're less reliable than the ones before it, but a mistake
     * there only changes which message is shown. If a lexing fault cuts the
     * token stream short, only closers before the fault count.
     */
    private delimiterPairs(): DelimiterPair[] {
        this.pairCache ??= pairDelimiters(this.tokens());
        return this.pairCache;
    }

    /**
     * The delimiters open at the failure, outermost first, taken from the token
     * stream. Any that are closed at or after the failure have their closer.
     */
    private openDelimiterStack(): DelimiterPair[] {
        return this.delimiterPairs().filter(
            ({ opener, closer }) =>
                opener.start < this.pos &&
                (closer === undefined || closer.start >= this.pos),
        );
    }

    /**
     * Convert an `acorn.Token` to our `FailureToken`.
     *
     * @param token Token to convert.
     * @returns Failure token.
     */
    private toFailureToken(token: LexedToken): FailureToken {
        return {
            label: token.type.label,
            value: token.value,
            start: token.start,
            end: token.end,
            text: this.text.slice(token.start, token.end),
        };
    }
}

/**
 * Convert a delimiter pair to our `OpenDelimiter`.
 *
 * @param pair Pair whose opener to convert.
 * @returns Open delimiter.
 */
function toOpenDelimiter({ opener, closeLabel }: DelimiterPair): OpenDelimiter {
    return {
        open: opener.type.label,
        close: closeLabel,
        start: opener.start,
        end: opener.end,
    };
}
