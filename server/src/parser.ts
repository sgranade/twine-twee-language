import { Location, Position, Range } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import {
    closeMetaCharRegex,
    DiagnosticCode,
    DiagnosticCodes,
    findHeaderTagList,
    metadataRegex,
    openMetaCharRegex,
    passageHeaderRegex,
    privatePassageTag,
    StoryFormat,
    tagListRegex,
    unescapeHeaderText,
} from "@tt3/shared";
import {
    createDiagnostic,
    createDiagnosticFor,
    createDiagnosticFromRange,
    disabledDiagnosticsFromPassageTagLabels,
} from "./diagnostics";
import {
    EmbeddedDocument,
    headerMetadataJSONUri,
    parseJSON,
    storyDataJSONUri,
} from "./embedded-languages";
import { ParseLevel, ParserCallbacks } from "./parser-types";
import {
    ParsingState,
    StoryFormatParser,
    StoryFormatParsingState,
    capturePreSemanticTokenFor,
} from "./passage-text-parsers/types";
import {
    Passage,
    PassageMetadata,
    ProjSymbol,
    StoryData,
    TwineSymbolKind,
    WrittenIn,
    writtenInFlag,
} from "./project-index";
import { ETokenType, TokenModifier, TokenType } from "./semantic-tokens";
import { linkFormOf } from "./twine-links";
import { DiagnosticFixes, Label, Token, TwineDiagnostic } from "./types";
import {
    createLocationFor,
    nextLineIndex,
    pairwise,
    rangeOf,
    skipSpaces,
} from "./utilities";

/**
 * Create a symbol for text in a document.
 *
 * @param text Document text for the symbol.
 * @param at Index where the text occurs in the document (zero-based).
 * @param kind Symbol kind.
 * @param doc Text document.
 * @returns The symbol.
 */
export function createSymbolFor(
    text: string,
    at: number,
    kind: number,
    doc: TextDocument,
): ProjSymbol {
    return {
        contents: text,
        location: createLocationFor(text, at, doc),
        kind: kind,
    };
}

/**
 * Log a diagnostic.
 *
 * This takes into account any diagnostics that have been disabled.
 *
 * @param diagnostic Diagnostic to log.
 * @param state Parsing state.
 */
export function logRawDiagnostic(
    diagnostic: TwineDiagnostic,
    state: ParsingState,
): void {
    if (
        !state.currentPassageDisabledDiagnostics ||
        !state.currentPassageDisabledDiagnostics.has(diagnostic.code)
    )
        state.callbacks.onParseError(diagnostic);
}

/**
 * Log a diagnostic.
 *
 * This takes into account any diagnostics that have been disabled.
 *
 * @param code Code for the diagnostic.
 * @param start Start location in the text of the diagnostic message.
 * @param end End location in the text of the diagnostic message.
 * @param state Parsing state.
 * @param message Diagnostic message to override the default message associated with the code.
 * @param fixes Quick fixes for the diagnostic, if any.
 */
export function logDiagnostic(
    code: DiagnosticCode,
    start: number,
    end: number,
    state: ParsingState,
    message?: string,
    fixes?: DiagnosticFixes,
): void {
    logRawDiagnostic(
        createDiagnostic(code, start, end, state.textDocument, message, fixes),
        state,
    );
}

/**
 * Log a diagnostic associated with text in a document.
 *
 * This takes into account any diagnostics that have been disabled.
 *
 * @param code Diagnostic code.
 * @param text Text to which the diagnostic applies.
 * @param at Index where the text occurs in the document (zero-based).
 * @param state Parsing state.
 * @param message Optional diagnostic message. If omitted, the default message will be used.
 */
export function logDiagnosticFor(
    code: DiagnosticCode,
    text: string,
    at: number,
    state: ParsingState,
    message?: string,
): void {
    logRawDiagnostic(
        createDiagnosticFor(code, text, at, state.textDocument, message),
        state,
    );
}

/**
 * Log a semantic token associated with text in a document.
 *
 * @param text Document text to tokenize.
 * @param at Index where the text occurs in the document (zero-based).
 * @param type Semantic token type.
 * @param modifiers Token modifiers.
 * @param state Parsing state.
 */
