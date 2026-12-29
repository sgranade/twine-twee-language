import { Diagnostic, Location, Position, Range } from "vscode-languageserver";

import {
    DecorationRange,
    DiagnosticCode,
    DiagnosticMap,
    DisableDiagnosticTag,
    ProjectFiles,
    StoryFormat,
} from "@tt3/shared";
import { EmbeddedDocument } from "./embedded-languages";
import { SemanticToken } from "./semantic-tokens";
import { Label, TwineDiagnostic } from "./types";
import { positionInRange, rangeInRange } from "./utilities";

/**
 * A number that identifies the kind of a symbol or reference.
 */
export interface Kind {
    kind: number;
}

/**
 * Tracks whether a symbol or reference is functioning as a callee or not.
 */
export interface Callable {
    /**
     * For properties, whether they're the callee of a call or `new`.
     * On `References`, true only if every location is such a callee.
     */
    isCallee?: boolean;
}

/**
 * Spread-ready `isCallee` flag that's absent unless true.
 */
export function calleeFlag(source: Callable): Callable {
    return source.isCallee ? { isCallee: true } : {};
}

/**
 * Tracks whether a symbol has a sigil (e.g. `$` or `_` for SugarCube)
 * that sits outside its range.
 */
export interface Sigiled {
    /**
     * True if the occurence's range doesn't inclulde its var's sigil;
     * false if it includes it (or the var has no sigil).
     */
    sigilOutsideRange?: boolean;
}

/**
 * Spread-ready `sigilOutsideRange` flag that's absent unless true.
 */
export function sigilFlag(source: Sigiled): Sigiled {
    return source.sigilOutsideRange ? { sigilOutsideRange: true } : {};
}

/**
 * Tracks whether a story variable or property is half of a shorthand property,
 * where one name is both the key and a JavaScript name: the target in a
 * destructuring (`gold` in `const { gold } = State.variables`), or the value in
 * an object literal (`gold` in `Object.assign(State.variables, { gold })`).
 */
export interface Shorthand {
    /**
     * Which half of a shorthand property the occurrence is, if it's in one:
     * its key, or the value or destructuring target. In Chapbook's
     * `inv: { gold }`, the property `inv.gold` is the key and the variable
     * `gold` is the value.
     */
    shorthand?: "key" | "value";
}

/**
 * Spread-ready `shorthand` flag that's absent unless set.
 */
export function shorthandFlag(source: Shorthand): Shorthand {
    return source.shorthand ? { shorthand: source.shorthand } : {};
}

/**
 * Spread-ready `shorthand` flag for a property's key.
 */
export function shorthandKeyFlag(property: { shorthand: boolean }): Shorthand {
    return property.shorthand ? { shorthand: "key" } : {};
}

/**
 * Spread-ready `shorthand` flag for a variable that may be a shorthand
 * property's value or destructuring target.
 */
export function shorthandValueFlag(isValue: boolean): Shorthand {
    return isValue ? { shorthand: "value" } : {};
}

/**
 * Tracks how a reference is written, if that affects how its name is escaped or
 * which names it can have.
 */
export interface WrittenIn {
    /**
     * The kind of HTML attribute value, JavaScript string, SugarCube bareword
     * argument, JSON string (in `StoryData`) or link the reference is in, if
     * it's in one. The reference's contents are the name that the source text
     * stands for, with any HTML entities, JavaScript escapes or JSON escapes
     * decoded. Its location covers the text as it's written, without the
     * quotes. Numbers count as barewords, so `007` is a bareword whose contents
     * are `7`.
     *
     * For a link, it's the link's form, which limits the names it can take.
     * An image's link takes the same names as `[[text|target]]`, so it counts
     * as that form.
     */
    writtenIn?:
        | "double-quoted-attribute"
        | "single-quoted-attribute"
        | "unquoted-attribute"
        | "double-quoted-string"
        | "single-quoted-string"
        | "sugarcube-bareword"
        | "json-string"
        | "link-target-only"
        | "link-after-bar"
        | "link-after-arrow"
        | "link-before-arrow";
}

/**
 * Spread-ready `writtenIn` flag that's absent unless set.
 */
