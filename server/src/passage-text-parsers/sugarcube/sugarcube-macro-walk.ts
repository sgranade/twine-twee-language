import { eraseMatches } from "../../utilities";
import { MacroInfo } from "./macros";
import { MacroLocationInfo } from "./types";
import * as SC2Patterns from "./sc2/sc2-patterns";

const noParseRegex = new RegExp(
    [SC2Patterns.noWikiBlock, SC2Patterns.htmlScriptStyleBlock].join("|"),
    "gmi",
);

const commentRegex = new RegExp(SC2Patterns.commentBlock, "gmi");

/**
 * Erase the text SugarCube doesn't parse for macros or markup.
 *
 * @param text Text to erase from.
 * @param onComment Called with each comment erased.
 * @returns The text with the unparsed parts replaced by spaces.
 */
export function eraseNonParsedText(
    text: string,
    onComment?: (m: RegExpExecArray | null) => void,
): string {
    // We get rid of::
    //   - `"""remove"""`
    //   - `<nowiki>remove</nowiki>`
    //   - `{{{remove}}}`
    //   - `<style>remove</style>`
    //   - `<script>remove</script>`
    //   - `<html>remove</html>`
    //   - `/* remove * /`
    //   - `/% remove %/`
    //   - `<!-- remove -->`
    return eraseMatches(
        eraseMatches(text, noParseRegex),
        commentRegex,
        onComment,
    );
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
     * The open `<<script>>` macro this macro closes, if it's a `<</script>>`
     * that ends a script body.
     */
    closesScript?: MacroLocationInfo;
}

/**
 * Walk the complete macros in passage text, tracking which container
 * macros are open.
 */
export class MacroWalk {
    private nextId = 0;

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
     */
    get openScript(): MacroLocationInfo | undefined {
        // Nothing inside a script body opens, so its `<<script>>` is always the
        // innermost open macro.
        const innermost = this.openMacros.at(-1);
        return innermost?.name === "script" ? innermost : undefined;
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
     * Walk the complete macros in text.
     *
     * @param text Text to walk, with unparsed text erased.
     * @yields Each macro, in order.
     */
    *macros(text: string): Generator<WalkedMacro> {
        // Macros inside a `<<script>>` body, except the `<</script>>` that ends it,
        // are marked `inScriptBody` and should otherwise be ignored. The walk doesn't
        // change the open macros by itself: call `update()` with a walked macro to
        // open or close it.
        for (const m of text.matchAll(macroRegex)) {
            const [, prefix, rawName, preBodySpace] = m;
            const resolved = resolveMacroName(
                prefix,
                rawName,
                this.knownMacros,
            );
            const info = this.knownMacros[resolved.name];

            // Inside a <<script>> macro, only its <</script>> counts.
            const openScript = this.openScript;
            const isScriptClose = info?.name === "script" && !resolved.isOpen;
            const inScriptBody = openScript !== undefined && !isScriptClose;

            yield {
                ...resolved,
                inScriptBody,
                match: m as RegExpExecArray,
                bodyIndex:
                    m.index +
                    2 + // <<
                    (prefix?.length ?? 0) +
                    rawName.length +
                    preBodySpace.length,
                info,
                closesScript: isScriptClose ? openScript : undefined,
            };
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
        if (!macro.info?.container || macro.inScriptBody) return undefined;
        if (macro.isOpen) {
            const opening: MacroLocationInfo = {
                name: macro.info.name,
                at: macro.match.index,
                fullText: macro.match[0],
                id: this.newMacroId(),
            };
            this.openMacros.push(opening);
            return opening;
        }
        for (let i = this.openMacros.length - 1; i >= 0; --i) {
            const opening = this.openMacros[i];
            if (opening.name === macro.info.name) {
                onClosing?.(opening);
                this.openMacros.splice(i, 1);
                return opening;
            }
        }
        return undefined;
    }
}