export function logSemanticTokenFor(
    text: string,
    at: number,
    type: TokenType,
    modifiers: TokenModifier[],
    state: ParsingState,
): void {
    let { line, character } = state.textDocument.positionAt(at);
    // Tokens can only span a single line, so split on those lines
    for (const t of text.split(/\r?\n/)) {
        if (t?.length) {
            state.callbacks.onSemanticToken({
                line: line,
                char: character,
                length: t.length,
                tokenType: type,
                tokenModifiers: modifiers,
            });
        }

        line++;
        character = 0;
    }
}

//#endregion

//#region SharedParsingFunctions

/**
 * Functions that both the main parser and the story format parsers use.
 */

/**
 * Parse a reference to a passage.
 *
 * @param passage Text name of the referenced passage.
 * @param at Index in the document where the passage reference occurs.
 * @param state Parsing state.
 * @param storyFormatParsingState Story-format-specific parsing state.
 * @param source How the reference is written, if its document text can differ from the passage's name or that limits the names it can have.
 */
export function parsePassageReference(
    passage: string,
    at: number,
    state: ParsingState,
    storyFormatParsingState: StoryFormatParsingState,
    source: { text: string } & WrittenIn = { text: passage },
): void {
    capturePreSemanticTokenFor(
        source.text,
        at,
        ETokenType.class,
        [],
        storyFormatParsingState,
    );

    state.callbacks.onSymbolReference({
        contents: passage,
        location: createLocationFor(source.text, at, state.textDocument),
        kind: TwineSymbolKind.Passage,
        ...writtenInFlag(source),
    });
}

/**
 * A parsed Twine link, of the form [[target]], [[display|target]],
 * [[display->target]], [[target->display]], or
 */
export interface TwineLink {
    /**
     * The link's target.
     */
    target: Token;
    /**
     * Optional display section
     */
    displaySection?: {
        /**
         * The divider (`|`, `->`, or `<-`), if present.
         */
        divider: Token;
        /**
         * The text to be displayed, if present.
         */
        display: Token;
    };
}

/**
 * The sections of a Twine link's text before their spaces are trimmed.
 */
interface LinkSections {
    /**
     * Start and end in the link's text of the target.
     */
    target: [number, number];
    /**
     * The divider and display text, if the link has a divider.
     */
    displaySection?: {
        /**
         * The divider (`|`, `->`, or `<-`) w/its index in the link's
         * text rather than the document.
         */
        divider: Token;
        /**
         * Start and end in the link's text of the display text.
         */
        display: [number, number];
    };
}

/**
 * Split a Twine link's text into its target and display text.
 *
 * Any `|` divides the link first, then `->`, then `<-`.
 *
 * @param linkText Text containing the link's internals without the [[ ]]
 * @returns The link's sections.
 */
function splitLink(linkText: string): LinkSections {
    for (const divider of ["|", "->", "<-"]) {
        const at = linkText.indexOf(divider);
        if (at === -1) continue;
        const before: [number, number] = [0, at];
        const after: [number, number] = [at + divider.length, linkText.length];
        // [[target<-display]] puts the target first
        const [target, display] =
            divider === "<-" ? [before, after] : [after, before];
        return {
            target,
            displaySection: { divider: Token.create(divider, at), display },
        };
    }
    // [[target]] format
    return { target: [0, linkText.length] };
}

/**
 * Parse the internal text of a Twine link.
 *
 * @param linkText Text containing the link's internals without the [[ ]]
 * @param linkIndex Index in the document where the link text begins (zero-based).
 */
function parseLink(linkText: string, linkIndex: number): TwineLink {
    const sections = splitLink(linkText);
    const [target, targetIndex] = skipSpaces(
        linkText.slice(...sections.target),
        sections.target[0],
    );
    const ret: TwineLink = {
        target: Token.create(target, linkIndex + targetIndex),
    };
    if (sections.displaySection !== undefined) {
        const { divider, display } = sections.displaySection;
        const [displayText, displayIndex] = skipSpaces(
            linkText.slice(...display),
            display[0],
        );
        ret.displaySection = {
            divider: Token.create(divider.text, linkIndex + divider.at),
            display: Token.create(displayText, linkIndex + displayIndex),
        };
    }

    return ret;
}

/**
 * Get the passage that a parsed Twine link leads to.
 *
 * @returns The passage's name, or undefined if the link is to a URL.
 */
function linkedPassage(link: TwineLink): string | undefined {
    return /^https?:\/\//.test(link.target.text) ? undefined : link.target.text;
}