export function writtenInFlag(source: WrittenIn): WrittenIn {
    return source.writtenIn ? { writtenIn: source.writtenIn } : {};
}

/**
 * Tracks whether a reference is the macro an alias copies, such as `a` in
 * SugarCube's `Macro.add("b", "a")`.
 */
export interface AliasTarget {
    /**
     * True if the occurrence is an alias's target.
     */
    isAliasTarget?: boolean;
}

/**
 * Spread-ready `isAliasTarget` flag that's absent unless true.
 */
export function aliasTargetFlag(source: AliasTarget): AliasTarget {
    return source.isAliasTarget ? { isAliasTarget: true } : {};
}

/**
 * What's known about the shape of a value assigned to a path, or copied into
 * it by `Object.assign`: if it's opaque (its
 * value could be an object of an unknown shape, roughly equivalent to
 * Typescript's `Any` type), and where it gets its known shape from
 * (story paths whose shape it copies).
 */
export interface ValueShape {
    /**
     * True if the value's shape is unknown, so story properties
     * beneath its path are never reported as never set.
     */
    opaque?: boolean;
    /**
     * Story paths whose shape the assigned value copies (`$player` in
     * `_p = $player`). This lets us handle common assignment cases that
     * we'd otherwise naively mark as opaque.
     */
    shapeSources?: string[];
}

/**
 * Spread-ready `opaque` flag and shape sources that are absent unless set.
 */
export function shapeFlags(source: ValueShape): ValueShape {
    // We'll sort and short shape sources for de-duping
    return {
        ...(source.opaque ? { opaque: true } : {}),
        ...(source.shapeSources?.length
            ? { shapeSources: [...new Set(source.shapeSources)].sort() }
            : {}),
    };
}

/**
 * A label with additional symbol information (kind, callable, sigiled, shorthand, written, alias target, opaque).
 */
export interface ProjSymbol
    extends
        Label,
        Kind,
        Callable,
        Sigiled,
        Shorthand,
        WrittenIn,
        AliasTarget,
        ValueShape {}

/**
 * Kind of a Twine symbol.
 */
export enum TwineSymbolKind {
    Passage = 1,
    Tag,
    _end, // So story format parsers can de-conflict their values
}

/**
 * References, which have contents, locations, and information about its contents.
 */
export interface References
    extends
        Kind,
        Callable,
        Sigiled,
        Shorthand,
        WrittenIn,
        AliasTarget,
        ValueShape {
    contents: string;
    locations: Location[];
}

/**
 * The role a local `.js` file plays in the project.
 *
 * Story script files are concatenated into the Story JavaScript and so share
 * scope with `script` passages. Included scripts are copied beside the
 * built story and have their own scope.
 */
export type ScriptFileRole = "story-script" | "included-script";

/**
 * Map each resolved `.js` file to its role.
 */
export function projectFilesToScriptFileRoles(
    files: ProjectFiles,
): Map<string, ScriptFileRole> {
    const roles = new Map<string, ScriptFileRole>();
    for (const uri of files.storyScriptFiles) roles.set(uri, "story-script");
    for (const uri of files.includedScripts) {
        // If the file is in both sets, treat it as a story script file and not included
        if (!roles.has(uri)) roles.set(uri, "included-script");
    }
    return roles;
}

/**
 * Corresponds to the Twee 3 StoryData passage.
 */
export interface StoryData {
    ifid: string;
    storyFormat?: StoryFormat;
    start?: string;
    tagColors?: Record<string, string>;
    zoom?: number;
}

/**
 * A Twee 3 passage.
 */
export interface Passage {
    name: Label;
    // When parsed, scope includes the entire passage contents
    scope: Range;
    isScript: boolean;
    isStylesheet: boolean;
    tags?: Label[];
    // Where to add a tag if the header has a tag list with no tags, like `[]`
    emptyTagListPosition?: Position;
    metadata?: PassageMetadata;
}

/**
 * Metadata associated with a Twee 3 passage.
 */
export interface PassageMetadata {
    raw: Label;
    position?: string;
    size?: string;
}

/**
 * Index for a Twee 3 project.
 */
