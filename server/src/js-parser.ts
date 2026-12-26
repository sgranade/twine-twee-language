import * as acorn from "acorn";
import * as acornLoose from "acorn-loose";
import * as acornWalk from "acorn-walk";
import * as eslintScope from "eslint-scope";
import type * as ESTree from "estree";
import { DiagnosticSeverity } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import type { DiagnosticCode } from "@tt3/shared";
import { improveAcornErrorMessage } from "./acorn-errors";
import type { QuotedSpan } from "./acorn-errors";
import { ParserWithState } from "./acorn-errors/parser-state";
import { ParseEcmaVersion, ScopeEcmaVersion } from "./ecma-version";
import {
    StoryFormatParsingState,
    capturePreSemanticTokenFor,
} from "./passage-text-parsers/types";
import {
    Callable,
    calleeFlag,
    ValueShape,
    shapeFlags,
    Shorthand,
    shorthandFlag,
    shorthandKeyFlag,
    shorthandValueFlag,
    Sigiled,
    sigilFlag,
} from "./project-index";
import {
    createScriptAnalysis,
    isIdentifierName,
    MISSING_IDENTIFIER,
    ObjectAssignCall,
    ScriptAnalysis,
    StaticName,
} from "./script-analysis";
import { ETokenType, TokenModifier, TokenType } from "./semantic-tokens";
import { Label, DiagnosticFix } from "./types";
import { createLocationFor } from "./utilities";

/**
 * Conversion from Javascript typeof string to semantic token type.
 */
const typeofToSemantic: Record<string, TokenType> = {
    string: ETokenType.string,
    number: ETokenType.number,
    boolean: ETokenType.keyword,
};

// Note to me: we're tracking root-declared script variables and "conditional" bare names
// for Chapbook. In it, a bare unbound name is a reference when the project defines that
// variable elsewhere and it's not bound by a root-level declaration in any story script
// file or script passage. That's a side-effect of how the story format mirrors state
// variables.

/**
 * What a script-code variable occurrence is when it isn't an ordinary variable.
 *
 * - `conditional-reference`: a bare name that counts only when the project
 * defines it elsewhere and no root-level declaration binds it.
 * - `root-declaration`: a root-level declaration.
 * - `global-export`: a name written as `window.<name>` or `globalThis.<name>`,
 *   which makes it an actual factual global.
 * - `unbound-name`: a bare name nothing binds where it's used.
 * - `template-definition`: a SugarCube template name a `Template.add` call
 *   defines.
 * - `template-reference`: a SugarCube template name another `Template` method
 *   is passed.
 * - `macro-definition`, `container-macro-definition`: a SugarCube story
 *   macro name a `Macro.add` call defines, as a container if its definition
 *   has `tags`.
 * - `macro-alias-definition`: a SugarCube story macro name a `Macro.add` call
 *   defines as an alias of another macro.
 * - `macro-alias-target`: a macro name a `Macro.add` call gives as the
 *   one copied by an alias.
 * - `macro-child-tag-definition`: a child tag name in a `Macro.add`
 *   definition's `tags`.
 * - `audio-track-definition`, `audio-group-definition`, `playlist-definition`:
 *   a SugarCube audio ID a `SimpleAudio` collection's `add` call defines.
 * - `audio-track-reference`, `audio-group-reference`: a SugarCube audio ID in
 *   a `SimpleAudio.select` selector.
 * - `object-assign-target`: the full path that `Object.assign` copies sources
 *   into, w/the shape they give it. Its range is empty, since the target's own
 *   name is a separate read.
 */
export type ScriptOccurrenceRole =
    | "conditional-reference"
    | "root-declaration"
    | "global-export"
    | "unbound-name"
    | "template-definition"
    | "template-reference"
    | "macro-definition"
    | "container-macro-definition"
    | "macro-alias-definition"
    | "macro-alias-target"
    | "macro-child-tag-definition"
    | "audio-track-definition"
    | "audio-group-definition"
    | "playlist-definition"
    | "audio-track-reference"
    | "audio-group-reference"
    | "object-assign-target";

/**
 * Label for a parsed javascript variable.
 */
export interface JSVariableLabel extends Label, Sigiled, Shorthand, ValueShape {
    /**
     * What the variable is if it isn't a story variable.
     */
    role?: ScriptOccurrenceRole;
    /**
     * Name of the macro that a `macro-alias-definition` copies, if it's
     * readable.
     */
    aliasTarget?: string;
    /**
     * Whether the variable is being assigned to.
     */
    assigned?: boolean;
    /**
     * Whether the variable is being removed (`delete`, `<<unset>>`).
     */
    removed?: boolean;
    /**
     * Edit, by document offsets, that turns this story-variable reference
     * into a reference to the temporary variable of the same name, if one
     * local edit can.
     */
    temporaryForm?: TextReplacement;
}

/**
 * A replacement of the text between two offsets.
 */
export interface TextReplacement {
    start: number;
    end: number;
    newText: string;
}

/**
 * Label for a parsed javascript property.
 */
export interface JSPropertyLabel extends Label, Shorthand, ValueShape {
    /**
     * The property's prefix, if known. A reference for `subprop` from `var.prop.subprop` will
     * have a prefix of `var.prop`.
     */
    prefix?: string;
    /**
     * Whether the property is being assigned to.
     */
    assigned?: boolean;
    /**
     * Whether the property is the callee of a call or `new` (e.g. `push` in `arr.push(x)`)
     */
    isCallee?: boolean;
}

export namespace JSPropertyLabel {
    /**
     * Type guard for JSPropertyLabel.
     */
    export function is(val: unknown): val is JSPropertyLabel {
        if (typeof val !== "object" || Array.isArray(val) || val === null)
            return false;
        return (
            (val as JSPropertyLabel).contents !== undefined &&
            (val as JSPropertyLabel).location !== undefined &&
            ((val as JSPropertyLabel).prefix !== undefined ||
                (val as JSPropertyLabel).assigned !== undefined)
        );
    }
}

/**
 * Errors from javascript parsing.
 */
interface JSDiagnostic {
    /**
     * Start index in the document where the diagnostic occurs.
     */
    start: number;
    /**
     * End index in the document where the diagnostic occurs.
     */
    end: number;
    message: string;
    /**
     * Where the message quotes the parsed text, if it does. Its start and end
     * are indices in the document.
     */
    quoted?: QuotedSpan;
    severity: DiagnosticSeverity;
}

/**
 * Results of tokenizing JavaScript
 */
export interface TokenizedJS {
    variables: JSVariableLabel[];
    properties: JSPropertyLabel[];
    error?: JSDiagnostic;
    diagnostics?: TokenizedJSDiagnostic[]; // From story-format script extractors
}

/**
 * A diagnostic found while tokenizing JavaScript.
 */
export interface TokenizedJSDiagnostic {
    code: DiagnosticCode;
    message: string;
    start: number;
    end: number;
    preferredFix?: DiagnosticFix;
}

/**
 * A story-variable occurrence found by a format-specific script extractor.
 */
export interface ScriptVariableOccurrence
    extends Sigiled, Shorthand, ValueShape {
    /** The variable's name, including any sigil. */
    text: string;
    /** The text the occurrence's range covers if it differs from `text` (e.g. it excludes a sigil). */
    rangeText?: string;
    at: number;
    assigned: boolean;
    /** Whether the occurrence removes the variable (`delete`). */
    removed?: boolean;
    /**
     * Edit, by offsets in the script text, that turns this story-variable
     * reference into a reference to the temporary variable of the same name.
     */
    temporaryForm?: TextReplacement;
    role?: ScriptOccurrenceRole;
    /** Name of the macro that a `macro-alias-definition` copies, if it's readable. */
    aliasTarget?: string;
}

/**
 * A story-property occurrence found by a format-specific script extractor.
 */
export interface ScriptPropertyOccurrence extends Shorthand, ValueShape {
    text: string;
    at: number;
    scope: string;
    assigned: boolean;
    isCallee: boolean;
}

/**
 * Turn names into occurrences w/a role, for names that aren't story
 * variables.
 *
 * @param names Names to turn into occurrences.
 * @param role The occurrences' role.
 * @returns Script variable occurrences.
 */
export function roleOccurrences(
    names: StaticName[],
    role: ScriptOccurrenceRole,
): ScriptVariableOccurrence[] {
    return names.map(({ name, start }) => ({
        text: name,
        at: start,
        assigned: false,
        role,
    }));
}

/**
 * A diagnostic found by a format-specific script extractor.
 */
export interface ScriptDiagnosticOccurrence {
    code: DiagnosticCode;
    message: string;
    text: string;
    at: number;
    preferredFix?: DiagnosticFix;
}

/**
 * Story-format-specific extraction of story variables and properties from script code.
 */
export type ScriptSymbolExtractor = (context: {
    ast: acorn.Node;
    text: string;
    scopeManager: eslintScope.ScopeManager;
    isGlobalName: (name: string) => boolean;
    isAssignmentContext: boolean;
}) => {
    variables: ScriptVariableOccurrence[];
    properties: ScriptPropertyOccurrence[];
    diagnostics?: ScriptDiagnosticOccurrence[];
};

