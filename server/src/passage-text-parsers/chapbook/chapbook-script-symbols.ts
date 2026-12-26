import * as acorn from "acorn";
import * as acornWalk from "acorn-walk";

import {
    describeAssignedValue,
    ecmaScriptGlobals,
    findShorthandStarts,
    memberChainProperties,
    objectAssignOccurrences,
    roleOccurrences,
    ScriptPropertyOccurrence,
    ScriptSymbolExtractor,
    ScriptVariableOccurrence,
} from "../../js-parser";
import { shapeFlags, shorthandFlag } from "../../project-index";
import { browserGlobals } from "../host-globals";
import {
    createScriptAnalysis,
    findGlobalExports,
    findRootDeclarations,
    isIdentifierName,
    MISSING_IDENTIFIER,
    StaticName,
} from "../../script-analysis";

/**
 * Chapbook names that are never story variables, even when unbound.
 */
const excludedNames: ReadonlySet<string> = new Set(["engine", "go", "restart"]);

/**
 * Chapbook names that are always story variables when unbound (i.e. never
 * a conditional reference).
 */
const storyVariableNames: ReadonlySet<string> = new Set(["config"]);

/**
 * Explanation of what a bare name in Chapbook script code already is (e.g.
 * why it can't be a story variable).
 *
 * @param name Bare name.
 * @returns What the name already is, or undefined if it can be a story variable.
 */
export function whatExcludedBareNameIs(name: string): string | undefined {
    if (excludedNames.has(name)) return "a Chapbook built-in";
    if (ecmaScriptGlobals.has(name)) return "a JavaScript global";
    if (browserGlobals.has(name)) return "a browser global";
    return undefined;
}

/**
 * Create an extractor for Chapbook script code.
 *
 * @param options Extractor options.
 * @param options.isScriptPassage True for a `script` passage or script file,
 * whose root-level declarations and `window`/`globalThis` writes are also
 * recorded.
 */