// A Twine link, which ends on its line
const twineLinkRegex = /\[\[(.*?)\]\]/g;
// The rest of a Twine link's text after a position in it
const twineLinkRestRegex = /^.*?(?=\]\]|$)/m;

/**
 * Find the target of the Twine link a position is in.
 *
 * @param text Document text.
 * @param offset Offset of the position in the document.
 * @returns Start and end offsets of the link's target, spaces and all, or
 * undefined if the position isn't in a link's target.
 */
export function twineLinkTargetAt(
    text: string,
    offset: number,
): { start: number; end: number } | undefined {
    // The link up to the position is parsed as if it closed there, so a link
    // that closes before the position doesn't hold it. The link's text then
    // runs to its `]]` or the end of the line.
    const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
    const before = text.slice(lineStart, offset);
    const open = [...(before + "]]").matchAll(twineLinkRegex)].find(
        (m) => m.index + m[0].length === before.length + 2,
    );
    if (open === undefined) return undefined;

    const linkStart = lineStart + open.index + 2;
    const at = offset - linkStart;
    const linkText =
        text.slice(linkStart, offset) +
        (twineLinkRestRegex.exec(text.slice(offset))?.[0] ?? "");
    const [start, end] = splitLink(linkText).target;
    if (at < start || at > end) return undefined;
    return { start: linkStart + start, end: linkStart + end };
}

/**
 * Read the passage that a Twine link leads to, as `findAndParseLinks()` does.
 *
 * @param text The link, with its [[ ]].
 * @returns The passage's name, or undefined if it doesn't lead to one.
 */
export function readTwineLink(text: string): string | undefined {
    const [m] = text.matchAll(twineLinkRegex);
    return m && linkedPassage(parseLink(m[1], m.index + 2));
}

/**
 * Find and parse Twine links.
 *
 * Story formats are responsible for calling this, but since the Twine link style is shared
 * among story formats, it's part of the main parsing code.
 *
 * Semantic tokens are captured in the story format parsing state for them to submit
 * to the index later, as semantic tokens have to be in document order, and links
 * may be interspersed with other semantic tokens in a passage.
 *
 * @param subsection Subsection of the passage text section.
 * @param subsectionIndex Index in the document where the subsection begins (zero-based).
 * @param state Parsing state.
 * @param storyFormatParsingState Story-format-specific parsing state.
 * @returns Updated subsection with the link sections blanked out.
 */
export function findAndParseLinks(
    subsection: string,
    subsectionIndex: number,
    state: ParsingState,
    storyFormatParsingState: StoryFormatParsingState,
): string {
    for (const m of subsection.matchAll(twineLinkRegex)) {
        // Get rid of the link from the subsection text so it doesn't get re-parsed when we look for other content
        subsection =
            subsection.slice(0, m.index) +
            " ".repeat(m[0].length) +
            subsection.slice(m.index + m[0].length);

        // Parse the link's contents. (The + 2 in the match is for the opening braces)
        const link = parseLink(m[1], subsectionIndex + m.index + 2);
        const passage = linkedPassage(link);
        if (passage !== undefined) {
            parsePassageReference(
                passage,
                link.target.at,
                state,
                storyFormatParsingState,
                {
                    text: passage,
                    writtenIn: linkFormOf(link.displaySection?.divider.text),
                },
            );
        }

        if (link.displaySection !== undefined) {
            capturePreSemanticTokenFor(
                link.displaySection.divider.text,
                link.displaySection.divider.at,
                ETokenType.keyword,
                [],
                storyFormatParsingState,
            );
            capturePreSemanticTokenFor(
                link.displaySection.display.text,
                link.displaySection.display.at,
                ETokenType.string,
                [],
                storyFormatParsingState,
            );
        }
    }

    return subsection;
}

const styleTagOpenRegex =
    /<style\b(?=[^>]*(?:(?:type=('text\/css'|"text\/css")|lang=(css|'css'|"css")))?)(?![^/>]*\/>$)>/gi;
const styleTagCloseRegex = /<\/style>/gi;

/**
 * Find and parse specific HTML tags that produce embedded documents.
 *
 * As with Twine links, story formats are responsible for calling this function.
 *
 * @param subsection Subsection of the passage text section.
 * @param subsectionIndex Index in the document where the subsection begins (zero-based).
 * @param state Parsing state.
 * @returns Updated subsection with the parsed HTML tags blanked out.
 */