export interface ProjectIndex {
    /**
     * Set the project's story title.
     * @param title Story title.
     * @param uri URI of the document that holds the story title.
     */
    setStoryTitle(title: string, uri: string): void;
    /**
     * Set the project's story data.
     * @param data Story data.
     * @param uri URI of the document that holds the story data.
     */
    setStoryData(data: StoryData, uri: string): void;
    /**
     * Set the list of passages in a document.
     * @param uri URI of the document whose index is to be updated.
     * @param passages New list of passages.
     */
    setPassages(uri: string, passages: Passage[]): void;
    /**
     * Set symbol definitions in a document.
     * @param uri URI of the document whose index is to be updated.
     * @param definitions New list of symbols.
     */
    setDefinitions(uri: string, definitions: ProjSymbol[]): void;
    /**
     * Set references to symbols in a document.
     * @param uri URI of the document whose index is to be updated.
     * @param newPassages New list of references.
     */
    setReferences(uri: string, references: References[]): void;
    /**
     * Set a document's list of embedded documents.
     * @param uri URI of the document whose index is to be updated.
     * @param errors New list of embedded documents.
     */
    setEmbeddedDocuments(uri: string, documents: EmbeddedDocument[]): void;
    /**
     * Set a document's semantic tokens.
     * @param uri URI of the document whose index is to be updated.
     * @param tokens New list of semantic tokens.
     */
    setSemanticTokens(uri: string, tokens: SemanticToken[]): void;
    /**
     * Set a document's list of folding ranges.
     * @param uri URI of the document whose index is to be updated.
     * @param ranges Folding ranges in the document.
     */
    setFoldingRanges(uri: string, ranges: Range[]): void;
    /**
     * Set a document's list of decoration ranges.
     * @param uri URI of the document whose index is to be updated.
     * @param ranges Decoration ranges in the document.
     */
    setDecorationRanges(uri: string, ranges: DecorationRange[]): void;
    /**
     * Set a document's list of errors that occured during parsing.
     * @param uri URI of the document whose index is to be updated.
     * @param errors New list of errors.
     */
    setParseErrors(uri: string, errors: Diagnostic[]): void;
    /**
     * Set a document's ranges where diagnostics are disabled.
     * @param uri URI of the document whose index is to be updated.
     * @param disabledRanges Ranges of disabled diagnostics per diagnostic code.
     */
    setDisabledDiagnosticRanges(
        uri: string,
        disabledRanges: DiagnosticMap<Range[]>,
    ): void;
    /**
     * Set a `.js` file's project role.
     * @param uri URI of the script file.
     * @param role Role of the script file.
     */
    setScriptFileRole(uri: string, role: ScriptFileRole): void;

    /**
     * Get the project's story title, if known.
     */
    getStoryTitle(): string | undefined;
    /**
     * Get the URI where the project's story title lives, if known.
     */
    getStoryTitleUri(): string | undefined;
    /**
     * Get the project's story data, if known.
     */
    getStoryData(): StoryData | undefined;
    /**
     * Get the URI where the project's story title lives, if known.
     */
    getStoryDataUri(): string | undefined;
    /**
     * Get a document's list of passages, if indexed.
     * @param uri Document URI.
     */
    getPassages(uri: string): Passage[] | undefined;
    /**
     * Get a document's definitions, if indexed.
     * @param uri Document URI.
     * @param kind Kind of symbol definitions to get.
     */
    getDefinitions(uri: string, kind: number): ProjSymbol[] | undefined;
    /**
     * Get a document's references, if indexed.
     * @param uri Document URI.
     * @param kind Kind of symbol reference to get.
     */
    getReferences(uri: string, kind: number): References[] | undefined;
    /**
     * Get the kinds of symbols that a document has definitions of or references to.
     * @param uri Document URI.
     */
    getSymbolKinds(uri: string): number[];
    /**
     * Get every definition of a kind across all indexed documents.
     * @param kind Kind of symbol definitions to get.
     */
    getProjectDefinitions(kind: number): ProjSymbol[];
    /**
     * Get every reference of the given kinds across all indexed documents,
     * grouped by document and then by kind.
     * @param kinds Kinds of symbol references to get.
     * @param inDocument Predicate to filter indexed documents by prior to
     * finding references.
     */
    getProjectReferences(
        kinds: readonly number[],
        inDocument?: (uri: string) => boolean,
    ): References[];
    /**
     * Get a document's list of embedded documents.
     * @param uri Document URI.
     */
    getEmbeddedDocuments(uri: string): EmbeddedDocument[] | undefined;
    /**
     * Get a document's semantic tokens.
     * @param uri Document URI.
     */
    getSemanticTokens(uri: string): readonly SemanticToken[];
    /**
     * Get a document's folding ranges.
     * @param uri Document URI.
     */
    getFoldingRanges(uri: string): readonly Range[];
    /**
     * Get a document's decoration ranges.
     * @param uri Document URI.
     */
    getDecorationRanges(uri: string): readonly DecorationRange[];
    /**
     * Get a document's parse errors.
     * @param uri Document URI.
     * @returns All non-disabled diagnostics that were found during parsing.
     */
    getParseErrors(uri: string): readonly Diagnostic[];
    /**
     * Get a `.js` file's project role, if indexed.
     * @param uri URI of the script file.
     * @returns Role of the script file.
     */
    getScriptFileRole(uri: string): ScriptFileRole | undefined;