/**
 * Mark every variable and property in tokenized JavaScript as assigned.
 *
 * @param tokens Tokenized JavaScript to mark in place.
 * @param options.opaque True to also mark every assignment as opaque
 * (i.e. we don't know the shape of the object being assigned to it).
 */
export function markTokensAsAssigned(
    tokens: TokenizedJS,
    { opaque = false }: { opaque?: boolean } = {},
): void {
    for (const label of [...tokens.variables, ...tokens.properties]) {
        label.assigned = true;
        if (opaque) label.opaque = true;
    }
}

/**
 * Mark every assignment in tokenized JavaScript as opaque.
 *
 * @param tokens Tokenized JavaScript to mark in place.
 */
export function markTokenAssignmentsOpaque(tokens: TokenizedJS): void {
    for (const label of [...tokens.variables, ...tokens.properties]) {
        if (label.assigned) label.opaque = true;
    }
}

/**
 * JavaScript global names.
 *
 * Note that browser and library globals come from story formats,
 * as there are some (like `location` or `history`) that they may want
 * to accept so story authors can use them even though they're also
 * browser globals.
 */
export const ecmaScriptGlobals: ReadonlySet<string> = new Set([
    // Taken from https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects
    "Object",
    "Function",
    "Boolean",
    "Symbol",
    "Error",
    "AggregateError",
    "EvalError",
    "RangeError",
    "ReferenceError",
    "SuppressedError",
    "SyntaxError",
    "TypeError",
    "URIError",
    "Number",
    "BigInt",
    "Math",
    "Date",
    "Temporal",
    "String",
    "RegExp",
    "Array",
    "Int8Array",
    "Uint8Array",
    "Uint8ClampedArray",
    "Int16Array",
    "Uint16Array",
    "Int32Array",
    "Uint32Array",
    "BigInt64Array",
    "BigUint64Array",
    "Float16Array",
    "Float32Array",
    "Float64Array",
    "Map",
    "Set",
    "WeakMap",
    "WeakSet",
    "ArrayBuffer",
    "SharedArrayBuffer",
    "DataView",
    "Atomics",
    "JSON",
    "WeakRef",
    "FinalizationRegistry",
    "Iterator",
    "AsyncIterator",
    "Promise",
    "GeneratorFunction",
    "AsyncGeneratorFunction",
    "Generator",
    "AsyncGenerator",
    "AsyncFunction",
    "DisposableStack",
    "AsyncDisposableStack",
    "Reflect",
    "Proxy",
    "Intl",
    // These next are actually keywords (minus `null` b/c it parses
    // as a `Literal`)
    "undefined",
    "NaN",
    "Infinity",
    "globalThis",
    // Function properties
    "parseInt",
    "parseFloat",
    "isNaN",
    "isFinite",
    "encodeURI",
    "encodeURIComponent",
    "decodeURI",
    "decodeURIComponent",
    "escape",
    "unescape",
    "eval",
]);

// This is hacky, but we're going to ignore properties at any depth whose last
// segment matches a property of built-in objects' instances. Names an author
// is likely to choose (`name`, `message`, `size`, ...) are deliberately absent.
// Taken from https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects
const builtInJSObjectInstanceProperties = new Set([
    "prototype", // Object
    "arguments", // Function
    "caller", // Function
    "length", // Function, String, Array
    "dotAll", // RegExp
    "hasIndices", // RegExp
    "ignoreCase", // RegExp
    "multiline", // RegExp
    "sticky", // RegExp
    "unicode", // RegExp
    "unicodeSets", // RegExp
    "lastIndex", // RegExp
    "byteLength", // ArrayBuffer, SharedArrayBuffer, DataView
    "detached", // ArrayBuffer
    "maxByteLength", // ArrayBuffer, SharedArrayBuffer
    "resizable", // ArrayBuffer
    "growable", // SharedArrayBuffer
    "byteOffset", // DataView
    "disposed", // DisposableStack, AsyncDisposableStack
    "constructor", // Object
]);

// Built-in method names. These are only exempt when the property is called
// (`$arr.push(x)`), so a plain read like `$player.keys` still warns.
const builtInJSMethodNames = new Set([
    // Array
    "push",
    "pop",
    "shift",
    "unshift",
    "slice",
    "splice",
    "concat",
    "join",
    "indexOf",
    "lastIndexOf",
    "includes",
    "find",
    "findIndex",
    "filter",
    "map",
    "reduce",
    "forEach",
    "some",
    "every",
    "sort",
    "reverse",
    "flat",
    "at",
    "copyWithin",
    "fill",
    "findLast",
    "findLastIndex",
    "flatMap",
    "reduceRight",
    "toReversed",
    "toSorted",
    "toSpliced",
    "with",
    // String
    "trim",
    "toUpperCase",
    "toLowerCase",
    "replace",
    "split",
    "startsWith",
    "endsWith",
    "padStart",
    "padEnd",
    "repeat",
    "charAt",
    "charCodeAt",
    "codePointAt",
    "isWellFormed",
    "localeCompare",
    "match",
    "matchAll",
    "normalize",
    "replaceAll",
    "search",
    "substr",
    "substring",
    "toLocaleLowerCase",
    "toLocaleUpperCase",
    "toWellFormed",
    "trimEnd",
    "trimLeft",
    "trimRight",
    "trimStart",
    // Object
    "toString",
    "valueOf",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    // Map, Set (and Array's `keys`, `values` and `entries`)
    "get",
    "set",
    "has",
    "add",
    "delete",
    "clear",
    "keys",
    "values",
    "entries",
    // Promise
    "then",
    "catch",
    "finally",
    // Number
    "toExponential",
    "toFixed",
    "toPrecision",
    // Date
    "getDate",
    "getDay",
    "getFullYear",
    "getHours",
    "getMilliseconds",
    "getMinutes",
    "getMonth",
    "getSeconds",
    "getTime",
    "getTimezoneOffset",
    "getUTCDate",
    "getUTCDay",
    "getUTCFullYear",
    "getUTCHours",
    "getUTCMilliseconds",
    "getUTCMinutes",
    "getUTCMonth",
    "getUTCSeconds",
    "setDate",
    "setFullYear",
    "setHours",
    "setMilliseconds",
    "setMinutes",
    "setMonth",
    "setSeconds",
    "setTime",
    "setUTCDate",
    "setUTCFullYear",
    "setUTCHours",
    "setUTCMilliseconds",
    "setUTCMinutes",
    "setUTCMonth",
    "setUTCSeconds",
    "toDateString",
    "toISOString",
    "toJSON",
    "toLocaleDateString",
    "toLocaleTimeString",
    "toTimeString",
    "toUTCString",
    // RegExp
    "exec",
    "test",
    // Set
    "difference",
    "intersection",
    "isDisjointFrom",
    "isSubsetOf",
    "isSupersetOf",
    "symmetricDifference",
    "union",
    // Function
    "apply",
    "bind",
    "call",
]);

/**
 * An Acorn identifier with assignment and story-variable-ness info.
 */
interface EnhancedIdentifier extends acorn.Identifier {
    _isAssignment?: boolean;
    _isStoryVariable?: boolean;
}

/**
 * What an identifier's role is: declaration (being bound via `var`/`let`/`const`;
 * function name; parameter), reference (part of a read or write of a name), or neither.
 */
type IdentifierRole = "declaration" | "reference" | "neither";

/**
 * Get a node's immediate parent from its ancestors.
 *
 * The list of ancestors includes the node itself at the end (via the `fullAncestor`
 * acorn-walk setting).
 *
 * @param ancestors Node's ancestors, ending with the node.
 * @returns The node's parent, or undefined if it has none.
 */
export function parentOf(ancestors: acorn.Node[]): acorn.AnyNode | undefined {
    return ancestors[ancestors.length - 2] as acorn.AnyNode | undefined;
}

/**
 * Is a node the operand of `delete` (as in `delete a.b`)?
 *
 * @param node Node to check.
 * @param ancestors Node's ancestors, ending with the node.
 * @returns True if the node is being deleted.
 */
export function isDeleteOperand(
    node: acorn.Node,
    ancestors: acorn.Node[],
): boolean {
    const parent = parentOf(ancestors);
    return (
        parent?.type === "UnaryExpression" &&
        parent.operator === "delete" &&
        parent.argument === node
    );
}

/**
 * Get the static dotted path of an identifier or member chain
 * (`a.b.c`), if any.
 *
 * @param node Node to inspect.
 * @returns The path, or undefined if the node isn't a static name or chain.
 */
function staticPathOf(node: acorn.AnyNode): string | undefined {
    if (node.type === "Identifier") return node.name;
    if (node.type === "ChainExpression") return staticPathOf(node.expression);
    if (node.type !== "MemberExpression") return undefined;
    const chain = captureMemberChain(node);
    if (!chain || isDynamicChain(chain)) return undefined;
    return [chain.root.name, ...chain.properties.map((p) => p.name)].join(".");
}