export function findAndParseHtml(
    subsection: string,
    subsectionIndex: number,
    state: ParsingState,
): string {
    styleTagOpenRegex.lastIndex = 0;
    // I'm going to pretend that no one ever nests style tags inside style tags
    for (const openMatch of subsection.matchAll(styleTagOpenRegex)) {
        // Find the closing tag, if any
        const styleOpenTagBeginIndex = openMatch.index;
        const openInnerIndex = styleOpenTagBeginIndex + openMatch[0].length;
        styleTagCloseRegex.lastIndex = openInnerIndex;
        const closeMatch = styleTagCloseRegex.exec(subsection);
        const closeInnerIndex =
            closeMatch !== null ? closeMatch.index : subsection.length;
        const styleCloseTagEndIndex =
            closeInnerIndex + (closeMatch !== null ? closeMatch[0].length : 0);

        // Create an embedded document
        const cssContents = subsection.slice(openInnerIndex, closeInnerIndex);
        state.callbacks.onEmbeddedDocument(
            EmbeddedDocument.create(
                "stylesheet",
                "css",
                cssContents,
                openInnerIndex + subsectionIndex,
                state.textDocument,
            ),
        );

        // Get rid of the style tags and embedded language section so it doesn't get re-parsed
        subsection =
            subsection.slice(0, openMatch.index) +
            " ".repeat(styleCloseTagEndIndex - styleOpenTagBeginIndex) +
            subsection.slice(styleCloseTagEndIndex);
    }

    return subsection;
}

//#endregion

/**
 * Parse header metadata.
 *
 * @param rawMetadata String containing the unparsed metadata (such as '{"position":"600x400"}')
 * @param metadataIndex Unparsed metadata's location in the document (zero-based index).
 * @param state Parsing state.
 * @returns Parsed header metadata.
 */
function parseHeaderMetadata(
    rawMetadata: string,
    metadataIndex: number,
    state: ParsingState,
): PassageMetadata {
    const metadata: PassageMetadata = {
        raw: {
            contents: rawMetadata,
            location: Location.create(
                state.textDocument.uri,
                rangeOf(
                    metadataIndex,
                    metadataIndex + rawMetadata.length,
                    state.textDocument,
                ),
            ),
        },
    };

    const subDocument = EmbeddedDocument.create(
        headerMetadataJSONUri,
        "json",
        rawMetadata,
        metadataIndex,
        state.textDocument,
    );
    const jsonDocument = parseJSON(subDocument.document);

    for (const kid of jsonDocument.root?.children ?? []) {
        if (kid.type === "property") {
            if (kid.valueNode?.type === "string") {
                if (kid.keyNode.value === "position") {
                    metadata.position = kid.valueNode.value;
                } else if (kid.keyNode.value === "size") {
                    metadata.size = kid.valueNode.value;
                }
            }
        }
    }

    state.callbacks.onEmbeddedDocument(subDocument);

    return metadata;
}

/**
 * Parse a passage header.
 *
 * @param header Text of the header line, without the leading "::" start token.
 * @param index Passage's location in the document, including the "::" token (zero-based index).
 * @param state Parsing state.
 * @returns Parsed passage object.
 */