    /**
     * Find every definition of an indexed symbol by that symbol's name and kind.
     *
     * A name defined more than once (such as a duplicated widget) has more
     * than one definition.
     * @param name Symbol name.
     * @param kind Kind of symbol.
     * @returns Locations of the symbol's definitions.
     */
    getSymbolDefinitionsByName(name: string, kind: TwineSymbolKind): Location[];
    /**
     * Get the symbol definition (if any) at a location in a document.
     * @param uri Document URI.
     * @param position Position in the document.
     * @returns Symbol, or undefined if none is found.
     */
    getDefinitionAt(uri: string, position: Position): ProjSymbol | undefined;
    /**
     * Get the reference (if any) at a location in a document.
     * @param uri Document URI.
     * @param position Position in the document.
     * @returns Reference, or undefined if none is found.
     */
    getReferenceAt(uri: string, position: Position): ProjSymbol | undefined;
    /**
     * Get the reference at a location in a document along with all of the related references.
     * @param uri Document URI.
     * @param position Position in the document.
     * @returns References at that location, or undefined if none are found.
     */
    getAllReferencesAt(uri: string, position: Position): References | undefined;
    /**
     * Get the locations of a symbol's definitions based on a symbol or single reference at a location in a document.
     *
     * A name defined more than once has every definition returned.
     * @param uri Document URI.
     * @param position Position in the document where the symbol or symbol reference should be.
     * @returns Locations of the definitions, or an empty list if there are none.
     */
    getDefinitionsBySymbolAt(uri: string, position: Position): Location[];
    /**
     * Get all references to a symbol based on a symbol or single reference in a document.
     * @param uri Document URI.
     * @param position Position in the document where the symbol or symbol reference should be.
     * @param includeDeclaration True if the symbol declaration should be included as a reference.
     * @returns The references, if there is a symbol with references at the position.
     */
    getReferencesToSymbolAt(
        uri: string,
        position: Position,
        includeDeclaration: boolean,
    ): References | undefined;
    /**
     * Get a passage by name.
     * @param name Name of the passage to find.
     * @returns Passages (which may be more than one if they all have the same name), if found.
     */
    getPassage(name: string): Passage[];
    /**
     * Get a passage at a location.
     * @param uri Document URI.
     * @param position Position in the document.
     * @returns The passage that contains the position, or undefined if there is none at that location.
     */
    getPassageAt(uri: string, position: Position): Passage | undefined;
    /**
     * Get all passage names in the index in alphabetically-sorted order.
     *
     * There may be duplicated names if multiple passages share the same name.
     */
    getPassageNames(): readonly string[];
    /**
     * Get all tags used in passages in the index in alphabetically-sorted order.
     */
    getAllPassageTags(): readonly string[];