/**
 * Gets the static path an expression stands for, if it has one.
 */
export type StaticPathOf = (node: acorn.AnyNode) => string | undefined;

/**
 * Build a path getter that only returns story-variable-rooted paths.
 *
 * @param isGlobalName Global-name predicate.
 * @returns The path getter.
 */
function storyPathOf(isGlobalName: IsGlobalName): StaticPathOf {
    return (node) => {
        // A root that scope analysis found to be locally bound, or that's a global,
        // has no story path.
        const expr = node.type === "ChainExpression" ? node.expression : node;
        const root: EnhancedIdentifier | undefined =
            expr.type === "Identifier"
                ? expr
                : expr.type === "MemberExpression"
                  ? captureMemberChain(expr)?.root
                  : undefined;
        if (
            root === undefined ||
            root._isStoryVariable === false ||
            !isPotentialTrackedVariableName(root.name, isGlobalName)
        )
            return undefined;
        return staticPathOf(expr);
    };
}

/** Value of known shape: it's neither opaque nor has shape sources. */
const knownShape: ValueShape = {};
/** Value of unknown shape. */
const opaqueShape: ValueShape = { opaque: true };

/**
 * Combine the shapes of a value's possible parts or branches. If any
 * shape is opaque, then the combination is also opaque; otherwise
 * the sources are the union.
 *
 * @param shapes Shapes to combine.
 * @returns Combined shape.
 */
function combineShapes(shapes: ValueShape[]): ValueShape {
    if (shapes.some((s) => s.opaque)) return opaqueShape;
    const sources = [...new Set(shapes.flatMap((s) => s.shapeSources ?? []))];
    return sources.length > 0 ? { shapeSources: sources } : knownShape;
}

/**
 * Get the story path an expression copies (`$p` in `$p` or, for SugarCube,
 * `clone($p)`), if it's a shape source.
 *
 * @param value Expression to inspect.
 * @param pathOf Predicate that gets an expression's story path.
 * @returns The copied path, or undefined if the expression isn't a copy.
 */
function copiedPath(
    value: acorn.AnyNode,
    pathOf: StaticPathOf,
): string | undefined {
    // Handle SugarCube's `clone()` method for non-spread arguments
    if (
        value.type === "CallExpression" &&
        value.callee.type === "Identifier" &&
        value.callee.name === "clone" &&
        value.arguments.length === 1 &&
        value.arguments[0].type !== "SpreadElement"
    ) {
        return copiedPath(value.arguments[0], pathOf);
    }
    const path = pathOf(value);
    // Index-like segments (`$arr[0]`) are elements, not known properties
    return path?.split(".").every(isIdentifierName) ? path : undefined;
}

/**
 * What assigning a value to a path does.
 */
export interface AssignedValueDescription {
    /** The value's shape: unknown (opaque), a copy of story state (w/shape sources), or known. */
    shape: ValueShape;
    /**
     * The properties set by the static keys of any object literal the value
     * could be, including those of nested literals, in source order (e.g.
     * `p = c ? {stats: {str: 1}} : {hp: 1}` sets `p.stats`, `p.stats.str` and `p.hp`).
     */
    properties: ScriptPropertyOccurrence[];
}

/**
 * Get the expressions whose value an expression could take on, looking inside
 * `||`, `??`, `&&`, `? :` and sequences.
 *
 * @param value Expression to inspect.
 * @returns The possible values in source order. It's the expression itself if
 * it has no branches.
 */
export function possibleValues(value: acorn.AnyNode): acorn.AnyNode[] {
    switch (value.type) {
        case "ConditionalExpression":
            return [value.consequent, value.alternate].flatMap(possibleValues);
        case "LogicalExpression":
            return [value.left, value.right].flatMap(possibleValues);
        case "SequenceExpression":
            // Sequence expressions (`1, 2, 3`) return the final value
            return possibleValues(
                value.expressions[value.expressions.length - 1],
            );
        default:
            return [value];
    }
}

/**
 * Describe a value being assigned to a path.
 *
 * If the value has several possible values, a property counts as set if any of
 * them sets it.
 *
 * @param value Value being assigned, if any.
 * @param path Path being assigned (if static). Without one, no properties are set.
 * @param pathOf Gets an expression's story path, to find shape sources and
 * recognize a self-reference.
 * @param options Options.
 * @param options.assigned False if the assignment doesn't count as a write, in
 * which case the properties are reads and every shape is known.
 * @returns The value's description.
 */
export function describeAssignedValue(
    value: acorn.AnyNode | undefined,
    path: string | undefined,
    pathOf: StaticPathOf,
    { assigned = true }: { assigned?: boolean } = {},
): AssignedValueDescription {
    const described = (value ? possibleValues(value) : []).map((v) =>
        describePossibleValue(v, path, pathOf, assigned),
    );
    return {
        shape: assigned
            ? combineShapes(described.map((d) => d.shape))
            : knownShape,
        properties: described.flatMap((d) => d.properties),
    };
}

/**
 * Describe one of the possible values being assigned to a path.
 *
 * See `describeAssignedValue` for the parameters.
 */
function describePossibleValue(
    value: acorn.AnyNode,
    path: string | undefined,
    pathOf: StaticPathOf,
    assigned: boolean,
): AssignedValueDescription {
    const ofShape = (shape: ValueShape) => ({ shape, properties: [] });
    // A value that's the path itself contributes nothing (`x = x || {}` isn't opaque)
    if (path !== undefined && pathOf(value) === path)
        return ofShape(knownShape);
    // A copy of the assigned path itself contributes nothing
    const copyShape = (source: string): ValueShape =>
        source === path ? knownShape : { shapeSources: [source] };
    const source = copiedPath(value, pathOf);
    if (source !== undefined) return ofShape(copyShape(source));
    switch (value.type) {
        case "ChainExpression":
            // `a.?b`
            return describePossibleValue(
                value.expression,
                path,
                pathOf,
                assigned,
            );
        case "Identifier":
            // Globals that stand for literal values
            return ofShape(
                ["undefined", "NaN", "Infinity"].includes(value.name)
                    ? knownShape
                    : opaqueShape,
            );
        case "MemberExpression":
        case "CallExpression":
        case "TaggedTemplateExpression":
        case "NewExpression":
        case "ThisExpression":
        case "AwaitExpression":
        case "YieldExpression":
        case "SpreadElement": // A spread argument (`Object.assign(x, ...list)`)
            return ofShape(opaqueShape);
        case "ObjectExpression":
            return {
                // Only a spread of a copy is a shape source
                shape: combineShapes(
                    value.properties
                        .filter((p) => p.type === "SpreadElement")
                        .map((p) => {
                            const spread = copiedPath(p.argument, pathOf);
                            return spread === undefined
                                ? opaqueShape
                                : copyShape(spread);
                        }),
                ),
                properties:
                    path === undefined
                        ? []
                        : literalKeyProperties(value, path, pathOf, assigned),
            };
        case "AssignmentExpression":
            // `x = y = fn()` gives `x` the value of `fn()`. In `x = y = {a: 1}`,
            // `a` is recorded only as a property of `y` so that no key belongs
            // to two paths, as a rename would then edit it twice
            return ofShape(
                value.operator === "="
                    ? describeAssignedValue(value.right, path, pathOf).shape
                    : knownShape,
            );
        default:
            return ofShape(knownShape);
    }
}

/**
 * Get the properties that an object literal's static keys, and those of the
 * literals nested in it, stand for when it's assigned to a path.
 *
 * See `describeAssignedValue` for the parameters.
 */
function literalKeyProperties(
    literal: acorn.ObjectExpression,
    path: string,
    pathOf: StaticPathOf,
    assigned: boolean,
): ScriptPropertyOccurrence[] {
    return literal.properties.flatMap((prop) => {
        if (prop.type !== "Property") return [];
        const name = getStaticPropertyName(prop.key, prop.computed ?? false);
        if (!name) return [];
        const { shape, properties } = describeAssignedValue(
            prop.value,
            `${path}.${name}`,
            pathOf,
            { assigned },
        );
        return [
            {
                text: name,
                at: getPropertyNameStart(prop.key),
                scope: path,
                assigned,
                isCallee: false,
                ...shorthandKeyFlag(prop),
                ...shapeFlags(shape),
            },
            ...properties,
        ];
    });
}

/**
 * Get the occurrences that an `Object.assign` call adds beyond its arguments'
 * own names. The call does to its target's shape what assigning
 * `{...target, ...source1, ...source2}` would.
 *
 * The target isn't written, so its shape goes on an `object-assign-target`
 * occurrence and not on a write of its path.
 *
 * @param call The call's target and sources.
 * @param path Path the target stands for.
 * @param pathOf Gets an expression's story path, to find shape sources and
 * recognize a self-reference.
 * @returns The target's shape, unless it's known, as a variable occurrence,
 * and the properties the sources set.
 */