function parsePassageHeader(
    header: string,
    index: number,
    state: ParsingState,
): Passage {
    let unparsedHeader = header;
    let name: string;
    let tags: Label[] | undefined;
    let emptyTagListPosition: Position | undefined;
    let metadata: PassageMetadata | undefined;
    const headerStartIndex = index + 2; // Index where the header string starts. The + 2 is for the leading "::"
    let parsingIndex = headerStartIndex; // Index where we're currently parsing.
    // Stop before an unescaped [ (for tags) or { (for metadata)
    let m = openMetaCharRegex.exec(unparsedHeader);
    if (m === null) {
        // Easy peasy: the header's just a passage name
        name = unparsedHeader;
        unparsedHeader = "";
    } else {
        name = unparsedHeader.substring(0, m.index);
        unparsedHeader = unparsedHeader.substring(m.index);
        parsingIndex += m.index;

        // Handle tags (which should come before any metadata)
        if (m[0] === "[") {
            // unparsedHeader starts with the tag list's `[`
            const tagList = findHeaderTagList(unparsedHeader);
            if (tagList?.end === undefined) {
                logDiagnosticFor(
                    DiagnosticCodes.IncorrectPassageTagFormat,
                    unparsedHeader,
                    parsingIndex,
                    state,
                );
                unparsedHeader = "";
            } else {
                // A repeated tag is one tag, at its first use, with a
                // reference at each use
                const tagsByContents = new Map<string, Label>();
                for (const rawTag of tagList.tags) {
                    const tagIndex = parsingIndex + rawTag.at;
                    const label: Label = {
                        contents: unescapeHeaderText(rawTag.text),
                        location: Location.create(
                            state.textDocument.uri,
                            rangeOf(
                                tagIndex,
                                tagIndex + rawTag.text.length,
                                state.textDocument,
                            ),
                        ),
                    };
                    if (!tagsByContents.has(label.contents))
                        tagsByContents.set(label.contents, label);
                    // Capture the tag as a symbol reference
                    state.callbacks.onSymbolReference({
                        ...label,
                        kind: TwineSymbolKind.Tag,
                    });
                }
                tags = [...tagsByContents.values()];
                if (tags.length === 0) {
                    emptyTagListPosition = state.textDocument.positionAt(
                        parsingIndex + tagList.open + 1,
                    );
                }
                // Skip the list and any whitespace after it
                unparsedHeader = unparsedHeader.substring(tagList.end);
                parsingIndex += tagList.end;
                m = openMetaCharRegex.exec(unparsedHeader); // Re-run to see if we have any trailing metadata
            }
        }

        if (m !== null && m[0] === "{") {
            const metaMatch = metadataRegex.exec(unparsedHeader);
            if (metaMatch === null) {
                logDiagnosticFor(
                    DiagnosticCodes.IncorrectPassageMetadataFormat,
                    unparsedHeader,
                    parsingIndex,
                    state,
                );
                unparsedHeader = "";
            } else {
                metadata = parseHeaderMetadata(
                    metaMatch[1],
                    parsingIndex + metaMatch.index,
                    state,
                );
                unparsedHeader = unparsedHeader.substring(metaMatch[0].length);
                parsingIndex += metaMatch[0].length;
            }
        }
    }

    // If there's any text remaining, it's after a tag or metadata section and isn't allowed
    if (unparsedHeader.trim().length > 0) {
        // Is there a tag section after the metadata?
        const misplacedTagMatch = tagListRegex.exec(unparsedHeader);
        if (misplacedTagMatch !== null) {
            logDiagnosticFor(
                DiagnosticCodes.PassageTagsAfterMetadata,
                misplacedTagMatch[0],
                parsingIndex + misplacedTagMatch.index,
                state,
            );
        } else {
            logDiagnosticFor(
                metadata !== undefined
                    ? DiagnosticCodes.PassageHeaderTextAfterMetadata
                    : DiagnosticCodes.PassageHeaderTextAfterTags,
                unparsedHeader,
                parsingIndex,
                state,
            );
        }
    }

    // If the name contains unescaped tag or block closing characters, flag them.
    // (No need to check for tag/block opening characters, as they'll be processed above.)
    closeMetaCharRegex.lastIndex = 0;
    for (const closeMatch of name.matchAll(closeMetaCharRegex)) {
        logDiagnosticFor(
            DiagnosticCodes.PassageNameWithClosingCharacter,
            closeMatch[0],
            headerStartIndex + closeMatch.index,
            state,
        );
    }

    name = name.trim();
    const tagNames = tags?.map((x) => x.contents);
    const nameIndex = headerStartIndex + header.indexOf(name);
    const location = Location.create(
        state.textDocument.uri,
        rangeOf(nameIndex, nameIndex + name.length, state.textDocument),
    );
    return {
        name: {
            contents: unescapeHeaderText(name).trim(),
            location: location,
        },
        scope: Range.create(location.range.start, location.range.end),
        isScript: tagNames?.includes("script") ?? false,
        isStylesheet: tagNames?.includes("stylesheet") ?? false,
        tags: tags,
        ...(emptyTagListPosition && { emptyTagListPosition }),
        metadata: metadata,
    };
}

/**
 * Parse the StoryTitle passage.
 * @param passageText Text of the StoryTitle passage.
 * @param textIndex Index in the document where the passage text begins (zero-based).
 * @param state Parsing state.
 */
