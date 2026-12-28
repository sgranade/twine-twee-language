import { MacroInfo } from "./macros";
import { MacroLocationInfo } from "./types";
import { parseSquareBracketedMarkup } from "./sc2/sc2-lexer-parser";
import * as SC2Patterns from "./sc2/sc2-patterns";

// Unparsed text: group 1 is a comment, otherwise it's a no-parse block
const unparsedRegex = new RegExp(
    [
        `(${SC2Patterns.commentBlock})`,
        SC2Patterns.noWikiBlock,
        SC2Patterns.htmlScriptStyleBlock,
    ].join("|"),
    "gmi",
);
// Matches a no-parse block that is a `<style>` block
const styleBlockRegex = /^<style/i;

// The start of SugarCube's claimed markup in its parser's order, so
// the first alternative that matches at an index is the one SugarCube takes
const claimedMarkupRegex = new RegExp(
    [
        "(?<link>\\[\\[[^[])",
        `(?<url>${SC2Patterns.url})`,
        "(?<image>\\[[<>]?[Ii][Mm][Gg]\\[)",
        "(?<italics>//)",
        "(?<style>@@)",
        `(?<variable>${SC2Patterns.nakedVariableWithAccessors})`,
        `(?<svg>${SC2Patterns.svgTag})`,
        `(?<html>${SC2Patterns.htmlTag})`,
    ].join("|"),
    "gm",
);
// The `<svg>` and `</svg>` tags SugarCube counts to find an SVG block's end
const svgNestingRegex = new RegExp(SC2Patterns.svgNestingTag, "gm");
const htmlTagRegex = new RegExp(SC2Patterns.htmlTag, "gm");
// An HTML tag's name, which starts it
const htmlTagNameRegex = /^<([^\s/>]+)/;
// An attribute in an HTML tag after its name. Group 1 is the name and
// group 2 is the value, quotes and all, if there is one.
export const htmlAttrRegex = new RegExp(
    `\\s+(${SC2Patterns.htmlAttrName})(?:\\s*=\\s*(${SC2Patterns.htmlAttrValue}))?`,
    "g",
);
// The inline CSS SugarCube reads after a `@@`
const inlineCssRegex = new RegExp(
    `${SC2Patterns.legacyInlineCss}|${SC2Patterns.inlineCss}`,
    "y",
);

/**
 * The kinds of claimed markup: a link, an image, a URL, `//` italics, a `@@`
 * style's CSS, a naked variable with its accessors, an `<svg>` tag or SVG
 * block, or an HTML tag.
 */
const claimedMarkupKinds = [
    "link",
    "url",
    "image",
    "italics",
    "style",
    "variable",
    "svg",
    "html",
] as const;
export type ClaimedMarkupKind = (typeof claimedMarkupKinds)[number];

/**
 * A span of the walked text.
 */
export interface TextSpan {
    at: number;
    length: number;
}

/**
 * Markup that SugarCube takes whole when it starts before a macro tag or
 * unparsed text, so the openers and macro tags that start inside it are
 * part of it. This includes a link, an image, an HTML or `<svg>` tag, a `@@`
 * style's CSS, a naked variable with its accessors, a URL, or `//`.
 */
export interface ClaimedMarkup {
    /**
     * Index of the claimed markup in the walked text.
     */
    at: number;
    /**
     * The claimed markup's length.
     */
    length: number;
    /**
     * What kind of markup it is.
     */
    kind: ClaimedMarkupKind;
    /**
     * Whether it's a link or image that SugarCube's square-bracket parser
     * rejects, such as one still being typed. It claims only the opener
     * its pattern matched.
     */
    failed: boolean;
    /**
     * Set if it's an SVG block, which can have the opening tags in it that
     * SugarCube reads the special attributes and attribute directives of:
     * `<a>` and `<image>` tags with a `data-passage` attribute.
     */
    svgBlock?: { visibleTags: TextSpan[] };
}

/**
 * Find how far claimed markup reaches.
 *
 * @param raw Raw text.
 * @param m The markup's match against `claimedMarkupRegex`.
 * @returns The claimed markup.
 */