export function objectAssignOccurrences(
    { target, sources }: ObjectAssignCall,
    path: string,
    pathOf: StaticPathOf,
): {
    variables: ScriptVariableOccurrence[];
    properties: ScriptPropertyOccurrence[];
} {
    const values = sources.map((s) => describeAssignedValue(s, path, pathOf));
    const shape = combineShapes(values.map((v) => v.shape));
    return {
        variables:
            shape === knownShape
                ? []
                : [
                      {
                          text: path,
                          rangeText: "",
                          at: target.start,
                          assigned: false,
                          role: "object-assign-target",
                          ...shapeFlags(shape),
                      },
                  ],
        properties: values.flatMap((v) => v.properties),
    };
}

/**
 * Get the value assigned to an assignment target if the target takes on that
 * value. (Compound assignments like `+=` don't, so they have none.)
 *
 * @param target Identifier or member expression being assigned to.
 * @param ancestors The target's ancestors, ending with the target itself.
 * @returns The assigned value, or undefined if there isn't one.
 */
function assignedValue(
    target: acorn.AnyNode,
    ancestors: acorn.Node[],
): acorn.AnyNode | undefined {
    const parent = parentOf(ancestors);
    if (parent?.type === "AssignmentExpression" && parent.left === target) {
        return ["=", "||=", "&&=", "??="].includes(parent.operator)
            ? parent.right
            : undefined;
    }
    if (parent?.type === "VariableDeclarator" && parent.id === target) {
        return parent.init ?? undefined;
    }
    return undefined;
}

/**
 * Get the source node from which a destructuring target is unpacked (`fn()`
 * in `[a, b] = fn()`) if the target is inside a destructuring pattern.
 *
 * @param target Identifier or member expression being written.
 * @param ancestors The target's ancestors, ending with the target itself.
 * @returns The destructured source, or undefined if there isn't one.
 */
function destructuredSource(
    target: acorn.AnyNode,
    ancestors: acorn.Node[],
): acorn.AnyNode | undefined {
    let current: acorn.Node = target;
    let inPattern = false;
    for (let i = ancestors.length - 2; i >= 0; i--) {
        const ancestor = ancestors[i] as acorn.AnyNode;
        switch (ancestor.type) {
            case "ArrayPattern":
            case "ObjectPattern":
            case "RestElement":
                inPattern = true;
                break;
            case "AssignmentPattern":
                if (ancestor.left !== current) return undefined;
                break;
            case "AssignmentExpression":
                return inPattern &&
                    ancestor.left === current &&
                    ancestor.operator === "="
                    ? ancestor.right
                    : undefined;
            case "VariableDeclarator":
                return inPattern && ancestor.id === current
                    ? (ancestor.init ?? undefined)
                    : undefined;
            default:
                return undefined;
        }
        current = ancestor;
    }
    return undefined;
}

/**
 * Describe the value an assignment target is assigned: its shape and the
 * properties it sets.
 *
 * @param target Identifier or member expression being assigned to.
 * @param ancestors The target's ancestors, ending with the target itself.
 * @param path Path the target stands for (if static).
 * @param pathOf Gets an expression's story path, to find shape sources and
 * recognize a self-reference.
 * @param options Options.
 * @param options.assigned False if the assignment doesn't count as a write.
 * @returns The assigned value's description.
 */
export function describeAssignment(
    target: acorn.AnyNode,
    ancestors: acorn.Node[],
    path: string | undefined,
    pathOf: StaticPathOf,
    { assigned = true }: { assigned?: boolean } = {},
): AssignedValueDescription {
    const value = assignedValue(target, ancestors);
    if (value !== undefined || !assigned) {
        return describeAssignedValue(value, path, pathOf, { assigned });
    }
    // A target destructured from anything but a known shape is opaque since we
    // don't track its place in the source
    const { shape } = describeAssignedValue(
        destructuredSource(target, ancestors),
        undefined,
        pathOf,
    );
    return {
        shape: shape.opaque || shape.shapeSources ? opaqueShape : knownShape,
        properties: [],
    };
}

/**
 * Classify an identifier's role given its ancestors.
 *
 * @param node Node to classify.
 * @param ancestors Node's ancestors, ending with `node` itself (the
 * acorn-walk `fullAncestor` convention).
 * @returns The identifier's role.
 */
function classifyIdentifierRole(
    node: acorn.AnyNode,
    ancestors: acorn.Node[],
): IdentifierRole {
    const parent = parentOf(ancestors);

    // Consider parent-less identifiers as a reference for times when we parse just a tiny snippet
    if (!parent) return "reference";

    switch (parent.type) {
        case "VariableDeclarator":
            return parent.id === node ? "declaration" : "reference";

        case "FunctionDeclaration":
        case "FunctionExpression":
        case "ArrowFunctionExpression":
            if (parent.id === node) return "declaration"; // function name
            if (parent.params.includes(node as acorn.Pattern))
                return "declaration"; // parameter
            return "reference";

        case "Property":
        case "MethodDefinition":
        case "PropertyDefinition":
            // Static key isn't a reference or a declaration
            return parent.key === node && !parent.computed
                ? "neither"
                : "reference";

        case "MemberExpression":
            // Non-computed property key -- same reasoning as above
            return parent.property === node && !parent.computed
                ? "neither"
                : "reference";

        case "CatchClause":
            return parent.param === node ? "declaration" : "reference";

        case "ClassDeclaration":
        case "ClassExpression":
            return parent.id === node ? "declaration" : "reference";

        case "LabeledStatement":
        case "BreakStatement":
        case "ContinueStatement":
            return "neither"; // label

        case "ImportSpecifier":
        case "ImportDefaultSpecifier":
        case "ImportNamespaceSpecifier":
            return "neither"; // an import binding

        default: // Treat all other cases as references
            return "reference";
    }
}

/**
 * Is a reference a write, given the caller's assignment context?
 *
 * @param ref eslint-scope reference to the identifier.
 * @param isAssignmentContext True if write-shaped syntax counts as an assignment
 * @returns True if the reference is a write.
 */
function isWriteReference(
    ref: eslintScope.Reference,
    isAssignmentContext: boolean,
): boolean {
    // A declaration's initializer always writes. Any other write-shaped
    // syntax (`a = 1`, `a++`, `[a] = b`, `for (a of b)`) is a write only
    // in an assignment context, since elsewhere it's more often a `==`
    // typo or side effect
    return ref.init === true || (isAssignmentContext && ref.isWrite());
}

/**
 * Is a member expression in a write position, given the caller's assignment
 * context?
 *
 * This is `isWriteReference` for nodes eslint-scope has no `Reference`
 * for.
 *
 * @param node Member expression being inspected.
 * @param ancestors The node's ancestors, ending with `node` itself.
 * @param isAssignmentContext True if write-shaped syntax counts as an assignment.
 * @returns True if the member expression is in a write position.
 */
export function isWriteTarget(
    node: acorn.MemberExpression,
    ancestors: acorn.Node[],
    isAssignmentContext: boolean,
): boolean {
    if (!isAssignmentContext) return false;
    const parent = parentOf(ancestors);
    switch (parent?.type) {
        case "AssignmentExpression":
        case "AssignmentPattern":
            return parent.left === node;
        case "UpdateExpression":
            return parent.argument === node;
        case "ForInStatement":
        case "ForOfStatement":
            return parent.left === node;
        case "ArrayPattern":
        case "RestElement":
            return true;
        case "ObjectPattern":
            // acorn-walk skips the `Property` or `RestElement` between the
            // pattern and its value, so find which property (if any) holds
            // this node.
            return parent.properties.some((prop) =>
                prop.type === "Property"
                    ? prop.value === node
                    : prop.argument === node,
            );
        default:
            return false;
    }
}

/**
 * Does the top level of a program use `import` or `export`?
 */
function hasModuleSyntax(program: ESTree.Program): boolean {
    return program.body.some((node) => /^(Import|Export)/.test(node.type));
}

/**
 * Get a `Program` for eslint-scope to analyze.
 */
function toProgram(ast: acorn.Node): ESTree.Program {
    // We're already a program!
    if (ast.type === "Program") return ast as unknown as ESTree.Program;
    // Wrap an expression parse in a `Program` root
    const range: [number, number] = [ast.start, ast.end];
    return {
        type: "Program",
        sourceType: "script",
        start: ast.start,
        end: ast.end,
        range,
        body: [
            {
                type: "ExpressionStatement",
                start: ast.start,
                end: ast.end,
                range,
                expression: ast,
            },
        ],
    } as unknown as ESTree.Program;
}

/**
 * Find the outer variable that a class declaration's inner self-binding stands for.
 */
function findOuterClassVariable(
    inner: eslintScope.Variable,
): eslintScope.Variable | null {
    for (
        let scope: eslintScope.Scope | null = inner.scope.upper;
        scope;
        scope = scope.upper
    ) {
        const outer = scope.set.get(inner.name);
        if (outer) return outer;
    }
    return null;
}