function parseStoryTitlePassage(
    passageText: string,
    textIndex: number,
    state: ParsingState,
): void {
    const trimmedPassageText = passageText.trimEnd();
    state.callbacks.onStoryTitle(
        trimmedPassageText,
        rangeOf(
            textIndex,
            textIndex + trimmedPassageText.length,
            state.textDocument,
        ),
    );
}

/**
 * Parse a string in StoryData that names a passage or tag.
 *
 * @param node The string's JSON node.
 * @param passageText Text contents of the StoryData passage.
 * @param textIndex Index of the text contents in the document.
 * @param kind Kind of symbol that the string names.
 * @param state Parsing state.
 */
function parseStoryDataReference(
    { offset, length }: { offset: number; length: number },
    passageText: string,
    textIndex: number,
    kind: TwineSymbolKind.Passage | TwineSymbolKind.Tag,
    state: ParsingState,
): void {
    const source = passageText.slice(offset, offset + length);
    let contents: unknown;
    try {
        contents = JSON.parse(source);
    } catch {
        // The JSON parser puts up with unclosed and unquoted strings, but we
        // can't tell what they name
        return;
    }
    // Builders take an empty start as unset, and a tag can't be empty
    if (typeof contents !== "string" || contents === "") return;
    state.callbacks.onSymbolReference({
        contents,
        location: createLocationFor(
            source.slice(1, -1),
            textIndex + offset + 1,
            state.textDocument,
        ),
        kind,
        writtenIn: "json-string",
    });
}

/**
 * Parse the contents of a StoryData passage.
 *
 * @param passageText Text contents of the StoryData passage.
 * @param textIndex Index of the text contents in the document.
 * @param state Parsing state.
 * @returns New story data.
 */
function parseStoryDataPassage(
    passageText: string,
    textIndex: number,
    state: ParsingState,
): StoryData {
    const storyData: StoryData = {
        ifid: "",
    };

    const subDocument = EmbeddedDocument.create(
        storyDataJSONUri,
        "json",
        passageText,
        textIndex,
        state.textDocument,
    );
    const jsonDocument = parseJSON(subDocument.document);

    const storyFormat: StoryFormat = {
        format: "",
    };
    for (const kid of jsonDocument.root?.children ?? []) {
        if (kid.type === "property") {
            if (kid.valueNode?.type === "string") {
                if (kid.keyNode.value === "ifid") {
                    storyData.ifid = kid.valueNode.value;
                } else if (kid.keyNode.value === "format") {
                    storyFormat.format = kid.valueNode.value;
                } else if (kid.keyNode.value === "format-version") {
                    storyFormat.formatVersion = kid.valueNode.value;
                } else if (kid.keyNode.value === "start") {
                    storyData.start = kid.valueNode.value;
                    parseStoryDataReference(
                        kid.valueNode,
                        passageText,
                        textIndex,
                        TwineSymbolKind.Passage,
                        state,
                    );
                }
            } else if (
                kid.valueNode?.type === "number" &&
                kid.keyNode.value === "zoom"
            ) {
                storyData.zoom = kid.valueNode.value;
            } else if (
                kid.valueNode?.type === "object" &&
                kid.keyNode.value === "tag-colors"
            ) {
                storyData.tagColors = {};
                for (const prop of kid.valueNode.properties) {
                    parseStoryDataReference(
                        prop.keyNode,
                        passageText,
                        textIndex,
                        TwineSymbolKind.Tag,
                        state,
                    );
                    if (prop.valueNode?.type === "string") {
                        storyData.tagColors[prop.keyNode.value] =
                            prop.valueNode.value;
                    }
                }
            }
        }
    }

    // If we found a story format, copy it over to storyData
    if (storyFormat.format !== "") {
        storyData.storyFormat = storyFormat;
    }

    const trimmedPassageText = passageText.trimEnd();
    state.callbacks.onStoryData(
        storyData,
        rangeOf(
            textIndex,
            textIndex + trimmedPassageText.length,
            state.textDocument,
        ),
    );
    state.callbacks.onEmbeddedDocument(subDocument);

    return storyData;
}

/**
 * Parse the contents of a passage with the stylesheet tag.
 *
 * @param passageText Text contents of the stylesheet passage.
 * @param textIndex Index of the text contents in the document.
 * @param state Parsing state.
 */
function parseStylesheetPassage(
    passageText: string,
    textIndex: number,
    state: ParsingState,
): void {
    state.callbacks.onEmbeddedDocument(
        EmbeddedDocument.create(
            "stylesheet",
            "css",
            passageText,
            textIndex,
            state.textDocument,
        ),
    );
}

