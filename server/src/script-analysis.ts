import * as acorn from "acorn";
import * as acornWalk from "acorn-walk";
import type * as eslintScope from "eslint-scope";

// `acorn-loose`'s marker for a missing identifier
export const MISSING_IDENTIFIER = "✖";

const identifierNameRegexp =
    /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u;

/**
 * Is the text a valid unescaped JavaScript IdentifierName?
 */
export function isIdentifierName(text: string): boolean {
    return identifierNameRegexp.test(text);
}

/**
 * Reserved words that can't be a JavaScript binding or bare reference,
 * including the ones reserved only in strict mode or in modules.
 */
const reservedWords: ReadonlySet<string> = new Set([
    "await",
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "debugger",
    "default",
    "delete",
    "do",
    "else",
    "enum",
    "export",
    "extends",
    "false",
    "finally",
    "for",
    "function",
    "if",
    "implements",
    "import",
    "in",
    "instanceof",
    "interface",
    "let",
    "new",
    "null",
    "package",
    "private",
    "protected",
    "public",
    "return",
    "static",
    "super",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "typeof",
    "var",
    "void",
    "while",
    "with",
    "yield",
]);

/**
 * Is `text` a JavaScript reserved word and so can't be a bare name?
 */
export function isReservedWord(text: string): boolean {
    return reservedWords.has(text);
}

/**
 * A statically-known name and where it sits in the source.
 */
export interface StaticName {
    name: string;
    start: number;
}

/**
 * A call to the global `Object.assign`.
 */
export interface ObjectAssignCall {
    target: acorn.AnyNode;
    sources: acorn.AnyNode[];
}

/**
 * Scope-aware script analyzing helpers.
 */
export interface ScriptAnalysis {
    /**
     * Is the identifier a reference that's not otherwise been bound by analyzed code?
     */
    isUnbound(id: acorn.Node): boolean;
    /**
     * Get the statically-known name of a property key or computed member if
     * its source spelling is the plain name. Escaped spellings (`'\x66oo'`)
     * return undefined.
     */
    staticKeyName(key: acorn.Node, computed: boolean): StaticName | undefined;
    /**
     * Get the statically-known name of a member expression's property.
     */
    memberName(node: acorn.MemberExpression): StaticName | undefined;
    /**
     * Resolve an identifier that's a never-reassigned `var`/`let`/`const`
     * whose single initializer is a root, as judged by `rootOf`. A
     * destructured name (`b` in `const { a: b } = x`) is judged as the
     * member expression it stands for (`x.a`).
     *
     * @param id Identifier to resolve.
     * @param rootOf Returns the root value for an initializer expression, if it is one.
     */
    aliasRoot<T>(
        id: acorn.Identifier,
        rootOf: (node: acorn.Node) => T | undefined,
    ): T | undefined;
    /**
     * Split a call to the global `Object.assign` into its target and sources.
     *
     * @param node Call to inspect.
     * @returns The call's target and sources, or undefined if it isn't a call
     * to the global `Object.assign` with a target.
     */
    objectAssignCall(node: acorn.CallExpression): ObjectAssignCall | undefined;
}

/**
 * Get the expression whose value a declaration gives a name.
 *
 * @param pattern The declared name or destructuring pattern.
 * @param value Expression that the pattern unpacks.
 * @param name The name's node in the pattern.
 * @returns The value for a plain name, or a member expression for a
 * destructured one: `x.a.b` for `c` in `{ a: { b: c } } = x`. Undefined if the
 * name has a default, or is in an array pattern or a rest element.
 */
function declaredValue(
    pattern: acorn.Node,
    value: acorn.Node,
    name: acorn.Node,
): acorn.Node | undefined {
    if (pattern === name) return value;
    if (pattern.type !== "ObjectPattern") return undefined;
    for (const prop of (pattern as acorn.ObjectPattern).properties) {
        if (prop.type !== "Property") continue;
        const member = {
            type: "MemberExpression",
            start: prop.key.start,
            end: prop.key.end,
            object: value,
            property: prop.key,
            computed: prop.computed,
            optional: false,
        } as acorn.MemberExpression;
        const found = declaredValue(prop.value, member, name);
        if (found) return found;
    }
    return undefined;
}

/**
 * Create scope-aware helpers for one parsed snippet.
 *
 * @param text The snippet's source text.
 * @param scopeManager eslint-scope analysis of the snippet.
 */