/**
 * Run eslint-scope over a parsed program or expression.
 *
 * @param ast AST to analyze.
 * @returns The scope manager.
 */
export function analyzeScopes(ast: acorn.Node): eslintScope.ScopeManager {
    const program = toProgram(ast);
    return eslintScope.analyze(program, {
        ecmaVersion: ScopeEcmaVersion,
        sourceType: hasModuleSyntax(program) ? "module" : "script",
        optimistic: true,
    });
}

/**
 * Annotate variable definitions' or references' assignment status and
 * story-variable-ness in a scope.
 *
 * @param scopeManager Scope analysis of the AST to annotate.
 * @param isAssignmentContext True if write-shaped syntax counts as an assignment.
 */
function annotateVariableScopes(
    scopeManager: eslintScope.ScopeManager,
    isAssignmentContext: boolean,
) {
    const isRootScope = (scope: eslintScope.Scope): boolean =>
        scope.type === "global" || scope.type === "module";

    for (const scope of scopeManager.scopes) {
        for (const ref of scope.references) {
            const id = ref.identifier as unknown as EnhancedIdentifier;
            id._isAssignment = isWriteReference(ref, isAssignmentContext);

            let resolvedVariable = ref.resolved;
            // A class's name inside its own body resolves to an inner
            // binding. Redirect to the outer variable the class declares.
            if (resolvedVariable?.scope.type === "class") {
                const def = resolvedVariable.defs[0];
                resolvedVariable =
                    def?.node.type === "ClassDeclaration"
                        ? findOuterClassVariable(resolvedVariable)
                        : resolvedVariable;
            }
            // Counts as a story variable if nothing resolves it or it resolves
            // to a root-level declaration (global/module scope)
            id._isStoryVariable =
                !resolvedVariable || isRootScope(resolvedVariable.scope);
        }
    }
    // Root-level declarations are assignments, whether or not they have an
    // initializer (and so a write reference), and count as story vars.
    const rootScopes = scopeManager.scopes.filter(isRootScope);
    for (const scope of rootScopes) {
        for (const variable of scope.variables) {
            for (const def of variable.defs) {
                if (
                    def.type === "Variable" ||
                    def.type === "FunctionName" ||
                    def.type === "ClassName"
                ) {
                    const id = def.name as unknown as EnhancedIdentifier;
                    id._isAssignment = true;
                    id._isStoryVariable = true;
                }
            }
        }
    }
}

/**
 * Helper type for capturing the variable and all properties in a MemberExpression.
 */
type MemberChain = {
    root: EnhancedIdentifier;
    properties: MemberSegment[];
};

/**
 * One property segment of a member chain. `name` is undefined for a computed,
 * non-static segment (`obj[k]`), which has no name to track or highlight.
 */
type MemberSegment = { name: string | undefined; start: number };

/**
 * Does a member chain include any computed, non-static segment?
 *
 * @param chain Chain to inspect.
 * @returns True if any segment has no static name.
 */
function isDynamicChain(chain: MemberChain): boolean {
    return chain.properties.some((p) => p.name === undefined);
}

/**
 * Predicate for names that are globals.
 */
type IsGlobalName = (name: string) => boolean;

/**
 * Build the global-name predicate for one parse.
 *
 * @param hostGlobals Host globals supplied by the story format, if any.
 * @returns Predicate that's true for JavaScript and host globals.
 */
function globalNamePredicate(hostGlobals?: ReadonlySet<string>): IsGlobalName {
    return (name) => ecmaScriptGlobals.has(name) || !!hostGlobals?.has(name);
}

/**
 * Does a property's scope correspond to a global object?
 *
 * @param scope Scope to inspect.
 * @param isGlobalName: Global-name predicate.
 * @returns True if the scope is rooted in a global object.
 */
function isGlobalObjectScope(
    scope: string,
    isGlobalName: IsGlobalName,
): boolean {
    return isGlobalName(scope.split(".", 1)[0]);
}

/**
 * Does a property reference correspond to a built-in JS object's instance property?
 *
 * @param property Property to reference inspect, w/its full path in `contents`.
 * @param addedMethodNames Names of methods the story format adds to built-in JS objects.
 * @returns True if the property matches a built-in property or called built-in method.
 */
export function isBuiltinJSProperty(
    property: Pick<Label, "contents"> & Callable,
    addedMethodNames?: ReadonlySet<string>,
): boolean {
    // The property name is the last segment of its full path (`prop2` in
    // `var.prop1.prop2`). Instance properties are exempt anywhere; method names
    // are exempt only when the property is called.
    const name = property.contents.split(".").pop() || "";
    return (
        builtInJSObjectInstanceProperties.has(name) ||
        (!!property.isCallee &&
            (builtInJSMethodNames.has(name) || !!addedMethodNames?.has(name)))
    );
}

/**
 * A JavaScript identifier name. Reserved words count: `obj.class` is valid.
 */
const identifierNameRegexp =
    /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u;

/**
 * Get the static name of a node that is a property.
 *
 * @param property Node that contains the property.
 * @param computed Whether the property is a computed one.
 * @returns The static property name, or undefined if the property is computed and non-static.
 */
function getStaticPropertyName(
    property: acorn.AnyNode,
    computed: boolean,
): string | undefined {
    if (!computed && property.type === "Identifier") {
        // Don't treat a missing identifier marker as an actual name
        return property.name !== MISSING_IDENTIFIER ? property.name : undefined;
    }

    // A string literal key (`obj['k']`, `{'k': 1}`) has a static name only if it's
    // written as a plain identifier name, so the property's path can be spelled
    // with dots and its label range matches the source text. Numeric keys and
    // other strings (`'a.b'`, `'my key'`, `'1'`, `'\u0061'`) are treated as
    // dynamic.
    if (
        property.type === "Literal" &&
        typeof property.value === "string" &&
        identifierNameRegexp.test(property.value) &&
        property.raw?.slice(1, -1) === property.value
    ) {
        return property.value;
    }

    return undefined;
}

/**
 * Get the start of a property key's name, skipping the opening quote of a string literal.
 *
 * @param key The property's key node.
 * @returns Start of the name in the text.
 */
function getPropertyNameStart(key: acorn.AnyNode): number {
    return key.type === "Literal" && typeof key.value === "string"
        ? key.start + 1
        : key.start;
}

/**
 * Get all of the members of a member expression.
 *
 * @param node Member expression to capture all members.
 * @returns The chain of members, or undefined if an unhandleable object type is encountered in the expression.
 */
function captureMemberChain(
    node: acorn.MemberExpression,
): MemberChain | undefined {
    const props: MemberSegment[] = [];
    let current: acorn.Expression | acorn.Super = node;
    let root: EnhancedIdentifier | undefined;

    while (true) {
        if (current.type === "MemberExpression") {
            // Capture the property
            const propName = getStaticPropertyName(
                current.property,
                current.computed,
            );
            const start = getPropertyNameStart(current.property);

            props.unshift({ name: propName, start });
            current = current.object; // Head up the chain in the expression
        } else if (current.type === "Identifier") {
            // This is the variable at the root
            root = current as EnhancedIdentifier;
            break;
        } else {
            return undefined; // Don't handle other object types
        }
    }

    if (!root) return undefined;
    return { root: root, properties: props };
}

/**
 * Given a chain of static member accesses off a story variable path,
 * get the properties it stands for (e.g. `a` and `b` in `$p.a.b`),
 * stopping at the first segment that isn't static (e.g. an index or a
 * function call result).
 *
 * @param start Expression that stands for the story path.
 * @param path Story path `start` stands for.
 * @param ancestors The start's ancestors, ending with `start` itself.
 * @param memberName Predicate that gets a member expression's static
 * property name.
 * @param pathOf Predicate that gets an expression's story path to find
 * shape sources and recognize a self-reference.
 * @param isSegment True if a static property name can continue the chain.
 * @returns The chain's properties in source order.
 */
export function memberChainProperties(
    start: acorn.AnyNode,
    path: string,
    ancestors: acorn.Node[],
    memberName: (node: acorn.MemberExpression) => StaticName | undefined,
    pathOf: StaticPathOf,
    isSegment: (name: string) => boolean = () => true,
): ScriptPropertyOccurrence[] {
    const properties: ScriptPropertyOccurrence[] = [];
    let current = start;
    // Capture properties by walking up through static property accesses
    for (let depth = ancestors.length - 2; depth >= 0; depth--) {
        const up = ancestors[depth] as acorn.AnyNode;
        if (up.type !== "MemberExpression" || up.object !== current) break;
        const prop = memberName(up);
        if (!prop || !isSegment(prop.name)) break;
        const upAncestors = ancestors.slice(0, depth + 1);
        const assigned = isWriteTarget(up, upAncestors, true);
        const scope = path;
        path = `${scope}.${prop.name}`;
        const value = assigned
            ? describeAssignment(up, upAncestors, path, pathOf)
            : undefined;
        properties.push(
            {
                text: prop.name,
                at: prop.start,
                scope,
                assigned,
                isCallee: isCallee(up, parentOf(upAncestors)),
                ...shapeFlags(value?.shape ?? knownShape),
            },
            ...(value?.properties ?? []),
        );
        current = up;
    }
    return properties;
}