function toClaimedMarkup(raw: string, m: RegExpExecArray): ClaimedMarkup {
    const groups = m.groups ?? {};
    // Each kind is the name of its group in `claimedMarkupRegex`
    const kind = claimedMarkupKinds.find(
        (k) => groups[k] !== undefined,
    ) as ClaimedMarkupKind;
    if (kind === "svg") return toSvgBlock(raw, m);
    if (kind === "link" || kind === "image") {
        const markup = parseSquareBracketedMarkup(raw, m.index);
        return markup.error === undefined
            ? {
                  at: m.index,
                  length: markup.endPosition - m.index,
                  kind,
                  failed: false,
              }
            : { at: m.index, length: m[0].length, kind, failed: true };
    }
    let end = m.index + m[0].length;
    if (kind === "style") {
        // SugarCube reads the CSS right after the `@@`
        for (
            let css = execAt(inlineCssRegex, raw, end);
            css !== null;
            css = execAt(inlineCssRegex, raw, end)
        ) {
            end += css[0].length;
        }
    }
    return { at: m.index, length: end - m.index, kind, failed: false };
}

/**
 * Claim an `<svg>` tag without the SVG block it would start, as when no
 * `</svg>` closes it.
 *
 * @param m The tag's match against `claimedMarkupRegex`.
 * @returns The claimed markup.
 */
function svgTagAlone(m: RegExpExecArray): ClaimedMarkup {
    return { at: m.index, length: m[0].length, kind: "svg", failed: false };
}

/**
 * Find an SVG block, which SugarCube's `svgTag` parser ends at the
 * `</svg>` that closes its `<svg>`, counting nested `<svg>` tags.
 *
 * @param raw Raw text.
 * @param m The block's `<svg>` tag's match against `claimedMarkupRegex`.
 * @returns The SVG block, or the `<svg>` tag alone if nothing closes it.
 */
function toSvgBlock(raw: string, m: RegExpExecArray): ClaimedMarkup {
    const tagEnd = m.index + m[0].length;
    let depth = 1;
    let close: RegExpExecArray | null = null;
    for (
        let n = execAt(svgNestingRegex, raw, tagEnd);
        n !== null;
        n = svgNestingRegex.exec(raw)
    ) {
        depth += n[1] === "/" ? -1 : 1;
        if (depth === 0) {
            close = n;
            break;
        }
    }
    if (close === null) return svgTagAlone(m);

    // SugarCube processes only `<a>` and `<image>` elements with a
    // `data-passage` attribute. The browser lowercases their names.
    const visibleTags: TextSpan[] = [];
    for (
        let tag = execAt(htmlTagRegex, raw, tagEnd);
        tag !== null && tag.index + tag[0].length <= close.index;
        tag = htmlTagRegex.exec(raw)
    ) {
        const name = htmlTagNameRegex.exec(tag[0])?.[1].toLowerCase();
        if (name !== "a" && name !== "image") continue;
        const attrs = tag[0].slice(name.length + 1).matchAll(htmlAttrRegex);
        if ([...attrs].some((a) => a[1].toLowerCase() === "data-passage"))
            visibleTags.push({ at: tag.index, length: tag[0].length });
    }
    return {
        at: m.index,
        length: close.index + close[0].length - m.index,
        kind: "svg",
        failed: false,
        svgBlock: { visibleTags },
    };
}

/**
 * Unparsed text the macro walk erased, which SugarCube doesn't parse for macros
 * or markup: a comment (`/* * /`, `/% %/`, `<!-- -->`) or a no-parse block
 * (`"""`, `{{{ }}}`, `<nowiki>`, `<html>`, `<script>`, `<style>`).
 */
export interface UnparsedSpan {
    /**
     * Index of the span in the walked text.
     */
    at: number;
    /**
     * The span's raw text.
     */
    text: string;
    /**
     * A comment, or a no-parse block: `style` for a `<style>` block, and
     * `no-parse` for the others.
     */
    kind: "comment" | "no-parse" | "style";
}

/**
 * Run a global regex from an index.
 *
 * @param regex Global regex.
 * @param text Text to search.
 * @param at Index to start at.
 * @returns The first match at or after the index, if any.
 */
function execAt(
    regex: RegExp,
    text: string,
    at: number,
): RegExpExecArray | null {
    regex.lastIndex = at;
    return regex.exec(text);
}

/**
 * A macro's name resolved against the known macros.
 */
export interface ResolvedMacroName {
    /**
     * The macro's name w/o any `/` or `end` prefix that closes it.
     */
    name: string;
    /**
     * Whether the macro opens (or is self-contained), as opposed to closing
     * a container.
     */
    isOpen: boolean;
    /**
     * Whether the macro closes a container as `<<endname>>`.
     */
    endVariant: boolean;
}