    /**
     * Check to see if a diagnostic has been disabled at a given location.
     * @param uri Document URI.
     * @param code Diagnostic code to check.
     * @param range Range over which the diagnostic will apply.
     * @returns True if the diagnostic is disabled.
     */
    diagnosticIsDisabled(
        uri: string,
        code: DiagnosticCode,
        range: Range,
    ): boolean;
    /**
     * Remove diagnostics that have been disabled.
     * @param uri Document URI.
     * @param diagnostics List of diagnostics.
     * @returns Diagnostics that haven't been disabled.
     */
    reduceDiagnostics(
        uri: string,
        diagnostics: TwineDiagnostic[],
    ): TwineDiagnostic[];

    /**
     * Get all URIs in the index.
     */
    getIndexedUris(): readonly string[];

    /**
     * Whether the index holds any info from a document.
     * @param uri URI of the document.
     */
    hasDocument(uri: string): boolean;

    /**
     * Get all script file URIs in the index.
     */
    getScriptFileUris(): string[];

    /**
     * Is the URI an indexed script file?
     */
    isScriptFile(uri: string): boolean;

    /**
     * Remove a document from the project index.
     * @param uri URI of document to remove.
     */
    removeDocument(uri: string): void;

    /**
     * Rename a document in the project index.
     *
     * If the document doesn't exist in the index, nothing happens.
     *
     * If the document is renamed to an already-existing document,
     * then the already-existing document's information is overwritten.
     * @param oldUri Original URI of the renamed document.
     * @param newUri New URI of the renamed document.
     */
    removeDocument(oldUri: string, newUri: string): void;
}

type RepositoryPerKind<T> = Record<number, T[]>;

/**
 * Instantiable index class
 */
export class Index implements ProjectIndex {
    private _storyTitle?: string;
    private _storyTitleUri?: string;
    private _storyData?: StoryData;
    private _storyDataUri?: string;
    private _passages: Record<string, Passage[]> = {};
    private _definitions: Record<string, RepositoryPerKind<ProjSymbol>> = {};
    private _references: Record<string, RepositoryPerKind<References>> = {};
    private _embeddedDocuments: Record<string, EmbeddedDocument[]> = {};
    private _semanticTokens: Record<string, SemanticToken[]> = {};
    private _foldingRanges: Record<string, Range[]> = {};
    private _decorationRanges: Record<string, DecorationRange[]> = {};
    private _parseErrors: Record<string, Diagnostic[]> = {};
    private _disabledDiagnosticRanges: Record<string, DiagnosticMap<Range[]>> =
        {};
    private _scriptFileRoles: Record<string, ScriptFileRole> = {};

    // Cache of passage names, since they take time to generate
    private _cachedPassageNames: Record<string, string[]> = {};
    // Cache of passage tags, since they also take time to generate
    private _cachedPassageTags: Record<string, string[]> = {};

