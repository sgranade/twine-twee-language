import * as acorn from "acorn";
import * as acornWalk from "acorn-walk";
import { Range } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { DecorationType, DiagnosticCodes } from "@tt3/shared";
import { improveAcornErrorMessage } from "../../acorn-errors";
import type { AcornSyntaxError } from "../../acorn-errors";
import { createDiagnosticFor } from "../../diagnostics";
import { EmbeddedDocument } from "../../embedded-languages";
import {
    describeValueText,
    markTokensAsAssigned,
    parseJSStrict,
    TokenizedJS,
    tokenizeJavaScript,
} from "../../js-parser";
import { parseStringLiteral } from "../../js-strings";
import { pairDelimiters, tokenize } from "../../js-tokenize";
import {
    createSymbolFor,
    findAndParseHtml,
    findAndParseLinks,
    logDiagnostic,
    logDiagnosticFor,
    logRawDiagnostic,
    logSemanticTokenFor,
    parsePassageReference,
} from "../../parser";
import { ParseLevel } from "../../parser-types";
import {
    calleeFlag,
    shorthandFlag,
    ValueShape,
    shapeFlags,
    ProjectIndex,
} from "../../project-index";
import { ETokenType, ETokenModifier } from "../../semantic-tokens";
import { Token, TwineDiagnostic } from "../../types";
import {
    createLocationFor,
    extractToMatchingDelimiter,
    hasOwnProperty,
    isNumericVersion,
    isVersionAtLeast,
    isVersionBefore,
    rangeOf,
    skipSpaces,
} from "../../utilities";
import { browserGlobals } from "../host-globals";
import { ParsingState, capturePreSemanticTokenFor } from "../types";
import { createChapbookScriptExtractor } from "./chapbook-script-symbols";
import {
    findShadowedVariable,
    shadowedVariableMessage,
} from "./chapbook-shadowing";
import {
    ArgumentRequirement,
    ChapbookFunctionInfo,
    ChapbookParserAPI,
    ChapbookParsingState,
    ChapbookSymbol,
    ChapbookSymbolKind,
    FirstArgument,
    InsertTokens,
    InsertProperty,
    InsertPropertyRecord,
    ModifierKind,
    ModifierTokens,
    OChapbookSymbolKind,
    ValueType,
} from "./types";

const varsSepRegex = /^--(\r?\n|$)/m;
const conditionRegex = /((\((.+?)\)?)\s*)([^)]*)$/;
const modifierRegex = /^([ \t]*)\[([^[].+[^\]])\](\s*?)(?:\r?\n|$)/gm;
const varsLineExtractionRegex = /^([ \t]*)(.*)$/gm;
const varsLineVarOnlyExtractionRegex =
    /^(\s*)([A-Za-z$_][A-Za-z0-9$_.]*)?.*$/gmu;

const varInsertRegex = /^({\s*)(\S+)\s*}$/;

/**
 * Host globals that won't be Chapbook story variables. (Since Chapbook
 * variables are bare names, there are browser globals like `location`
 * and `history` that are likely to collide w/names an author might
 * pick.)
 */
const chapbookHostGlobals: ReadonlySet<string> = browserGlobals;

/**
 * Get Chapbook-specific symbol definitions across all indexed documents.
 *
 * @param kind Kind of Chapbook symbol definitions to return.
 * @param index Project index.
 * @returns List of definitions.
 */
export function getChapbookDefinitions(
    kind: ChapbookSymbolKind,
    index: ProjectIndex,
): ChapbookSymbol[] {
    return index
        .getProjectDefinitions(kind)
        .filter<ChapbookSymbol>((x): x is ChapbookSymbol =>
            ChapbookSymbol.is(x),
        );
}

/**
 * Give the variable or property with a given path the shape of its value.
 *
 * Shape-giving is done in place.
 *
 * @param jsTokens Tokenized variables and properties to update in place.
 * @param path Full dotted path to update.
 * @param shape Shape of the value assigned to the path.
 */
function setPathShape(
    jsTokens: TokenizedJS,
    path: string,
    shape: ValueShape,
): void {
    for (const v of jsTokens.variables) {
        if (v.contents === path) Object.assign(v, shapeFlags(shape));
    }
    for (const p of jsTokens.properties) {
        if (`${p.prefix}.${p.contents}` === path) {
            Object.assign(p, shapeFlags(shape));
        }
    }
}

/**
 * Create symbol references for tokenized variables and properties, and log any tokenizing error.
 *
 * `isSet` overrides the individual label's assignment information.
 *
 * @param jsTokens Tuple with separate lists of variables and properties and potentially a parsing error.
 * @param state Parsing state.
 * @param isSet True if the variables and properties are being set (assigned to).
 */
function createVariableAndPropertyReferences(
    jsTokens: TokenizedJS,
    state: ParsingState,
    isSet?: boolean,
): void {
    for (const v of jsTokens.variables) {
        let kind: ChapbookSymbolKind;
        if (v.role === "conditional-reference") {
            kind = OChapbookSymbolKind.ConditionalReference;
        } else if (v.role === "root-declaration") {
            kind = OChapbookSymbolKind.RootDeclaration;
        } else if (v.role === "global-export") {
            kind = OChapbookSymbolKind.GlobalExport;
        } else if (v.role === "object-assign-target") {
            kind = OChapbookSymbolKind.ObjectAssignTarget;
        } else if (isSet || v.assigned) {
            kind = OChapbookSymbolKind.VariableSet;
        } else {
            kind = OChapbookSymbolKind.Variable;
        }
        state.callbacks.onSymbolReference({
            contents: v.contents,
            location: v.location,
            kind,
            ...shorthandFlag(v),
            ...shapeFlags(v),
        });
    }
    for (const p of jsTokens.properties) {
        // If there's a prefix, add it to the name, b/c we save properties in their
        // full object context (ex: `var.prop.subprop`).
        const contents =
            p.prefix !== undefined ? `${p.prefix}.${p.contents}` : p.contents;
        state.callbacks.onSymbolReference({
            contents: contents,
            location: p.location,
            kind:
                isSet || p.assigned
                    ? OChapbookSymbolKind.PropertySet
                    : OChapbookSymbolKind.Property,
            ...calleeFlag(p),
            ...shorthandFlag(p),
            ...shapeFlags(p),
        });
    }
    if (jsTokens.error) {
        logDiagnostic(
            DiagnosticCodes.IncorrectJavaScript,
            jsTokens.error.start,
            jsTokens.error.end,
            state,
            jsTokens.error.message,
        );
    }
}