/**
 * Resolve a macro's name, handling `<</name>>` and `<<endname>>`.
 *
 * @param prefix `/` or `end` before the name, if any.
 * @param rawName The name after any prefix.
 * @param knownMacros Known macros.
 * @returns The resolved name.
 */
export function resolveMacroName(
    prefix: string | undefined,
    rawName: string,
    knownMacros: Readonly<Record<string, MacroInfo>>,
): ResolvedMacroName {
    // `<<endname>>` closes `name` only if `name` is a known container. Otherwise
    // the macro is named `endname`, unless `name` is a known macro that isn't a
    // container and `endname` isn't known. (What do we call this act? SugarCube!)

    let name = rawName;
    let endVariant = false;
    // n.b. we need to do special handling because some macros may start with the letters "end"
    // and not be literally ending a container macro
    if (prefix === "end") {
        const defInList = knownMacros[rawName]; // Macro definition for the name without "end" (if known)
        const endAddedName = prefix + rawName; // e.g. "endif"
        if (defInList) {
            if (defInList.container) {
                endVariant = true;
            } else if (knownMacros[endAddedName] === undefined) {
                name = endAddedName; // double check there's no known macro with "end" at the start
            }
        } else {
            name = endAddedName;
        }
    }
    return { name, isOpen: prefix !== "/" && !endVariant, endVariant };
}

/**
 * Language of a `<<script>>` macro's body.
 *
 * @param scriptMacroText Full text of the opening `<<script>>` macro.
 * @returns The body's language.
 */
export function scriptMacroLanguage(
    scriptMacroText: string,
): "javascript" | "twinescript" {
    return scriptMacroRegex
        .exec(scriptMacroText)
        ?.groups?.language.toLowerCase() === "twinescript"
        ? "twinescript"
        : "javascript";
}

const macroRegex = new RegExp(SC2Patterns.fullMacro, "gm");
const scriptMacroRegex = new RegExp(SC2Patterns.scriptMacro);

/**
 * A complete macro found by a `MacroWalk`.
 */
export interface WalkedMacro extends ResolvedMacroName {
    /**
     * The macro's match against `SC2Patterns.fullMacro`. Groups: 1, `/` or
     * `end` prefix; 2, name; 3, space before the body; 4, body.
     */
    match: RegExpExecArray;
    /**
     * Index of the macro's body in the walked text.
     */
    bodyIndex: number;
    /**
     * Information about the macro, if it's known.
     */
    info: MacroInfo | undefined;
    /**
     * Whether the macro is inside a `<<script>>` body.
     */
    inScriptBody: boolean;
    /**
     * Whether the macro counts for container nesting but SugarCube never
     * runs it: a same-name opening tag inside an open container's intact
     * unparsed text or inside a `<<script>>` body, or the closing tag that
     * closes such a tag.
     */
    inert: boolean;
    /**
     * The open `<<script>>` macro this macro closes, if it's a `<</script>>`
     * that ends a script body.
     */
    closesScript?: MacroLocationInfo;
}

/**
 * A complete tag for a known macro that starts inside claimed markup or an
 * SVG block, so SugarCube outputs it as text.
 */
export interface HiddenMacro {
    /**
     * The tag's match against `SC2Patterns.fullMacro`.
     */
    match: RegExpExecArray;
    /**
     * The claimed markup or SVG block it's in.
     */
    markup: ClaimedMarkup;
}

/**
 * Resolve a macro match's name against the known macros.
 *
 * @param m The macro's match against `SC2Patterns.fullMacro`.
 * @param knownMacros Known macros.
 * @returns The resolved name and the macro's information, if known.
 */
function resolveMatch(
    m: RegExpExecArray,
    knownMacros: Readonly<Record<string, MacroInfo>>,
): { resolved: ResolvedMacroName; info: MacroInfo | undefined } {
    const resolved = resolveMacroName(m[1], m[2], knownMacros);
    return { resolved, info: knownMacros[resolved.name] };
}

/**
 * What the unparsed text scanner needs to know about the open containers.
 */
interface NestingView {
    /**
     * Each open container name's nesting depth inside its innermost live
     * body: the number of inert open macros of that name above it.
     */
    nestingDepths(): Map<string, number>;
    /**
     * Whether the walk is in a `<<script>>` body.
     */
    inScriptBody(): boolean;
}

/**
 * What the scan found from a position up to the next body boundary in
 * the order SugarCube matches it.
 */