/**
 * Parse passage text.
 *
 * @param passage Information about the passage.
 * @param passageText Text of the passage.
 * @param textIndex Index in the document where the passage text begins (zero-based).
 * @param state Parsing state.
 */
function parsePassageText(
    passage: Passage,
    passageText: string,
    textIndex: number,
    state: ParsingState,
): void {
    if (passage.name.contents === "StoryTitle") {
        parseStoryTitlePassage(passageText, textIndex, state);
    } else if (passage.name.contents === "StoryData") {
        // Do nothing -- we parsed it before parsing any other passages
    } else if (passage.tags?.some((t) => t.contents === privatePassageTag)) {
        // Do nothing -- builders leave it out of the story
    } else if (passage.isStylesheet && !passage.isScript) {
        // Builders treat a passage that's both as a script
        if (state.storyFormatParser?.parseStylesheetPassage !== undefined) {
            state.storyFormatParser.parseStylesheetPassage(
                passageText,
                textIndex,
                state,
            );
        } else {
            parseStylesheetPassage(passageText, textIndex, state);
        }
    } else {
        state.storyFormatParser?.parsePassageText(
            passageText,
            textIndex,
            state,
        );
    }
}

/**
 * Find a passage's contents, set the passage's scope to include it, and (optionally) parse the contents.
 *
 * @param text Full text of the document.
 * @param passage Passage whose contents we should find and parse.
 * @param followingPassage The passage after the one to be processed, if any.
 * @param state Parsing state.
 */
function findAndParsePassageContents(
    text: string,
    passage: Passage,
    followingPassage: Passage | undefined,
    state: ParsingState,
): void {
    // Set the currently-being-parsed passage
    state.currentPassage = passage;
    // Find what diagnostics are disabled
    let unrecognizedCodes;
    [state.currentPassageDisabledDiagnostics, unrecognizedCodes] =
        disabledDiagnosticsFromPassageTagLabels(passage.tags ?? []);
    if (unrecognizedCodes) {
        for (const code of unrecognizedCodes) {
            logRawDiagnostic(
                createDiagnosticFromRange(
                    DiagnosticCodes.UnrecognizedDiagnosticCode,
                    code.location.range,
                ),
                state,
            );
        }
    }

    // Find the passage's contents
    const passageContentsStartIndex = state.textDocument.offsetAt({
        line: passage.name.location.range.start.line + 1,
        character: 0,
    });
    const passageContentsEndIndex =
        followingPassage !== undefined
            ? nextLineIndex(
                  text,
                  state.textDocument.offsetAt({
                      line: followingPassage.name.location.range.start.line - 1,
                      character: 0,
                  }),
              )
            : undefined;
    const passageText = text.substring(
        passageContentsStartIndex,
        passageContentsEndIndex,
    );

    // Update the passage's scope to encompass the contents, not counting
    // any ending \r or \n
    passage.scope = Range.create(
        {
            line: passage.name.location.range.start.line,
            character: 0,
        },
        state.textDocument.positionAt(
            passageContentsStartIndex +
                passageText.replace(/\r?\n$/g, "").length,
        ),
    );
    // Now that the scope's been updated, capture disabled diagnostics' ranges
    for (const code of state.currentPassageDisabledDiagnostics) {
        state.callbacks.onDisabledDiagnosticRange(code, passage.scope);
    }

    // Even if we're not to parse passage text, we call this function
    // since there are elements that we need to parse (like StoryTitle) regardless
    try {
        parsePassageText(
            passage,
            passageText,
            passageContentsStartIndex,
            state,
        );
    } catch (error) {
        // Keep a parser bug from affecting the file's other passages
        state.callbacks.onPassageException(error, passage);
    }

    // Unset the currently-being-parsed passage and disabled diagnostics
    state.currentPassage = undefined;
    state.currentPassageDisabledDiagnostics = undefined;
}

/**
 * Parse text from a Twee 3 document.
 * @param state Parsing state.
 */