const braceMatch = /[({['"}]/g; // For an opening "{"
const bracketMatch = /[({['"\]]/g; // For an opening "["
const parenMatch = /[({['")]/g; // For a nopening "("

/**
 * Find the index after the closing delimeter for an opening {, [, (, ', or ".
 *
 * @param contents Contents to find the closing delimeter in.
 * @param startIndex Index in the contents where the opening delimeter begins.
 * @returns Index one after the closing delimeter, or undefined if not found
 */
function findClosingDelimeterIndex(
    contents: string,
    startIndex: number,
): number | undefined {
    const c = contents[startIndex];

    // Strings are easy
    if (c === "'" || c === '"') {
        const str = extractToMatchingDelimiter(contents, c, c, startIndex + 1);
        if (str !== undefined) {
            return startIndex + str.length + 2;
        } else {
            return contents.length;
        }
    }

    // Brackets, braces, and parentheses require more finesse, as they can
    // contain additional brackets, braces, parens, or strings
    if (c === "{" || c === "[" || c === "(") {
        let re = braceMatch;
        let close = "}";
        if (c === "[") {
            re = bracketMatch;
            close = "]";
        } else if (c === "(") {
            re = parenMatch;
            close = ")";
        }
        re.lastIndex = startIndex + 1;
        let m = re.exec(contents);

        // Go until there's no match
        while (m !== null) {
            // If we found the closing bracket/brace, return the position of
            // the character after the closing bracket/brace
            if (m[0] === close) {
                return m.index + 1;
            }

            // Skip over the nested bracket, brace, or string and keep going
            const nextIndex = findClosingDelimeterIndex(contents, m.index);
            if (nextIndex === undefined) break;
            re.lastIndex = nextIndex;
            m = re.exec(contents);
        }
    }

    return contents.length;
}

/**
 * Given a position in text, scan backwards to find the start of a possible modifier or insert.
 *
 * @param text Text to scan.
 * @param startOffset Where to begin in the text.
 * @returns The index to the start of the possible modifier ("[") or insert ("{"), or undefined if not found.
 */
export function findStartOfModifierOrInsert(
    text: string,
    startOffset: number,
): number | undefined {
    let start: number | undefined;

    for (let i = startOffset; i >= 0; --i) {
        // Don't go further back than the current line
        if (text[i] === "\n") break;
        // { marks a potential insert; [ at the start of a line is a modifier
        if (
            text[i] === "{" ||
            (text[i] === "[" && (i === 0 || text[i - 1] === "\n"))
        ) {
            start = i;
            break;
        }
    }

    return start;
}

/**
 * Find the end offset of a (possibly partial) insert given the start of that insert.
 *
 * @param text Text to extract the insert from.
 * @param startOffset Offset to the starting "{" of the insert.
 * @returns Offset to the end "}" (for complete inserts) or "\n" or end of the string (for partial inserts), or undefined if no end found.
 */
export function findEndOfPartialInsert(
    text: string,
    startOffset: number,
): number | undefined {
    // This partially duplicates code from parseTextSubsection() below so
    // that the diagnostics code can get access to insert parsing.

    // Parsing code adapted from `render()` in `render-insert.ts` from Chapbook

    // Scan forward until we reach:
    // -   another '{' outside of a string value, indicating that the original '{'
    //     isn't the start of an insert
    // -   a single or double quote, indicating the start of a string value
    // -   a '}' that isn't inside a string, indicating the end of a possible
    //     insert
    // -   the end of the line
    let inString = false;
    let stringDelimiter;

    for (let i = startOffset + 1; i < text.length; i++) {
        switch (text[i]) {
            case "{":
                if (!inString) {
                    // We're not in an insert -- bail out
                    return undefined;
                }
                break;

            case "\n":
                // Return this index as the end of the partial insert
                return i;

            case "'":
            case '"':
                // Ignore backslashed quotes.
                if (i > 0 && text[i - 1] !== "\\") {
                    // Toggle inString status as needed.
                    if (!inString) {
                        inString = true;
                        stringDelimiter = text[i];
                    } else if (inString && stringDelimiter === text[i]) {
                        inString = false;
                    }
                }
                break;

            case "}":
                if (!inString) {
                    return i;
                }
                break;
        }
    }

    return text.length;
}

/**
 * Find the end offset of a (possibly partial) modifier given the start of that modifier.
 *
 * @param text Text to extract the modifier from.
 * @param startOffset Offset to the starting "[" of the modifier.
 * @returns Offset to the end "]" (for complete modifiers) or "\n" or end of the string (for partial modifiers), or undefined if no end found.
 */
export function findEndOfPartialModifier(
    text: string,
    startOffset: number,
): number | undefined {
    // Look for the end bracket or end of line
    const regex = /]|\r?\n/gm;
    regex.lastIndex = startOffset;
    const m = regex.exec(text) ?? undefined;
    return m?.index;
}

/**
 * An insert's expected arguments and completion/placeholder information.
 */
interface FunctionArguments {
    /**
     * Is a first argument required?
     */
    firstArgument: {
        required: ArgumentRequirement;
        placeholder?: string;
        type?: ValueType;
    };
    /**
     * Properties that must be present, with their placeholder (string) or full optional info.
     */
    requiredProps: InsertPropertyRecord;
    /**
     * Properties that may be present, with their optional info.
     */
    optionalProps: InsertPropertyRecord;
}

/**
 * Parse information about a custom insert/modifier's arguments.
 *
 * @param argsNode Node in the AST containing the custom  argument object.
 * @param contentsIndex Index where the contents containing the node begin.
 * @param symbolKind Kind of contents being parsed.
 * @param state Parsing state.
 * @returns Parsed arguments, or undefined if they can't be parsed.
 */
function parseCustomFunctionArguments(
    argsNode: acorn.Node,
    contentsIndex: number,
    symbolKind: ChapbookSymbolKind,
    state: ParsingState,
): FunctionArguments | undefined {
    let firstArgRequired: ArgumentRequirement | undefined;
    const args: FunctionArguments = {
        firstArgument: {
            // Required placeholder; we'll take the actual value from firstArgRequired variable
            required: ArgumentRequirement.ignored,
        },
        requiredProps: {},
        optionalProps: {},
    };

    acornWalk.fullAncestor(
        argsNode,
        (rawNode: acorn.Node, _: unknown, ancestors: acorn.Node[]) => {
            const node = rawNode as acorn.AnyNode;
            // We only care about object properties whose keys are plain identifiers
            if (node.type !== "Property" || node.key.type !== "Identifier")
                return;

            let errorNode: acorn.Node | undefined;
            let errorMessage: string | undefined;

            // Handle the sub-properties of firstArgument, optionalProps, and requiredProps
            if (
                (node.value.type === "Literal" ||
                    node.value.type === "ObjectExpression") &&
                ancestors.length === 4
            ) {
                const parentPropNode = ancestors[
                    ancestors.length - 3
                ] as acorn.AnyNode;
                if (
                    parentPropNode.type !== "Property" ||
                    parentPropNode.key.type !== "Identifier"
                )
                    return;

                const parentProp = parentPropNode.key.name;

                // firstArgument parsing
                if (
                    parentProp === "firstArgument" &&
                    node.value.type === "Literal"
                ) {
                    // "required" property
                    if (node.key.name === "required") {
                        if (typeof node.value.value === "string") {
                            const requirement =
                                ArgumentRequirement[
                                    node.value
                                        .value as keyof typeof ArgumentRequirement
                                ];
                            if (requirement !== undefined) {
                                firstArgRequired = requirement;
                            } else {
                                errorNode = node.value;
                                errorMessage =
                                    "Must be one of " +
                                    Object.keys(ArgumentRequirement)
                                        .map((v) => "'" + v + "'")
                                        .join(", ") +
                                    ".";
                            }
                        } else if (typeof node.value.value === "boolean") {
                            firstArgRequired = node.value.value
                                ? ArgumentRequirement.required
                                : ArgumentRequirement.optional;
                        } else {
                            errorNode = node.value;
                            errorMessage = "Must be a string or a boolean";
                        }
                    }
                    // "placeholder" property
                    else if (node.key.name === "placeholder") {
                        if (typeof node.value.value === "string") {
                            args.firstArgument.placeholder = node.value.value;
                        } else {
                            errorNode = node.value;
                            errorMessage = "Must be a string";
                        }
                    }
                    // "type" property
                    else if (node.key.name === "type") {
                        const valueType =
                            typeof node.value.value === "string"
                                ? ValueType[
                                      node.value.value as keyof typeof ValueType
                                  ]
                                : undefined;
                        if (valueType === undefined) {
                            errorNode = node.value;
                            errorMessage =
                                "Must be one of " +
                                Object.keys(ValueType)
                                    .map((v) => "'" + v + "'")
                                    .join(", ") +
                                ".";
                        } else {
                            args.firstArgument.type = valueType;
                        }
                    } else {
                        errorNode = node.key;
                        errorMessage =
                            "Unrecognized property; must be 'required', 'placeholder', or 'type'";
                    }
                }
                // optionalProps/requiredProps parsing
                else if (
                    parentProp === "optionalProps" ||
                    parentProp === "requiredProps"
                ) {
                    if (symbolKind === OChapbookSymbolKind.CustomModifier) {
                        errorNode = parentPropNode.key;
                        errorMessage = `${parentProp} are ignored for a custom modifier`;
                    } else {
                        const props =
                            parentProp === "optionalProps"
                                ? args.optionalProps
                                : args.requiredProps;

                        // Literal property: either a string or null
                        if (node.value.type === "Literal") {
                            if (typeof node.value.value === "string") {
                                props[node.key.name] = node.value.value;
                            } else if (node.value.value === null) {
                                props[node.key.name] = null;
                            } else {
                                errorNode = node.value;
                                errorMessage = "Must be a string";
                            }
                        }
                        // InsertProperty object
                        else {
                            const insertProperty: InsertProperty = {};
                            for (const subnode of node.value.properties) {
                                if (
                                    subnode.type === "Property" &&
                                    subnode.key.type === "Identifier" &&
                                    subnode.value.type === "Literal"
                                ) {
                                    // "type" property
                                    if (subnode.key.name === "type") {
                                        const valueType =
                                            typeof subnode.value.value ===
                                            "string"
                                                ? ValueType[
                                                      subnode.value
                                                          .value as keyof typeof ValueType
                                                  ]
                                                : undefined;
                                        if (valueType === undefined) {
                                            errorNode = subnode.value;
                                            errorMessage =
                                                "Must be one of " +
                                                Object.keys(ValueType)
                                                    .map((v) => "'" + v + "'")
                                                    .join(", ") +
                                                ".";
                                        } else {
                                            insertProperty.type = valueType;
                                        }
                                    }
                                    // "placeholder" property
                                    else if (
                                        subnode.key.name === "placeholder"
                                    ) {
                                        if (
                                            typeof subnode.value.value ===
                                            "string"
                                        ) {
                                            insertProperty.placeholder =
                                                subnode.value.value;
                                        } else {
                                            errorNode = subnode.value;
                                            errorMessage = "Must be a string";
                                        }
                                    } else {
                                        errorNode = subnode.key;
                                        errorMessage =
                                            "Unrecognized property; must be 'placeholder' or 'type'";
                                    }
                                }
                            }
                            props[node.key.name] = insertProperty;
                        }
                    }
                }
            } else if (
                node.key.type === "Identifier" &&
                ancestors.length === 2 &&
                !hasOwnProperty(args, node.key.name)
            ) {
                errorNode = node.key;
                errorMessage =
                    "Properties other than " +
                    Object.keys(args)
                        .map((v) => "'" + v + "'")
                        .join(", ") +
                    +" are ignored.";
            }

            if (errorNode !== undefined) {
                logDiagnostic(
                    DiagnosticCodes.ChapbookBadArgument,
                    contentsIndex + errorNode.start,
                    contentsIndex + errorNode.end,
                    state,
                    errorMessage,
                );
            }
        },
    );

    if (firstArgRequired !== undefined) {
        args.firstArgument.required = firstArgRequired;
        return args;
    }

    return undefined;
}

/**
 * Information about a custom insert or modifier.
 */
interface CustomInsertOrModifierInformation {
    match: RegExp | undefined;
    matchIndex: number | undefined;
    name: string | undefined;
    description: string | undefined;
    syntax: string | undefined;
    completions: string[] | undefined;
    firstArgument: FirstArgument | undefined;
    requiredProps: InsertPropertyRecord | undefined;
    optionalProps: InsertPropertyRecord | undefined;
}

/**
 * Parse a custom insert or modifier defined in the Twine story.
 *
 * @param contents Contents of the custom insert or modifier.
 * @param contentsIndex Index in the document where the contents begin (zero-based).
 * @param symbolKind Kind of contents being parsed.
 * @param state Parsing state.
 */
function parseCustomInsertOrModifierDefinition(
    contents: string,
    contentsIndex: number,
    symbolKind: ChapbookSymbolKind,
    state: ParsingState,
): void {
    const props: CustomInsertOrModifierInformation = {
        match: undefined,
        matchIndex: undefined,
        name: undefined,
        description: undefined,
        syntax: undefined,
        completions: undefined,
        firstArgument: undefined,
        requiredProps: undefined,
        optionalProps: undefined,
    };

    try {
        // Parse the contents as a JavaScript expression so we can extract the properties
        const ast = parseJSStrict(contents, false);
        acornWalk.simple(ast, {
            Property(node) {
                if (node.key.type === "Identifier") {
                    // Arguments for a custom insert/modifier
                    if (node.key.name === "arguments") {
                        const insertArguments = parseCustomFunctionArguments(
                            node.value,
                            contentsIndex,
                            symbolKind,
                            state,
                        );
                        props.firstArgument = insertArguments?.firstArgument;
                        if (symbolKind === OChapbookSymbolKind.CustomInsert) {
                            props.requiredProps =
                                insertArguments?.requiredProps;
                            props.optionalProps =
                                insertArguments?.optionalProps;
                        }
                    }
                    // Completions can be a string or array of strings
                    else if (node.key.name === "completions") {
                        if (
                            node.value.type === "Literal" &&
                            typeof node.value.value === "string"
                        ) {
                            props.completions = [node.value.value];
                        } else if (node.value.type === "ArrayExpression") {
                            const completions: string[] = [];
                            for (const elem of node.value.elements) {
                                if (elem === null) continue;
                                if (
                                    elem.type === "Literal" &&
                                    typeof elem.value === "string"
                                ) {
                                    completions.push(elem.value);
                                } else {
                                    logDiagnostic(
                                        DiagnosticCodes.ChapbookIncorrectCompletions,
                                        contentsIndex + elem.start,
                                        contentsIndex + elem.end,
                                        state,
                                    );
                                }
                            }
                            props.completions = completions;
                        } else {
                            logDiagnostic(
                                DiagnosticCodes.ChapbookIncorrectCompletions,
                                contentsIndex + node.value.start,
                                contentsIndex + node.value.end,
                                state,
                            );
                        }
                    }
                    // String and regex values
                    else if (
                        node.value.type === "Literal" &&
                        hasOwnProperty(props, node.key.name)
                    ) {
                        if (typeof node.value.value === "string") {
                            if (node.key.name === "name") {
                                props.name = node.value.value;
                            } else if (node.key.name === "description") {
                                props.description = node.value.value;
                            } else if (node.key.name === "syntax") {
                                props.syntax = node.value.value;
                            }
                        } else if (
                            node.key.name === "match" &&
                            node.value.value instanceof RegExp
                        ) {
                            // The regex value
                            props.match = node.value.value;
                            props.matchIndex = node.value.start;
                        } else {
                            // We only mark an error for the `match` property, as
                            // that's the only thing Chapbook actually cares about
                            const isMatch = node.key.name === "match";
                            logDiagnostic(
                                isMatch
                                    ? DiagnosticCodes.ChapbookMatchIsNotRegex
                                    : DiagnosticCodes.ChapbookPropertyIsNotString,
                                contentsIndex + node.value.start,
                                contentsIndex + node.value.end,
                                state,
                            );
                        }
                    }
                }
            },
        });

        // We have to at least have a "match" property to be an insert or modifier
        if (props.match === undefined || props.matchIndex === undefined) return;

        // If there's no "name" property, use the match contents as the name
        if (props.name === undefined) props.name = props.match.source;

        // Custom inserts must have a space in their match object
        if (
            symbolKind === OChapbookSymbolKind.CustomInsert &&
            props.match.source.indexOf(" ") === -1 &&
            props.match.source.indexOf("\\s") === -1
        ) {
            logDiagnosticFor(
                DiagnosticCodes.ChapbookNoSpacesInCustomInsertMatch,
                props.match.source,
                props.matchIndex + 1 + contentsIndex, // + 1 to skip the leading "/"
                state,
            );
        }

        // Save the match as a Regex in the associated label
        const symbol: ChapbookSymbol = {
            name: props.name,
            contents: props.name,
            location: createLocationFor(
                props.match.source,
                props.matchIndex + 1 + contentsIndex, // + 1 to skip the leading "/"
                state.textDocument,
            ),
            kind: symbolKind,
            match: props.match,
        };
        if (props.description !== undefined)
            symbol.description = props.description;
        if (props.syntax !== undefined) symbol.syntax = props.syntax;
        if (props.completions !== undefined)
            symbol.completions = props.completions;
        if (props.firstArgument !== undefined)
            symbol.firstArgument = props.firstArgument;
        if (props.requiredProps !== undefined)
            symbol.requiredProps = props.requiredProps;
        if (props.optionalProps !== undefined)
            symbol.optionalProps = props.optionalProps;

        state.callbacks.onSymbolDefinition(symbol);
    } catch (err) {
        if (err instanceof SyntaxError) {
            const errMessage = improveAcornErrorMessage(
                contents,
                err as AcornSyntaxError,
                contentsIndex,
            );
            logDiagnostic(
                DiagnosticCodes.IncorrectJavaScript,
                errMessage.start,
                errMessage.end,
                state,
                errMessage.message,
            );
        }
    }
}

/**
 * Create a function that extracts the arguments of JavaScript calls in a text.
 *
 * Parentheses in strings, comments, and regular expressions are ignored. If that
 * doesn't give arguments that parse, such as when there's an unterminated
 * string in them, every parenthesis is counted instead.
 *
 * @param text Text containing the calls. It doesn't all have to be JavaScript.
 * @param options Options.
 * @param options.longestIfBroken If true, arguments that don't parse go to
 * whichever end is later, so that nothing in them is missed.
 * @returns Function that takes the index just after a call's opening
 * parenthesis and returns the text up to its closing one, or `undefined` if
 * none is found.
 */
function createCallArgumentsExtractor(
    text: string,
    { longestIfBroken = false }: { longestIfBroken?: boolean } = {},
): (argsIndex: number) => string | undefined {
    // For the text tokenized last, the index of each opening parenthesis to that
    // of its closing one, or to `undefined` if the tokens don't have one
    let closers = new Map<number, number | undefined>();

    return (argsIndex) => {
        const openIndex = argsIndex - 1;
        // Text before a call may be prose, which can't be tokenized, so start
        // at the call. Calls after it are usually covered too, so that a file
        // with a lot of calls isn't tokenized once for each.
        if (!closers.has(openIndex)) {
            // Only pair parentheses. If braces counted, a stray `}` in the
            // arguments would end the call early.
            const parens = tokenize(text.slice(openIndex)).tokens.filter(
                ({ type: { label } }) => label === "(" || label === ")",
            );
            closers = new Map(
                pairDelimiters(parens).map(({ opener, closer }) => [
                    openIndex + opener.start,
                    closer && openIndex + closer.start,
                ]),
            );
        }

        const closeIndex = closers.get(openIndex);
        const args =
            closeIndex === undefined
                ? undefined
                : text.slice(argsIndex, closeIndex);
        if (args !== undefined && areCallArguments(args)) return args;

        // The JavaScript is broken, so the tokens may have the wrong end
        const scanned = extractToMatchingDelimiter(text, "(", ")", argsIndex);
        if (scanned === undefined || args === undefined) return scanned ?? args;
        return longestIfBroken && args.length > scanned.length ? args : scanned;
    };
}

/**
 * Whether text parses as the arguments of a JavaScript call.
 *
 * @param text Text between the call's parentheses.
 * @returns True if it parses.
 */
function areCallArguments(text: string): boolean {
    try {
        // The line break keeps a final line comment from hiding the parenthesis
        parseJSStrict(`f(${text}\n)`, false);
        return true;
    } catch {
        return false;
    }
}

/**
 * Parse the internals of an `engine.extend()` call.
 *
 * @param contents Contents of the `extend()` call.
 * @param contentsIndex Index in the document where the contents begin (zero-based).
 * @param state Parsing state.
 */
function parseEngineExtension(
    contents: string,
    contentsIndex: number,
    state: ParsingState,
): void {
    // The contents should be ('version', function())
    // where the function adds the new insert or modifier
    if (contents[0] !== '"' && contents[0] !== "'") return;
    const version = extractToMatchingDelimiter(
        contents,
        contents[0],
        contents[0],
        1,
    );
    if (version === undefined) return;

    // Make sure the story format meets the extension's required minimum version
    // A broken story format version reports nothing.
    const storyFormatVersion = state.storyFormat?.formatVersion;
    if (storyFormatVersion !== undefined) {
        if (!isNumericVersion(version)) {
            logDiagnosticFor(
                DiagnosticCodes.ChapbookNonNumericEngineExtensionVersion,
                version,
                contentsIndex + 1,
                state,
            );
            return;
        }
        if (isVersionBefore(storyFormatVersion, version)) {
            logDiagnosticFor(
                DiagnosticCodes.IgnoredInThisVersion,
                version,
                contentsIndex + 1,
                state,
                `The current story format version is ${storyFormatVersion}, so this extension will be ignored`,
            );
            return;
        }
    }

    // Look for new inserts or modifiers
    const extractArguments = createCallArgumentsExtractor(contents);
    const engineTemplateRegex = /engine\.template\.([^.]+)\.add\(/g;
    let m: RegExpExecArray | null;
    while ((m = engineTemplateRegex.exec(contents)) !== null) {
        const addedContents = extractArguments(engineTemplateRegex.lastIndex);
        if (addedContents === undefined) continue;

        let symbolKind: ChapbookSymbolKind | undefined;
        if (m[1] === "modifiers") {
            symbolKind = OChapbookSymbolKind.CustomModifier;
        } else if (m[1] === "inserts") {
            symbolKind = OChapbookSymbolKind.CustomInsert;
        }
        if (symbolKind !== undefined) {
            parseCustomInsertOrModifierDefinition(
                addedContents,
                contentsIndex + engineTemplateRegex.lastIndex,
                symbolKind,
                state,
            );
        } else {
            logDiagnosticFor(
                DiagnosticCodes.ChapbookUnknownEngineTemplateFunction,
                `engine.template.${m[1]}`,
                contentsIndex + m.index,
                state,
            );
        }

        engineTemplateRegex.lastIndex += addedContents.length + 1;
    }
}

/**
 * Warn if a variable being set has a name that shadows it in JavaScript contexts.
 *
 * Only the first segment of a dotted name is checked and underlined.
 *
 * @param name Raw name of the variable being set.
 * @param at Index of the name in the document (zero-based).
 * @param state Parsing state.
 */
function logShadowedVariableDiagnostic(
    name: string,
    at: number,
    state: ParsingState,
): void {
    const shadowed = findShadowedVariable(name);
    if (shadowed !== undefined) {
        logDiagnosticFor(
            DiagnosticCodes.ChapbookVariableShadowedByBrowser,
            shadowed.root,
            at,
            state,
            shadowedVariableMessage(shadowed),
        );
    }
}

/**
 * Find and parse all calls to the Chapbook `engine.extend()` function.
 *
 * @param contents Contents to search for engine extensions.
 * @param contentsIndex Index of the contents in the document (zero-based).
 * @param state Parsing state.
 */
function findAndParseEngineExtensions(
    contents: string,
    contentsIndex: number,
    state: ParsingState,
): void {
    const extractArguments = createCallArgumentsExtractor(contents, {
        longestIfBroken: true,
    });
    for (const m of contents.matchAll(/engine.extend\(/g)) {
        let ndx = m.index + m[0].length;
        let extendContents = extractArguments(ndx);
        if (extendContents !== undefined) {
            [extendContents, ndx] = skipSpaces(extendContents, ndx);
            parseEngineExtension(extendContents, contentsIndex + ndx, state);
        }
    }
}

/**
 * Find and parse all calls to the Chapbook `engine.state.set()` function.
 *
 * @param contents Contents to search for engine extensions.
 * @param contentsIndex Index of the contents in the document (zero-based).
 * @param state Parsing state.
 * @param chapbookState Chapbook parsing state.
 * @param options Options.
 * @param options.captureReferences If true, capture variable/property references
 * in the calls; otherwise, just check set variables for shadowing w/o capturing
 * references.
 */
function findAndParseEngineStateSets(
    contents: string,
    contentsIndex: number,
    state: ParsingState,
    chapbookState: ChapbookParsingState,
    { captureReferences = true }: { captureReferences?: boolean } = {},
): void {
    const extractArguments = createCallArgumentsExtractor(contents);
    for (const m of contents.matchAll(/engine.state.set\(/g)) {
        let ndx = m.index + m[0].length; // Just inside the function call's parens
        let setContents = extractArguments(ndx);
        if (setContents !== undefined) {
            [setContents, ndx] = skipSpaces(setContents, ndx);
            if (setContents[0] !== '"' && setContents[0] !== "'") continue;
            // Grab what's inside the string
            ndx++;
            const varContents = extractToMatchingDelimiter(
                setContents,
                setContents[0],
                setContents[0],
                1,
            );
            if (varContents) {
                // Only check for shadowed vars on a full aprse
                if (state.parseLevel === ParseLevel.Full) {
                    logShadowedVariableDiagnostic(
                        varContents,
                        ndx + contentsIndex,
                        state,
                    );
                }
                if (!captureReferences) continue;
                // Parse the value as a JavaScript expression, but make every var/property a definition
                const tokens = tokenizeJavaScript(
                    false,
                    varContents,
                    ndx + contentsIndex,
                    state.textDocument,
                    chapbookState,
                );
                markTokensAsAssigned(tokens);
                createVariableAndPropertyReferences(tokens, state);
            }
        }
    }
}

/**
 * Extract an argument to an insert (either 1st argument or property value) from a string.
 *
 * The returned remaining contents, if any, include the "," after the argument.
 *
 * @param contents Contents of the insert trimmed so the insert argument is at the start of the string.
 * @param contentsIndex Index where the contents occur in the full insert's text.
 * @returns A tuple with the insert argument, the contents that remain after the argument (if any), and the index where the remaining contents occur.
 */
function extractInsertArgument(
    contents: string,
    contentsIndex: number,
): [string, string, number] {
    let endIndex: number | undefined = 0;
    const c = contents[0];
    // If the value is a string or has parens, braces, or brackets,
    // move beyond that section as a group before looking for the comma
    // that separates the value from any subsequent properties
    if (c === "'" || c === '"' || c === "{" || c === "[" || c === "(") {
        endIndex = findClosingDelimeterIndex(contents, 0);
    }
    if (endIndex !== undefined) {
        // The argument goes until a comma or the end of the contents
        const commaIndex = contents.indexOf(",", endIndex);
        if (commaIndex !== -1) endIndex = commaIndex;
        else endIndex = contents.length;
        return [
            contents.slice(0, endIndex).trimEnd(),
            contents.slice(endIndex),
            contentsIndex + endIndex,
        ];
    } else {
        return [contents, "", contentsIndex + contents.length];
    }
}

/**
 * Check a function version against the current Chapbook story format version.
 *
 * @param funcInfo Information about the function.
 * @param text How the function was evoked in the document.
 * @param at Where the function was evoked in the document.
 * @param storyFormatVersion Story format version.
 * @param doc Document containing the function.
 * @returns Generated diagnostics.
 */
function validateFunctionVersion(
    funcInfo: ChapbookFunctionInfo,
    text: string,
    at: number,
    storyFormatVersion: string | undefined,
    doc: TextDocument,
): TwineDiagnostic[] {
    const diagnostics: TwineDiagnostic[] = [];

    // A missing or broken story format version reports nothing
    if (
        funcInfo.since !== undefined &&
        isVersionBefore(storyFormatVersion, funcInfo.since)
    ) {
        diagnostics.push(
            createDiagnosticFor(
                DiagnosticCodes.NotAvailableYet,
                text,
                at,
                doc,
                `\`${funcInfo.name}\` isn't available until Chapbook version ${funcInfo.since} but your StoryFormat version is ${storyFormatVersion}`,
            ),
        );
    } else if (
        funcInfo.removed !== undefined &&
        isVersionAtLeast(storyFormatVersion, funcInfo.removed)
    ) {
        diagnostics.push(
            createDiagnosticFor(
                DiagnosticCodes.Removed,
                text,
                at,
                doc,
                `\`${funcInfo.name}\` was removed in Chapbook version ${funcInfo.removed} and your StoryFormat version is ${storyFormatVersion}`,
            ),
        );
    }

    return diagnostics;
}

/**
 * Parse an argument to a Chapbook function (either insert/modifier 1st argument or insert property value).
 *
 * @param token Token for the argument.
 * @param argType Expected type of argument.
 * @param state Parsing state.
 * @param chapbookState Chapbook-specific parsing state.
 */
function parseFunctionArgument(
    token: Token | undefined,
    argType: ValueType | undefined,
    state: ParsingState,
    chapbookState: ChapbookParsingState,
): void {
    if (
        token === undefined ||
        (argType !== ValueType.passage && argType !== ValueType.urlOrPassage)
    )
        return;

    // Chapbook evaluates arguments with `new Function`, whose code isn't strict
    const literal = parseStringLiteral(token.text, { strict: false });
    if (
        literal === undefined ||
        (argType === ValueType.urlOrPassage &&
            /^\w+:\/\/\/?\w/i.test(literal.contents)) // Link regex taken from Chapbook, `renderLink()`, links.ts
    )
        return;

    // Capture the passage reference
    // For the passage's semantic token to show up, we've got to get rid of the
    // one that would overlap (and override) this one
    delete chapbookState.passageTokens[token.at];

    parsePassageReference(
        literal.contents,
        token.at + 1, // To skip the leading quote
        state,
        chapbookState,
        literal,
    );
}

/**
 * Validate a function version (modifier/insert) and its first argument.
 *
 * @param funcInfo Information about the function.
 * @param name Tokenized function name.
 * @param firstArgument Tokenized first argument to the function.
 * @param storyFormatVersion Current Chapbook format version, if known.
 * @param doc Text document containing the function.
 * @returns List of any diagnostics from validating the function and first argument.
 */
export function validateFunctionAndFirstArgument(
    funcInfo: ChapbookFunctionInfo,
    name: Token,
    firstArgument: Token | undefined,
    storyFormatVersion: string | undefined,
    doc: TextDocument,
): TwineDiagnostic[] {
    // Check the story format against insert since/removed version information
    const diagnostics = validateFunctionVersion(
        funcInfo,
        name.text,
        name.at,
        storyFormatVersion,
        doc,
    );

    // Check for required and unknown arguments
    // First up, first argument
    if (
        funcInfo.firstArgument?.required === ArgumentRequirement.required &&
        (firstArgument === undefined || firstArgument.text.trim() === "")
    ) {
        diagnostics.push(
            createDiagnosticFor(
                DiagnosticCodes.ChapbookFunctionMissingFirstArgument,
                name.text,
                name.at,
                doc,
                `\`${funcInfo.name}\` requires a first argument`,
            ),
        );
    } else if (
        funcInfo.firstArgument?.required === ArgumentRequirement.ignored &&
        firstArgument !== undefined &&
        firstArgument.text.trim() !== ""
    ) {
        diagnostics.push(
            createDiagnosticFor(
                DiagnosticCodes.ChapbookFunctionWillIgnoreFirstArgument,
                firstArgument.text,
                firstArgument.at,
                doc,
                `\`${funcInfo.name}\` will ignore this first argument`,
            ),
        );
    }

    return diagnostics;
}

/**
 * Validate arguments to an insert against that insert's requirements.
 *
 * This function is separate so other functions outside the main parsing loop
 * can generate diagnostics for inserts, as when validating custom inserts,
 * which can't happen until later.
 *
 * @param insert Information about the insert (built-in or custom).
 * @param tokens Tokenized insert information.
 * @param doc Text document containing the insert.
 * @param storyFormatVersion Current Chapbook format version, if know.
 * @returns List of any diagnostics from parsing the contents.
 */
export function validateInsertContents(
    insert: ChapbookFunctionInfo,
    tokens: InsertTokens,
    doc: TextDocument,
    storyFormatVersion?: string,
): TwineDiagnostic[] {
    // Check the story format against insert since/removed version information
    // as well as the first argument's existence (or lack thereof)
    const diagnostics = validateFunctionAndFirstArgument(
        insert,
        tokens.name,
        tokens.firstArgument,
        storyFormatVersion,
        doc,
    );

    // Check for required and unknown properties
    const seenProperties: Set<string> = new Set();
    for (const [propName, [propNameToken]] of Object.entries(tokens.props) as [
        string,
        [Token, Token],
    ][]) {
        let propInfo: string | InsertProperty | null | undefined =
            insert.requiredProps?.[propName];

        if (propInfo !== undefined) {
            seenProperties.add(propName);
        } else {
            propInfo = insert.optionalProps?.[propName];
            if (propInfo === undefined)
                diagnostics.push(
                    createDiagnosticFor(
                        DiagnosticCodes.ChapbookInsertIgnoredProperty,
                        propNameToken.text,
                        propNameToken.at,
                        doc,
                        `Insert {${insert.name}} will ignore this property`,
                    ),
                );
        }
    }
    const unseenProperties = Object.keys(insert.requiredProps ?? {}).filter(
        (k) => !seenProperties.has(k),
    );
    if (unseenProperties.length > 0) {
        diagnostics.push(
            createDiagnosticFor(
                DiagnosticCodes.ChapbookInsertMissingProperties,
                tokens.name.text,
                tokens.name.at,
                doc,
                `Insert {${insert.name}} missing expected properties: ${unseenProperties.join(", ")}`,
            ),
        );
    }

    return diagnostics;
}

/**
 * Parse the contents of an insert, capturing variable references and semantic tokens.
 *
 * @param tokens Tokenized insert information.
 * @param state Parsing state.
 * @param chapbookState Chapbook-specific parsing state.
 */
function parseInsertContents(
    tokens: InsertTokens,
    state: ParsingState,
    chapbookState: ChapbookParsingState,
): void {
    // See if we match a built-in insert
    const insert = chapbookState.api
        .allInserts()
        .find((i) => i.match.test(tokens.name.text));
    // Store a reference to the insert (either built-in or custom)
    state.callbacks.onSymbolReference(
        createSymbolFor(
            tokens.name.text,
            tokens.name.at,
            insert !== undefined
                ? OChapbookSymbolKind.BuiltInInsert
                : OChapbookSymbolKind.CustomInsert,
            state.textDocument,
        ),
    );

    // Capture semantic tokens for the insert's info
    // We wait until here b/c the insert may be deprecated, which affects the insert name's semantic token
    const deprecated =
        insert?.deprecated !== undefined &&
        isVersionAtLeast(state.storyFormat?.formatVersion, insert.deprecated);
    capturePreSemanticTokenFor(
        tokens.name.text,
        tokens.name.at,
        ETokenType.function,
        deprecated ? [ETokenModifier.deprecated] : [],
        chapbookState,
    );
    for (const [propName, [propNameToken]] of Object.entries(tokens.props) as [
        string,
        [Token, Token],
    ][]) {
        capturePreSemanticTokenFor(
            propName,
            propNameToken.at,
            ETokenType.property,
            [],
            chapbookState,
        );
    }

    // If the reference is to a possible custom insert, there's nothing else for us to do right now.
    // Its validation will happen at the overall validation step, since we need access to the
    // full index's custom insert information.
    if (insert === undefined) return;

    // Validate the contents and capture any diagnostics that validation raises
    for (const diagnostic of validateInsertContents(
        insert,
        tokens,
        state.textDocument,
        state.storyFormat?.formatVersion,
    )) {
        logRawDiagnostic(diagnostic, state);
    }

    // Capture any tokens associated with the first argument
    parseFunctionArgument(
        tokens.firstArgument,
        insert.firstArgument.type,
        state,
        chapbookState,
    );

    // Capture any tokens associated with property arguments
    for (const [propName, [, propValueToken]] of Object.entries(
        tokens.props,
    ) as [string, [Token, Token]][]) {
        const propInfo: string | InsertProperty | null | undefined =
            insert.requiredProps[propName] ?? insert.optionalProps[propName];

        if (InsertProperty.is(propInfo)) {
            parseFunctionArgument(
                propValueToken,
                propInfo.type,
                state,
                chapbookState,
            );
        }
    }

    // Finally, let the in-built insert do any parsing it needs to do
    insert.parse(tokens, state, chapbookState);
}

/**
 * A section of an insert's contents. It runs from just past the `{`, `:` or
 * `,` that starts it to the `:` or `,` that ends it or the end of the
 * contents, spaces included.
 */
export interface InsertSection {
    start: number;
    end: number;
}

/**
 * An insert's contents divided into sections.
 */
export interface InsertSections {
    name: InsertSection;
    /**
     * The first argument, after a `:` that follows the name.
     */
    firstArgument?: InsertSection;
    /**
     * Properties, each after a `,`. A property with no `:` after its name
     * has no value, and ends the contents.
     */
    properties: { name: InsertSection; value?: InsertSection }[];
}

/**
 * Divide an insert's contents into its name, first argument and properties.
 *
 * Functional inserts follow the form:
 * `{function name: arg, property1: value1, property2: value2}`. A value
 * that starts with a string, or with parentheses, braces or brackets, runs
 * past any comma inside them.
 *
 * @param contents Insert's contents, without the `{}`.
 * @param contentsIndex Document offset of the contents.
 * @returns The contents' sections.
 */
export function divideInsert(
    contents: string,
    contentsIndex: number,
): InsertSections {
    // Find where the function's name ends
    const functionNameStopChar = /[,:]/g;
    const functionNameEnd = functionNameStopChar.test(contents)
        ? functionNameStopChar.lastIndex - 1
        : contents.length;
    const sections: InsertSections = {
        name: { start: contentsIndex, end: contentsIndex + functionNameEnd },
        properties: [],
    };

    // A value's section runs from `at` to the comma that ends it
    const valueSectionAt = (at: number): InsertSection => {
        const [value, valueIndex] = skipSpaces(contents.slice(at), at);
        const [, rest, end] = extractInsertArgument(value, valueIndex);
        // With no comma after it, the value runs to the end of the contents,
        // past the spaces that skipping them trimmed
        return {
            start: contentsIndex + at,
            end: contentsIndex + (rest === "" ? contents.length : end),
        };
    };

    let at = functionNameEnd;
    // If there's a colon after the function name, handle the argument
    if (contents[at] === ":") {
        sections.firstArgument = valueSectionAt(at + 1);
        at = sections.firstArgument.end - contentsIndex;
    }

    // If there's a comma after the function section, divide the properties
    while (contents[at] === ",") {
        const nameStart = at + 1; // Skip the comma
        // The property's name goes up to the next colon
        const colonIndex = contents.indexOf(":", nameStart);
        if (colonIndex === -1) {
            sections.properties.push({
                name: {
                    start: contentsIndex + nameStart,
                    end: contentsIndex + contents.length,
                },
            });
            break;
        }
        const value = valueSectionAt(colonIndex + 1);
        sections.properties.push({
            name: {
                start: contentsIndex + nameStart,
                end: contentsIndex + colonIndex,
            },
            value,
        });
        at = value.end - contentsIndex;
    }

    return sections;
}

/**
 * Turn the raw text of an insert into tokens.
 *
 * Tokenizing can turn up errors. To capture and report them, pass a parsing state
 * to the function. (This is optional so functions outside of the main parsing loop
 * can re-tokenize an insert, as when validating custom inserts, which can't happen
 * until later.)
 *
 * @param insert Text of the insert, including the {}.
 * @param insertIndex Index in the document where the insert begins (zero-based).
 * @param state Optional parsing state.
 * @returns
 */
export function tokenizeInsert(
    insert: string,
    insertIndex: number,
    state?: ParsingState,
): InsertTokens {
    // Get rid of the {} in the insert
    const sections = divideInsert(insert.slice(1, -1), insertIndex + 1);
    const tokenOf = ({ start, end }: InsertSection): Token => {
        const [text, at] = skipSpaces(
            insert.slice(start - insertIndex, end - insertIndex),
            start,
        );
        return Token.create(text, at);
    };

    // Tokenized insert information
    // Note that the token's given locations are relative to the entire document
    // instead of being relative to the insert's index.
    const insertTokens: InsertTokens = {
        name: tokenOf(sections.name),
        firstArgument:
            sections.firstArgument !== undefined
                ? tokenOf(sections.firstArgument)
                : undefined,
        props: {},
    };

    for (const property of sections.properties) {
        if (property.value === undefined) break;
        const nameToken = tokenOf(property.name);

        // Properties can't have spaces bee tee dubs
        if (nameToken.text.includes(" ")) {
            if (state !== undefined) {
                logDiagnosticFor(
                    DiagnosticCodes.ChapbookNoSpacesInInsertProperty,
                    nameToken.text,
                    nameToken.at,
                    state,
                );
            }
            continue;
        }

        // Capture the well-formed property to pass to individual inserts
        insertTokens.props[nameToken.text] = [
            nameToken,
            tokenOf(property.value),
        ];
    }

    return insertTokens;
}

/**
 * Parse a Chapbook insert or variable.
 *
 * Captures semantic tokens and variable references inside the {variable} or {insert function},
 * and (if an insert) checks the insert's arguments.
 *
 * @param insert Text of the insert, including the {}.
 * @param insertIndex Index in the document where the insert begins (zero-based).
 * @param state Parsing state.
 * @param chapbookState Chapbook-specific parsing state.
 */
function parseInsertOrVariable(
    insert: string,
    insertIndex: number,
    state: ParsingState,
    chapbookState: ChapbookParsingState,
): void {
    // A single word insert is a variable
    const m = varInsertRegex.exec(insert);
    if (m !== null) {
        const invocation = m[2];
        const invocationIndex = m[1].length;
        capturePreSemanticTokenFor(
            invocation,
            insertIndex + invocationIndex,
            ETokenType.variable,
            [],
            chapbookState,
        );

        // Parse the value as a JavaScript expression
        createVariableAndPropertyReferences(
            tokenizeJavaScript(
                false,
                invocation,
                insertIndex + invocationIndex,
                state.textDocument,
                chapbookState,
            ),
            state,
        );

        // Variables only allow array dereferencing at the end
        const bracketMatch = /(\[.+\])\S+/.exec(invocation);
        if (bracketMatch !== null) {
            logDiagnosticFor(
                DiagnosticCodes.ChapbookNoArrayDeferencingMidExpression,
                bracketMatch[1],
                insertIndex + invocationIndex + bracketMatch.index,
                state,
            );
        }

        return;
    }

    // Functional inserts follow the form: {function name: arg, property1: value1, property2: value2}
    const insertTokens = tokenizeInsert(insert, insertIndex, state);

    // Note that the tokens' given locations are relative to the entire document
    // instead of being relative to the insert's index.

    // Create semantic tokens and variable references for the arugment and properties
    if (insertTokens.firstArgument !== undefined) {
        // Parse the first argument as a JS expression and capture semantic tokens & var references
        createVariableAndPropertyReferences(
            tokenizeJavaScript(
                false,
                insertTokens.firstArgument.text,
                insertTokens.firstArgument.at,
                state.textDocument,
                chapbookState,
            ),
            state,
        );
    }
    for (const [, propValueToken] of Object.values(insertTokens.props) as [
        Token,
        Token,
    ][]) {
        // Parse properties' values as a JavaScript expression
        createVariableAndPropertyReferences(
            tokenizeJavaScript(
                false,
                propValueToken.text,
                propValueToken.at,
                state.textDocument,
                chapbookState,
            ),
            state,
        );
    }

    // Parse the insert contents
    parseInsertContents(insertTokens, state, chapbookState);
}

/**
 * Parse either a script passage or [JavaScript] modifier block as a JavaScript script.
 *
 * @param text Text to parse.
 * @param textIndex Index in the document where the text begins (zero-based).
 * @param state Parsing state.
 * @param chapbookState Chapbook-specific parsing state.
 * @param options Options.
 * @param options.isScriptPassage If True, we're parsing a plain script passage
 * (or a script file that we're treating as one).
 */
function parseScript(
    text: string,
    textIndex: number,
    state: ParsingState,
    chapbookState: ChapbookParsingState,
    { isScriptPassage = false }: { isScriptPassage?: boolean } = {},
): void {
    findAndParseEngineExtensions(text, textIndex, state);
    // Since the script tokenizing below captures vars, only check shadowing
    findAndParseEngineStateSets(text, textIndex, state, chapbookState, {
        captureReferences: false,
    });
    // We don't have a language server for JS, so we create an embedded document
    // for it that gets passed to our completions and hover functions, but we also
    // separately tokenize it.
    createVariableAndPropertyReferences(
        tokenizeJavaScript(
            true,
            text,
            textIndex,
            state.textDocument,
            chapbookState,
            {
                isAssignmentContext: true,
                extractScriptSymbols: createChapbookScriptExtractor({
                    isScriptPassage,
                }),
                isWholeFile: state.isWholeFile,
            },
        ),
        state,
    );
    state.callbacks.onEmbeddedDocument(
        EmbeddedDocument.create(
            "script",
            "javascript",
            text,
            textIndex,
            state.textDocument,
            false,
            true,
        ),
    );
}

/**
 * Parse a text subsection of a Chapbook passage text section.
 *
 * The subsection may be controlled by a modifier, whose effects
 * are captured in the Chapbook state.
 *
 * @param subsection Subsection of the passage text section.
 * @param subsectionIndex Index in the document where the subsection begins (zero-based).
 * @param state Parsing state.
 * @param chapbookState Chapbook-specific parsing state.
 */
function parseTextSubsection(
    subsection: string,
    subsectionIndex: number,
    state: ParsingState,
    chapbookState: ChapbookParsingState,
): void {
    if (chapbookState.modifierKind === ModifierKind.Javascript) {
        parseScript(subsection, subsectionIndex, state, chapbookState);
    } else if (chapbookState.modifierKind === ModifierKind.Css) {
        state.callbacks.onEmbeddedDocument(
            EmbeddedDocument.create(
                "stylesheet",
                "css",
                subsection,
                subsectionIndex,
                state.textDocument,
            ),
        );
    } else if (chapbookState.modifierKind === ModifierKind.Note) {
        capturePreSemanticTokenFor(
            subsection,
            subsectionIndex,
            ETokenType.comment,
            [],
            chapbookState,
        );
    } else {
        // Parse Twine links first
        // The function replaces the link text with blank spaces so, if any include
        // curly braces, they don't get parsed as inserts.
        subsection = findAndParseLinks(
            subsection,
            subsectionIndex,
            state,
            chapbookState,
        );

        // Parse specific HTML tags
        subsection = findAndParseHtml(subsection, subsectionIndex, state);

        // Parse inserts
        // Parsing code taken from `render()` in `render-insert.ts` from Chapbook
        // startText is the index of the text before the opening curly bracket;
        // startCurly is the index of the bracket.
        // eslint-disable-next-line no-useless-assignment
        let startText = 0;
        let startCurly = subsection.indexOf("{");

        if (startCurly !== -1) {
            // Scan forward until we reach:
            // -   another '{' outside of a string value, indicating that the original '{'
            //     isn't the start of an insert
            // -   a single or double quote, indicating the start of a string value
            // -   a '}' that isn't inside a string, indicating the end of a possible
            //     insert
            let inString = false;
            let stringDelimiter;

            for (let i = startCurly + 1; i < subsection.length; i++) {
                switch (subsection[i]) {
                    case "{":
                        if (!inString) {
                            startCurly = i;
                            inString = false;
                        }
                        break;

                    case "'":
                    case '"':
                        // Ignore backslashed quotes.
                        if (i > 0 && subsection[i - 1] !== "\\") {
                            // Toggle inString status as needed.
                            if (!inString) {
                                inString = true;
                                stringDelimiter = subsection[i];
                            } else if (
                                inString &&
                                stringDelimiter === subsection[i]
                            ) {
                                inString = false;
                            }
                        }
                        break;

                    case "}":
                        if (!inString) {
                            // Extract the raw insert text to parse
                            const insertSrc = subsection.substring(
                                startCurly,
                                i + 1,
                            );
                            parseInsertOrVariable(
                                insertSrc,
                                subsectionIndex + startCurly,
                                state,
                                chapbookState,
                            );

                            // Advance start variables for the next match.
                            startText = i + 1;
                            startCurly = subsection.indexOf("{", startText);
                            i = startCurly;

                            if (startCurly === -1) {
                                // There are no more open curly brackets left to examine.
                                // Short-circuit the for loop to bring it to an end.
                                i = subsection.length;
                            }
                        }
                        break;
                }
            }
        }
    }
}

/**
 * Turn the raw text of a modifier into tokens.
 *
 * @param modifierText Full modifier text without the brackets ([]).
 * @param modifierIndex Index in the document where the modifier text begins (zero-based).
 * @param modifierInfo Info about the modifier that goes with the modifierText (if any).
 * @returns Tokens for the modifier, or undefined if the text doesn't match the modifier information.
 */
export function tokenizeModifier(
    modifierText: string,
    modifierIndex: number,
    modifierInfo: ChapbookFunctionInfo | undefined,
): ModifierTokens | undefined {
    const match = modifierInfo?.match.exec(modifierText) ?? undefined;
    if (match !== undefined) {
        const modifierName = match[0];
        modifierIndex += match.index;
        let modifierArg = modifierText.substring(
            match.index + modifierName.length,
        );
        let modifierArgIndex = modifierIndex + modifierName.length;
        [modifierArg, modifierArgIndex] = skipSpaces(
            modifierArg,
            modifierArgIndex,
        );
        return {
            name: Token.create(modifierName, modifierIndex),
            firstArgument:
                modifierArg !== ""
                    ? Token.create(modifierArg, modifierArgIndex)
                    : undefined,
        };
    }

    return undefined;
}

/**
 * Split the text inside a modifier's brackets into its modifiers.
 *
 * Modifiers are separated by a `;` that isn't inside a double-quoted string.
 * (Single quotes don't count, as "con't" is a modifier.)
 *
 * @param rawModifiers Text inside the modifier's brackets.
 * @returns Each modifier's start and end in the text. A modifier ends at its
 * `;` or the end of the text.
 */
export function splitModifiers(
    rawModifiers: string,
): { start: number; end: number }[] {
    const modifiers: { start: number; end: number }[] = [];
    let start = 0;
    for (let i = 0; i < rawModifiers.length; ++i) {
        if (rawModifiers[i] === '"') {
            // Skip to the matching quote mark
            for (i = i + 1; i < rawModifiers.length; i++) {
                if (rawModifiers[i] === '"' && rawModifiers[i - 1] !== "\\") {
                    break;
                }
            }
        } else if (rawModifiers[i] === ";") {
            modifiers.push({ start, end: i });
            start = i + 1;
        }
    }
    modifiers.push({ start, end: rawModifiers.length });
    return modifiers;
}

/**
 * Parse the contents of a Chapbook modifier.
 *
 * @param modifierText Full modifier text without the brackets ([]).
 * @param modifierIndex Index in the document where the modifier text begins (zero-based).
 * @param state Parsing state.
 * @param chapbookState Chapbook-specific parsing state.
 */
function parseModifier(
    modifierText: string,
    modifierIndex: number,
    state: ParsingState,
    chapbookState: ChapbookParsingState,
): void {
    [modifierText, modifierIndex] = skipSpaces(modifierText, modifierIndex);
    if (modifierText === "") {
        return;
    }

    const modifier = chapbookState.api
        .allModifiers()
        .find((i) => i.match.test(modifierText));

    const modifierTokens = tokenizeModifier(
        modifierText,
        modifierIndex,
        modifier,
    );
    // If we recognize the modifier, check its version and let it parse the contents,
    // which can set the text block state in chapbookState
    if (modifier !== undefined && modifierTokens !== undefined) {
        // Store a reference to the insert
        state.callbacks.onSymbolReference(
            createSymbolFor(
                modifierTokens.name.text,
                modifierTokens.name.at,
                OChapbookSymbolKind.BuiltInModifier,
                state.textDocument,
            ),
        );

        // Handle modifier-specific parsing, which can set the text block state in chapbookState
        // (This needs to be done before setting tokens)
        modifier.parse(modifierText, state, chapbookState);

        // Tokenize the first token as a macro, unless the modifier is a note.
        // Also capture whether or not the modifier is deprecated.
        const deprecated =
            modifier?.deprecated !== undefined &&
            isVersionAtLeast(
                state.storyFormat?.formatVersion,
                modifier.deprecated,
            );
        capturePreSemanticTokenFor(
            modifierTokens.name.text,
            modifierTokens.name.at,
            chapbookState.modifierKind === ModifierKind.Note
                ? ETokenType.comment
                : ETokenType.macro,
            deprecated ? [ETokenModifier.deprecated] : [],
            chapbookState,
        );

        // Validate the function information and its first argument
        for (const diagnostic of validateFunctionAndFirstArgument(
            modifier,
            modifierTokens.name,
            modifierTokens.firstArgument,
            state.storyFormat?.formatVersion,
            state.textDocument,
        )) {
            logRawDiagnostic(diagnostic, state);
        }

        // If there's an argument to the modifier, tokenize and parse it
        if (modifierTokens.firstArgument !== undefined) {
            // If the modifier's argument has a type, then we tokenize it as JS.
            // Otherwise, tokenize it as function parameters
            if (modifier.firstArgument?.type !== undefined) {
                createVariableAndPropertyReferences(
                    tokenizeJavaScript(
                        false,
                        modifierTokens.firstArgument.text,
                        modifierTokens.firstArgument.at,
                        state.textDocument,
                        chapbookState,
                    ),
                    state,
                );
            } else {
                // Tokenize
                capturePreSemanticTokenFor(
                    modifierTokens.firstArgument.text,
                    modifierTokens.firstArgument.at,
                    ETokenType.parameter,
                    [],
                    chapbookState,
                );
            }

            // Parsing happens after tokenizing b/c parsing can
            // change what semantic tokens apply
            parseFunctionArgument(
                modifierTokens.firstArgument,
                modifier.firstArgument?.type,
                state,
                chapbookState,
            );
        }
    } else {
        // Store a reference to the (custom) modifier
        state.callbacks.onSymbolReference(
            createSymbolFor(
                modifierText,
                modifierIndex,
                OChapbookSymbolKind.CustomModifier,
                state.textDocument,
            ),
        );

        // Tokenize the entire thing as a function
        capturePreSemanticTokenFor(
            modifierText,
            modifierIndex,
            ETokenType.function,
            [],
            chapbookState,
        );
    }
}

const nonFoldedModifiers = [ModifierKind.Continue];
const nonDecoratedModifiers = [ModifierKind.Continue, ModifierKind.Note];

/**
 * Capture the folding and decoration ranges for a modifier.
 *
 * @param section The text section.
 * @param sectionIndex Index in the document where the text section begins (zero-based).
 * @param modifierStartIndex Index in section where the modifier starts.
 * @param modifierEndIndex Index in section where the modifier ends.
 * @param state Parsing state.
 * @param chapbookState Chapbook-specific parsing state.
 * @returns
 */
function captureModifierRanges(
    section: string,
    sectionIndex: number,
    modifierStartIndex: number,
    modifierEndIndex: number,
    state: ParsingState,
    chapbookState: ChapbookParsingState,
): void {
    // Back up before any final runs of \r?\n
    for (
        ;
        modifierEndIndex > modifierStartIndex &&
        section[modifierEndIndex - 1] === "\n";
        modifierEndIndex -= section[modifierEndIndex - 2] === "\r" ? 2 : 1
    );
    if (modifierEndIndex === modifierStartIndex) {
        return;
    }

    const range = rangeOf(
        modifierStartIndex + sectionIndex,
        modifierEndIndex + sectionIndex,
        state.textDocument,
    );
    if (!nonFoldedModifiers.includes(chapbookState.modifierKind)) {
        state.callbacks.onFoldingRange(range);
    }
    if (
        !nonDecoratedModifiers.includes(chapbookState.modifierKind) &&
        range.end.line > range.start.line
    ) {
        // Modifier content starts after its first line.
        // Since the decoration encompasses the whole line, make the end character
        // super large. Otherwise, as the user types at the end of the line, the
        // decoration will vanish since the cursor won't be within this range until
        // the ranges update.
        state.callbacks.onDecorationRange({
            type: DecorationType.ChapbookModifierContent,
            range: Range.create(range.start.line + 1, 0, range.end.line, 9999),
        });
    }
}

/**
 * Parse the text section of a Chapbook passage.
 *
 * @param section The text section.
 * @param sectionIndex Index in the document where the text section begins (zero-based).
 * @param state Parsing state.
 * @param chapbookState Chapbook-specific parsing state.
 */
function parseTextSection(
    section: string,
    sectionIndex: number,
    state: ParsingState,
    chapbookState: ChapbookParsingState,
): void {
    // Go through the text modifier block by modifier block,
    // starting with no modifier
    chapbookState.modifierKind = ModifierKind.None;
    modifierRegex.lastIndex = 0;
    let previousModifierStartIndex = 0, // Where the [modifier] starts
        previousModifierEndIndex = 0;

    for (const m of section.matchAll(modifierRegex)) {
        // If there was a previous modifier that wasn't [continue], capture folding and decoration ranges for it
        if (previousModifierEndIndex > 0) {
            captureModifierRanges(
                section,
                sectionIndex,
                previousModifierStartIndex,
                m.index,
                state,
                chapbookState,
            );
        }

        // Parse the text from just after the previous modifier to just before the current one
        parseTextSubsection(
            section.slice(previousModifierEndIndex, m.index),
            sectionIndex + previousModifierEndIndex,
            state,
            chapbookState,
        );

        // Reset the modifier type
        chapbookState.modifierKind = ModifierKind.None;

        // Check for spaces before/after the modifier, which causes Chapbook to ignore them
        if (m[1] !== "") {
            logDiagnosticFor(
                DiagnosticCodes.ChapbookNoSpacesBeforeModifiers,
                m[1],
                sectionIndex + m.index,
                state,
            );
        }
        if (m[3] !== "") {
            // The +2 in the index is for the modifier's two brackets ([])
            logDiagnosticFor(
                DiagnosticCodes.ChapbookNoSpacesAfterModifiers,
                m[3],
                sectionIndex + m.index + 2 + m[1].length + m[2].length,
                state,
            );
        }

        const rawModifiers = m[2];
        // The + 1 is to account for the modifier's opening brace ([)
        const rawModifiersIndex = m.index + m[1].length + 1;
        for (const { start, end } of splitModifiers(rawModifiers)) {
            const modifier = rawModifiers.slice(start, end);
            if (modifier === "") continue;
            parseModifier(
                modifier,
                sectionIndex + rawModifiersIndex + start,
                state,
                chapbookState,
            );
        }

        previousModifierStartIndex = m.index;
        previousModifierEndIndex = m.index + m[0].length;
        // Skip the end line terminator(s)
        if (section[previousModifierEndIndex] === "\n")
            previousModifierEndIndex++;
        else if (
            section[previousModifierEndIndex] === "\r" &&
            section[previousModifierEndIndex + 1] === "\n"
        ) {
            previousModifierEndIndex += 2;
        }
    }

    // Capture a final folding range, if there was an active modifier
    if (previousModifierEndIndex > 0) {
        captureModifierRanges(
            section,
            sectionIndex,
            previousModifierStartIndex,
            section.length,
            state,
            chapbookState,
        );
    }

    // Parse the text remaining after the final modifier
    parseTextSubsection(
        section.slice(previousModifierEndIndex),
        sectionIndex + previousModifierEndIndex,
        state,
        chapbookState,
    );
}

/**
 * Parse only the variables and their properties being set in the vars section of a Chapbook passage.
 *
 * @param section The vars section.
 * @param sectionIndex Index in the document where the vars section begins (zero-based).
 * @param state Parsing state
 */
function parseVarsSectionForSetVarsAndPropsOnly(
    section: string,
    sectionIndex: number,
    state: ParsingState,
): void {
    // Parse line by line
    varsLineVarOnlyExtractionRegex.lastIndex = 0;
    for (const m of section.matchAll(varsLineVarOnlyExtractionRegex)) {
        // Matches are [line (0), leading whitespace (1), variable name (and properties) being set (2; may not be there)]
        if (m[2] !== undefined) {
            const ndx = sectionIndex + m.index + m[1].length;
            let scope = "";
            for (const [i, elem] of m[2].split(".").entries()) {
                state.callbacks.onSymbolReference({
                    contents: scope + elem,
                    location: createLocationFor(
                        elem,
                        ndx + scope.length,
                        state.textDocument,
                    ),
                    kind:
                        i == 0
                            ? OChapbookSymbolKind.VariableSet
                            : OChapbookSymbolKind.PropertySet,
                });
                scope += `${elem}.`;
            }
        }
    }
}

/**
 * Parse the vars section of a Chapbook passage.
 *
 * @param section The vars section.
 * @param sectionIndex Index in the document where the vars section begins (zero-based).
 * @param state Parsing state.
 */
function parseVarsSection(
    section: string,
    sectionIndex: number,
    state: ParsingState,
    chapbookState: ChapbookParsingState,
): void {
    // Decorate the vars section minus the end \r?\n
    let varsEndIndex = section.length;
    for (
        ;
        varsEndIndex > 1 && section[varsEndIndex - 1] === "\n";
        varsEndIndex -= section[varsEndIndex - 2] === "\r" ? 2 : 1
    );
    if (varsEndIndex > 0) {
        const range = rangeOf(
            0 + sectionIndex,
            varsEndIndex + sectionIndex,
            state.textDocument,
        );
        // Since this decorator encompasses the whole line, make the end character
        // super large. Otherwise, as the user types at the end of the line, the
        // decoration will vanish since the cursor won't be within this range until
        // the ranges update.
        range.end.character = 9999;
        state.callbacks.onDecorationRange({
            type: DecorationType.ChapbookVarsSection,
            range: range,
        });
    }

    // Parse line by line
    varsLineExtractionRegex.lastIndex = 0;
    for (const m of section.matchAll(varsLineExtractionRegex)) {
        // Matches are [line (0), leading whitespace (1), contents (2)]
        // Skip blank lines
        if (m[0].trim() === "") continue;

        const colonIndex = m[2].indexOf(":");
        // If the colon is missing, the entire line will be ignored
        if (colonIndex === -1) {
            logDiagnosticFor(
                DiagnosticCodes.ChapbookMissingColon,
                m[0],
                sectionIndex + m.index,
                state,
            );
            continue;
        }
        let name = m[2].slice(0, colonIndex).trimEnd();
        const nameIndex = m.index + m[1].length;

        // Check for a condition
        const conditionMatch = conditionRegex.exec(name);
        if (conditionMatch !== null) {
            // Matches are [whole thing (0), (condition)\s* (1), (condition) (2), condition (3), ignored text (4)]
            name = name.slice(0, conditionMatch.index).trimEnd();
            const conditionMatchIndex = nameIndex + conditionMatch.index;

            // Make sure the condition ends in a closing parenthesis
            if (conditionMatch[2].slice(-1) !== ")") {
                logDiagnosticFor(
                    DiagnosticCodes.MissingCloseParen,
                    "",
                    sectionIndex +
                        conditionMatchIndex +
                        conditionMatch[0].length,
                    state,
                );
            } else {
                createVariableAndPropertyReferences(
                    tokenizeJavaScript(
                        false,
                        conditionMatch[3],
                        sectionIndex +
                            conditionMatchIndex +
                            conditionMatch[0].indexOf(conditionMatch[3]),
                        state.textDocument,
                        chapbookState,
                    ),
                    state,
                );

                // Check for ignored text
                if (conditionMatch[4] !== "") {
                    logDiagnosticFor(
                        DiagnosticCodes.ChapbookIgnoredText,
                        conditionMatch[4].trimEnd(),
                        sectionIndex +
                            conditionMatchIndex +
                            conditionMatch[1].length,
                        state,
                    );
                }
            }
        }

        // Make sure the name has no spaces
        const spaceMatch = /\s+/.exec(name);
        if (spaceMatch !== null) {
            logDiagnosticFor(
                DiagnosticCodes.ChapbookNoSpacesInVariableNames,
                spaceMatch[0],
                sectionIndex + nameIndex + spaceMatch.index,
                state,
            );
            name = name.slice(0, spaceMatch.index);
        }

        logShadowedVariableDiagnostic(name, sectionIndex + nameIndex, state);

        const [value, valueIndex] = skipSpaces(
            m[2].slice(colonIndex + 1),
            m.index + m[1].length + colonIndex + 1,
        );

        // Capture the variable name reference as being set by this vars section
        // and update the token for the name to show that it's being modified.
        const nameTokens = tokenizeJavaScript(
            false,
            name,
            sectionIndex + nameIndex,
            state.textDocument,
            chapbookState,
        );
        // An object literal's keys are set, too (`player: {hp: 3}` sets `player.hp`)
        // Skip an empty name, which isn't a valid variable
        if (name !== "") {
            const { shape, properties } = describeValueText(
                value,
                name,
                sectionIndex + valueIndex,
                state.textDocument,
                chapbookState.hostGlobals,
            );
            setPathShape(nameTokens, name, shape);
            nameTokens.properties.push(...properties);
        }
        createVariableAndPropertyReferences(nameTokens, state, true);
        // Capture tokens for variables and properties
        const varsAndProps = name.split(".");
        for (let i = 0, ndx = nameIndex; i < varsAndProps.length; ++i) {
            capturePreSemanticTokenFor(
                varsAndProps[i],
                sectionIndex + ndx,
                i == 0 ? ETokenType.variable : ETokenType.property,
                [ETokenModifier.modification],
                chapbookState,
            );
            ndx += varsAndProps[i].length + 1; // + 1 for the period
        }

        // Handle the value
        createVariableAndPropertyReferences(
            tokenizeJavaScript(
                false,
                value,
                sectionIndex + valueIndex,
                state.textDocument,
                chapbookState,
            ),
            state,
        );
    }
}

/**
 * A Chapbook passage divided into the vars and content sections.
 */
interface ChapbookPassageParts {
    // Text of the vars section, not including the "--" separator, if it exists.
    vars?: string;
    // Text of the content section.
    content: string;
    // Index where the content is relative to the start of the passage.
    contentIndex: number;
}

/**
 * Divide a Chapbook passage into the (optional) vars section and the text.
 *
 * @param passageText Full text of the passage.
 * @returns Information about the vars section, or undefined if there is no vars section.
 */
export function divideChapbookPassage(
    passageText: string,
): ChapbookPassageParts {
    const passageParts: ChapbookPassageParts = {
        content: passageText,
        contentIndex: 0,
    };
    const varSeparatorMatch = varsSepRegex.exec(passageText);
    if (varSeparatorMatch !== null) {
        passageParts.vars = passageText.slice(0, varSeparatorMatch.index);
        passageParts.contentIndex =
            varSeparatorMatch.index + varSeparatorMatch[0].length;
        passageParts.content = passageParts.content.slice(
            passageParts.contentIndex,
        );
    }
    return passageParts;
}

/**
 * Parse the text of a Chapbook passage.
 *
 * @param passageText Passage text to parse.
 * @param textIndex Index of the text in the document (zero-based).
 * @param state Parsing state.
 * @param api Chapbook parser API.
 */
export function parsePassageText(
    passageText: string,
    textIndex: number,
    state: ParsingState,
    api: ChapbookParserAPI,
): void {
    const chapbookState: ChapbookParsingState = {
        modifierKind: ModifierKind.None,
        passageTokens: {},
        hostGlobals: chapbookHostGlobals,
        api: api,
    };

    if (state.parseLevel !== ParseLevel.Full) {
        if (state.parseLevel === ParseLevel.PassageNames) {
            // Even if we don't parse passage contents, look for calls to
            // `engine.extend()` so we can capture custom inserts and modifiers
            findAndParseEngineExtensions(passageText, textIndex, state);
            // and `engine.state.set()` to capture variables
            findAndParseEngineStateSets(
                passageText,
                textIndex,
                state,
                chapbookState,
            );
            // as well as variables being set
            const passageParts = divideChapbookPassage(passageText);
            if (passageParts.vars !== undefined) {
                parseVarsSectionForSetVarsAndPropsOnly(
                    passageParts.vars,
                    textIndex,
                    state,
                );
            }
        }
        return;
    }

    if (state.currentPassage?.isScript) {
        // If it's a script passage, parse it as a script instead of Chapbook
        parseScript(passageText, textIndex, state, chapbookState, {
            isScriptPassage: true,
        });
    } else {
        const passageParts = divideChapbookPassage(passageText);
        if (passageParts.vars !== undefined) {
            parseVarsSection(
                passageParts.vars,
                textIndex + 0,
                state,
                chapbookState,
            );
        }
        // Generate an embedded HTML document for the entire passage
        state.callbacks.onEmbeddedDocument(
            EmbeddedDocument.create(
                (state.currentPassage?.name.contents ?? "placeholder").replace(
                    " ",
                    "-",
                ),
                "html",
                passageParts.content,
                textIndex + passageParts.contentIndex,
                state.textDocument,
                true,
            ),
        );

        parseTextSection(
            passageParts.content,
            textIndex + passageParts.contentIndex,
            state,
            chapbookState,
        );
    }

    // Submit semantic tokens in document order
    // (taking advantage of object own key enumeration order)
    for (const t of Object.values(chapbookState.passageTokens)) {
        logSemanticTokenFor(t.text, t.at, t.type, t.modifiers, state);
    }
}