/**
 * Is a node the callee of a call or `new` expression (e.g. `foo` in
 * `foo(bar)`, `obj.method` in `obj.method(x)`, `Foo` in `new Foo(bar)`)?
 *
 * @param node The node to test.
 * @param parent The node's immediate parent node, if any.
 * @returns True if the node is a call or `new` callee.
 */
function isCallee(
    node: acorn.AnyNode,
    parent: acorn.AnyNode | undefined,
): boolean {
    return (
        (parent?.type === "NewExpression" ||
            parent?.type === "CallExpression") &&
        parent.callee === node
    );
}

/**
 * Is an identifier a function declaration's or function expression's own
 * name or parameter?
 *
 * @param role The identifier's classified role.
 * @param parent The identifier's immediate parent, if any.
 * @returns True if the identifier is a function's own name or parameter.
 */
function isFunctionOwnBinding(
    role: IdentifierRole,
    parent: acorn.AnyNode | undefined,
): boolean {
    return (
        role === "declaration" &&
        (parent?.type === "FunctionDeclaration" ||
            parent?.type === "FunctionExpression")
    );
}

/**
 * Is an identifier excluded from highlighting and extraction because it's a
 * function's own name or parameter?
 *
 * @param node The identifier.
 * @param role The identifier's role.
 * @param parent The identifier's immediate parent node, if any.
 * @returns True if the identifier should be excluded from both highlighting and extraction.
 */
function isExcludedIdentifier(
    node: acorn.AnyNode,
    role: IdentifierRole,
    parent: acorn.AnyNode | undefined,
): boolean {
    // A top-level function declaration's name is a write, so don't exclude it
    if (
        parent?.type === "FunctionDeclaration" &&
        parent.id === node &&
        role === "declaration"
    )
        return false;
    return isFunctionOwnBinding(role, parent);
}

/**
 * Is the name potentially a variable we want to track?
 *
 * We don't track empty names, missing identifiers from loose
 * parsing, or globals.
 *
 * @param name Identifier name.
 * @param isGlobalName Global-name predicate.
 * @returns True if the name could be a variable to be tracked.
 */
function isPotentialTrackedVariableName(
    name: string,
    isGlobalName: IsGlobalName,
): boolean {
    return !!name && name !== MISSING_IDENTIFIER && !isGlobalName(name);
}

/**
 * Is an identifier a candidate variable occurrence -- that is, one that
 * highlighting marks as a variable and extraction considers as a story
 * variable?
 *
 * @param node Identifier to test.
 * @param ancestors Node's ancestors, ending with `node` itself.
 * @param isGlobalName Global-name predicate.
 * @returns True if the identifier is a candidate story variable occurrence.
 */
function isCandidateStoryVariable(
    node: acorn.Identifier,
    ancestors: acorn.Node[],
    isGlobalName: IsGlobalName,
): boolean {
    const role = classifyIdentifierRole(node, ancestors);
    if (role === "neither") return false;
    if (isExcludedIdentifier(node, role, parentOf(ancestors))) return false;
    return isPotentialTrackedVariableName(node.name, isGlobalName);
}

/**
 * A semantic token before it's been reported to the story format parsing state
 */
interface PreSemanticToken {
    text: string; // Actual token text
    at: number; // Token location
    type: TokenType; // Type of the token
    modifiers: TokenModifier[]; // Modifiers for the token
}

/**
 * Compute semantic tokens for a parsed JavaScript program or expression.
 *
 * This pass only cares about what a token looks like (its text, position,
 * and type) and never consults scope, so it doesn't need `annotateVariableScopes`
 * to have run first.
 *
 * @param text Original unparsed text.
 * @param ast Parsed text.
 * @param isGlobalName Global-name predicate.
 * @returns Object whose keys are the token's location in the unparsed text and whose values are semantic tokens.
 */
function computeSemanticTokens(
    text: string,
    ast: acorn.Node,
    isGlobalName: IsGlobalName,
): Record<number, PreSemanticToken> {
    const tokens: Record<number, PreSemanticToken> = {};

    // We end up setting semantic tokens for some nodes multiple times (for
    // example, an Identifier and then again for a property that's an identifier).
    // We don't worry about that, though, because the walker visits the bottom-most
    // node first, then moves up to the containing expression or property, and the
    // last-set semantic token is the one that's reported.
    const addToken = (start: number, tokenText: string, type: TokenType) => {
        tokens[start] = { text: tokenText, at: start, type, modifiers: [] };
    };

    // Helper function to add a variable token if it's not a built-in JS object
    const captureVariable = (id: EnhancedIdentifier) => {
        if (!isPotentialTrackedVariableName(id.name, isGlobalName)) return;
        addToken(id.start, id.name, ETokenType.variable);
    };

    // Helper function to add a property token if it's not dynamic
    const captureProperty = (name: string | undefined, start: number) => {
        // An `undefined` name indicates a dynamic property
        if (!name) return;
        addToken(start, name, ETokenType.property);
    };

    acornWalk.fullAncestor(ast, (rawNode, _, ancestors) => {
        const node = rawNode as acorn.AnyNode;
        switch (node.type) {
            case "Identifier": {
                if (isCandidateStoryVariable(node, ancestors, isGlobalName)) {
                    captureVariable(node as EnhancedIdentifier);
                }
                break;
            }

            case "Literal": {
                if (node.raw !== undefined) {
                    const semanticType = typeofToSemantic[typeof node.value];
                    if (semanticType !== undefined) {
                        addToken(node.start, node.raw, semanticType);
                    }
                }
                break;
            }

            case "AssignmentExpression":
            case "BinaryExpression":
            case "LogicalExpression": {
                const at = text.indexOf(node.operator, node.left.end);
                addToken(at, node.operator, ETokenType.operator);
                break;
            }

            case "CallExpression":
            case "NewExpression": {
                if (node.callee.type === "Identifier") {
                    addToken(
                        node.callee.start,
                        node.callee.name,
                        ETokenType.function,
                    );
                } else if (node.callee.type === "MemberExpression") {
                    const chain = captureMemberChain(node.callee);
                    const lastProp = chain?.properties.at(-1);
                    // A non-static callee (`obj[k](x)`) has no name to mark
                    // as a function; `k` keeps its own variable token.
                    if (lastProp && lastProp.name !== undefined) {
                        addToken(
                            lastProp.start,
                            lastProp.name,
                            ETokenType.function,
                        );
                    }
                }
                break;
            }

            case "UnaryExpression":
            case "UpdateExpression": {
                const at = node.prefix
                    ? node.start
                    : node.end - node.operator.length;
                addToken(at, node.operator, ETokenType.operator);
                break;
            }

            case "MemberExpression": {
                const chain = captureMemberChain(node);
                if (!chain) break;

                // Highlighting doesn't care about scope, so (unlike extraction)
                // we don't bail out for a locally-bound root here.
                captureVariable(chain.root);
                for (const prop of chain.properties) {
                    captureProperty(prop.name, prop.start);
                }
                break;
            }

            case "Property": {
                const propName = getStaticPropertyName(
                    node.key,
                    node.computed ?? false,
                );
                if (!propName) break;

                // Unlike extraction, highlighting doesn't need to walk up the
                // ancestors to find a scope prefix: every property key gets its
                // own token regardless of nesting.
                captureProperty(propName, getPropertyNameStart(node.key));
                break;
            }

            case "VariableDeclaration": {
                addToken(node.start, node.kind, ETokenType.keyword);
                break;
            }
        }
    });

    return tokens;
}

/**
 * Find where the shorthand properties (`{ gold }`) in object literals and
 * destructuring patterns start.
 */
export function findShorthandStarts(ast: acorn.Node): ReadonlySet<number> {
    const starts = new Set<number>();
    const addFrom = (node: acorn.ObjectExpression | acorn.ObjectPattern) => {
        for (const prop of node.properties) {
            if (prop.type === "Property" && prop.shorthand) {
                starts.add(prop.key.start);
            }
        }
    };
    // The walker doesn't visit a pattern's `Property` nodes
    acornWalk.simple(ast, {
        ObjectExpression: addFrom,
        ObjectPattern: addFrom,
    });
    return starts;
}

/**
 * Extract story-variable and story-property occurrences from a parsed JavaScript
 * program or expression.
 *
 * This pass consults scope (as annotated by `annotateVariableScopes`, which must
 * have already run) to resolve names and never cares about operators, literals,
 * or keywords.
 *
 * @param ast Parsed text, already annotated by `annotateVariableScopes`.
 * @param isGlobalName Global-name predicate.
 * @param options Extraction options.
 * @param options.objectAssignCall Splits a call to the global `Object.assign`,
 * whose sources add to the shape of its target's path.
 * @param options.isAssignmentContext True if write-shaped syntax counts as an assignment.
 * @param options.pathOf Gets an expression's story path to find shape sources.
 * Defaults to the path of an unbound, non-global root.
 * @returns Variable and property occurrences, in ascending order of position.
 */
