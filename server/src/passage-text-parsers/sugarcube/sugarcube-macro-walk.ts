import { MacroInfo } from "./macros";
import { MacroLocationInfo } from "./types";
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
     * The complete macros the scan took because they start before an
     * opener, which they hide.
     */
    macros: RegExpExecArray[];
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
     * The unparsed text erased before the macro's end, in order.
     */
    committed: UnparsedSpan[];
}

/**
 * Scan raw passage text for complete macros, erasing the unparsed text
 * that ends before the next body boundary.
 *
 * Unparsed text after the last macro is pending: it's erased as the open
 * containers stand, and found again after `invalidate()`.
 */
class UnparsedTextScanner {
    private erased: string; // Final up to `pos`, pending after
    private pos = 0;
    private pending: Pending = { spans: [], macros: [] }; // At or after `pos`
    private stale = true; // Whether the pending scan needs running again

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
     * The text with the unparsed text erased: final up to the last macro,
     * and pending after it.
     */
    get erasedText(): string {
        return this.erased;
    }

    /**
     * Mark the pending spans out of date, as when the open containers change.
     */
    invalidate(): void {
        this.stale = true;
    }

    /**
     * Scan to the next complete macro.
     *
     * @returns The macro and the unparsed text erased before its end.
     */
    next(): ScanStep {
        if (this.nesting.inScriptBody()) {
            // A script body has no unparsed text
            this.setPending({ spans: [], macros: [] });
            const match = execAt(macroRegex, this.raw, this.pos);
            if (match !== null) this.pos = match.index + match[0].length;
            return { match, committed: [] };
        }

        if (this.stale) {
            this.setPending(this.findUnparsedText());
            this.stale = false;
        }
        const { spans, macros } = this.pending;
        // A macro the scan didn't take comes after the pending spans
        const lastSpan = spans.at(-1);
        const match =
            macros.shift() ??
            execAt(
                macroRegex,
                this.raw,
                Math.max(
                    this.pos,
                    lastSpan === undefined
                        ? 0
                        : lastSpan.at + lastSpan.text.length,
                ),
            );
        const end = match === null ? Infinity : match.index + match[0].length;
        let count = 0;
        while (count < spans.length && spans[count].at < end) ++count;
        this.pos = match === null ? this.raw.length : end;
        return { match, committed: spans.splice(0, count) };
    }

    /**
     * Replace the pending scan and re-erase the text after `pos`.
     *
     * @param pending The new pending scan.
     */
    private setPending(pending: Pending): void {
        const hadSpans = this.pending.spans.length > 0;
        this.pending = pending;
        if (!hadSpans && pending.spans.length === 0) return;
        const parts = [this.erased.slice(0, this.pos)];
        let at = this.pos;
        for (const span of pending.spans) {
            parts.push(
                this.raw.slice(at, span.at),
                " ".repeat(span.text.length),
            );
            at = span.at + span.text.length;
        }
        parts.push(this.raw.slice(at));
        this.erased = parts.join("");
    }

    /**
     * Find the next body boundary at or after `pos`: the raw closing tag
     * that ends an open container's body, or the closing tag being typed.
     *
     * As in SugarCube, raw same-name tags nest inside a body.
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
     * Find the unparsed text at or after `pos` that ends before the next
     * body boundary.
     *
     * @returns The unparsed text and the macros taken before openers.
     */
    private findUnparsedText(): Pending {
        const boundary = this.findBoundary();
        const spans: UnparsedSpan[] = [];
        const macros: RegExpExecArray[] = [];
        let at = this.pos;
        let macro = execAt(macroRegex, this.raw, at);
        for (
            let m = execAt(unparsedRegex, this.raw, at);
            m !== null && m.index < boundary;
            m = execAt(unparsedRegex, this.raw, at)
        ) {
            if (macro !== null && macro.index < at)
                macro = execAt(macroRegex, this.raw, at);
            if (macro !== null && macro.index < m.index) {
                // The macro starts first and hides any opener inside it
                macros.push(macro);
                at = macro.index + macro[0].length;
                continue;
            }
            const end = m.index + m[0].length;
            if (end <= boundary) {
                spans.push({
                    at: m.index,
                    text: m[0],
                    kind:
                        m[1] !== undefined
                            ? "comment"
                            : styleBlockRegex.test(m[0])
                              ? "style"
                              : "no-parse",
                });
                at = end;
            } else {
                // Cut off by the boundary: plain text
                at = m.index + 1;
            }
        }
        return { spans, macros };
    }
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
     * Get a new macro ID, unique among the IDs of the open macros' entries.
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
            const { match, committed } = scanner.next();
            for (const span of committed) {
                this._unparsedSpans.push(span);
                yield* this.inertTags(span);
            }
            if (match === null) return;
            yield inScriptBody
                ? this.walkInScriptBody(match)
                : this.toWalkedMacro(match);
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
     * Find the inert tags in intact unparsed text: same-name opening &
     * closing tags of open containers, which nest but never run.
     *
     * @param span The unparsed text.
     * @yields Each inert tag.
     */
    private *inertTags(span: UnparsedSpan): Generator<WalkedMacro> {
        if (this.openMacros.length === 0) return;
        const end = span.at + span.text.length;
        for (
            let m = execAt(macroRegex, this.text, span.at);
            m !== null && m.index < end;
            m = execAt(macroRegex, this.text, m.index + 2)
        ) {
            if (m.index + m[0].length > end) continue;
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