interface Pending {
    /**
     * The unparsed text, which ends before the boundary.
     */
    spans: UnparsedSpan[];
    /**
     * The complete macros, which hide any opener inside them.
     */
    macros: RegExpExecArray[];
    /**
     * The claimed markup, which hide any opener or macro inside them.
     */
    claimed: ClaimedMarkup[];
    /**
     * Where the scan stopped, which is either the boundary or the end of the text.
     */
    end: number;
}

/**
 * The result of one `UnparsedTextScanner` step.
 */
interface ScanStep {
    /**
     * The next complete macro, if any.
     */
    match: RegExpExecArray | null;
    /**
     * The unparsed text erased before the macro's end in order.
     */
    committed: UnparsedSpan[];
    /**
     * The claimed markup taken before the macro's end in order.
     */
    committedClaimedMarkup: ClaimedMarkup[];
}

/**
 * Scan raw passage text for complete macros, erasing the unparsed text
 * that ends before the next body boundary and skipping claimed markup.
 *
 * What the scan found after the last macro is pending: it's found as the
 * open containers stand, and found again after `invalidate()`.
 */
class UnparsedTextScanner {
    private erased: string; // Final up to `pos`, pending after
    private pos = 0;
    private pending: Pending = { spans: [], macros: [], claimed: [], end: 0 }; // At or after `pos`
    private stale = true; // Whether the pending scan needs running again
    private erasedPending = 0; // How many spans the pending scan erased
    private readonly claimedByIndex = new Map<number, ClaimedMarkup>(); // Claimed markup by index

    /**
     * @param raw Raw text to scan.
     * @param knownMacros Known macros.
     * @param nesting The open containers.
     * @param typedBoundary Index of a closing tag being typed, which ends
     * the open containers' bodies like a complete one.
     */
    constructor(
        private readonly raw: string,
        private readonly knownMacros: Readonly<Record<string, MacroInfo>>,
        private readonly nesting: NestingView,
        private readonly typedBoundary?: number,
    ) {
        this.erased = raw;
    }

    /**
     * The text with the unparsed text erased. It's final up to the last
     * macro and pending after it.
     */
    get erasedText(): string {
        return this.erased;
    }

    /**
     * The claimed markup after the last macro, as the open containers stand.
     */
    get pendingClaimedMarkup(): readonly ClaimedMarkup[] {
        return this.pending.claimed;
    }

    /**
     * Mark the pending scan out of date as when e.g. open containers change.
     */
    invalidate(): void {
        this.stale = true;
    }

    /**
     * Scan to the next complete macro.
     *
     * @returns The macro and the unparsed text and claimed markup before its end.
     */
    next(): ScanStep {
        if (this.nesting.inScriptBody()) {
            // A script body has no unparsed text or claimed markup
            this.setPending({
                spans: [],
                macros: [],
                claimed: [],
                end: this.raw.length,
            });
            const match = execAt(macroRegex, this.raw, this.pos);
            if (match !== null) this.pos = match.index + match[0].length;
            return { match, committed: [], committedClaimedMarkup: [] };
        }

        if (this.stale) {
            this.setPending(this.scan(this.pos, this.findBoundary(), true));
            this.stale = false;
        }
        const pending = this.pending;
        let match = pending.macros.shift();
        if (match === undefined && pending.end < this.raw.length) {
            // Past a boundary that no macro took, such as a closing tag
            // being typed, the open containers' bodies are over
            const lastSpan = pending.spans.at(-1);
            const after = this.scan(
                Math.max(
                    this.pos,
                    pending.end,
                    lastSpan === undefined
                        ? 0
                        : lastSpan.at + lastSpan.text.length,
                ),
                Infinity,
                false,
            );
            pending.macros = after.macros;
            pending.claimed.push(...after.claimed);
            pending.end = after.end;
            match = pending.macros.shift();
        }
        const end =
            match === undefined ? Infinity : match.index + match[0].length;
        this.pos = match === undefined ? this.raw.length : end;
        return {
            match: match ?? null,
            committed: takeBefore(pending.spans, end),
            committedClaimedMarkup: takeBefore(pending.claimed, end),
        };
    }

    /**
     * Replace the pending scan and re-erase the text after `pos`.
     *
     * @param pending The new pending scan.
     */
    private setPending(pending: Pending): void {
        const erased = erasedSpans(pending);
        const unchanged = erased.length === 0 && this.erasedPending === 0;
        this.pending = pending;
        this.erasedPending = erased.length;
        if (unchanged) return;
        const parts = [this.erased.slice(0, this.pos)];
        let at = this.pos;
        for (const span of erased) {
            parts.push(this.raw.slice(at, span.at), " ".repeat(span.length));
            at = span.at + span.length;
        }
        parts.push(this.raw.slice(at));
        this.erased = parts.join("");
    }