export function extractSymbols(
    ast: acorn.Node,
    isGlobalName: IsGlobalName,
    {
        objectAssignCall,
        isAssignmentContext = false,
        pathOf = storyPathOf(isGlobalName),
    }: {
        objectAssignCall: ScriptAnalysis["objectAssignCall"];
        isAssignmentContext?: boolean;
        pathOf?: StaticPathOf;
    },
): {
    variables: ScriptVariableOccurrence[];
    properties: ScriptPropertyOccurrence[];
} {
    // Keyed by position so that, when converted to an array below, occurrences
    // come out in ascending source position order
    const variableTokens: Record<number, ScriptVariableOccurrence> = {};
    const propertyTokens: Record<number, ScriptPropertyOccurrence> = {};
    // Kept apart as each starts where its target's own occurrence can
    const objectAssignTargets: ScriptVariableOccurrence[] = [];
    const shorthandStarts = findShorthandStarts(ast);

    // Helper function to add a variable occurrence if it's an unbound (story)
    // variable and not a global
    const captureVariable = (id: EnhancedIdentifier, shape = knownShape) => {
        if (!isPotentialTrackedVariableName(id.name, isGlobalName)) return;
        if (!id._isStoryVariable) return;
        variableTokens[id.start] = {
            text: id.name,
            at: id.start,
            assigned: !!id._isAssignment,
            ...shorthandValueFlag(shorthandStarts.has(id.start)),
            ...shapeFlags(shape),
        };
    };

    // Helper function to add a property occurrence if it's not dynamic and has a known scope
    const captureProperty = (
        name: string | undefined,
        start: number,
        scope?: string,
        assigned = false,
        isCallee = false,
        shape = knownShape,
    ) => {
        if (!name) return;
        // Properties w/o a scope (e.g. globals) aren't tracked
        if (scope === undefined) return;
        propertyTokens[start] = {
            text: name,
            at: start,
            scope,
            assigned,
            isCallee,
            ...shapeFlags(shape),
        };
    };

    // Capture the properties that a value assigned to a path sets
    const captureAssignedProperties = ({
        properties,
    }: Pick<AssignedValueDescription, "properties">) => {
        for (const prop of properties) propertyTokens[prop.at] = prop;
    };

    acornWalk.fullAncestor(ast, (rawNode, _, ancestors) => {
        const node = rawNode as acorn.AnyNode;
        switch (node.type) {
            case "Identifier": {
                if (isCandidateStoryVariable(node, ancestors, isGlobalName)) {
                    const id = node as EnhancedIdentifier;
                    const value = describeAssignment(
                        node,
                        ancestors,
                        id.name,
                        pathOf,
                        { assigned: !!id._isAssignment },
                    );
                    captureVariable(id, value.shape);
                    if (id._isStoryVariable) captureAssignedProperties(value);
                }
                break;
            }

            case "MemberExpression": {
                const chain = captureMemberChain(node);
                if (!chain) break;

                // If the root is locally bound (not a story variable), bail out
                if (!chain.root._isStoryVariable) {
                    break;
                }

                const written = isWriteTarget(
                    node,
                    ancestors,
                    isAssignmentContext,
                );
                // A dynamic chain has no static path, so the properties its
                // value sets aren't tracked. A global's aren't, either
                const value = describeAssignment(
                    node,
                    ancestors,
                    staticPathOf(node),
                    pathOf,
                    { assigned: written },
                );
                const isGlobal = isGlobalName(chain.root.name);
                if (!isGlobal) captureAssignedProperties(value);

                // Add the root variable
                captureVariable(chain.root);

                // If this member expression is iteslf a call or a `new` callee
                // (e.g. `obj.method` in `obj.method(x)`), its last segment is
                // a method-call property
                const lastIsCallee = isCallee(node, parentOf(ancestors));

                // Track dynamic properties incrementally
                let dynamicEncountered = false;

                chain.properties.forEach((prop, i) => {
                    if (prop.name === undefined) {
                        dynamicEncountered = true;
                        return; // Skip capturing dynamic property itself
                    }

                    // Scope is valid only until the first dynamic property
                    const scope =
                        !dynamicEncountered && !isGlobal
                            ? [
                                  chain.root.name,
                                  ...chain.properties
                                      .slice(0, i)
                                      .map((p) => p.name),
                              ].join(".")
                            : undefined;

                    // Only the final segment is written or called; the rest are reads
                    const isFinalSegment = i === chain.properties.length - 1;
                    captureProperty(
                        prop.name,
                        prop.start,
                        scope,
                        written && isFinalSegment,
                        lastIsCallee && isFinalSegment,
                        isFinalSegment ? value.shape : knownShape,
                    );
                });
                break;
            }

            // `Object.assign(target, ...)` always counts, even outside of an
            // assignment context
            case "CallExpression": {
                const assign = objectAssignCall(node);
                const path = assign && pathOf(assign.target);
                if (
                    !assign ||
                    path === undefined ||
                    isGlobalObjectScope(path, isGlobalName)
                )
                    break;
                const added = objectAssignOccurrences(assign, path, pathOf);
                objectAssignTargets.push(...added.variables);
                captureAssignedProperties(added);
                break;
            }
        }
    });

    return {
        variables: [
            ...Object.values(variableTokens),
            ...objectAssignTargets,
        ].sort((a, b) => a.at - b.at),
        properties: Object.values(propertyTokens),
    };
}

/**
 * Check whether every identifier that is a potential tracked variable for
 * story formats is a variable based on a caller-supplied predicate.
 *
 * Unlike `isCandidateVariable`, this skips callees.
 *
 * This function is for callers like `isTwineScriptExpression` that only need a
 * yes/no answer about the identifiers themselves, not their scope.
 *
 * @param ast Parsed AST to walk.
 * @param isVariable Predicate that determines variable-ness for the story
 * format.
 * @param hostGlobals Additional host globals (e.g. browser or JQuery library
 * globals) that should be ignored.
 * @returns True if every candidate identifier satisfies the predicate.
 */
export function isEveryIdentifierAVariable(
    ast: acorn.Node,
    isVariable: (name: string, start: number) => boolean,
    hostGlobals?: ReadonlySet<string>,
): boolean {
    let allValid = true;
    const isGlobalName = globalNamePredicate(hostGlobals);

    acornWalk.fullAncestor(ast, (rawNode, _, ancestors) => {
        // Once allValid is false, we don't need to look any further
        if (!allValid) return;

        const node = rawNode as acorn.AnyNode;
        // Only check identifiers
        if (node.type !== "Identifier") return;
        const role = classifyIdentifierRole(node, ancestors);
        if (role === "neither") return;
        const parent = parentOf(ancestors);
        if (isCallee(node, parent) || isFunctionOwnBinding(role, parent))
            return;
        if (!isPotentialTrackedVariableName(node.name, isGlobalName)) return;

        if (!isVariable(node.name, node.start)) allValid = false;
    });

    return allValid;
}

/**
 * A syntax error for text after a complete expression.
 */
class TrailingTextError extends SyntaxError {
    /**
     * @param expression The expression before the trailing text.
     * @param start Start of the trailing text.
     * @param end End of the trailing text.
     */
    constructor(
        public readonly expression: acorn.Node,
        public readonly start: number,
        public readonly end: number,
    ) {
        super("Unexpected text after the expression");
        this.name = "TrailingTextError";
    }
}

/**
 * Find where text after an expression starts, skipping whitespace and comments.
 *
 * @param text Text containing the expression.
 * @param expressionEnd End of the expression in the text.
 * @param options Acorn options used to parse the expression.
 * @returns Start of the trailing text, or undefined if there is none.
 */
function trailingTextStart(
    text: string,
    expressionEnd: number,
    options: acorn.Options,
): number | undefined {
    try {
        const token = acorn
            .tokenizer(text.slice(expressionEnd), options)
            .getToken();
        return token.type === acorn.tokTypes.eof
            ? undefined
            : expressionEnd + token.start;
    } catch {
        // The trailing text isn't even a token
        const m = /\S/.exec(text.slice(expressionEnd));
        return m === null ? undefined : expressionEnd + m.index;
    }
}

/**
 * Parse text as a JavaScript program or expression.
 *
 * This performs strict parsing, and throws an augmented SyntaxError if
 * the program doesn't parse correctly.
 *
 * A program has to have full statements. An expression can be just a snippet.
 *
 * @param text Text to parse as JavaScript.
 * @param isProgram Whether the text is a full program or just an expression.
 * @param sourceType Whether to parse a program as a script or an ES module.
 * @returns Top-most node in the AST.
 */