    setStoryTitle(title: string, uri: string): void {
        this._storyTitle = title;
        this._storyTitleUri = uri;
    }
    setStoryData(data: StoryData, uri: string): void {
        this._storyData = data;
        this._storyDataUri = uri;
    }
    setPassages(uri: string, newPassages: Passage[]): void {
        this._passages[uri] = [...newPassages];
        this._cachedPassageNames[uri] = newPassages.map((p) => p.name.contents);
        const passageTags: string[] = [];
        for (const p of newPassages) {
            if (p.tags) {
                passageTags.push(...p.tags.map((t) => t.contents));
            }
        }
        this._cachedPassageTags[uri] = passageTags;
    }
    _setPerKind<T extends Kind>(toAdd: T[]): RepositoryPerKind<T> {
        const repo: RepositoryPerKind<T> = {};
        for (const item of toAdd) {
            const list = repo[item.kind] ?? [];
            list.push(item);
            repo[item.kind] = list;
        }
        return repo;
    }
    setDefinitions(uri: string, definitions: ProjSymbol[]): void {
        this._definitions[uri] = this._setPerKind(definitions);
    }
    setReferences(uri: string, references: References[]): void {
        this._references[uri] = this._setPerKind(references);
    }
    setEmbeddedDocuments(uri: string, documents: EmbeddedDocument[]): void {
        this._embeddedDocuments[uri] = [...documents];
    }
    setSemanticTokens(uri: string, tokens: SemanticToken[]): void {
        this._semanticTokens[uri] = [...tokens];
    }
    setFoldingRanges(uri: string, ranges: Range[]): void {
        this._foldingRanges[uri] = [...ranges];
    }
    setDecorationRanges(uri: string, ranges: DecorationRange[]): void {
        this._decorationRanges[uri] = [...ranges];
    }
    setParseErrors(uri: string, errors: Diagnostic[]): void {
        this._parseErrors[uri] = [...errors];
    }
    setDisabledDiagnosticRanges(
        uri: string,
        disabledRanges: DiagnosticMap<Range[]>,
    ): void {
        this._disabledDiagnosticRanges[uri] = disabledRanges;
    }
    setScriptFileRole(uri: string, role: ScriptFileRole): void {
        this._scriptFileRoles[uri] = role;
    }
    getStoryTitle(): string | undefined {
        return this._storyTitle;
    }
    getStoryTitleUri(): string | undefined {
        return this._storyTitleUri;
    }
    getStoryData(): StoryData | undefined {
        return this._storyData;
    }
    getStoryDataUri(): string | undefined {
        return this._storyDataUri;
    }
    getPassages(uri: string): Passage[] | undefined {
        return this._passages[uri];
    }
    getDefinitions(uri: string, kind: number): ProjSymbol[] | undefined {
        const definitionsPerSymbolKind = this._definitions[uri];
        if (definitionsPerSymbolKind !== undefined) {
            return definitionsPerSymbolKind[kind];
        }
        return undefined;
    }
    getReferences(uri: string, kind: number): References[] | undefined {
        const referencesPerSymbolKind = this._references[uri];
        if (referencesPerSymbolKind !== undefined) {
            return referencesPerSymbolKind[kind];
        }
        return undefined;
    }
    getSymbolKinds(uri: string): number[] {
        return Object.keys({
            ...this._definitions[uri],
            ...this._references[uri],
        }).map(Number);
    }
    getProjectDefinitions(kind: number): ProjSymbol[] {
        return this.getIndexedUris().flatMap(
            (uri) => this.getDefinitions(uri, kind) ?? [],
        );
    }
    getProjectReferences(
        kinds: readonly number[],
        inDocument?: (uri: string) => boolean,
    ): References[] {
        return this.getIndexedUris()
            .filter((uri) => inDocument?.(uri) ?? true)
            .flatMap((uri) =>
                kinds.flatMap((kind) => this.getReferences(uri, kind) ?? []),
            );
    }
    getEmbeddedDocuments(uri: string): EmbeddedDocument[] {
        return this._embeddedDocuments[uri] ?? [];
    }
    getSemanticTokens(uri: string): readonly SemanticToken[] {
        return this._semanticTokens[uri] ?? [];
    }
    getFoldingRanges(uri: string): readonly Range[] {
        return this._foldingRanges[uri] ?? [];
    }
    getDecorationRanges(uri: string): readonly DecorationRange[] {
        return this._decorationRanges[uri] ?? [];
    }
    getParseErrors(uri: string): readonly Diagnostic[] {
        return this._parseErrors[uri] ?? [];
    }
    getScriptFileRole(uri: string): ScriptFileRole | undefined {
        return this._scriptFileRoles[uri];
    }