    /**
     * Find the next body boundary at or after `pos`, which is either the raw
     * closing tag that ends an open container's body or the closing tag being typed.
     *
     * As in SugarCube, raw same-name tags nest inside a body. Claimed markup
     * doesn't hide a boundary.
     *
     * @returns The boundary's index, or Infinity if there's none.
     */
    private findBoundary(): number {
        const depths = this.nesting.nestingDepths();
        if (depths.size === 0) return Infinity;
        let boundary =
            this.typedBoundary !== undefined && this.typedBoundary >= this.pos
                ? this.typedBoundary
                : Infinity;
        for (
            let m = execAt(macroRegex, this.raw, this.pos);
            m !== null && m.index < boundary;
            m = execAt(macroRegex, this.raw, m.index + m[0].length)
        ) {
            const { resolved, info } = resolveMatch(m, this.knownMacros);
            const depth = info && depths.get(info.name);
            if (info === undefined || depth === undefined) continue;
            if (resolved.isOpen) depths.set(info.name, depth + 1);
            else if (depth > 0) depths.set(info.name, depth - 1);
            else boundary = m.index;
        }
        return boundary;
    }

    /**
     * Find the first claimed markup at or after an index that ends by the boundary.
     *
     * @param at Index to start at.
     * @param boundary The next body boundary.
     * @returns The claimed markup, or null if there's none before the boundary.
     */
    private findClaimedMarkup(
        at: number,
        boundary: number,
    ): ClaimedMarkup | null {
        for (
            let m = execAt(claimedMarkupRegex, this.raw, at);
            m !== null && m.index < boundary;
            m = execAt(claimedMarkupRegex, this.raw, m.index + 1)
        ) {
            let claimed = this.claimedByIndex.get(m.index);
            if (claimed === undefined) {
                claimed = toClaimedMarkup(this.raw, m);
                this.claimedByIndex.set(m.index, claimed);
            }
            // Claimed markup that crosses the boundary doesn't count,
            // but an SVG block's `<svg>` tag still does
            if (claimed.at + claimed.length <= boundary) return claimed;
            if (
                claimed.svgBlock !== undefined &&
                m.index + m[0].length <= boundary
            )
                return svgTagAlone(m);
        }
        return null;
    }

    /**
     * Scan from an index up to the next body boundary.
     *
     * As in SugarCube, whichever starts first out of a complete macro, unparsed
     * text, or claimed markup, is taken whole, so an opener inside a macro
     * or claimed markup is part of it, as is a macro that starts inside
     * claimed markup. At the same index, unparsed text comes before claimed
     * markup.
     *
     * @param from Index to start at.
     * @param boundary The next body boundary. A macro there is taken.
     * @param withSpans Whether to look for unparsed text.
     * @returns What the scan found.
     */
    private scan(from: number, boundary: number, withSpans: boolean): Pending {
        const found: Pending = {
            spans: [],
            macros: [],
            claimed: [],
            end: Math.min(boundary, this.raw.length),
        };
        // The next of each kind, kept while it's at or after `at`
        let macro: RegExpExecArray | null | undefined;
        let unparsed: RegExpExecArray | null | undefined;
        let claimed: ClaimedMarkup | null | undefined;
        for (let at = from; ;) {
            if (macro === undefined || (macro !== null && macro.index < at))
                macro = execAt(macroRegex, this.raw, at);
            if (
                withSpans &&
                (unparsed === undefined ||
                    (unparsed !== null && unparsed.index < at))
            )
                unparsed = execAt(unparsedRegex, this.raw, at);
            if (claimed === undefined || (claimed !== null && claimed.at < at))
                claimed = this.findClaimedMarkup(at, boundary);

            const macroAt = macro?.index ?? Infinity;
            const unparsedAt = unparsed?.index ?? Infinity;
            const claimedAt = claimed?.at ?? Infinity;
            const first = Math.min(macroAt, unparsedAt, claimedAt);
            if (first === Infinity || first > boundary) break;
            if (macro && macroAt === first) {
                found.macros.push(macro);
                at = macroAt + macro[0].length;
            } else if (first === boundary) {
                break; // Only a macro counts at the boundary
            } else if (unparsed && unparsedAt === first) {
                const end = unparsedAt + unparsed[0].length;
                if (end <= boundary) {
                    found.spans.push({
                        at: unparsedAt,
                        text: unparsed[0],
                        kind:
                            unparsed[1] !== undefined
                                ? "comment"
                                : styleBlockRegex.test(unparsed[0])
                                  ? "style"
                                  : "no-parse",
                    });
                    at = end;
                } else {
                    // Cut off by the boundary: plain text
                    at = unparsedAt + 1;
                }
            } else if (claimed) {
                found.claimed.push(claimed);
                at = claimedAt + claimed.length;
            }
        }
        return found;
    }
}

