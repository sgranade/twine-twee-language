import {
    CompletionList,
    CompletionItemKind,
    InsertTextFormat,
    Position,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import {
    CompletionCandidate,
    GeneratedCompletions,
    buildCompletionList,
    generateIndexedPathCompletions,
    joinCompletions,
} from "../../completion-list";
import { EmbeddedDocument } from "../../embedded-languages";
import { ProjectIndex } from "../../project-index";
import { escapeStringText, rangeOf } from "../../utilities";
import {
    ArgumentText,
    CompletionSite,
    ExpressionSpot,
    Path,
    ValueSite,
    classifyCompletionContext,
} from "./chapbook-completion-context";
import { getChapbookDefinitions } from "./chapbook-parser";
import {
    ArgumentRequirement,
    ChapbookFunctionInfo,
    ChapbookParserAPI,
    ChapbookSymbol,
    InsertProperty,
    OChapbookSymbolKind,
    ValueType,
} from "./types";

/**
 * Generate completions for variables and properties.
 *
 * @param document Document in which to generate the completions.
 * @param path The path ending at the completion position.
 * @param spot Whether the position is in a string in the expression.
 * @param index Project index.
 * @returns Completions, or null if the position is in a string.
 */
function generateVariableAndPropertyCompletions(
    document: TextDocument,
    path: Path,
    spot: ExpressionSpot,
    index: ProjectIndex,
): GeneratedCompletions | null {
    // A string holds text, not code
    if (spot === "string") return null;

    return generateIndexedPathCompletions(document, path, index, {
        variableKinds: [
            OChapbookSymbolKind.VariableSet,
            OChapbookSymbolKind.Variable,
        ],
        propertyKinds: [
            OChapbookSymbolKind.PropertySet,
            OChapbookSymbolKind.Property,
        ],
        objectAssignTargetKind: OChapbookSymbolKind.ObjectAssignTarget,
    });
}

/**
 * Generate completions for a value that's a modifier's or insert's argument
 * or an insert property's value, by the type of value it takes.
 *
 * @param document Document in which to generate the completions.
 * @param type Type of value it takes, if known.
 * @param site The value's site.
 * @param index Project index.
 * @returns Completions, or null if the type has none.
 */
function generateValueCompletions(
    document: TextDocument,
    type: ValueType | undefined,
    site: ValueSite,
    index: ProjectIndex,
): GeneratedCompletions | null {
    if (type === ValueType.passage || type === ValueType.urlOrPassage) {
        return generatePassageCompletions(document, site.argument, index);
    } else if (type === ValueType.expression) {
        return generateVariableAndPropertyCompletions(
            document,
            site.path,
            site.in,
            index,
        );
    }
    return null;
}
/**
 * Generate completions for a Chapbook [modifier].
 *
 * @param document Document in which to generate the completions.
 * @param site The position's site in the modifier.
 * @param modifiers Known modifiers.
 * @param index Project index.
 * @returns Completions list.
 */
function generateModifierCompletions(
    document: TextDocument,
    site: Extract<
        CompletionSite,
        { kind: "modifier-name" } | { kind: "modifier-argument" }
    >,
    modifiers: readonly ChapbookFunctionInfo[],
    index: ProjectIndex,
): GeneratedCompletions | null {
    if (site.kind === "modifier-argument") {
        // Create argument completions, if any
        const modifier = site.modifier;
        const type = modifier.firstArgument?.type;
        if (
            type === ValueType.passage ||
            type === ValueType.urlOrPassage ||
            type === ValueType.expression
        ) {
            return generateValueCompletions(document, type, site, index);
        }
        if (modifier.firstArgument?.required === ArgumentRequirement.required) {
            const label = modifier.name ?? modifier.match.source;
            const textEditText = `${label} ${placeholderWithTabStop(modifier.firstArgument.placeholder ?? "arg", 1)}`;
            return {
                candidates: [
                    {
                        label: label,
                        kind: CompletionItemKind.Function,
                        textEditText: textEditText,
                    },
                ],
                insertTextFormat: InsertTextFormat.Snippet,
                editRange: rangeOf(site.nameStart, site.end, document),
            };
        }
        return null;
    }

    const modifierCompletions: string[] = [];
    for (const modifier of modifiers) {
        if (modifier.completions !== undefined)
            modifierCompletions.push(...modifier.completions);
        else if (modifier.name !== undefined)
            modifierCompletions.push(modifier.name);
    }
    // Put a space between a ; and each modifier's name
    const leadingSpace = site.directlyAfterSemicolon ? " " : "";
    return {
        candidates: modifierCompletions.map((c) => {
            return {
                label: c,
                kind: CompletionItemKind.Function,
                textEditText: leadingSpace + c,
            };
        }),
        insertTextFormat: InsertTextFormat.Snippet,
        editRange: rangeOf(site.start, site.end, document),
    };
}

/**
 * Add a snippet tab stop to a placeholder.
 *
 * If the placeholder is a 'quoted string', the tab stop will
 * be inside the string.
 *
 * @param placeholder Placeholder to tab-stoppify.
 * @param tabStop Tab stop number.
 * @returns Placeholder with tab stop number.
 */
function placeholderWithTabStop(placeholder: string, tabStop?: number): string {
    if (tabStop !== undefined) {
        // If we are going to put in a tab stop and the completion is a quoted string,
        // put the tab stop inside the quote marks
        if (placeholder.startsWith('"') || placeholder.startsWith("'")) {
            placeholder = `${placeholder[0]}\${${tabStop}:${placeholder.slice(1, -1)}}${placeholder[0]}`;
        } else {
            placeholder = `\${${tabStop}:${placeholder}}`;
        }
    }

    return placeholder;
}

/**
 * Turn information about an insert's property into a placeholder.
 *
 * @param info Information about the property: either a completion string, InsertProperty, or null.
 * @param tabStop Tab stop number (if any) to put inside the completion string
 * @returns The placeholder string.
 */
function insertPropertyPlaceholder(
    info: string | InsertProperty | null,
    tabStop?: number,
): string {
    let placeholder = "'arg'";
    if (InsertProperty.is(info) && info.placeholder !== undefined) {
        placeholder = info.placeholder;
    } else if (typeof info === "string") {
        placeholder = info;
    }
    return placeholderWithTabStop(placeholder, tabStop);
}

/**
 * Convert insert properties to completion items.
 *
 * @param props Properties to convert.
 * @returns Completion items corresponding to the properties.
 */
function insertPropertiesToCompletionItems(
    props: Record<string, string | InsertProperty | null>,
): CompletionCandidate[] {
    return (
        Object.entries(props) as [string, string | InsertProperty | null][]
    ).map(([name, info]) => {
        return {
            label: name,
            kind: CompletionItemKind.Property,
            textEditText: ` ${name}: ${insertPropertyPlaceholder(info, 1)}`,
        };
    });
}

/**
 * Choose the quote to wrap a string in: `'`, unless the text already has a
 * `'` but no `"`. The text then needs escaping only if it holds both quotes.
 *
 * @param text Text that will go in the string.
 * @returns The quote character.
 */
function stringQuoteFor(text: string): string {
    return text.includes("'") && !text.includes('"') ? '"' : "'";
}

/**
 * Generate completions for passage names.
 *
 * @param document Document in which to generate the completions.
 * @param argument The argument where completions will go.
 * @param index Project index.
 * @returns Completions list.
 */
function generatePassageCompletions(
    document: TextDocument,
    argument: ArgumentText,
    index: ProjectIndex,
): GeneratedCompletions {
    // If there's existing text surrounded by quotes, we need to
    // leave those in place so editors that reduce completion options
    // based on that existing text don't fail because none of the
    // passage names start with quote marks
    return {
        candidates: index.getPassageNames().map((p) => {
            const quote = argument.quote ?? stringQuoteFor(p);
            const escaped = escapeStringText(p, quote);
            return {
                label: p,
                kind: CompletionItemKind.Class,
                textEditText: `${argument.hasOpeningQuote ? "" : quote}${escaped}${argument.hasClosingQuote ? "" : quote}`,
            };
        }),
        insertTextFormat: InsertTextFormat.PlainText,
        editRange: rangeOf(argument.start, argument.end, document),
    };
}

/**
 * Generate completions for a Chapbook {insert}.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's site in the insert.
 * @param inserts Known inserts.
 * @param index Project index.
 * @returns Completions list.
 */
function generateInsertCompletions(
    document: TextDocument,
    site: Extract<
        CompletionSite,
        | { kind: "insert-name" }
        | { kind: "insert-argument" }
        | { kind: "insert-property-name" }
        | { kind: "insert-property-value" }
    >,
    inserts: readonly ChapbookFunctionInfo[],
    index: ProjectIndex,
): GeneratedCompletions | null {
    if (site.kind === "insert-name") {
        // Insert (or variable)'s name
        const colonMissing = site.followedBy !== ":";
        const commaMissing = site.followedBy !== ",";
        let placeholderCount = 1;
        const insertCompletions: CompletionCandidate[] = [];
        for (const insert of inserts) {
            // Completions can be explicitly defined, but if not,
            // use the insert's name or (if a custom insert) contents
            const completions = insert.completions
                ? insert.completions
                : ChapbookSymbol.is(insert) && insert.contents
                  ? [insert.contents]
                  : insert.name
                    ? [insert.name]
                    : [];
            for (const label of completions) {
                let textEditText = label;
                if (
                    colonMissing &&
                    insert.firstArgument?.required ===
                        ArgumentRequirement.required
                ) {
                    const placeholder =
                        insert.firstArgument?.placeholder !== undefined
                            ? insert.firstArgument.placeholder
                            : "'arg'";
                    textEditText += `: ${placeholderWithTabStop(placeholder, placeholderCount++)}`;
                }
                // If there's no comma, put in placeholders for any required properties
                if (commaMissing) {
                    for (const [name, info] of Object.entries(
                        insert.requiredProps ?? {},
                    )) {
                        textEditText += `, ${name}: ${insertPropertyPlaceholder(info, placeholderCount++)}`;
                    }
                }
                insertCompletions.push({
                    label: label,
                    kind: CompletionItemKind.Function,
                    textEditText: textEditText,
                });
            }
        }

        const insertNames: GeneratedCompletions = {
            candidates: insertCompletions,
            insertTextFormat: InsertTextFormat.Snippet,
            editRange: rangeOf(site.start, site.end, document),
        };

        // A one-word insert (so far) could also be a variable (or property)
        if (site.variablePath !== undefined) {
            return joinCompletions(
                insertNames,
                generateVariableAndPropertyCompletions(
                    document,
                    site.variablePath,
                    "expression",
                    index,
                ),
            );
        }

        return insertNames;
    }

    const insert = site.insert;
    if (site.kind === "insert-property-name") {
        const propCompletions = insertPropertiesToCompletionItems(
            insert.requiredProps ?? {},
        );
        propCompletions.push(
            ...insertPropertiesToCompletionItems(insert.optionalProps ?? {}),
        );
        return {
            candidates: propCompletions,
            insertTextFormat: InsertTextFormat.Snippet,
            editRange: rangeOf(site.start, site.end, document),
        };
    }

    if (site.kind === "insert-argument") {
        return generateValueCompletions(
            document,
            insert.firstArgument?.type,
            site,
            index,
        );
    }

    // Property value
    const propInfo =
        insert.requiredProps?.[site.property] ||
        insert.optionalProps?.[site.property];
    return InsertProperty.is(propInfo)
        ? generateValueCompletions(document, propInfo.type, site, index)
        : null;
}

/**
 * Generate Chapbook completions.
 *
 * @param document Document in which to generate the completions.
 * @param position Completion position.
 * @param deferredEmbeddedDocuments Embedded documents deferred to Chapbook.
 * @param index Project index.
 * @param api API for Chapbook parser functions.
 * @returns Completions list, or null if there are no completions.
 */
export function generateCompletions(
    document: TextDocument,
    position: Position,
    deferredEmbeddedDocuments: EmbeddedDocument[],
    index: ProjectIndex,
    api: ChapbookParserAPI,
): CompletionList | null {
    const generated = generateChapbookCompletions(
        document,
        position,
        deferredEmbeddedDocuments,
        index,
        api,
    );
    return generated === null ? null : buildCompletionList(generated);
}

/**
 * Generate Chapbook completions before they're built into a list.
 *
 * @param document Document in which to generate the completions.
 * @param position Completion position.
 * @param deferredEmbeddedDocuments Embedded documents deferred to Chapbook.
 * @param index Project index.
 * @param api API for Chapbook parser functions.
 * @returns Completions, or null if there are none.
 */
function generateChapbookCompletions(
    document: TextDocument,
    position: Position,
    deferredEmbeddedDocuments: EmbeddedDocument[],
    index: ProjectIndex,
    api: ChapbookParserAPI,
): GeneratedCompletions | null {
    const passage = index.getPassageAt(document.uri, position);
    if (passage === undefined) return null;

    // If we're in a JavaScript embedded document, that's due
    // to a [JavaScript] modifier, and we shouldn't try to create
    // any completions
    for (const embeddedDocument of deferredEmbeddedDocuments) {
        if (embeddedDocument.document.languageId === "javascript") {
            return null;
        }
    }

    // Merge built-in and custom modifiers and inserts, since they share
    // the ChapbookFunctionInfo interface
    const modifiers: ChapbookFunctionInfo[] = [
        ...api.allModifiers(),
        ...getChapbookDefinitions(OChapbookSymbolKind.CustomModifier, index),
    ];
    const inserts: ChapbookFunctionInfo[] = [
        ...api.allInserts(),
        ...getChapbookDefinitions(OChapbookSymbolKind.CustomInsert, index),
    ];

    // Passage scopes start at the ":: Passage" line, so its contents start
    // on the line after the scope's start
    const site = classifyCompletionContext(
        document,
        position,
        {
            start: document.offsetAt(
                Position.create(passage.scope.start.line + 1, 0),
            ),
            end: document.offsetAt(passage.scope.end),
        },
        { modifiers, inserts },
    );

    switch (site.kind) {
        case "none":
            return null;
        case "vars":
            return generateVariableAndPropertyCompletions(
                document,
                site.path,
                site.in,
                index,
            );
        case "modifier-name":
        case "modifier-argument":
            return generateModifierCompletions(
                document,
                site,
                modifiers,
                index,
            );
        case "insert-name":
        case "insert-argument":
        case "insert-property-name":
        case "insert-property-value":
            return generateInsertCompletions(document, site, inserts, index);
    }
}