    getSymbolDefinitionsByName(name: string, kind: number): Location[] {
        // Special case passages, since they're not stored as definitions
        if (kind === TwineSymbolKind.Passage) {
            return this.getPassage(name).map((p) => p.name.location);
        }

        return Object.values(this._definitions).flatMap((defsPerKind) =>
            (defsPerKind[kind] ?? [])
                .filter((d) => d.contents === name)
                .map((d) => d.location),
        );
    }
    getDefinitionAt(uri: string, position: Position): ProjSymbol | undefined {
        // See if the index has a passage name here
        const passage = this.getPassages(uri)?.find((p) =>
            positionInRange(position, p.name.location.range),
        );
        if (passage !== undefined) {
            return {
                contents: passage.name.contents,
                location: passage.name.location,
                kind: TwineSymbolKind.Passage,
            };
        }

        // Check our other definitions
        const definitionsPerKind = this._definitions[uri] ?? {};
        for (const defs of Object.values(definitionsPerKind)) {
            const match = defs.find((def) =>
                positionInRange(position, def.location.range),
            );
            if (match !== undefined) {
                return match;
            }
        }

        return undefined;
    }
    getReferenceAt(uri: string, position: Position): ProjSymbol | undefined {
        // Do we have a reference at the position?
        const referencesPerKind = this._references[uri] ?? {};
        for (const localReferences of Object.values(referencesPerKind)) {
            for (const ref of localReferences) {
                const match = ref.locations.find((loc) =>
                    positionInRange(position, loc.range),
                );
                if (match !== undefined) {
                    return {
                        contents: ref.contents,
                        kind: ref.kind,
                        location: match,
                        ...sigilFlag(ref),
                        ...shorthandFlag(ref),
                    };
                }
            }
        }
        return undefined;
    }
    getAllReferencesAt(
        uri: string,
        position: Position,
    ): References | undefined {
        // Do we have a reference at the position?
        const referencesPerKind = this._references[uri] ?? {};
        for (const localReferences of Object.values(referencesPerKind)) {
            for (const ref of localReferences) {
                const match = ref.locations.find((loc) =>
                    positionInRange(position, loc.range),
                );
                if (match !== undefined) {
                    return ref;
                }
            }
        }
        return undefined;
    }
    getDefinitionsBySymbolAt(uri: string, position: Position): Location[] {
        // Do we have a reference at the position with matching definitions?
        const ref = this.getAllReferencesAt(uri, position);
        if (ref !== undefined) {
            const locations = this.getSymbolDefinitionsByName(
                ref.contents,
                ref.kind,
            );
            if (locations.length > 0) return locations;
        }

        // If not, do we have a symbol at the position?
        const symbol = this.getDefinitionAt(uri, position);
        if (symbol === undefined) return [];
        return this.getSymbolDefinitionsByName(symbol.contents, symbol.kind);
    }
    getReferencesToSymbolAt(
        uri: string,
        position: Position,
        includeDeclaration: boolean,
    ): References | undefined {
        const references: References = {
            contents: "placeholder",
            locations: [],
            kind: 0,
        };

        // See if there's a reference at this position
        const initialReferences = this.getAllReferencesAt(uri, position);
        if (initialReferences !== undefined) {
            references.contents = initialReferences.contents;
            references.kind = initialReferences.kind;
        } else {
            // If there are no references, is there a definition?
            const symbolDefinition = this.getDefinitionAt(uri, position);
            if (symbolDefinition !== undefined) {
                references.contents = symbolDefinition.contents;
                references.kind = symbolDefinition.kind;
            } else return undefined;
        }

        // Next, scan through all document references to find additional reference locations
        for (const referencesPerKind of Object.values(this._references)) {
            const localReferences = referencesPerKind[references.kind];
            if (localReferences !== undefined) {
                // A name can have both a callee and a non-callee entry
                for (const ref of localReferences) {
                    if (ref.contents === references.contents) {
                        references.locations.push(...ref.locations);
                    }
                }
            }
        }

        // Finally, if we need the definition, find and include it
        if (includeDeclaration) {
            references.locations.push(
                ...this.getSymbolDefinitionsByName(
                    references.contents,
                    references.kind,
                ),
            );
        }

        return references;
    }
    getPassage(name: string): Passage[] {
        const matches: Passage[] = [];
        for (const passages of Object.values(this._passages)) {
            matches.push(...passages.filter((p) => p.name.contents === name));
        }
        return matches;
    }
    getPassageAt(uri: string, position: Position): Passage | undefined {
        for (const passage of this._passages[uri] ?? []) {
            if (positionInRange(position, passage.scope)) {
                return passage;
            }
        }
        return undefined;
    }
    getPassageNames(): string[] {
        const allNames: string[] = [];
        for (const names of Object.values(this._cachedPassageNames)) {
            allNames.push(...names);
        }
        return allNames.sort((a, b) => a.localeCompare(b));
    }
    getAllPassageTags(): string[] {
        const allTags: string[] = [];
        for (const tags of Object.values(this._cachedPassageTags)) {
            allTags.push(...tags);
        }
        // Add the diagnostic disabling tag
        allTags.push(DisableDiagnosticTag);
        return allTags.sort((a, b) => a.localeCompare(b));
    }