/**
 * Find the text a pending scan erases.
 *
 * @param pending The pending scan.
 * @returns The erased spans in order.
 */
function erasedSpans(pending: Pending): TextSpan[] {
    const erased: TextSpan[] = pending.spans.map((span) => ({
        at: span.at,
        length: span.text.length,
    }));
    for (const claimed of pending.claimed) {
        if (claimed.svgBlock === undefined) continue;
        let at = claimed.at;
        for (const tag of claimed.svgBlock.visibleTags) {
            erased.push({ at, length: tag.at - at });
            at = tag.at + tag.length;
        }
        erased.push({ at, length: claimed.at + claimed.length - at });
    }
    return erased.sort((a, b) => a.at - b.at);
}

/**
 * Remove the items that start before an index from the front of a list.
 *
 * @param items Items in order. Changed in place.
 * @param end The index.
 * @returns The removed items.
 */
function takeBefore<T extends { at: number }>(items: T[], end: number): T[] {
    let count = 0;
    while (count < items.length && items[count].at < end) ++count;
    return items.splice(0, count);
}

/**
 * Walk the complete macros in raw passage text, tracking which container
 * macros are open, and erase the unparsed text SugarCube doesn't look in
 * for macros or markup.
 */
export class MacroWalk {
    private nextId = 0;
    private readonly inertIds = new Set<number>(); // Open macros SugarCube never runs
    private text = "";
    private scanner: UnparsedTextScanner | undefined;
    private _unparsedSpans: UnparsedSpan[] = [];
    private _claimedMarkup: ClaimedMarkup[] = [];
    private _walkedAt: number[] = []; // Indices of the walked non-inert macros

    /**
     * @param knownMacros Known macros. Only known macros open or close.
     * @param openMacros Open container macros, innermost last. Updated in
     * place.
     */
    constructor(
        private readonly knownMacros: Readonly<Record<string, MacroInfo>>,
        readonly openMacros: MacroLocationInfo[] = [],
    ) {}

    /**
     * The open `<<script>>` macro whose body the walk is in, if any.
     *
     * Nothing inside a script body runs, so its `<<script>>` is the innermost
     * open macro that isn't inert.
     */
    get openScript(): MacroLocationInfo | undefined {
        if (!this.inScriptBody()) return undefined;
        const live = this.liveOpenMacros.at(-1);
        return live?.name === "script" ? live : undefined;
    }

    /**
     * The open container macros SugarCube runs, innermost last: the open
     * macros without the inert ones.
     */
    get liveOpenMacros(): MacroLocationInfo[] {
        return this.openMacros.filter((m) => !this.isInert(m));
    }

    /**
     * The walked text w/the unparsed text erased so far: final up to the
     * last walked macro, and as the open macros stand after it.
     */
    get erasedText(): string {
        return this.scanner?.erasedText ?? this.text;
    }

    /**
     * The unparsed text erased so far, in order.
     */
    get unparsedSpans(): readonly UnparsedSpan[] {
        return this._unparsedSpans;
    }

    /**
     * The claimed markup the walk skipped in order. They're final up to the
     * last walked macro, and as the open macros stand after it.
     */
    get claimedMarkup(): readonly ClaimedMarkup[] {
        return [
            ...this._claimedMarkup,
            ...(this.scanner?.pendingClaimedMarkup ?? []),
        ];
    }

    /**
     * Find the complete claimed markup an index is in among what the walk's
     * skipped so far. A failed link or image's opener doesn't count.
     *
     * @param index Index in the walked text.
     * @returns The claimed markup, if any.
     */
    completeClaimedMarkup(index: number): ClaimedMarkup | undefined {
        return this.claimedMarkup.find(
            (c) => !c.failed && c.at <= index && index < c.at + c.length,
        );
    }