export function createScriptAnalysis(
    text: string,
    scopeManager: eslintScope.ScopeManager,
): ScriptAnalysis {
    const references = new Map<acorn.Node, eslintScope.Reference>();
    for (const scope of scopeManager.scopes) {
        for (const ref of scope.references) {
            references.set(ref.identifier as unknown as acorn.Node, ref);
        }
    }
    // One cache per `rootOf` to separate different root judgements
    const aliasCaches = new Map<
        (node: acorn.Node) => unknown,
        Map<eslintScope.Variable, unknown>
    >();

    const isPlainStringSource = (node: acorn.Node, value: string): boolean =>
        text.slice(node.start + 1, node.end - 1) === value;

    const isUnbound = (id: acorn.Node): boolean => {
        const ref = references.get(id);
        return !!ref && !ref.resolved;
    };

    const staticKeyName = (
        key: acorn.Node,
        computed: boolean,
    ): StaticName | undefined => {
        if (!computed && key.type === "Identifier") {
            const name = (key as acorn.Identifier).name;
            return text.slice(key.start, key.end) === name
                ? { name, start: key.start }
                : undefined;
        }
        if (key.type === "Literal") {
            const value = (key as acorn.Literal).value;
            if (typeof value === "string" && isPlainStringSource(key, value)) {
                return { name: value, start: key.start + 1 };
            }
        }
        if (
            key.type === "TemplateLiteral" &&
            (key as acorn.TemplateLiteral).expressions.length === 0
        ) {
            const value = (key as acorn.TemplateLiteral).quasis[0].value.cooked;
            if (value != null && isPlainStringSource(key, value)) {
                return { name: value, start: key.start + 1 };
            }
        }
        return undefined;
    };

    const memberName = (node: acorn.MemberExpression) =>
        staticKeyName(node.property, node.computed);

    return {
        isUnbound,
        staticKeyName,
        memberName,
        objectAssignCall(node) {
            const callee = node.callee;
            if (
                callee.type !== "MemberExpression" ||
                memberName(callee)?.name !== "assign" ||
                callee.object.type !== "Identifier" ||
                callee.object.name !== "Object" ||
                !isUnbound(callee.object) ||
                node.arguments.length === 0
            )
                return undefined;
            const [target, ...sources] = node.arguments as acorn.AnyNode[];
            return { target, sources };
        },
        aliasRoot<T>(
            id: acorn.Identifier,
            rootOf: (node: acorn.Node) => T | undefined,
        ): T | undefined {
            const variable = references.get(id)?.resolved;
            if (!variable) return undefined;
            let aliasCache = aliasCaches.get(rootOf);
            if (!aliasCache) {
                aliasCache = new Map();
                aliasCaches.set(rootOf, aliasCache);
            }
            if (aliasCache.has(variable)) return aliasCache.get(variable) as T;
            // Guard against self-referential initializers
            aliasCache.set(variable, undefined);

            let root: T | undefined;
            const writes = variable.references.filter((r) => r.isWrite());
            if (
                variable.defs.length === 1 &&
                variable.defs[0].type === "Variable" &&
                writes.length === 1 &&
                writes[0].init === true
            ) {
                const declarator = variable.defs[0].node as unknown as {
                    id: acorn.Node;
                    init?: acorn.Node | null;
                };
                const value =
                    declarator.init &&
                    declaredValue(
                        declarator.id,
                        declarator.init,
                        variable.defs[0].name as unknown as acorn.Node,
                    );
                if (value) root = rootOf(value);
            }
            aliasCache.set(variable, root);
            return root;
        },
    };
}

/**
 * Find the names that root-level `var`, `let`, `const`, `function` and
 * `class` declarations bind, including names bound through destructuring.
 *
 * @param scopeManager eslint-scope analysis of the code.
 * @returns Root-level declared names.
 */
export function findRootDeclarations(
    scopeManager: eslintScope.ScopeManager,
): StaticName[] {
    const names: StaticName[] = [];
    for (const scope of scopeManager.scopes) {
        if (scope.type !== "global" && scope.type !== "module") continue;
        for (const variable of scope.variables) {
            for (const def of variable.defs) {
                if (
                    def.type !== "Variable" &&
                    def.type !== "FunctionName" &&
                    def.type !== "ClassName"
                )
                    continue;
                names.push({
                    name: def.name.name,
                    start: (def.name as unknown as acorn.Node).start,
                });
            }
        }
    }
    return names;
}

/**
 * Find names that code makes global w/a static member write to `window` or
 * `globalThis` (`window.helper = helper`).
 *
 * @param ast Parsed code.
 * @param analysis Scope-aware helpers for the code.
 * @returns The static-member-written names.
 */
export function findGlobalExports(
    ast: acorn.Node,
    { isUnbound, memberName }: ScriptAnalysis,
): StaticName[] {
    const names: StaticName[] = [];
    acornWalk.full(ast, (rawNode) => {
        const node = rawNode as acorn.AnyNode;
        if (
            node.type !== "AssignmentExpression" ||
            node.left.type !== "MemberExpression"
        )
            return;
        const object = node.left.object;
        if (
            object.type !== "Identifier" ||
            (object.name !== "window" && object.name !== "globalThis") ||
            !isUnbound(object)
        )
            return;
        const name = memberName(node.left);
        if (name && isIdentifierName(name.name)) names.push(name);
    });
    return names;
}

/**
 * Find bare unbound names.
 *
 * @param text The code's source text.
 * @param scopeManager eslint-scope analysis of the code.
 * @returns The unbound names.
 */
export function findUnboundNames(
    text: string,
    scopeManager: eslintScope.ScopeManager,
): StaticName[] {
    // Keyed by position so a read-and-write like `a += 1` yields one name
    const names = new Map<number, StaticName>();
    for (const scope of scopeManager.scopes) {
        for (const ref of scope.references) {
            if (ref.resolved) continue;
            const name = ref.identifier.name;
            if (!name || name === MISSING_IDENTIFIER) continue;
            const id = ref.identifier as unknown as acorn.Node;
            if (text.slice(id.start, id.end) !== name) continue;
            names.set(id.start, { name, start: id.start });
        }
    }
    return [...names.values()].sort((a, b) => a.start - b.start);
}