export function parseJSStrict(
    text: string,
    isProgram: boolean,
    sourceType: "script" | "module" = "script",
): acorn.Node {
    // n.b. we're using ParserWithState so's we get actual useful information
    // out of any thrown SyntaxError.
    if (isProgram) {
        return ParserWithState.parse(text, {
            ecmaVersion: ParseEcmaVersion,
            sourceType,
            ranges: true,
        });
    } else {
        const options: acorn.Options = {
            ecmaVersion: ParseEcmaVersion,
            sourceType,
            ranges: true,
        };
        const expression = ParserWithState.parseExpressionAt(text, 0, options);
        // `parseExpressionAt` stops after the expression and ignores the rest
        const trailingStart = trailingTextStart(text, expression.end, options);
        if (trailingStart !== undefined) {
            throw new TrailingTextError(
                expression,
                trailingStart,
                text.trimEnd().length,
            );
        }
        return expression;
    }
}

/**
 * Convert a property occurrence to a property label.
 *
 * @param property Property occurrence.
 * @param offset The text's offset in the document.
 * @param document Document containing the text.
 * @returns Property label.
 */
function toPropertyLabel(
    property: ScriptPropertyOccurrence,
    offset: number,
    document: TextDocument,
): JSPropertyLabel {
    return {
        contents: property.text,
        location: createLocationFor(
            property.text,
            offset + property.at,
            document,
        ),
        prefix: property.scope,
        assigned: property.assigned,
        ...calleeFlag(property),
        ...shorthandFlag(property),
        ...shapeFlags(property),
    };
}

/**
 * Describe the value that an expression's text assigns to a path: its shape
 * and the properties it sets.
 *
 * Every name in the text that isn't a global is considered a story variable.
 *
 * @param text Text of the value being assigned.
 * @param path Path being assigned.
 * @param offset Offset into the document of the value's text.
 * @param document Document containing the value's text.
 * @param hostGlobals Names the story format's host provides as globals.
 * @returns The value's shape and the properties it sets as written property
 * labels, or a known shape that sets none if the text doesn't parse.
 */
export function describeValueText(
    text: string,
    path: string,
    offset: number,
    document: TextDocument,
    hostGlobals?: ReadonlySet<string>,
): { shape: ValueShape; properties: JSPropertyLabel[] } {
    const isGlobalName = globalNamePredicate(hostGlobals);
    try {
        const { shape, properties } = describeAssignedValue(
            parseJSStrict(text, false) as acorn.AnyNode,
            path,
            storyPathOf(isGlobalName),
        );
        return {
            shape,
            // Like for any assigned literal, a global's properties aren't tracked
            properties: isGlobalObjectScope(path, isGlobalName)
                ? []
                : properties.map((p) => toPropertyLabel(p, offset, document)),
        };
    } catch {
        return { shape: knownShape, properties: [] };
    }
}

/**
 * Parse a JavaScript program or expression.
 *
 * This performs strict parsing, then loose parsing, and does not throw an exception.
 * A whole file that fails a strict script-mode parse is retried strictly as an
 * ES module before falling back to the loose parse.
 *
 * @param text Text to parse as JavaScript.
 * @param isProgram Whether to parse it as a full JS program or a small expression
 * @param offset Offset into the containing document where the text occurs.
 * @param options Parsing options.
 * @param options.isWholeFile True if the text is an entire `.js` file.
 * @returns Top-most node in the AST, or undefined if the parsing failed, and
 * the strict parse's error if the loose parse was used.
 */
export function parseJS(
    text: string,
    isProgram: boolean,
    offset = 0,
    { isWholeFile = false }: { isWholeFile?: boolean } = {},
): [acorn.Node | undefined, JSDiagnostic | undefined] {
    // Don't do anything if no text is passed (as that would create an error)
    if (!text.trim()) return [undefined, undefined];

    let diagnostic: JSDiagnostic | undefined;
    try {
        return [parseJSStrict(text, isProgram), undefined];
    } catch (err) {
        if (!(err instanceof SyntaxError)) {
            return [undefined, undefined];
        }
        if (err instanceof TrailingTextError) {
            // The expression itself is fine, so keep its strict AST
            return [
                err.expression,
                {
                    start: offset + err.start,
                    end: offset + err.end,
                    message: err.message,
                    severity: DiagnosticSeverity.Error,
                },
            ];
        }
        if (isWholeFile && isProgram) {
            try {
                return [parseJSStrict(text, isProgram, "module"), undefined];
            } catch {
                // Report the script-mode error, then fall back to the loose parse
            }
        }
        diagnostic = {
            ...improveAcornErrorMessage(
                text,
                err as SyntaxError & {
                    pos?: number;
                    loc?: {
                        line: number;
                        column: number;
                    };
                    raisedAt?: number;
                },
                offset,
            ),
            severity: DiagnosticSeverity.Error,
        };
    }

    // Finally try whatever parsing we can get away with
    return [
        acornLoose.parse(text, {
            ecmaVersion: ParseEcmaVersion,
            ranges: true,
        }),
        diagnostic,
    ];
}

/**
 * Tokenize a JavaScript program or expression and find referenced variables and properties in it.
 *
 * Returned properties are only those for which the parser could trace their "ownership"
 * back to a root variable.
 *
 * @param isProgram Whether to parse it as a program (true) or expression (false).
 * @param text Text to parse.
 * @param offset Offset into the document where the expression occurs.
 * @param document Document containing the expression.
 * @param storyFormatState Story format parsing state that supplies the format's host globals
 * and collects semantic tokens.
 * @param options Tokenizing options.
 * @param options.isAssignmentContext True if the code's purpose is to set state (an assignment context),
 * so write-shaped syntax beyond declarations counts as an assignment. Otherwise they're reported
 * as reads since, they're often a `==` typo or a side effect.
 * @param options.extractScriptSymbols Story-format-specific function that extracts symbols from scripts.
 * @param options.isWholeFile True if the text is an entire `.js` file, which may be an ES module.
 * @returns Tokenized variables and properties and any parsing error.
 */
export function tokenizeJavaScript(
    isProgram: boolean,
    text: string,
    offset: number,
    document: TextDocument,
    storyFormatState: StoryFormatParsingState,
    {
        isAssignmentContext = false,
        extractScriptSymbols,
        isWholeFile = false,
    }: {
        isAssignmentContext?: boolean;
        extractScriptSymbols?: ScriptSymbolExtractor;
        isWholeFile?: boolean;
    } = {},
): TokenizedJS {
    const tokenized: TokenizedJS = {
        variables: [],
        properties: [],
    };

    const [ast, diagnostic] = parseJS(text, isProgram, offset, { isWholeFile });
    tokenized.error = diagnostic;
    if (ast !== undefined) {
        const scopeManager = analyzeScopes(ast);
        annotateVariableScopes(scopeManager, !!isAssignmentContext);
        const isGlobalName = globalNamePredicate(storyFormatState.hostGlobals);

        // Collect all semantic tokens (which ignores token scope)
        const semanticTokens = computeSemanticTokens(text, ast, isGlobalName);
        for (const token of Object.values(semanticTokens)) {
            capturePreSemanticTokenFor(
                token.text,
                offset + token.at,
                token.type,
                token.modifiers,
                storyFormatState,
            );
        }

        // Collect all scope-resolved variables and properties we care about
        const {
            variables,
            properties,
            diagnostics,
        }: ReturnType<ScriptSymbolExtractor> = extractScriptSymbols
            ? extractScriptSymbols({
                  ast,
                  text,
                  scopeManager,
                  isGlobalName,
                  isAssignmentContext,
              })
            : extractSymbols(ast, isGlobalName, {
                  isAssignmentContext,
                  objectAssignCall: createScriptAnalysis(text, scopeManager)
                      .objectAssignCall,
              });
        for (const variable of variables) {
            tokenized.variables.push({
                contents: variable.text,
                location: createLocationFor(
                    variable.rangeText ?? variable.text,
                    offset + variable.at,
                    document,
                ),
                assigned: variable.assigned,
                ...(variable.removed ? { removed: true } : {}),
                ...(variable.temporaryForm
                    ? {
                          temporaryForm: {
                              ...variable.temporaryForm,
                              start: offset + variable.temporaryForm.start,
                              end: offset + variable.temporaryForm.end,
                          },
                      }
                    : {}),
                ...sigilFlag(variable),
                ...shorthandFlag(variable),
                ...shapeFlags(variable),
                ...(variable.role ? { role: variable.role } : {}),
                ...(variable.aliasTarget !== undefined
                    ? { aliasTarget: variable.aliasTarget }
                    : {}),
            });
        }
        for (const property of properties) {
            tokenized.properties.push(
                toPropertyLabel(property, offset, document),
            );
        }
        if (diagnostics?.length) {
            tokenized.diagnostics = diagnostics.map((d) => ({
                code: d.code,
                message: d.message,
                start: offset + d.at,
                end: offset + d.at + d.text.length,
                ...(d.preferredFix
                    ? {
                          preferredFix: {
                              ...d.preferredFix,
                              start: offset + d.preferredFix.start,
                              end: offset + d.preferredFix.end,
                          },
                      }
                    : {}),
            }));
        }
    }

    return tokenized;
}