function parseTwee3(state: ParsingState): void {
    const text = state.textDocument.getText();

    // Generate all passages
    const passages = [...text.matchAll(passageHeaderRegex)].map((m) =>
        parsePassageHeader(m[1], m.index, state),
    );

    // Call back on the passages, along with their contents.
    // This will cover every passage except the last one in the array.
    for (const [passage1, passage2] of pairwise(passages)) {
        findAndParsePassageContents(text, passage1, passage2, state);
        state.callbacks.onPassage(passage1);
        state.callbacks.onFoldingRange(passage1.scope);
    }

    // Handle the final passage, if any
    const lastPassage = passages.at(-1);
    if (lastPassage !== undefined) {
        findAndParsePassageContents(text, lastPassage, undefined, state);
        state.callbacks.onPassage(lastPassage);
        state.callbacks.onFoldingRange(lastPassage.scope);
    }
}

/**
 * Parse a Twee 3 document.
 *
 * Passage content parsing is optional so that documents can be quickly parsed
 * to build an initial index of passage names. Even if passage content parsing
 * is skipped, though, the StoryTitle and StoryData passages are still parsed.
 *
 * @param textDocument Document to parse.
 * @param callbacks Parser event callbacks.
 * @param parseLevel What level of parsing to do.
 * @param storyFormat Previous story format (if any) to use in parsing.
 * @param getParser Function to get a story-format-specific parser.
 */
export function parse(
    textDocument: TextDocument,
    callbacks: ParserCallbacks,
    parseLevel: ParseLevel,
    storyFormat: StoryFormat | undefined,
    getParser: (
        format: StoryFormat | undefined,
    ) => StoryFormatParser | undefined,
): void {
    const state: ParsingState = {
        textDocument: textDocument,
        parseLevel: parseLevel,
        storyFormatParser: undefined, // No story format parser to begin with
        callbacks: callbacks,
    };

    // Before anything else, see if we've got a story data passage, as,
    // if that changes the story format, it changes how we parse passages
    const docText = textDocument.getText();
    for (const storyDataMatch of docText.matchAll(
        /^::\s*StoryData\b.*?\r?\n/gm,
    )) {
        if (storyDataMatch !== null) {
            const contentStartIndex =
                storyDataMatch.index + storyDataMatch[0].length;

            // Get the StoryData passage contents, which run to the next passage or at the end
            const nextPassageRegex = /^::/gm;
            nextPassageRegex.lastIndex = contentStartIndex;
            const nextPassageMatch = nextPassageRegex.exec(docText);
            let nextPassageIndex = nextPassageMatch?.index;
            if (nextPassageIndex !== undefined) {
                nextPassageIndex--;
            }
            const storyDataText = docText.slice(
                contentStartIndex,
                nextPassageIndex,
            );

            const storyData = parseStoryDataPassage(
                storyDataText,
                contentStartIndex,
                state,
            );
            storyFormat = storyData.storyFormat;
        }
    }
    // In fact, if we're only to parse story data, we can return
    if (parseLevel === ParseLevel.StoryData) return;

    state.storyFormat = storyFormat;

    state.storyFormatParser = getParser(storyFormat);

    parseTwee3(state);
}

/**
 * Parse a local `.js` file whose contents are in the story's scope.
 *
 * Nothing is parsed unless the parse level is the full one and the story
 * format has a JavaScript parser.
 *
 * @param textDocument Script file to parse.
 * @param callbacks Parser event callbacks.
 * @param parseLevel What level of parsing to do.
 * @param storyFormat Story format to use in parsing.
 * @param getParser Function to get a story-format-specific parser.
 */
export function parseScriptFile(
    textDocument: TextDocument,
    callbacks: ParserCallbacks,
    parseLevel: ParseLevel,
    storyFormat: StoryFormat | undefined,
    getParser: (
        format: StoryFormat | undefined,
    ) => StoryFormatParser | undefined,
): void {
    const parser = getParser(storyFormat);
    if (parseLevel !== ParseLevel.Full || parser === undefined) return;

    // Treate it as the body of a `script` passage that starts at offset 0
    const text = textDocument.getText();
    const end = textDocument.positionAt(text.length);
    const state: ParsingState = {
        textDocument,
        parseLevel,
        storyFormat,
        storyFormatParser: parser,
        callbacks,
        isWholeFile: true,
        currentPassage: {
            name: {
                contents: "script",
                location: {
                    uri: textDocument.uri,
                    range: Range.create(0, 0, 0, 0),
                },
            },
            scope: Range.create(0, 0, end.line, end.character),
            isScript: true, // Gonna fake the funk!
            isStylesheet: false,
        },
    };
    parser.parsePassageText(text, 0, state);
}