    /**
     * Whether an index is hidden in an SVG block the walk has skipped so far
     *
     * @param index Index in the walked text.
     * @returns True if it's hidden.
     */
    isHiddenInSvgBlock(index: number): boolean {
        const inside = (span: TextSpan) =>
            span.at < index && index < span.at + span.length;
        return this.claimedMarkup.some(
            (c) =>
                c.svgBlock !== undefined &&
                inside(c) &&
                !c.svgBlock.visibleTags.some(inside),
        );
    }

    /**
     * Find the hidden macros in the claimed markup the walk has skipped so
     * far, in order. A known macro tag inside another hidden one doesn't
     * count separately.
     * @returns The hidden macros.
     */
    hiddenMacros(): HiddenMacro[] {
        // A hidden tag only has to start inside its markup, but it can't run
        // into a macro SugarCube runs or into unparsed text after it.
        const taken = [
            ...this._walkedAt,
            ...this._unparsedSpans.map((span) => span.at),
        ];
        const hidden: HiddenMacro[] = [];
        let hiddenEnd = 0; // End of the last hidden tag
        for (const markup of this.claimedMarkup) {
            const end = markup.at + markup.length;
            const limit = Math.min(
                ...taken.filter((at) => at > markup.at),
                this.text.length,
            );
            let m = execAt(macroRegex, this.text, markup.at);
            while (m !== null && m.index < end) {
                const known =
                    m.index >= hiddenEnd &&
                    m.index + m[0].length <= limit &&
                    resolveMatch(m, this.knownMacros).info !== undefined;
                if (known) {
                    hidden.push({ match: m, markup });
                    hiddenEnd = m.index + m[0].length;
                }
                // Skip any tags inside a hidden one
                m = execAt(
                    macroRegex,
                    this.text,
                    known ? m.index + m[0].length : m.index + 2,
                );
            }
        }
        return hidden;
    }

    /**
     * Get a new unique macro ID.
     *
     * @returns The ID.
     */
    newMacroId(): number {
        return this.nextId++;
    }

    /**
     * Walk the complete macros in raw text.
     *
     * @param text Raw text to walk.
     * @param typedBoundary Index of a closing tag being typed, which ends
     * the open containers' bodies like a complete one.
     * @yields Each macro, in order.
     */
    *macros(text: string, typedBoundary?: number): Generator<WalkedMacro> {
        this.text = text;
        this._unparsedSpans = [];
        this._claimedMarkup = [];
        this._walkedAt = [];
        const scanner = new UnparsedTextScanner(
            text,
            this.knownMacros,
            {
                nestingDepths: () => this.nestingDepths(),
                inScriptBody: () => this.inScriptBody(),
            },
            typedBoundary,
        );
        this.scanner = scanner;

        for (;;) {
            const inScriptBody = this.inScriptBody();
            const { match, committed, committedClaimedMarkup } = scanner.next();
            this._unparsedSpans.push(...committed);
            this._claimedMarkup.push(...committedClaimedMarkup);
            // Unparsed text and claimed markup hide inert tags, which have
            // to nest in text order
            const hidingSpans = [
                ...committed.map((span) => ({
                    at: span.at,
                    end: span.at + span.text.length,
                    whole: true,
                })),
                ...committedClaimedMarkup.map((claimed) => ({
                    at: claimed.at,
                    end: claimed.at + claimed.length,
                    whole: false,
                })),
            ].sort((a, b) => a.at - b.at);
            for (const { at, end, whole } of hidingSpans) {
                yield* this.inertTags(at, end, whole);
            }
            if (match === null) return;
            const walked = inScriptBody
                ? this.walkInScriptBody(match)
                : this.toWalkedMacro(match);
            if (!walked.inert) this._walkedAt.push(match.index);
            yield walked;
        }
    }

    /**
     * Open or close a walked macro, if it's a known container.
     *
     * @param macro The walked macro.
     * @param onClosing Called with the open macro a closing macro closes,
     * before it's removed from the open macros.
     * @returns The macro's entry in the open macros if it opens a container;
     * the entry it closed if it closes one; undefined otherwise, including a
     * closing macro with no open macro to close.
     */
    update(
        macro: WalkedMacro,
        onClosing?: (opening: MacroLocationInfo) => void,
    ): MacroLocationInfo | undefined {
        if (!macro.info?.container) return undefined;
        if (macro.inScriptBody && !macro.inert) return undefined;
        if (macro.isOpen) {
            const opening: MacroLocationInfo = {
                name: macro.info.name,
                at: macro.match.index,
                fullText: macro.match[0],
                id: this.newMacroId(),
            };
            this.openMacros.push(opening);
            if (macro.inert) this.inertIds.add(opening.id);
            this.scanner?.invalidate();
            return opening;
        }
        const i = this.openMacros.findLastIndex(
            (m) => m.name === macro.info?.name,
        );
        if (i === -1) return undefined;
        const opening = this.openMacros[i];
        onClosing?.(opening);
        this.openMacros.splice(i, 1);
        this.inertIds.delete(opening.id);
        this.scanner?.invalidate();
        return opening;
    }