    diagnosticIsDisabled(
        uri: string,
        code: DiagnosticCode,
        range: Range,
    ): boolean {
        for (const r of this._disabledDiagnosticRanges[uri]?.[code] || []) {
            if (rangeInRange(range, r)) return true;
        }
        return false;
    }
    reduceDiagnostics(
        uri: string,
        diagnostics: TwineDiagnostic[],
    ): TwineDiagnostic[] {
        return diagnostics.filter(
            (d) => !this.diagnosticIsDisabled(uri, d.code, d.range),
        );
    }

    getIndexedUris(): readonly string[] {
        const s = new Set([
            ...Object.keys(this._passages),
            ...Object.keys(this._definitions),
            ...Object.keys(this._references),
            ...Object.keys(this._embeddedDocuments),
            ...Object.keys(this._semanticTokens),
            ...Object.keys(this._parseErrors),
        ]);
        return [...s];
    }

    hasDocument(uri: string): boolean {
        return this.isScriptFile(uri) || this.getIndexedUris().includes(uri);
    }

    getScriptFileUris(): string[] {
        return Object.keys(this._scriptFileRoles);
    }

    isScriptFile(uri: string): boolean {
        return this.getScriptFileRole(uri) !== undefined;
    }

    removeDocument(uri: string): void {
        delete this._passages[uri];
        delete this._definitions[uri];
        delete this._references[uri];
        delete this._embeddedDocuments[uri];
        delete this._semanticTokens[uri];
        delete this._foldingRanges[uri];
        delete this._decorationRanges[uri];
        delete this._parseErrors[uri];
        delete this._disabledDiagnosticRanges[uri];
        delete this._cachedPassageNames[uri];
        delete this._cachedPassageTags[uri];
        delete this._scriptFileRoles[uri];
        if (uri === this._storyTitleUri) {
            this._storyTitle = undefined;
        }
        if (uri === this._storyDataUri) {
            this._storyData = undefined;
        }
    }

    /**
     * Replace everything in this index with another index's contents.
     *
     * @param other Index to take the contents of. The two share them afterwards, so don't use it again.
     */
    replaceContents(other: Index): void {
        // Spelled out since these may not exist as properties on an index
        // that never had them, and so might not be copied
        this._storyTitle = undefined;
        this._storyTitleUri = undefined;
        this._storyData = undefined;
        this._storyDataUri = undefined;
        Object.assign(this, other);
    }

    renameDocument(oldUri: string, newUri: string): void {
        if (oldUri in this._passages) {
            this._passages[newUri] = this._passages[oldUri];
        }
        if (oldUri in this._definitions) {
            this._definitions[newUri] = this._definitions[oldUri];
        }
        if (oldUri in this._references) {
            this._references[newUri] = this._references[oldUri];
        }
        if (oldUri in this._embeddedDocuments) {
            this._embeddedDocuments[newUri] = this._embeddedDocuments[oldUri];
        }
        if (oldUri in this._semanticTokens) {
            this._semanticTokens[newUri] = this._semanticTokens[oldUri];
        }
        if (oldUri in this._foldingRanges) {
            this._foldingRanges[newUri] = this._foldingRanges[oldUri];
        }
        if (oldUri in this._decorationRanges) {
            this._decorationRanges[newUri] = this._decorationRanges[oldUri];
        }
        if (oldUri in this._parseErrors) {
            this._parseErrors[newUri] = this._parseErrors[oldUri];
        }
        if (oldUri in this._disabledDiagnosticRanges) {
            this._disabledDiagnosticRanges[newUri] =
                this._disabledDiagnosticRanges[oldUri];
        }
        if (oldUri in this._cachedPassageNames) {
            this._cachedPassageNames[newUri] = this._cachedPassageNames[oldUri];
        }
        if (oldUri in this._cachedPassageTags) {
            this._cachedPassageTags[newUri] = this._cachedPassageTags[oldUri];
        }
        if (oldUri in this._scriptFileRoles) {
            this._scriptFileRoles[newUri] = this._scriptFileRoles[oldUri];
        }
        if (oldUri === this._storyTitleUri) {
            this._storyTitleUri = newUri;
        }
        if (oldUri === this._storyDataUri) {
            this._storyDataUri = newUri;
        }

        this.removeDocument(oldUri);
    }
}
