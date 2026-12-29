import { v4 } from "uuid";
import {
    CompletionItem,
    CompletionItemKind,
    CompletionList,
    InsertTextFormat,
    Position,
    Range,
    TextEdit,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import {
    diagnosticCodeSet,
    escapeHeaderTag,
    findHeaderTagList,
    privatePassageTag,
} from "@tt3/shared";
import {
    CompletionCandidate,
    GeneratedCompletions,
    buildCompletionList,
    passageNameCompletions,
} from "./completion-list";
import {
    EmbeddedDocument,
    doComplete,
    parseJSON,
    storyDataJSONUri,
    updateEmbeddedDocument,
} from "./embedded-languages";
import { twineLinkTargetAt } from "./parser";
import { getStoryFormatParser } from "./passage-text-parsers";
import { Passage, ProjectIndex } from "./project-index";
import { containingRange, positionInRange, rangeOf } from "./utilities";
import type { StoryFormatParser } from "./passage-text-parsers/types";

/**
 * Create a string completion.
 *
 * A string completion is a label that will replace the entire string in the
 * document, including quote marks. The label's inserted as written as a
 * JSON string.
 *
 * @param label Completion label.
 * @param range Range to be replaced in the document.
 * @param kind Completion item's kind.
 * @param documentation Documentation about the completion item.
 * @returns Completion item.
 */
function createStringCompletion(
    label: string,
    range: Range,
    kind?: CompletionItemKind,
    documentation?: string,
): CompletionItem {
    const newText = JSON.stringify(label);
    const item = {
        label: newText,
        kind: kind,
        documentation: documentation,
        insertTextFormat: InsertTextFormat.PlainText,
        textEdit: {
            range: range,
            newText: newText,
        },
    };
    return item;
}

/**
 * Create an array of string completion items from labels.
 *
 * @param labels Labels for the completion items.
 * @param range Range to be replaced in the document.
 * @param kind Completion items' kind.
 * @param documentation Documentation about the completion item.
 * @returns Completion items.
 */
function createStringCompletions(
    labels: readonly string[],
    range: Range,
    kind?: CompletionItemKind,
    documentation?: string,
): CompletionItem[] {
    const completions: CompletionItem[] = [];

    for (const label of labels) {
        completions.push(
            createStringCompletion(label, range, kind, documentation),
        );
    }

    return completions;
}

/**
 * Find completion items inside a Story Data passage.
 *
 * @param embeddedDocument Embedded document.
 * @param jsonDocument Embedded document as a parsed JSON document.
 * @param offset Cursor offset into the embedded document.
 * @param index Project index.
 * @returns Completion items.
 */
function generateStoryDataCompletions(
    embeddedDocument: EmbeddedDocument,
    offset: number,
    index: ProjectIndex,
): CompletionItem[] {
    const completions: CompletionItem[] = [];

    const jsonDocument = parseJSON(embeddedDocument.document);
    const node = jsonDocument.getNodeFromOffset(offset);
    if (node?.parent?.type === "property") {
        const nodeRange = rangeOf(
            node.offset,
            node.offset + node.length,
            embeddedDocument.document,
        );

        // A new IFID value
        if (node.parent.keyNode.value === "ifid") {
            completions.push(
                createStringCompletion(
                    v4().toUpperCase(),
                    nodeRange,
                    CompletionItemKind.Text,
                    "Newly-generated IFID",
                ),
            );
        }

        // Story formats
        if (node.parent.keyNode.value === "format") {
            completions.push(
                ...createStringCompletions(
                    "Chapbook|Harlowe|SugarCube".split("|"),
                    nodeRange,
                    CompletionItemKind.Text,
                ),
            );
        }

        // Start
        if (node.parent.keyNode.value === "start") {
            completions.push(
                ...createStringCompletions(
                    index.getPassageNames(),
                    nodeRange,
                    CompletionItemKind.Class,
                ),
            );
        }

        // A color value in the tag-colors property
        if (
            node.parent.parent?.parent?.type === "property" &&
            node.parent.parent.parent.keyNode.value === "tag-colors"
        ) {
            completions.push(
                ...createStringCompletions(
                    "gray|red|orange|yellow|green|blue|purple".split("|"),
                    nodeRange,
                    CompletionItemKind.Color,
                ),
            );
        }
    }

    return completions;
}

/**
 * Remove item defaults from a completion list.
 *
 * Not all clients support completion item defaults. For those, add the default
 * values to each completion item that doesn't set its own, as an item's own
 * values override the defaults. An item's `textEditText` becomes its edit's
 * text.
 *
 * @param completionList Completion list with item defaults.
 * @returns List with the defaults added to completion items that don't set their own.
 */
function removeCompletionListItemDefaults(
    completionList: CompletionList,
): CompletionList {
    const insertTextFormat = completionList.itemDefaults?.insertTextFormat;
    const editRange = completionList.itemDefaults?.editRange;
    // An item's own values override the list's defaults
    completionList.items = completionList.items.map((item) => {
        item.insertTextFormat ??= insertTextFormat;
        if (
            item.textEdit === undefined &&
            editRange !== undefined &&
            Range.is(editRange)
        ) {
            item.textEdit = TextEdit.replace(
                editRange,
                item.textEditText ?? item.label,
            );
            item.textEditText = undefined;
        }
        return item;
    });
    completionList.itemDefaults = undefined;
    return completionList;
}

/**
 * Generate completions for an embedded document.
 *
 * @param embeddedDocument Embedded document.
 * @param document Document to generate completions for.
 * @param position Where to generate the completions.
 * @param index Twine project index.
 * @param doCompleteFn: Embedded document doComplete function.
 * @returns Completion list, or null if no completions.
 */
async function generateEmbeddedDocumentCompletions(
    embeddedDocument: EmbeddedDocument,
    document: TextDocument,
    position: Position,
    index: ProjectIndex,
    doCompleteFn: typeof doComplete,
): Promise<CompletionList | null> {
    const completionOffset = document.offsetAt(position);

    // Some clients (looking at you, VS Code) ask for completions before
    // the change propagates to the server, leaving the embedded document
    // out of sync with the parent, so make sure to update it if needed
    embeddedDocument = updateEmbeddedDocument(embeddedDocument, document);

    const embeddedDocOffset = document.offsetAt(embeddedDocument.range.start);
    const completions =
        (await doCompleteFn(document, embeddedDocument, completionOffset)) ||
        CompletionList.create([], false);

    // Adjust the completion items for StoryData
    if (embeddedDocument.document.uri === storyDataJSONUri) {
        // If one of the completion items is the IFID property, generate a
        // new IFID value to go with it
        const ifidItem = completions.items.find(
            (item) => item.insertText === '"ifid": "$1"',
        );
        if (ifidItem !== undefined) {
            ifidItem.insertText = `"ifid": "${v4().toUpperCase()}"$1`;
            if (ifidItem.textEdit?.newText !== undefined) {
                ifidItem.textEdit.newText = ifidItem.insertText;
            }
        }

        completions.items.push(
            ...generateStoryDataCompletions(
                embeddedDocument,
                completionOffset - embeddedDocOffset,
                index,
            ),
        );
    }

    // The completions's positions are relative to the sub-document, so we need
    // to adjust those to be relative to the parent document
    if (completions !== null) {
        for (const item of completions.items) {
            if (item.textEdit !== undefined && "range" in item.textEdit) {
                item.textEdit.range = containingRange(
                    embeddedDocument.document,
                    item.textEdit.range,
                    document,
                    embeddedDocOffset,
                );
            }
        }
    }

    return completions;
}

/**
 * Generate Twine link completions if possible.
 *
 * @param document Document to generate completions for.
 * @param completionOffset Offset into the document where to generate the completions.
 * @param index Twine project index.
 * @param parser The story format's parser, if any.
 * @returns Completions, or undefined if no Twine link completions are possible.
 */
function generateTwineLinkCompletions(
    document: TextDocument,
    completionOffset: number,
    index: ProjectIndex,
    parser: StoryFormatParser | undefined,
): GeneratedCompletions | undefined {
    // The story format reads its own links
    if (parser?.completesLinks) return undefined;
    const target = twineLinkTargetAt(document.getText(), completionOffset);
    if (target === undefined) return undefined;

    return {
        ...passageNameCompletions(
            rangeOf(target.start, target.end, document),
            index,
        ),
        insertTextFormat: InsertTextFormat.PlainText,
    };
}

/**
 * Generate passage name completions in a passage header's name if possible.
 *
 * @param document Document to generate completions for.
 * @param position Where to generate the completions.
 * @param index Twine project index.
 * @param specialPassageNames The story format's special passage names.
 * @returns Completion, or undefined if the position isn't in a header's name.
 */
function generateSpecialPassageNameCompletions(
    document: TextDocument,
    position: Position,
    index: ProjectIndex,
    specialPassageNames: readonly string[],
): GeneratedCompletions | undefined {
    const passage = index.getPassageAt(document.uri, position);
    if (passage === undefined) return;
    const nameRange = passage.name.location.range;
    if (
        nameRange.start.line !== position.line ||
        position.character < nameRange.start.character ||
        position.character > nameRange.end.character
    )
        return;

    // Don't offer a name that another passage already has
    const isThisPassage = (other: Passage) =>
        other.name.location.uri === passage.name.location.uri &&
        other.name.location.range.start.line === nameRange.start.line &&
        other.name.location.range.start.character === nameRange.start.character;
    const names = specialPassageNames.filter((name) =>
        index.getPassage(name).every(isThisPassage),
    );
    if (names.length === 0) return;

    return {
        candidates: names.map((name) => {
            return { label: name, kind: CompletionItemKind.Class };
        }),
        editRange: nameRange,
        insertTextFormat: InsertTextFormat.PlainText,
    };
}

/**
 * Generate Twine passage tag completions if possible.
 *
 * @param document Document to generate completions for.
 * @param position Where to generate the completions.
 * @param index Twine project index.
 * @param specialPassageTags The story format's special passage tags.
 * @returns Completions, or undefined if no tag completions are possible.
 */
function generatePassageTagCompletions(
    document: TextDocument,
    position: Position,
    index: ProjectIndex,
    specialPassageTags: readonly string[],
): GeneratedCompletions | undefined {
    // We will only have tag completions if the position is on the same line
    // as the passage's name and also after its name
    const passage = index.getPassageAt(document.uri, position);
    if (
        passage === undefined ||
        passage.name.location.range.start.line !== position.line ||
        passage.name.location.range.end.character >= position.character
    )
        return;

    // Follow the parser's header structure (`parsePassageHeader`): after the
    // name, the first unescaped [ or { decides whether there's a tag list,
    // and the list runs to the next unescaped ]. A [ or ] inside metadata
    // isn't part of it, and a { inside the list is part of a tag.
    const completionOffset = document.offsetAt(position);
    const text = document.getText();

    const nameEndOffset = document.offsetAt(passage.name.location.range.end);
    const lineBreak = text.slice(nameEndOffset).search(/[\r\n]/);
    const lineEndOffset =
        lineBreak === -1 ? text.length : nameEndOffset + lineBreak;
    const afterName = text.slice(nameEndOffset, lineEndOffset);
    const tagList = findHeaderTagList(afterName);
    if (tagList === undefined) return;
    const bracketOffset = nameEndOffset + tagList.open;
    if (completionOffset <= bracketOffset) return;
    const tagListEndOffset =
        tagList.close === undefined
            ? lineEndOffset
            : nameEndOffset + tagList.close;
    if (completionOffset > tagListEndOffset) return;

    // Tags are separated by whitespace
    const beforeCursor = text.slice(bracketOffset + 1, completionOffset);
    const lastWhitespace = beforeCursor.search(/\s\S*$/);
    // beforeCursor starts one past the [; the tag starts one past the whitespace
    let tagBeginOffset =
        lastWhitespace === -1
            ? bracketOffset + 1
            : bracketOffset + 1 + lastWhitespace + 1;
    const afterCursor = text.slice(completionOffset, tagListEndOffset);
    const nextWhitespace = afterCursor.search(/\s/);
    let tagEndOffset =
        nextWhitespace === -1
            ? tagListEndOffset
            : completionOffset + nextWhitespace;
    // A comma in the tag being typed separates `tt3-disable` codes
    const lastComma = text
        .slice(tagBeginOffset, completionOffset)
        .lastIndexOf(",");
    const commaOffset =
        lastComma === -1 ? undefined : tagBeginOffset + lastComma;

    let tags: Set<string>;
    // If the tag `tt3-disable` is before the current one, we need to suggest diagnostics
    if (/tt3-disable\s+$/.test(text.slice(bracketOffset, tagBeginOffset))) {
        tags = new Set<string>(diagnosticCodeSet);
        if (commaOffset !== undefined) {
            // Codes before the comma are already present; the one after it
            // is the one being completed
            for (const code of text
                .slice(tagBeginOffset, commaOffset)
                .split(",")) {
                tags.delete(code);
            }
            tagBeginOffset = commaOffset + 1;
            if (tagEndOffset < tagBeginOffset) {
                tagEndOffset = tagBeginOffset;
            }
        }
    } else {
        tags = new Set<string>([
            ...index.getAllPassageTags(),
            ...specialPassageTags,
        ]);
        // Remove any current passage tags from the list
        if (passage.tags) {
            for (const t of passage.tags) {
                tags.delete(t.contents);
            }
        }
    }
    return {
        candidates: [...tags].map((t) => {
            const candidate: CompletionCandidate = {
                label: t,
                kind: CompletionItemKind.Text,
            };
            const escaped = escapeHeaderTag(t);
            if (escaped !== t) {
                candidate.textEditText = escaped;
                // Editors filter by the text in the edit range
                candidate.filterText = escaped;
            }
            return candidate;
        }),
        editRange: rangeOf(tagBeginOffset, tagEndOffset, document),
        insertTextFormat: InsertTextFormat.PlainText,
    };
}

/**
 * Interface for external functions used by generateCompletions()
 */
export interface CompletionGenerationAPI {
    embeddedDocumentDoComplete: typeof doComplete;
    getStoryFormatParser: typeof getStoryFormatParser;
}

const defaultCompletionGenerationAPI: CompletionGenerationAPI = {
    embeddedDocumentDoComplete: doComplete,
    getStoryFormatParser: getStoryFormatParser,
};

/**
 * Generate completions for a document.
 *
 * @param document Document to generate completions for.
 * @param position Where to generate the completions.
 * @param index Twine project index.
 * @param hasCompletionListItemDefaults Whether the client supports CompletionList.itemDefaults.
 * @param api API for completion generation.
 * @returns Completion list, or null if no completions.
 */
export async function generateCompletions(
    document: TextDocument,
    position: Position,
    index: ProjectIndex,
    hasCompletionListItemDefaults: boolean,
    api: CompletionGenerationAPI = defaultCompletionGenerationAPI,
): Promise<CompletionList | null> {
    const storyFormat = index.getStoryData()?.storyFormat;
    const parser =
        storyFormat !== undefined
            ? api.getStoryFormatParser(storyFormat)
            : undefined;

    // Fit a completion list to what the client supports
    const forClient = (list: CompletionList) =>
        hasCompletionListItemDefaults
            ? list
            : removeCompletionListItemDefaults(list);

    // Script files have no Twee in them, so only the story format completes there
    if (index.isScriptFile(document.uri)) {
        const completionList =
            parser?.generateScriptFileCompletions?.(
                document,
                position,
                index,
            ) ?? null;
        return completionList === null ? null : forClient(completionList);
    }

    const completionOffset = document.offsetAt(position);
    let passageDocument: EmbeddedDocument | undefined;
    const deferredEmbeddedDocuments: EmbeddedDocument[] = [];

    // Embedded documents get to create their own completions
    for (const embeddedDocument of index.getEmbeddedDocuments(document.uri) ||
        []) {
        if (positionInRange(position, embeddedDocument.range)) {
            // If the document corresponds to an entire passage, wait to form completions
            // from it until after everything else has had its chance. If it's deferred to
            // story formats to handle, add it to the list of deferred embedded documents.
            if (embeddedDocument.isPassage) {
                passageDocument = embeddedDocument;
            } else if (embeddedDocument.deferToStoryFormat) {
                deferredEmbeddedDocuments.push(embeddedDocument);
            } else {
                return await generateEmbeddedDocumentCompletions(
                    embeddedDocument,
                    document,
                    position,
                    index,
                    api.embeddedDocumentDoComplete,
                );
            }
        }
    }

    // Builders leave a private passage's text out of the story, so only its
    // header has completions
    const passage = index.getPassageAt(document.uri, position);
    if (
        passage !== undefined &&
        passage.name.location.range.start.line !== position.line &&
        passage.tags?.some((t) => t.contents === privatePassageTag)
    ) {
        return null;
    }

    // Check for built-in completions first: a Twine link, a passage header's
    // name, or a passage's tags
    const specialPassageNames = parser?.getSpecialPassageNames?.(index) ?? [];
    const generated =
        generateTwineLinkCompletions(
            document,
            completionOffset,
            index,
            parser,
        ) ??
        (specialPassageNames.length > 0
            ? generateSpecialPassageNameCompletions(
                  document,
                  position,
                  index,
                  specialPassageNames,
              )
            : undefined) ??
        generatePassageTagCompletions(
            document,
            position,
            index,
            parser?.getSpecialPassageTags?.(index) ?? [],
        );
    if (generated !== undefined) {
        return forClient(buildCompletionList(generated));
    }

    // If there's a story format, let its parser provide optional completions
    if (parser !== undefined) {
        const completionList = parser.generateCompletions(
            document,
            position,
            deferredEmbeddedDocuments,
            index,
        );
        if (completionList !== null) return forClient(completionList);
    }

    // Finally, let any passage-wide document produce completions
    if (passageDocument !== undefined) {
        return await generateEmbeddedDocumentCompletions(
            passageDocument,
            document,
            position,
            index,
            api.embeddedDocumentDoComplete,
        );
    }

    return null;
}
