import {
    CompletionItem,
    CompletionItemKind,
    CompletionList,
    InsertTextFormat,
    Range,
    TextEdit,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { ProjectIndex } from "./project-index";
import { ShapeSources } from "./shape-sources";
import { rangeOf } from "./utilities";

/**
 * Groups of completions a list sorts ahead of each other in order.
 * Inside a group the client sorts by label unless the list keeps its
 * order.
 */
const sortTiers = ["closing-tag", "keyword", "other"] as const;
/**
 * A group of completions a list sorts ahead of the next.
 */
export type SortTier = (typeof sortTiers)[number];

/**
 * A completion offered by a generator.
 */
export interface CompletionCandidate {
    label: string;
    kind?: CompletionItemKind;
    /**
     * Sorting group the candidate belongs to.
     */
    sortTier?: SortTier;
    /**
     * Edit that replaces its own range, such as a container macro's snippet.
     */
    textEdit?: TextEdit;
    /**
     * Text that replaces the list's edit range, if not the label.
     */
    textEditText?: string;
    insertTextFormat?: InsertTextFormat;
    filterText?: string;
}

/**
 * A generator's completions and any defaults its items share.
 */
export interface GeneratedCompletions {
    candidates: CompletionCandidate[];
    /**
     * Range the candidates replace, unless they have their own edit.
     */
    editRange?: Range;
    /**
     * Format of the candidates' text, unless they set their own.
     */
    insertTextFormat?: InsertTextFormat;
    /**
     * True if the candidates sort in the group order given and inside
     * their tier rather than by label.
     */
    keepOrder?: boolean;
}

/**
 * Build a completion list.
 *
 * Later candidates with the same label as an earlier one are dropped.
 * Candidates sort by tier, then by label or in the order given. The list
 * sets sortText only where the label alone wouldn't give that order.
 *
 * @param generated Generated completions.
 * @returns The completion list.
 */
export function buildCompletionList(
    generated: GeneratedCompletions,
): CompletionList {
    const seenLabels = new Set<string>();
    const kept: CompletionCandidate[] = [];
    for (const candidate of generated.candidates) {
        if (seenLabels.has(candidate.label)) continue;
        seenLabels.add(candidate.label);
        kept.push(candidate);
    }
    const tierOf = (c: CompletionCandidate) =>
        sortTiers.indexOf(c.sortTier ?? "other");
    const mixesTiers = new Set(kept.map(tierOf)).size > 1;
    // Zero-pad tiers and ositions so's the client's string sort keeps
    // the order
    const tierWidth = String(sortTiers.length - 1).length;
    const width = String(kept.length).length;
    const items = kept.map((candidate, i) => {
        const item: CompletionItem & Pick<CompletionCandidate, "sortTier"> = {
            ...candidate,
        };
        delete item.sortTier;
        if (candidate.textEdit === undefined)
            item.textEditText ??= candidate.label;
        const key = generated.keepOrder
            ? String(i).padStart(width, "0")
            : undefined;
        if (mixesTiers) {
            const tier = String(tierOf(candidate)).padStart(tierWidth, "0");
            item.sortText = `${tier}${key ?? candidate.label}`;
        } else if (key !== undefined) item.sortText = key;
        return item;
    });
    const completionList = CompletionList.create(items);
    if (
        generated.editRange !== undefined ||
        generated.insertTextFormat !== undefined
    ) {
        completionList.itemDefaults = {};
        if (generated.editRange !== undefined)
            completionList.itemDefaults.editRange = generated.editRange;
        if (generated.insertTextFormat !== undefined)
            completionList.itemDefaults.insertTextFormat =
                generated.insertTextFormat;
    }
    return completionList;
}

/**
 * Are two ranges the same?
 *
 * @param a One range, if any.
 * @param b The other range, if any.
 * @returns True if both are missing or they cover the same text.
 */
function sameRange(a: Range | undefined, b: Range | undefined): boolean {
    if (a === undefined || b === undefined) return a === b;
    return (
        a.start.line === b.start.line &&
        a.start.character === b.start.character &&
        a.end.line === b.end.line &&
        a.end.character === b.end.character
    );
}

/**
 * Join two generators' completions into one list, which takes the first's
 * defaults. A candidate from the second whose list has a different edit
 * range or text format gets its own. A list w/no format is handled as plain
 * text.
 *
 * @param first Completions whose defaults the list takes.
 * @param second Completions that follow them.
 * @returns The joined completions, or null if both are null.
 */
export function joinCompletions(
    first: GeneratedCompletions | null,
    second: GeneratedCompletions | null,
): GeneratedCompletions | null {
    if (first === null) return second;
    if (second === null) return first;
    const differentRange = !sameRange(first.editRange, second.editRange);
    const formatOf = (generated: GeneratedCompletions) =>
        generated.insertTextFormat ?? InsertTextFormat.PlainText;
    const differentFormat = formatOf(first) !== formatOf(second);
    // The merged list keeps the order given only if both individual ones do
    return {
        ...first,
        keepOrder: first.keepOrder === true && second.keepOrder === true,
        candidates: [
            ...first.candidates,
            ...second.candidates.map((c) => {
                const candidate: CompletionCandidate = { ...c };
                if (
                    differentRange &&
                    candidate.textEdit === undefined &&
                    second.editRange !== undefined
                ) {
                    candidate.textEdit = TextEdit.replace(
                        second.editRange,
                        candidate.textEditText ?? candidate.label,
                    );
                    delete candidate.textEditText;
                }
                if (differentFormat)
                    candidate.insertTextFormat ??= formatOf(second);
                return candidate;
            }),
        ],
    };
}

/**
 * Generate completions for the project's passage names.
 *
 * A name whose inserted text differs from it, such as a quoted or escaped
 * name, gets its own edit that's filtered by that text.
 *
 * @param editRange Range the names replace.
 * @param index Project index.
 * @param toInsertText Converts a passage name to the text to insert.
 * @returns Completions, which are empty if the project has no passages.
 */
export function passageNameCompletions(
    editRange: Range,
    index: ProjectIndex,
    toInsertText: (name: string) => string = (name) => name,
): GeneratedCompletions {
    return {
        candidates: index.getPassageNames().map((name) => {
            const candidate: CompletionCandidate = {
                label: name,
                kind: CompletionItemKind.Class,
            };
            const newText = toInsertText(name);
            if (newText !== name) {
                candidate.textEdit = TextEdit.replace(editRange, newText);
                // Editors filter by the text in the edit range
                candidate.filterText = newText;
            }
            return candidate;
        }),
        editRange,
    };
}

/**
 * A path as the project index records it (such as `$x.y`) ending at the
 * completion position.
 */
export interface IndexedPath {
    /**
     * The path's text.
     */
    text: string;
    /**
     * Document offset where the path ends: the completion position.
     */
    end: number;
    /**
     * Document offset where the identifier the position is in ends.
     */
    identifierEnd: number;
    /**
     * Document offset where the path's last name starts, if the name's
     * length in the document isn't its length in the path's text.
     */
    lastNameStart?: number;
}

/**
 * How a story format's index records variables and properties.
 */
export interface IndexedPathOptions {
    /**
     * Symbol kinds of variable references, set or not.
     */
    variableKinds: readonly number[];
    /**
     * Symbol kinds of property references, set or not.
     */
    propertyKinds: readonly number[];
    /**
     * Symbol kind for the shape taken on by an `Object.assign` target.
     */
    objectAssignTargetKind: number;
    /**
     * Variables the index doesn't record, such as a widget's special
     * variables.
     */
    extraVariables?: readonly string[];
    /**
     * True if variables' labels leave out their sigil, as when a state root
     * stands in for it.
     */
    labelsOmitSigil?: boolean;
}

/**
 * Generate completions for variables and properties from the project
 * index: a variable for a path's first segment, and a property for each
 * segment after that.
 *
 * The completions are the references, set or not, that start with the path
 * and have as many segments, labeled with their last segment. A completion
 * replaces the path's last segment through the end of the identifier the
 * position is in.
 *
 * @param document Document in which to generate the completions.
 * @param path The path.
 * @param index Project index.
 * @param options How the index records variables and properties.
 * @returns Completions, whose list may be empty.
 */
export function generateIndexedPathCompletions(
    document: TextDocument,
    path: IndexedPath,
    index: ProjectIndex,
    {
        variableKinds,
        propertyKinds,
        objectAssignTargetKind,
        extraVariables = [],
        labelsOmitSigil = false,
    }: IndexedPathOptions,
): GeneratedCompletions {
    const cursor = path.end;
    const segmentCount = path.text.split(".").length;
    const isVariable = segmentCount === 1;
    const labelOf = (contents: string): string => {
        const last = contents.slice(contents.lastIndexOf(".") + 1);
        return isVariable && labelsOmitSigil ? last.slice(1) : last;
    };
    // The indexer can record the half-typed name at the cursor as a
    // reference, so offer a name only if it's referenced anywhere else
    const isReferencedAwayFromCursor = (
        locations: readonly { uri: string; range: Range }[],
    ): boolean =>
        locations.some(
            (loc) =>
                loc.uri !== document.uri ||
                cursor <= document.offsetAt(loc.range.start) ||
                document.offsetAt(loc.range.end) < cursor,
        );

    const kind = isVariable
        ? CompletionItemKind.Variable
        : CompletionItemKind.Property;
    // A property is also offered from the same place beneath its path's
    // shape sources
    const shapePaths = isVariable
        ? new Set([path.text])
        : new ShapeSources(
              index.getProjectReferences([
                  ...variableKinds,
                  ...propertyKinds,
                  objectAssignTargetKind,
              ]),
          ).follow(path.text).paths;
    const isChildOfAShapePath = (contents: string): boolean => {
        const segments = contents.split(".").length;
        return [...shapePaths].some(
            (shapePath) =>
                contents.startsWith(shapePath) &&
                segments === shapePath.split(".").length,
        );
    };
    const names = index
        .getProjectReferences(isVariable ? variableKinds : propertyKinds)
        .filter(
            (ref) =>
                isChildOfAShapePath(ref.contents) &&
                isReferencedAwayFromCursor(ref.locations),
        )
        .map((ref) => ref.contents);
    if (isVariable)
        names.push(...extraVariables.filter((v) => v.startsWith(path.text)));
    // A name can come both directly and through a shape source
    const labels = new Set(names.map(labelOf));
    return {
        candidates: [...labels].map((label) => ({ label, kind })),
        editRange: rangeOf(
            path.lastNameStart ?? cursor - labelOf(path.text).length,
            path.identifierEnd,
            document,
        ),
    };
}