export function createChapbookScriptExtractor({
    isScriptPassage,
}: {
    isScriptPassage: boolean;
}): ScriptSymbolExtractor {
    /*
     * Story variables and properties only come from `engine.state.get`/`set`/`setDefault`
     * with a literal key (or a never-reassigned alias of `engine.state`). A `set`/`setDefault`
     * whose value could be an object of unknown shape marks its path opaque.
     * `Object.assign` adds its sources' keys and shapes to a target w/such a path.
     * An unbound bare `config` is a story variable; every other unbound bare name is a
     * conditional reference. Escaped spellings (`g\u006FLd`) and declarations are rejected.
     */
    return ({ ast, text, scopeManager, isGlobalName }) => {
        const variables: ScriptVariableOccurrence[] = [];
        const properties: ScriptPropertyOccurrence[] = [];
        const analysis = createScriptAnalysis(text, scopeManager);
        const {
            isUnbound,
            staticKeyName,
            memberName,
            aliasRoot,
            objectAssignCall,
        } = analysis;

        // `engine.state`, or a never-reassigned alias of it
        const isEngineState = (node: acorn.Node): boolean => {
            if (node.type === "Identifier") {
                return !!aliasRoot(node as acorn.Identifier, isEngineState);
            }
            if (node.type !== "MemberExpression") return false;
            const member = node as acorn.MemberExpression;
            return (
                memberName(member)?.name === "state" &&
                member.object.type === "Identifier" &&
                (member.object as acorn.Identifier).name === "engine" &&
                isUnbound(member.object)
            );
        };

        // `engine.state.get`/`set`/`setDefault` call w/a literal key
        const engineStateCall = (
            node: acorn.AnyNode,
        ):
            | { method: "get" | "set" | "setDefault"; key: StaticName }
            | undefined => {
            if (
                node.type !== "CallExpression" ||
                node.callee.type !== "MemberExpression" ||
                !isEngineState(node.callee.object)
            )
                return undefined;
            const method = memberName(node.callee)?.name;
            if (method !== "get" && method !== "set" && method !== "setDefault")
                return undefined;
            const key =
                node.arguments[0] && staticKeyName(node.arguments[0], true);
            return key ? { method, key } : undefined;
        };

        // Path an `engine.state.get` call, or a static member chain off one,
        // reaches, so `set('s', get('p').a)` copies `p.a` and a
        // self-reference like `set('inv', get('inv') || {})` is ignored
        const statePathOf = (node: acorn.AnyNode): string | undefined => {
            if (node.type === "ChainExpression") {
                return statePathOf(node.expression);
            }
            if (node.type === "MemberExpression") {
                const name = memberName(node);
                if (!name || !isIdentifierName(name.name)) return undefined;
                const parent = statePathOf(node.object);
                return parent && `${parent}.${name.name}`;
            }
            const call = engineStateCall(node);
            return call?.method === "get" ? call.key.name : undefined;
        };

        acornWalk.fullAncestor(ast, (rawNode, _, ancestors) => {
            const node = rawNode as acorn.AnyNode;
            // A bare name has no story path since it's only a conditional
            // reference, so `Object.assign` doesn't affect it
            const assign =
                node.type === "CallExpression"
                    ? objectAssignCall(node)
                    : undefined;
            const assignPath = assign && statePathOf(assign.target);
            if (assignPath) {
                const added = objectAssignOccurrences(
                    assign,
                    assignPath,
                    statePathOf,
                );
                variables.push(...added.variables);
                properties.push(...added.properties);
            }
            const call = engineStateCall(node);
            if (!call) return;
            const { method, key } = call;
            const segments = key.name.split(".");
            if (!segments.every((s) => isIdentifierName(s))) return;
            if (method === "get") {
                properties.push(
                    ...memberChainProperties(
                        node,
                        key.name,
                        ancestors,
                        memberName,
                        statePathOf,
                        // Static member accesses off a `get` call continue its path
                        isIdentifierName,
                    ),
                );
            }
            const assigned = method !== "get";
            const value = describeAssignedValue(
                assigned
                    ? (node as acorn.CallExpression).arguments[1]
                    : undefined,
                key.name,
                statePathOf,
            );
            let at = key.start;
            segments.forEach((segment, i) => {
                const flag = shapeFlags(
                    i === segments.length - 1 ? value.shape : {},
                );
                if (i === 0) {
                    variables.push({ text: segment, at, assigned, ...flag });
                } else {
                    properties.push({
                        text: segment,
                        at,
                        scope: segments.slice(0, i).join("."),
                        assigned,
                        isCallee: false,
                        ...flag,
                    });
                }
                at += segment.length + 1;
            });
            properties.push(...value.properties);
        });

        // Keyed by position so a read-and-write like `a += 1` yields one occurrence
        const bareNames = new Map<number, ScriptVariableOccurrence>();
        const shorthandStarts = findShorthandStarts(ast);
        for (const scope of scopeManager.scopes) {
            for (const ref of scope.references) {
                if (ref.resolved) continue;
                const name = ref.identifier.name;
                if (
                    !name ||
                    name === MISSING_IDENTIFIER ||
                    excludedNames.has(name) ||
                    isGlobalName(name)
                )
                    continue;
                const id = ref.identifier as unknown as acorn.Node;
                if (text.slice(id.start, id.end) !== name) continue;
                bareNames.set(id.start, {
                    text: name,
                    at: id.start,
                    assigned: false,
                    ...shorthandFlag({
                        shorthand: shorthandStarts.has(id.start)
                            ? "value"
                            : undefined,
                    }),
                    ...(storyVariableNames.has(name) // Skip known not-cond-reference names
                        ? {}
                        : { role: "conditional-reference" as const }),
                });
            }
        }
        variables.push(...bareNames.values());

        if (isScriptPassage) {
            variables.push(
                ...roleOccurrences(
                    findRootDeclarations(scopeManager),
                    "root-declaration",
                ),
                ...roleOccurrences(
                    findGlobalExports(ast, analysis),
                    "global-export",
                ),
            );
        }

        variables.sort((a, b) => a.at - b.at);
        properties.sort((a, b) => a.at - b.at);
        return { variables, properties };
    };
}