    /**
     * Whether an open macro is one SugarCube never runs.
     *
     * @param opening The open macro.
     * @returns True if it's inert.
     */
    private isInert(opening: MacroLocationInfo): boolean {
        return this.inertIds.has(opening.id);
    }

    /**
     * Whether the walk is in a `<<script>>` body. Nothing opens there but
     * another `<<script>>`, so it's the innermost open macro.
     *
     * @returns True if it's in a script body.
     */
    private inScriptBody(): boolean {
        return this.openMacros.at(-1)?.name === "script";
    }

    /**
     * Each open container name's nesting depth inside its innermost live
     * body: the number of inert open macros of that name above it.
     *
     * @returns The depths by name.
     */
    private nestingDepths(): Map<string, number> {
        const depths = new Map<string, number>();
        const settled = new Set<string>();
        for (const opening of this.openMacros.toReversed()) {
            if (settled.has(opening.name)) continue;
            const depth = depths.get(opening.name) ?? 0;
            if (this.isInert(opening)) depths.set(opening.name, depth + 1);
            else {
                depths.set(opening.name, depth);
                settled.add(opening.name);
            }
        }
        return depths;
    }

    /**
     * Find the inert tags in intact unparsed text, claimed markup, or an SVG
     * block: same-name opening & closing tags of open containers, which nest
     * but never run.
     *
     * @param at Where the text that hides them starts.
     * @param end Where it ends.
     * @param whole Whether a tag must end inside the text, as in unparsed
     * text, rather than only start in it, as in claimed markup.
     * @yields Each inert tag.
     */
    private *inertTags(
        at: number,
        end: number,
        whole: boolean,
    ): Generator<WalkedMacro> {
        if (this.openMacros.length === 0) return;
        for (
            let m = execAt(macroRegex, this.text, at);
            m !== null && m.index < end;
            m = execAt(macroRegex, this.text, m.index + 2)
        ) {
            if (whole && m.index + m[0].length > end) continue;
            const { info } = resolveMatch(m, this.knownMacros);
            if (
                info?.container &&
                this.openMacros.some((o) => o.name === info.name)
            ) {
                yield this.toWalkedMacro(m, { inert: true });
            }
        }
    }

    /**
     * Walk a macro in a `<<script>>` body.
     *
     * @param m The macro's match.
     * @returns The walked macro.
     */
    private walkInScriptBody(m: RegExpExecArray): WalkedMacro {
        const { resolved, info } = resolveMatch(m, this.knownMacros);
        if (info?.name !== "script")
            return this.toWalkedMacro(m, { inScriptBody: true });
        // A <<script>> nests; a <</script>> closes the innermost one
        if (resolved.isOpen)
            return this.toWalkedMacro(m, { inScriptBody: true, inert: true });
        const innermost = this.openMacros.at(-1) as MacroLocationInfo;
        if (this.isInert(innermost))
            return this.toWalkedMacro(m, { inert: true });
        return { ...this.toWalkedMacro(m), closesScript: innermost };
    }

    /**
     * Build a walked macro.
     *
     * @param m The macro's match.
     * @param options Whether it's hidden in a script body, and whether it's
     * inert. Without `inert`, a closing tag is inert if the open macro it
     * closes is.
     * @returns The walked macro.
     */
    private toWalkedMacro(
        m: RegExpExecArray,
        options: { inScriptBody?: boolean; inert?: boolean } = {},
    ): WalkedMacro {
        const [, prefix, rawName, preBodySpace] = m;
        const { resolved, info } = resolveMatch(m, this.knownMacros);
        let inert = options.inert;
        if (inert === undefined) {
            const closes =
                !resolved.isOpen && info?.container
                    ? this.openMacros.findLast((o) => o.name === info.name)
                    : undefined;
            inert = closes !== undefined && this.isInert(closes);
        }
        return {
            ...resolved,
            inScriptBody: options.inScriptBody ?? false,
            inert,
            match: m,
            bodyIndex:
                m.index +
                2 + // <<
                (prefix?.length ?? 0) +
                rawName.length +
                preBodySpace.length,
            info,
        };
    }
}
