import * as acorn from "acorn";
import * as acornWalk from "acorn-walk";
import * as eslintScope from "eslint-scope";

import { DiagnosticCodes } from "@tt3/shared";
import {
    analyzeScopes,
    AssignedValueDescription,
    describeAssignedValue,
    describeAssignment,
    extractSymbols,
    isDeleteOperand,
    isWriteTarget,
    memberChainProperties,
    parentOf,
    parseJS,
    objectAssignOccurrences,
    possibleValues,
    roleOccurrences,
    ScriptDiagnosticOccurrence,
    ScriptOccurrenceRole,
    ScriptPropertyOccurrence,
    ScriptSymbolExtractor,
    ScriptVariableOccurrence,
    StaticPathOf,
    TextReplacement,
} from "../../js-parser";
import { shapeFlags, shorthandKeyFlag, ValueShape } from "../../project-index";
import {
    createScriptAnalysis,
    findGlobalExports,
    findRootDeclarations,
    findUnboundNames,
    isIdentifierName,
    StaticName,
} from "../../script-analysis";
import { isVersionAtLeast, isVersionBefore } from "../../utilities";
import {
    apiIntroducedIn,
    apiObjectIntroducedIn,
    deprecatedApis,
    deprecatedRootMembers,
    nonExportedBuiltIns,
    rootMemberApis,
    RootType,
    StoryDataObject,
    storyDataObjects,
    SugarCubeApiKind,
    sugarCubeExports,
    sugarCubeGlobal,
} from "./sugarcube-api";
import {
    AudioIdKind,
    audioIdDefinitionRoles,
    audioSelectorIds,
    audioSelectorRoles,
    isAudioId,
    trimAudioId,
} from "./sugarcube-audio";
import { isMacroName } from "./sugarcube-story-macros";
import { isTemplateName } from "./sugarcube-templates";

type Sigil = "$" | "_";

export function isSigil(text: string): text is Sigil {
    return text === "$" || text === "_";
}

/**
 * Sigil of the variables that corresponds to a state root.
 *
 * @param name Name of the root: `variables` (as in `State.variables` or
 * `variables()`) or `temporary`.
 * @returns The sigil, or undefined if the name isn't a state root.
 */
export function sigilForRootName(name: string | undefined): Sigil | undefined {
    if (name === "variables") return "$";
    if (name === "temporary") return "_";
    return undefined;
}

// How a `Setting` method uses the setting its first argument names: `define`
// creates it w/a known value, `set` writes its second argument, and `read`
// reads it.
type SettingUse = "define" | "set" | "read";
const settingMethods: ReadonlyMap<string, SettingUse> = new Map([
    ["addToggle", "define"],
    ["addList", "define"],
    ["addRange", "define"],
    ["addValue", "define"],
    ["setValue", "set"],
    ["getValue", "read"],
]);

// How a `Template` method uses the template names its first argument gives
type TemplateUse = "template-definition" | "template-reference";
const templateMethods: ReadonlyMap<string, TemplateUse> = new Map([
    ["add", "template-definition"],
    ["delete", "template-reference"],
    ["get", "template-reference"],
    ["has", "template-reference"],
]);

// Kind of audio ID each `SimpleAudio` collection holds
const audioCollections: ReadonlyMap<string, AudioIdKind> = new Map([
    ["tracks", "track"],
    ["groups", "group"],
    ["lists", "playlist"],
]);

type RootTracer = ReturnType<typeof createRootTracer>;

/**
 * Create scope-aware helpers that recognize SugarCube's roots in script code
 * and the story paths reached through them: state roots, which reach story
 * variables, `setup`, which reaches setup properties, and `settings`, which
 * reaches settings. They also recognize MacroContexts and Passage objects.
 *
 * @param ast Parsed code.
 * @param text Text the AST was parsed from.
 * @param scopeManager Scope analysis of the AST.
 * @returns Root helpers.
 */
function createRootTracer(
    ast: acorn.Node,
    text: string,
    scopeManager: eslintScope.ScopeManager,
) {
    const {
        isUnbound,
        staticKeyName,
        memberName,
        aliasRoot,
        objectAssignCall,
    } = createScriptAnalysis(text, scopeManager);

    // A SugarCube global: `name`, plus `SugarCube.name` or
    // `window.SugarCube.name` if the name's exported to the `SugarCube` object
    const isSugarCubeGlobal = (node: acorn.Node, name: string): boolean => {
        if (node.type === "Identifier") {
            return (node as acorn.Identifier).name === name && isUnbound(node);
        }
        if (node.type !== "MemberExpression") return false;
        const member = node as acorn.MemberExpression;
        return (
            sugarCubeExports.has(name) &&
            memberName(member)?.name === name &&
            isSugarCubeObject(member.object)
        );
    };

    // Name of the SugarCube global an expression is, if it's one
    const sugarCubeGlobalName = (node: acorn.Node): string | undefined => {
        const name =
            node.type === "Identifier"
                ? (node as acorn.Identifier).name
                : node.type === "MemberExpression"
                  ? memberName(node as acorn.MemberExpression)?.name
                  : undefined;
        return name !== undefined && isSugarCubeGlobal(node, name)
            ? name
            : undefined;
    };

    // The names in a static member path whose root is named by `rootName`,
    // root first, w/whether each member is read optionally
    const memberChain = (
        node: acorn.MemberExpression,
        rootName: (node: acorn.Node) => string | undefined,
    ):
        | { names: string[]; optional: boolean[]; bareRoot: boolean }
        | undefined => {
        const names: string[] = [];
        const optional: boolean[] = [];
        let current: acorn.Node = node;
        while (current.type === "MemberExpression") {
            const member = current as acorn.MemberExpression;
            const name = memberName(member);
            if (!name) return undefined;
            names.unshift(name.name);
            optional.unshift(member.optional);
            const root = rootName(member.object);
            if (root) {
                return {
                    names: [root, ...names],
                    optional,
                    bareRoot: member.object.type === "Identifier",
                };
            }
            current = member.object;
        }
        return undefined;
    };

    // The API path named by a member expression (`Save.browser.slot.save`)
    // as long as it's a static member path rooted at a SugarCube global.
    const sugarCubeApiChain = (node: acorn.MemberExpression) =>
        memberChain(node, sugarCubeGlobalName);

    // Is a function the handler in a macro definition passed directly to
    // `Macro.add` (`handler() {}` or `handler: function () {}`)? Its three
    // nearest ancestors, outermost first, must be the call, the definition
    // and the `handler` property. A computed key (`["handler"]() {}`) isn't
    // traced.
    const isMacroHandler = (
        fn: acorn.Node,
        [call, definition, property]: acorn.Node[],
    ): boolean => {
        if (
            call?.type !== "CallExpression" ||
            definition?.type !== "ObjectExpression" ||
            property?.type !== "Property"
        )
            return false;
        const { callee, arguments: args } = call as acorn.CallExpression;
        const { key, value, kind, computed } = property as acorn.Property;
        const keyName =
            key.type === "Identifier"
                ? key.name
                : key.type === "Literal"
                  ? key.value
                  : undefined;
        return (
            value === fn &&
            kind === "init" &&
            !computed &&
            keyName === "handler" &&
            args[1] === definition &&
            callee.type === "MemberExpression" &&
            memberName(callee)?.name === "add" &&
            isSugarCubeGlobal(callee.object, "Macro")
        );
    };

    // `this` expressions that are a macro handler's MacroContext: those whose
    // nearest non-arrow function is a macro handler.
    let macroContexts: Set<acorn.Node> | undefined;
    const isMacroContext = (node: acorn.Node): boolean => {
        if (!macroContexts) {
            const found = new Set<acorn.Node>();
            acornWalk.ancestor(ast, {
                ThisExpression(thisNode, _, ancestors) {
                    for (let i = ancestors.length - 2; i >= 0; i--) {
                        const ancestor = ancestors[i];
                        if (ancestor.type === "ArrowFunctionExpression")
                            continue;
                        if (
                            ancestor.type === "FunctionExpression" &&
                            i >= 3 &&
                            isMacroHandler(ancestor, ancestors.slice(i - 3, i))
                        )
                            found.add(thisNode);
                        // Any other function, a class field's value, and a
                        // static block bind their own `this`. A class
                        // field's computed key doesn't.
                        if (
                            ancestor.type === "FunctionExpression" ||
                            ancestor.type === "FunctionDeclaration" ||
                            ancestor.type === "StaticBlock" ||
                            (ancestor.type === "PropertyDefinition" &&
                                (ancestor as acorn.PropertyDefinition).value ===
                                    ancestors[i + 1])
                        )
                            return;
                    }
                },
            });
            macroContexts = found;
        }
        return macroContexts.has(node);
    };

    // `Story` methods that return a Passage object
    const passageGetters: ReadonlySet<string> = new Set(["get", "find"]);

    // Type of the MacroContext or Passage object an expression is, if it's
    // one: a macro handler's `this`, a `Story.get()` or `Story.find()` call, or
    // a never-reassigned alias of either
    const rootTypeOf = (node: acorn.Node): RootType | undefined => {
        switch (node.type) {
            case "ThisExpression":
                return isMacroContext(node) ? "<MacroContext>" : undefined;
            case "CallExpression": {
                const callee = (node as acorn.CallExpression).callee;
                return callee.type === "MemberExpression" &&
                    passageGetters.has(memberName(callee)?.name ?? "") &&
                    isSugarCubeGlobal(callee.object, "Story")
                    ? "<Passage>"
                    : undefined;
            }
            case "ChainExpression":
                return rootTypeOf((node as acorn.ChainExpression).expression);
            case "Identifier":
                return aliasRoot(node as acorn.Identifier, rootTypeOf);
        }
        return undefined;
    };

    // The root-typed path a member expression names
    // (`<MacroContext>.args.full`) as long as it's a static member path
    // rooted at a MacroContext or Passage object
    const rootMemberChain = (node: acorn.MemberExpression) =>
        memberChain(node, rootTypeOf);

    const isStateObject = (node: acorn.Node): boolean =>
        isSugarCubeGlobal(node, "State");

    // `true` if an expression is the active moment (`State.active`), whose
    // `variables` are the same object as `State.variables`, or a
    // never-reassigned alias of it
    const isActiveMoment = (node: acorn.Node): true | undefined => {
        if (node.type === "Identifier")
            return aliasRoot(node as acorn.Identifier, isActiveMoment);
        if (node.type !== "MemberExpression") return undefined;
        const member = node as acorn.MemberExpression;
        return memberName(member)?.name === "active" &&
            isStateObject(member.object)
            ? true
            : undefined;
    };

    // A browser global: `name` or `window.name` w/the root unbound
    const isWindowGlobal = (node: acorn.Node, name: string): boolean => {
        if (node.type === "Identifier") {
            return (node as acorn.Identifier).name === name && isUnbound(node);
        }
        if (node.type !== "MemberExpression") return false;
        const member = node as acorn.MemberExpression;
        if (memberName(member)?.name !== name) return false;
        const object = member.object;
        return (
            object.type === "Identifier" &&
            (object as acorn.Identifier).name === "window" &&
            isUnbound(object)
        );
    };

    const isSugarCubeObject = (node: acorn.Node): boolean =>
        isWindowGlobal(node, sugarCubeGlobal);

    // Sigil of the state root an expression is, if it is one
    const rootSigil = (node: acorn.Node): Sigil | undefined => {
        switch (node.type) {
            case "MemberExpression": {
                const member = node as acorn.MemberExpression;
                const name = memberName(member)?.name;
                // Temporary variables aren't part of a moment
                if (
                    !isStateObject(member.object) &&
                    !(name === "variables" && isActiveMoment(member.object))
                )
                    return undefined;
                return sigilForRootName(name);
            }
            case "CallExpression": {
                const call = node as acorn.CallExpression;
                if (
                    call.callee.type !== "Identifier" ||
                    call.arguments.length > 0 ||
                    !isUnbound(call.callee)
                )
                    return undefined;
                return sigilForRootName((call.callee as acorn.Identifier).name);
            }
            case "Identifier":
                return aliasRoot(node as acorn.Identifier, rootSigil);
        }
        return undefined;
    };

    // Story variable a state-root expression names directly (`$a` for
    // `variables().a` or `State.getVar("$a")`), if it names one. `getVar` can
    // also name a property (`State.getVar("$a.b")`)
    const stateRootPath = (node: acorn.AnyNode): string | undefined => {
        if (node.type === "MemberExpression") {
            const name = memberName(node);
            const sigil = name && rootSigil(node.object);
            return sigil ? sigil + name.name : undefined;
        }
        if (node.type === "CallExpression") {
            const call = stateVarCall(node);
            if (call?.method !== "getVar") return undefined;
            const path = call.key.name;
            return isSigil(path[0]) &&
                path.slice(1).split(".").every(isIdentifierName)
                ? path
                : undefined;
        }
        return undefined;
    };

    // The story data object an expression is, if it's SugarCube's `setup` or
    // `settings` or a never-reassigned alias of one.
    const storyDataObjectOf = (
        node: acorn.Node,
    ): StoryDataObject | undefined => {
        const root = storyDataObjects.find((name) =>
            isSugarCubeGlobal(node, name),
        );
        if (root) return root;
        // This doesn't include `window.setup` or `window.settings`, since
        // SugarCube doesn't add them there
        return node.type === "Identifier"
            ? aliasRoot(node as acorn.Identifier, storyDataObjectOf)
            : undefined;
    };

    // Build a getter for the path an expression stands for: the path its
    // root gives, extended by each static member after it (`$a.b` for
    // `variables().a.b`). A never-reassigned alias stands for its
    // initializer's path. `isSegment` judges whether a static member name can
    // extend a path.
    const pathThrough = (
        rootPath: (node: acorn.AnyNode) => string | undefined,
        isSegment: (name: string) => boolean = () => true,
    ): StaticPathOf => {
        const pathOf: StaticPathOf = (node) => {
            const root = rootPath(node);
            if (root) return root;
            if (node.type === "ChainExpression") return pathOf(node.expression);
            if (node.type === "Identifier") return aliasRoot(node, aliasPathOf);
            if (node.type !== "MemberExpression") return undefined;
            const name = memberName(node);
            if (!name || !isSegment(name.name)) return undefined;
            const parent = pathOf(node.object);
            return parent ? `${parent}.${name.name}` : undefined;
        };
        const aliasPathOf = (node: acorn.Node) => pathOf(node as acorn.AnyNode);
        return pathOf;
    };

    // Call of one of a SugarCube global's methods w/a literal first
    // argument (`State.getVar("$a")`), if the node is one
    const literalKeyCall = <M extends string>(
        node: acorn.CallExpression,
        global: string,
        isMethod: (name: string) => name is M,
    ): { method: M; key: StaticName } | undefined => {
        if (node.callee.type !== "MemberExpression") return undefined;
        const method = memberName(node.callee)?.name;
        if (method === undefined || !isMethod(method)) return undefined;
        if (!isSugarCubeGlobal(node.callee.object, global)) return undefined;
        const key = node.arguments[0];
        const literal = key && staticKeyName(key, true);
        return literal ? { method, key: literal } : undefined;
    };

    // `Setting` call that names a setting w/a literal key, if the node
    // is one. A key that isn't an identifier isn't a setting since
    // then you can't do `settings.<key>`.
    const settingCall = (
        node: acorn.CallExpression,
    ): { use: SettingUse; key: StaticName } | undefined => {
        const call = literalKeyCall(node, "Setting", (name): name is string =>
            settingMethods.has(name),
        );
        if (!call || !isIdentifierName(call.key.name)) return undefined;
        return { use: settingMethods.get(call.method)!, key: call.key };
    };

    // Valid names a literal or array of literals gives
    const literalNames = (
        node: acorn.AnyNode | null | undefined,
        isValid: (name: string) => boolean,
    ): StaticName[] =>
        (node?.type === "ArrayExpression" ? node.elements : [node])
            .map((e) =>
                e && e.type !== "SpreadElement"
                    ? staticKeyName(e, true)
                    : undefined,
            )
            .filter(
                (name): name is StaticName =>
                    name !== undefined && isValid(name.name),
            );

    // Template names a `Template` call names w/literals and how it uses
    // them.
    const templateCall = (
        node: acorn.CallExpression,
    ): { use: TemplateUse; names: StaticName[] } | undefined => {
        if (node.callee.type !== "MemberExpression") return undefined;
        const use = templateMethods.get(memberName(node.callee)?.name ?? "");
        if (!use || !isSugarCubeGlobal(node.callee.object, "Template"))
            return undefined;
        const arg = node.arguments[0];
        // Only `add` takes an array of names
        const names =
            arg?.type === "ArrayExpression" && use !== "template-definition"
                ? []
                : literalNames(arg, isTemplateName);
        return { use, names };
    };

    // Story macro names a `Macro.add` call defines w/literals, the child tags
    // its definition's `tags` gives, and the macro it copies if it's an alias. A definition w/`tags` makes
    // the macro a container, unless it's literally `undefined`, which
    // SugarCube ignores. A string definition makes the macro an alias, which
    // inherits the other macro's `tags`. That macro may be defined in another
    // file, so an alias only gives its name, if it's readable. That name is
    // also a use of the macro, whatever name the alias has.
    const macroCall = (
        node: acorn.CallExpression,
    ):
        | {
              role: ScriptOccurrenceRole;
              name: StaticName;
              aliasTarget?: string;
          }[]
        | undefined => {
        if (
            node.callee.type !== "MemberExpression" ||
            memberName(node.callee)?.name !== "add" ||
            !isSugarCubeGlobal(node.callee.object, "Macro")
        )
            return undefined;
        const [nameArg, definition] = node.arguments;
        const tags =
            definition?.type === "ObjectExpression"
                ? definition.properties.find(
                      (p): p is acorn.Property =>
                          p.type === "Property" &&
                          staticKeyName(p.key, p.computed)?.name === "tags",
                  )?.value
                : undefined;
        const isAlias =
            definition?.type === "TemplateLiteral" ||
            (definition?.type === "Literal" &&
                typeof definition.value === "string");
        if (isAlias) {
            // After a spread, the string may not be the second argument
            if (nameArg.type === "SpreadElement") return [];
            const targetName = staticKeyName(definition, true);
            return [
                ...literalNames(nameArg, isMacroName).map((name) => ({
                    role: "macro-alias-definition" as ScriptOccurrenceRole,
                    name,
                    aliasTarget: targetName?.name,
                })),
                ...(targetName?.name
                    ? [
                          {
                              role: "macro-alias-target" as ScriptOccurrenceRole,
                              name: targetName,
                          },
                      ]
                    : []),
            ];
        }
        const isContainer =
            tags !== undefined &&
            !(tags.type === "Identifier" && tags.name === "undefined");
        return [
            ...literalNames(nameArg, isMacroName).map((name) => ({
                role: (isContainer
                    ? "container-macro-definition"
                    : "macro-definition") as ScriptOccurrenceRole,
                name,
            })),
            ...(tags?.type === "ArrayExpression"
                ? literalNames(tags, isMacroName)
                : []
            ).map((name) => ({
                role: "macro-child-tag-definition" as ScriptOccurrenceRole,
                name,
            })),
        ];
    };

    // Audio IDs a `SimpleAudio` call names w/a literal first argument: the
    // ID a collection's `add` defines, or the IDs in `select`'s selector
    const audioCall = (
        node: acorn.CallExpression,
    ): { role: ScriptOccurrenceRole; name: StaticName }[] | undefined => {
        const callee = node.callee;
        if (callee.type !== "MemberExpression") return undefined;
        const method = memberName(callee)?.name;
        const arg = node.arguments[0];
        const literal =
            arg && arg.type !== "SpreadElement"
                ? staticKeyName(arg, true)
                : undefined;
        if (method === "select") {
            if (!isSugarCubeGlobal(callee.object, "SimpleAudio"))
                return undefined;
            return audioSelectorIds(literal?.name ?? "").map(
                ({ id, kind, at }) => ({
                    role: audioSelectorRoles[kind],
                    name: { name: id, start: literal!.start + at },
                }),
            );
        }
        if (method !== "add" || callee.object.type !== "MemberExpression")
            return undefined;
        const kind = audioCollections.get(
            memberName(callee.object)?.name ?? "",
        );
        if (
            kind === undefined ||
            !isSugarCubeGlobal(callee.object.object, "SimpleAudio")
        )
            return undefined;
        if (literal === undefined) return [];
        const { id, at } = trimAudioId(literal.name);
        if (!isAudioId(kind, id)) return [];
        return [
            {
                role: audioIdDefinitionRoles[kind],
                name: { name: id, start: literal.start + at },
            },
        ];
    };

    // `State.getVar`/`setVar` call with a literal key, if the node is one
    const stateVarCall = (
        node: acorn.CallExpression,
    ): { method: "getVar" | "setVar"; key: StaticName } | undefined =>
        literalKeyCall(
            node,
            "State",
            (name): name is "getVar" | "setVar" =>
                name === "getVar" || name === "setVar",
        );

    return {
        isUnbound,
        isSugarCubeGlobal,
        isSugarCubeObject,
        isWindowGlobal,
        sugarCubeApiChain,
        rootTypeOf,
        rootMemberChain,
        isActiveMoment,
        rootSigil,
        statePathOf: pathThrough(stateRootPath),
        storyDataPathOf: pathThrough(storyDataObjectOf),
        // The path of an unbound name that isn't a global, as in TwineScript's
        // desugared names
        unboundPathOf: (isGlobalName: (name: string) => boolean) =>
            pathThrough(
                (node) =>
                    node.type === "Identifier" &&
                    isUnbound(node) &&
                    !isGlobalName(node.name)
                        ? node.name
                        : undefined,
                isIdentifierName,
            ),
        storyDataObjectOf,
        settingCall,
        stateVarCall,
        templateCall,
        audioCall,
        macroCall,
        staticKeyName,
        memberName,
        objectAssignCall,
    };
}

/**
 * What a member access in script code reads from.
 */
export type AccessedObject =
    /**
     * A MacroContext or Passage object or one of their members, w/its
     * root-typed path: `<MacroContext>` for `this.` in a macro handler, or
     * `<MacroContext>.args` for `this.args.`
     */
    | { kind: "root-typed"; path: string }
    /**
     * Something reached through an alias whose members are story variables,
     * setup properties or settings, or properties of those. Adding a member's
     * name to the prefix gives the member's indexed path: `$` for `v.` after
     * `const v = State.variables`, or `$player.` for `v.player.`.
     */
    | { kind: "story-alias"; memberPrefix: string };

/**
 * Find what a member access in script code reads from, if it's a MacroContext
 * or Passage object, or a state root, story data object, variable or property
 * reached through an alias.
 *
 * @param text Script code.
 * @param dot Offset in the code of the member access's `.`.
 * @param options Parsing options.
 * @param options.isWholeFile True if the code is an entire `.js` file, which may be an ES module.
 * @returns The object, or undefined if it isn't one of those. That includes a
 * direct root (`State.variables`, `setup`) and paths from one.
 */
export function accessedObjectBefore(
    text: string,
    dot: number,
    { isWholeFile = false }: { isWholeFile?: boolean } = {},
): AccessedObject | undefined {
    // Acorn doesn't read a `?.` that ends the text as optional chaining
    const [ast] = parseJS(text + "\n", true, 0, { isWholeFile });
    if (ast === undefined) return undefined;
    const tracer = createRootTracer(ast, text, analyzeScopes(ast));

    // Does a member path start at a name the script binds?
    const startsAtBoundName = (node: acorn.AnyNode): boolean => {
        if (node.type === "MemberExpression")
            return startsAtBoundName(node.object);
        return node.type === "Identifier" && !tracer.isUnbound(node);
    };

    const describeObject = (
        object: acorn.AnyNode,
    ): AccessedObject | undefined => {
        const rootTypedPath =
            tracer.rootTypeOf(object) ??
            (object.type === "MemberExpression"
                ? tracer.rootMemberChain(object)?.names.join(".")
                : undefined);
        if (rootTypedPath !== undefined)
            return { kind: "root-typed", path: rootTypedPath };
        // Leave out a direct root, whose path is readable from its text alone
        if (!startsAtBoundName(object)) return undefined;
        const sigil = tracer.rootSigil(object);
        if (sigil !== undefined)
            return { kind: "story-alias", memberPrefix: sigil };
        const path =
            tracer.statePathOf(object) ?? tracer.storyDataPathOf(object);
        return path === undefined
            ? undefined
            : { kind: "story-alias", memberPrefix: `${path}.` };
    };

    let found: AccessedObject | undefined;
    acornWalk.full(ast, (rawNode) => {
        const node = rawNode as acorn.AnyNode;
        if (found !== undefined || node.type !== "MemberExpression") return;
        const { object, computed } = node;
        // The access's object ends at the dot, or at the `?` of a `?.`
        if (
            computed ||
            object.end > dot ||
            !/^\s*\??$/.test(text.slice(object.end, dot))
        )
            return;
        found = describeObject(object as acorn.AnyNode);
    });
    return found;
}

/**
 * Find plain calls to SugarCube API object methods, MacroContext and Passage
 * objec tmethods, and global functions that a format version doesn't have
 * yet, such as `Save.browser.slot.save(…)` before 2.37.0.
 *
 * @param ast Parsed code.
 * @param tracer Root helpers for the code.
 * @param formatVersion The project's SugarCube version. If it's missing or
 * doesn't parse, nothing is reported.
 * @returns Diagnostics for the calls.
 */
function findUnavailableApiCalls(
    ast: acorn.Node,
    { sugarCubeApiChain, rootMemberChain, memberName, isUnbound }: RootTracer,
    formatVersion: string | undefined,
): ScriptDiagnosticOccurrence[] {
    const diagnostics: ScriptDiagnosticOccurrence[] = [];
    if (formatVersion === undefined) return diagnostics;

    const isTooNew = (since: string | undefined): since is string =>
        since !== undefined && isVersionBefore(formatVersion, since);

    // The SugarCube API path a call names, the name to locate it on, and the
    // version it was introduced in, if the call is to a SugarCube API-object
    // method or global function that the format version lacks and that isn't
    // guarded by an optional chain (`.?`)
    const unavailableApiCall = (
        node: acorn.CallExpression,
    ): { path: string; name: StaticName; since: string } | undefined => {
        const callee = node.callee;
        if (callee.type === "Identifier") {
            // A global function. SugarCube doesn't export these on
            // `SugarCube`, so you only get there by a bare unbound name.
            const since = apiIntroducedIn.get(callee.name);
            return isUnbound(callee) && isTooNew(since)
                ? { path: callee.name, name: callee, since }
                : undefined;
        }
        if (callee.type !== "MemberExpression") return undefined;
        // A method's callee must be a static member path rooted at a
        // SugarCube global (`Save`, `SugarCube.Save` or
        // `window.SugarCube.Save`) or at a MacroContext or Passage object.
        // Bare member reads aren't reported, and neither is a call guarded
        // by an optional chain (`Save.browser?.slot.save()`).
        const name = memberName(callee);
        if (!name) return undefined;
        const rootNames = rootMemberChain(callee)?.names;
        if (rootNames) {
            // The root always exists and none of its members' members is
            // newer than it, so only an optional call guards a missing method
            const path = rootNames.join(".");
            const member = rootMemberApis.get(path);
            return member?.kind === "method" &&
                isTooNew(member.since) &&
                !node.optional
                ? { path, name, since: member.since }
                : undefined;
        }
        const chain = sugarCubeApiChain(callee);
        if (!chain) return undefined;
        const { names, optional, bareRoot } = chain;
        const path = names.join(".");
        const since = apiIntroducedIn.get(path);
        if (!isTooNew(since)) return undefined;

        // `?.` short-circuits only on the first missing segment, the
        // `undefined` one. The method itself is missing if nothing before
        // it is.
        const last = names.length - 1;
        let firstMissing = 0;
        while (
            firstMissing < last &&
            !isTooNew(
                apiObjectIntroducedIn.get(
                    names.slice(0, firstMissing + 1).join("."),
                ),
            )
        ) {
            firstMissing++;
        }
        const reported = { path, name, since };
        // A missing bare root throws a ReferenceError before any `?.`
        if (firstMissing === 0 && bareRoot) return reported;
        // A missing method is guarded by an optional call
        if (firstMissing === last) return node.optional ? undefined : reported;
        // A missing namespace is guarded by an optional read from it
        return optional[firstMissing] ? undefined : reported;
    };

    acornWalk.full(ast, (rawNode) => {
        const node = rawNode as acorn.AnyNode;
        if (node.type !== "CallExpression") return;
        const call = unavailableApiCall(node);
        if (!call) return;
        const { since } = call;
        diagnostics.push({
            code: DiagnosticCodes.NotAvailableYet,
            message: `\`${call.path}\` isn't available until SugarCube version ${since} but your StoryFormat version is ${formatVersion}`,
            text: call.name.name,
            at: call.name.start,
        });
    });
    return diagnostics;
}

/**
 * How code uses a `Config` setting: reads it (including a compound
 * assignment or update, which reads before it writes), only assigns it, or
 * deletes it.
 */
type ConfigUse = "read" | "assign" | "delete";

/**
 * Find uses of deprecated SugarCube APIs.
 *
 * @param ast Parsed code.
 * @param tracer Root helpers for the code.
 * @param formatVersion The project's SugarCube version. If it's missing or
 * doesn't parse, nothing is reported.
 * @returns Diagnostics for the calls, located on the method names.
 */
function findDeprecatedApiUses(
    ast: acorn.Node,
    {
        sugarCubeApiChain,
        rootMemberChain,
        memberName,
        isWindowGlobal,
        isUnbound,
    }: RootTracer,
    formatVersion: string | undefined,
): ScriptDiagnosticOccurrence[] {
    const diagnostics: ScriptDiagnosticOccurrence[] = [];
    if (formatVersion === undefined) return diagnostics;

    /*
     * What's a "use"? Depends on the API's kind:
     *
     * - A method's use is a call, plain or optional, since a deprecated method
     *   exists and `?.` doesn't stop it from running. Bare reads of it aren't
     *   reported. Its callee must be a static member path rooted at a SugarCube
     *   global (e.g. `Save`, `SugarCube.Save` or `window.SugarCube.Save`), or, for
     *   `JSON.reviveWrapper`, at `JSON` or `window.JSON`.
     * - A property's use is any reference to a static member path rooted at a
     *   SugarCube global, including a feature-detection read.
     * - A MacroContext or Passage object's method or property is matched the
     *   same way, rooted at the object (a macro handler's `this`, a
     *   `Story.get()` call, or an alias). Its drop-in fix replaces only the
     *   member's name, leaving the root as written.
     * - A `Config` setting's use is an assignment or a read, matched as for a
     *   property. A read of a setting that throws on read, including the read
     *   half of a compound assignment (`+=`, `++`), is a
     *   `deprecated-api-removed` Error instead of a `deprecated-api` Warning.
     * - A task object's use is any reference to its bare, unbound name. The task
     *   objects aren't SugarCube exports and aren't on `window`, so
     *   `SugarCube.prerender` and `window.prerender` aren't matched.
     */

    // Report a use of `path` if it's an API of the given kind that the format
    // version has deprecated. `configUse` is how a setting is used, & is only
    // given for settings. A read of a setting that throws on read is
    // reported as removed. If the API has a drop-in replacement and `fixStart`
    // is given, the diagnostic gets a preferred fix that replaces the text
    // from `fixStart` through `name` with it, titled w/the API's path rather
    // than the replaced text, which can include e.g. `window.`. A
    // setting's drop-in replaces only an assignment, or a read too if the
    // two read the same value. A `delete` gets no fix b/c deleting the new
    // setting fails just as deleting the old one does, so swapping them
    // repairs nothing.
    const report = (
        path: string,
        kind: SugarCubeApiKind,
        name: StaticName,
        {
            configUse,
            fixStart,
            keepsRoot,
        }: {
            configUse?: ConfigUse;
            fixStart?: number;
            keepsRoot?: boolean;
        } = {},
    ): void => {
        const deprecated =
            deprecatedApis.get(path) ?? deprecatedRootMembers.get(path);
        if (
            deprecated?.kind !== kind ||
            !isVersionAtLeast(formatVersion, deprecated.since)
        )
            return;
        const read = configUse === "read";
        const replacement =
            read && deprecated.readAdvice
                ? `; ${deprecated.readAdvice}`
                : deprecated.replacement
                  ? `; use ${deprecated.replacement} instead`
                  : "";
        const { code, status } =
            read && deprecated.throwsOnRead === true
                ? { code: DiagnosticCodes.Removed, status: "can't be read" }
                : { code: DiagnosticCodes.Deprecated, status: "is deprecated" };
        diagnostics.push({
            code,
            message: `\`${path}\` ${status} as of SugarCube version ${deprecated.since}${replacement}`,
            text: name.name,
            at: name.start,
            ...(deprecated.dropIn !== undefined &&
            fixStart !== undefined &&
            configUse !== "delete" &&
            (!read || deprecated.dropInOnRead === true)
                ? {
                      preferredFix: {
                          title: `Replace \`${path}\` with \`${deprecated.dropIn}\``,
                          start: fixStart,
                          end: name.start + name.name.length,
                          newText: keepsRoot
                              ? deprecated.dropIn.slice(
                                    deprecated.dropIn.indexOf(".") + 1,
                                )
                              : deprecated.dropIn,
                      },
                  }
                : {}),
        });
    };

    // Start of the part of a member path that a drop-in fix replaces (unless
    // a member in it is computed or optional). The part is the last `segments`
    // names (the path from the root name on). If `includeWindow` is true,
    // it also takes in a `window.` before the root (thanks, `window.JSON`).
    const fixStartOf = (
        node: acorn.MemberExpression,
        segments: number,
        includeWindow: boolean,
    ): number | undefined => {
        let current: acorn.Node = node;
        for (let i = 1; i < segments; i++) {
            const member = current as acorn.MemberExpression;
            if (member.computed || member.optional) return undefined;
            current = member.object;
        }
        if (current.type === "Identifier") return current.start;
        // The root is read from `SugarCube` or `window`
        const root = current as acorn.MemberExpression;
        if (root.computed) return undefined;
        if (!includeWindow) return root.property.start;
        return root.optional ? undefined : root.start;
    };

    // The path named by a member expression if it's rooted at a SugarCube global
    // or at `JSON`, plus its final name & the start replaced by a drop-in fix
    // (assuming such a fix exists)
    const memberPath = (
        node: acorn.MemberExpression,
    ):
        | {
              path: string;
              name: StaticName;
              fixStart: number | undefined;
              keepsRoot?: boolean;
          }
        | undefined => {
        const name = memberName(node);
        if (!name) return undefined;
        if (isWindowGlobal(node.object, "JSON")) {
            return {
                path: `JSON.${name.name}`,
                name,
                fixStart: fixStartOf(node, 2, true),
            };
        }
        const names = sugarCubeApiChain(node)?.names;
        if (names) {
            return {
                path: names.join("."),
                name,
                fixStart: fixStartOf(node, names.length, false),
            };
        }
        // A fix leaves a MacroContext or Passage object's root as written
        const rootNames = rootMemberChain(node)?.names;
        return rootNames
            ? {
                  path: rootNames.join("."),
                  name,
                  fixStart: fixStartOf(node, rootNames.length - 1, false),
                  keepsRoot: true,
              }
            : undefined;
    };

    // How code uses the setting named by a member expression
    const configUseOf = (
        node: acorn.MemberExpression,
        ancestors: acorn.Node[],
    ): ConfigUse => {
        if (isDeleteOperand(node, ancestors)) return "delete";
        if (!isWriteTarget(node, ancestors, true)) return "read";
        const parent = parentOf(ancestors);
        return parent?.type === "UpdateExpression" ||
            (parent?.type === "AssignmentExpression" && parent.operator !== "=")
            ? "read"
            : "assign";
    };

    acornWalk.fullAncestor(ast, (rawNode, _, ancestors) => {
        const node = rawNode as acorn.AnyNode;
        if (node.type === "CallExpression") {
            if (node.callee.type !== "MemberExpression") return;
            const use = memberPath(node.callee);
            if (use)
                report(use.path, "method", use.name, {
                    fixStart: use.fixStart,
                    keepsRoot: use.keepsRoot,
                });
        } else if (node.type === "MemberExpression") {
            const use = memberPath(node);
            if (!use) return;
            report(use.path, "property", use.name, {
                fixStart: use.fixStart,
                keepsRoot: use.keepsRoot,
            });
            report(use.path, "config", use.name, {
                configUse: configUseOf(node, ancestors),
                fixStart: use.fixStart,
            });
        } else if (node.type === "Identifier") {
            if (isUnbound(node)) report(node.name, "task-object", node);
        }
    });
    return diagnostics;
}

/**
 * Find uses of story-format built-ins that SugarCube doesn't export to
 * the `SugarCube` object, such as `SugarCube.Template.add(…)` or
 * `SugarCube.recall(…)`. `SugarCube.<name>` is `undefined` for these in every
 * version, so they throw whatever the project's format version is.
 *
 * @param ast Parsed code.
 * @param tracer Root helpers for the code.
 * @returns Diagnostics for the uses, located on the built-in's name.
 */
function findNonExportedAccesses(
    ast: acorn.Node,
    { isSugarCubeObject, memberName }: RootTracer,
): ScriptDiagnosticOccurrence[] {
    const diagnostics: ScriptDiagnosticOccurrence[] = [];

    // Does the parent of an `undefined` value throw on it?
    const throwsOn = (node: acorn.Node, parent: acorn.Node | undefined) => {
        if (parent?.type === "MemberExpression") {
            const member = parent as acorn.MemberExpression;
            return (
                member.object === node &&
                !member.optional &&
                memberName(member) !== undefined
            );
        }
        if (parent?.type === "CallExpression") {
            const call = parent as acorn.CallExpression;
            return call.callee === node && !call.optional;
        }
        return false;
    };

    acornWalk.fullAncestor(ast, (rawNode, _, ancestors) => {
        // We only report a static member read from the name or a call of it. A
        // bare read (`if (SugarCube.Template)`) doesn't throw. Neither does a read or
        // call that an optional link right after the name guards
        // (`SugarCube.Template?.add()`).
        const node = rawNode as acorn.AnyNode;
        if (node.type !== "MemberExpression") return;
        const name = memberName(node);
        if (
            !name ||
            !nonExportedBuiltIns.has(name.name) ||
            !isSugarCubeObject(node.object) ||
            !throwsOn(node, ancestors[ancestors.length - 2])
        )
            return;
        diagnostics.push({
            code: DiagnosticCodes.SugarCubeNotExported,
            message: `\`${name.name}\` isn't on the \`${sugarCubeGlobal}\` object; use \`${name.name}\` directly`,
            text: name.name,
            at: name.start,
        });
    });
    return diagnostics;
}

/**
 * Find the SugarCube script code diagnostics.
 *
 * @param ast Parsed code.
 * @param tracer Root helpers for the code.
 * @param formatVersion The project's SugarCube version, if known.
 * @returns Diagnostics, in ascending order of position.
 */
function findScriptDiagnostics(
    ast: acorn.Node,
    tracer: RootTracer,
    formatVersion: string | undefined,
): ScriptDiagnosticOccurrence[] {
    return [
        ...findUnavailableApiCalls(ast, tracer, formatVersion),
        ...findDeprecatedApiUses(ast, tracer, formatVersion),
        ...findNonExportedAccesses(ast, tracer),
    ].sort((a, b) => a.at - b.at);
}

/**
 * Create an extractor of story variables and properties from SugarCube script
 * code, setup properties, and settings.
 *
 * @param options Extractor options.
 * @param options.formatVersion The project's SugarCube version, if known.
 * @param options.scriptLocal What to record for the script-local declaration
 * check, if anything.
 * @returns The extractor.
 */
export function createSugarCubeScriptExtractor({
    formatVersion,
    scriptLocal,
}: {
    formatVersion?: string;
    scriptLocal?: "declarations" | "uses";
} = {}): ScriptSymbolExtractor {
    return ({ ast, text, scopeManager }) => {
        /**
         * In script code a story variable is reached only through a state root:
         * `State.variables`, `State.active.variables`, `State.temporary`,
         * `variables()`, `temporary()`, `SugarCube.State.*` (w/ or w/o
         * `window.`), or `State.getVar`/`setVar` w/ a literal key. A setup
         * property is reached through `setup`, or `SugarCube.setup` (w/ or w/o
         * `window.`), and a setting the same way through `settings`. A
         * `Setting` call with a literal name (`addToggle`, `getValue`, …) also
         * reaches a setting. A never-reassigned binding
         * initialized with any kind of root is also that kind of root, and one
         * initialized with a variable or property stands for its path. Bare
         * identifiers are never story variables.
         *
         * We also record names for the script-local declaration check. Story
         * JavaScript (`scriptLocal: "declarations"`) records its root-level
         * declarations and its `window`/`globalThis` writes. A passage's
         * `<<script>>` body (`scriptLocal: "uses"`) records its unbound bare
         * names.
         */
        const tracer = createRootTracer(ast, text, scopeManager);
        const pathOf: StaticPathOf = (node) =>
            tracer.statePathOf(node) ?? tracer.storyDataPathOf(node);
        const stateRooted = extractTracedSymbols(ast, tracer, pathOf);
        const storyData = extractStoryDataObjectAndAssignedProperties(
            ast,
            tracer,
            pathOf,
        );
        const scriptLocalNames =
            scriptLocal === "declarations"
                ? [
                      ...roleOccurrences(
                          findRootDeclarations(scopeManager),
                          "root-declaration",
                      ),
                      ...roleOccurrences(
                          findGlobalExports(
                              ast,
                              createScriptAnalysis(text, scopeManager),
                          ),
                          "global-export",
                      ),
                  ]
                : scriptLocal === "uses"
                  ? roleOccurrences(
                        findUnboundNames(text, scopeManager),
                        "unbound-name",
                    )
                  : [];
        return {
            variables: [
                ...stateRooted.variables,
                ...storyData.variables,
                ...scriptLocalNames,
                ...findApiCallNames(ast, tracer),
            ].sort((a, b) => a.at - b.at),
            properties: [
                ...stateRooted.properties,
                ...storyData.properties,
            ].sort((a, b) => a.at - b.at),
            diagnostics: findScriptDiagnostics(ast, tracer, formatVersion),
        };
    };
}

/**
 * Find the template names that `Template` calls give as literals, the audio
 * IDs that `SimpleAudio` calls do, and the macro names that `Macro.add` calls
 * define or alias.
 *
 * @param ast Parsed code.
 * @param tracer Root helpers for the code.
 * @returns Occurrences of the names, w/a template, audio or macro role.
 */
function findApiCallNames(
    ast: acorn.Node,
    { templateCall, audioCall, macroCall }: RootTracer,
): ScriptVariableOccurrence[] {
    const names: ScriptVariableOccurrence[] = [];
    acornWalk.full(ast, (rawNode) => {
        const node = rawNode as acorn.AnyNode;
        if (node.type !== "CallExpression") return;
        const template = templateCall(node);
        if (template)
            names.push(...roleOccurrences(template.names, template.use));
        for (const { role, name } of audioCall(node) ?? [])
            names.push(...roleOccurrences([name], role));
        for (const { role, name, aliasTarget } of macroCall(node) ?? [])
            for (const occurrence of roleOccurrences([name], role))
                names.push({ ...occurrence, aliasTarget });
    });
    return names;
}

/**
 * Extract setup properties and settings from SugarCube JavaScript code, along
 * w/what `Object.assign` calls add to any target w/a path.
 *
 * @param ast Parsed code.
 * @param tracer Root helpers for the code.
 * @param pathOf Gets an expression's story, setup, or settings path, to find
 * shape sources and recognize a self-reference.
 * @returns Property occurrences, and the shapes `Object.assign` targets take on
 * as variable occurrences.
 */
function extractStoryDataObjectAndAssignedProperties(
    ast: acorn.Node,
    {
        isUnbound,
        storyDataObjectOf,
        settingCall,
        memberName,
        objectAssignCall,
    }: RootTracer,
    pathOf: StaticPathOf,
): {
    variables: ScriptVariableOccurrence[];
    properties: ScriptPropertyOccurrence[];
} {
    const variables: ScriptVariableOccurrence[] = [];
    const properties: ScriptPropertyOccurrence[] = [];

    acornWalk.fullAncestor(ast, (rawNode, _, ancestors) => {
        const node = rawNode as acorn.AnyNode;
        switch (node.type) {
            case "MemberExpression": {
                const root = storyDataObjectOf(node.object);
                if (!root) break;
                // An alias's properties are extracted w/those of other aliases
                if (
                    node.object.type === "Identifier" &&
                    !isUnbound(node.object)
                )
                    break;
                properties.push(
                    ...memberChainProperties(
                        node.object,
                        root,
                        [...ancestors, node.object],
                        memberName,
                        pathOf,
                    ),
                );
                break;
            }

            case "CallExpression": {
                const setting = settingCall(node);
                if (setting) {
                    const { key, use } = setting;
                    const path = `settings.${key.name}`;
                    // A defined setting's shape is known; a set one takes
                    // its value argument's shape
                    const value = describeAssignedValue(
                        use === "set" ? node.arguments[1] : undefined,
                        path,
                        pathOf,
                    );
                    properties.push(
                        {
                            text: key.name,
                            at: key.start,
                            scope: "settings",
                            assigned: use !== "read",
                            isCallee: false,
                            ...shapeFlags(value.shape),
                        },
                        ...value.properties,
                    );
                    break;
                }
                // The target can have a story, setup, or settings path
                const assign = objectAssignCall(node);
                const path = assign && pathOf(assign.target);
                if (!assign || !path) break;
                const added = objectAssignOccurrences(assign, path, pathOf);
                variables.push(...added.variables);
                properties.push(...added.properties);
                break;
            }
        }
    });
    return { variables, properties };
}

/**
 * Create an extractor of story variables and properties from desugared
 * TwineScript
 */
export function createTwineScriptExtractor({
    formatVersion,
}: { formatVersion?: string } = {}): ScriptSymbolExtractor {
    return ({ ast, text, scopeManager, isGlobalName, isAssignmentContext }) => {
        // In TwineScript, a story variable is either a sigiled name (which
        // is found by the default extractor) or reached through a state
        // root as in script code. An alias of either has the same path as its
        // variable or property. For copies of either, we'll capture their
        // story path as a shape source, with state root's path sigiled (`$a`)
        // and a sigiled name left desugared (`Xa`). Its unbound bare names
        // are recorded for the script-local declaration check, also located
        // in the desugared text.
        const tracer = createRootTracer(ast, text, scopeManager);
        const unboundPathOf = tracer.unboundPathOf(isGlobalName);
        const pathOf: StaticPathOf = (node) =>
            tracer.statePathOf(node) ??
            tracer.storyDataPathOf(node) ??
            unboundPathOf(node);
        const sigiled = extractSymbols(ast, isGlobalName, {
            isAssignmentContext,
            objectAssignCall: tracer.objectAssignCall,
            pathOf,
        });
        const stateRooted = extractTracedSymbols(ast, tracer, pathOf);
        // `delete $x` removes a sigiled name
        const deleted = new Set<number>();
        acornWalk.ancestor(ast, {
            Identifier(node, _, ancestors) {
                if (isDeleteOperand(node, ancestors)) deleted.add(node.start);
            },
        });
        for (const v of sigiled.variables) {
            if (deleted.has(v.at)) v.removed = true;
            // A sigiled name can't be a shorthand value, since SugarCube turns
            // it into a member expression
            delete v.shorthand;
        }
        return {
            variables: [
                ...sigiled.variables,
                ...stateRooted.variables,
                ...roleOccurrences(
                    findUnboundNames(text, scopeManager),
                    "unbound-name",
                ),
            ].sort((a, b) => a.at - b.at),
            properties: [...sigiled.properties, ...stateRooted.properties].sort(
                (a, b) => a.at - b.at,
            ),
            diagnostics: findScriptDiagnostics(ast, tracer, formatVersion),
        };
    };
}

/**
 * Find the edit that turns a direct `variables` state root into the
 * matching `temporary` one: `State.variables` (however `State` is reached)
 * to `State.temporary`, or `variables()` to `temporary()`.
 *
 * @param root Root expression, already known to reach story variables.
 * @param isActiveMoment Judges whether an expression is the active moment.
 * @returns The edit, or undefined if the root is an alias or is reached through
 * the active moment, which has no `temporary`.
 */
function directRootTemporaryForm(
    root: acorn.Node,
    isActiveMoment: RootTracer["isActiveMoment"],
): TextReplacement | undefined {
    const node = root as acorn.AnyNode;
    if (node.type === "MemberExpression" && isActiveMoment(node.object))
        return undefined;
    const word =
        node.type === "MemberExpression" && !node.computed
            ? node.property
            : node.type === "CallExpression"
              ? node.callee
              : undefined;
    if (word?.type !== "Identifier" || word.name !== "variables")
        return undefined;
    return { start: word.start, end: word.end, newText: "temporary" };
}

/**
 * Extract story variables and properties reached through state roots, and the
 * properties reached by destructuring or through an alias of anything w/a path
 * (`p.hp` after `const p = State.variables.player` or `const p = setup.player`).
 *
 * @param ast Parsed code.
 * @param tracer Root helpers for the code.
 * @param pathOf Gets an expression's story, setup, or settings path, to find
 * aliases and shape sources.
 * @returns Variable and property occurrences, in ascending order of position.
 */
function extractTracedSymbols(
    ast: acorn.Node,
    {
        isUnbound,
        isActiveMoment,
        rootSigil,
        stateVarCall,
        staticKeyName,
        memberName,
        objectAssignCall,
    }: RootTracer,
    pathOf: StaticPathOf,
): {
    variables: ScriptVariableOccurrence[];
    properties: ScriptPropertyOccurrence[];
} {
    const variables: ScriptVariableOccurrence[] = [];
    const properties: ScriptPropertyOccurrence[] = [];

    const addVariable = (
        sigil: Sigil,
        name: StaticName,
        {
            assigned,
            removed = false,
            temporaryForm,
            shorthand = false,
            shape = {},
        }: {
            assigned: boolean;
            removed?: boolean;
            temporaryForm?: TextReplacement;
            shorthand?: boolean;
            shape?: ValueShape;
        },
    ) => {
        if (!isIdentifierName(name.name)) return;
        variables.push({
            text: sigil + name.name,
            rangeText: name.name,
            at: name.start,
            assigned,
            ...(removed ? { removed: true } : {}),
            ...(temporaryForm ? { temporaryForm } : {}),
            sigilOutsideRange: true,
            ...shorthandKeyFlag({ shorthand }),
            ...shapeFlags(shape),
        });
    };

    // Add a write of a variable and of the properties that the value assigned
    // to it sets
    const addWrittenVariable = (
        sigil: Sigil,
        name: StaticName,
        value: AssignedValueDescription,
        options: Omit<Parameters<typeof addVariable>[2], "assigned" | "shape">,
    ) => {
        addVariable(sigil, name, {
            ...options,
            shape: value.shape,
            assigned: true,
        });
        properties.push(...value.properties);
    };

    acornWalk.fullAncestor(ast, (rawNode, _, ancestors) => {
        const node = rawNode as acorn.AnyNode;
        switch (node.type) {
            case "MemberExpression": {
                const sigil = rootSigil(node.object);
                if (!sigil) break;
                const name = memberName(node);
                if (!name) break;

                const temporaryForm =
                    sigil === "$"
                        ? directRootTemporaryForm(node.object, isActiveMoment)
                        : undefined;
                if (isWriteTarget(node, ancestors, true)) {
                    addWrittenVariable(
                        sigil,
                        name,
                        describeAssignment(
                            node,
                            ancestors,
                            sigil + name.name,
                            pathOf,
                        ),
                        {
                            removed: isDeleteOperand(node, ancestors),
                            temporaryForm,
                        },
                    );
                } else {
                    addVariable(sigil, name, {
                        assigned: false,
                        removed: isDeleteOperand(node, ancestors),
                        temporaryForm,
                    });
                }

                properties.push(
                    ...memberChainProperties(
                        node,
                        sigil + name.name,
                        ancestors,
                        memberName,
                        pathOf,
                    ),
                );
                break;
            }

            case "Identifier": {
                // An alias, as other extraction handles an unbound root
                const path = isUnbound(node) ? undefined : pathOf(node);
                if (path)
                    properties.push(
                        ...memberChainProperties(
                            node,
                            path,
                            ancestors,
                            memberName,
                            pathOf,
                        ),
                    );
                break;
            }

            case "VariableDeclarator":
                if (node.id.type === "ObjectPattern" && node.init)
                    captureDestructuring(node.id, node.init);
                break;

            case "AssignmentExpression":
                if (node.left.type === "ObjectPattern")
                    captureDestructuring(node.left, node.right);
                break;

            case "CallExpression": {
                // The keys of a source that is, or could be, a literal are
                // variables, not properties, if they're written to a state
                // root. Any other source is ignored, as making the root
                // opaque would silence the whole story. A target w/a path is
                // handled elsewhere.
                const assign = objectAssignCall(node);
                const targetSigil = assign && rootSigil(assign.target);
                if (assign && targetSigil) {
                    for (const source of assign.sources.flatMap(possibleValues))
                        captureLiteralKeys(source, targetSigil);
                    break;
                }
                const call = stateVarCall(node);
                if (!call) break;
                const literal = call.key;
                const sigil = literal.name[0];
                if (!isSigil(sigil)) break;
                const name = {
                    name: literal.name.slice(1),
                    start: literal.start + 1,
                };
                if (!isIdentifierName(name.name)) break;
                const temporaryForm =
                    sigil === "$"
                        ? {
                              start: literal.start,
                              end: literal.start + 1,
                              newText: "_",
                          }
                        : undefined;
                if (call.method === "setVar") {
                    addWrittenVariable(
                        sigil,
                        name,
                        describeAssignedValue(
                            node.arguments[1],
                            literal.name,
                            pathOf,
                        ),
                        { temporaryForm },
                    );
                } else {
                    addVariable(sigil, name, {
                        assigned: false,
                        temporaryForm,
                    });
                    properties.push(
                        ...memberChainProperties(
                            node,
                            literal.name,
                            ancestors,
                            memberName,
                            pathOf,
                        ),
                    );
                }
                break;
            }
        }
    });

    // Writes of the variables that an object literal's keys name
    function captureLiteralKeys(source: acorn.AnyNode, sigil: Sigil) {
        if (source.type !== "ObjectExpression") return;
        for (const prop of source.properties) {
            if (prop.type !== "Property") continue;
            const name = staticKeyName(prop.key, prop.computed);
            if (!name || !isIdentifierName(name.name)) continue;
            addWrittenVariable(
                sigil,
                name,
                describeAssignedValue(prop.value, sigil + name.name, pathOf),
                { shorthand: prop.shorthand },
            );
        }
    }

    // Reads of the variables or properties that a pattern's keys name
    function captureDestructuring(
        pattern: acorn.ObjectPattern,
        source: acorn.AnyNode,
    ) {
        const sigil = rootSigil(source);
        if (!sigil) {
            const path = pathOf(source);
            if (path) captureDestructuredProperties(pattern, path);
            return;
        }
        for (const { name, shorthand, nested } of patternKeys(pattern)) {
            addVariable(sigil, name, { assigned: false, shorthand });
            if (nested)
                captureDestructuredProperties(nested, sigil + name.name);
        }
    }

    function captureDestructuredProperties(
        pattern: acorn.ObjectPattern,
        path: string,
    ) {
        for (const { name, shorthand, nested } of patternKeys(pattern)) {
            properties.push({
                text: name.name,
                at: name.start,
                scope: path,
                assigned: false,
                isCallee: false,
                ...shorthandKeyFlag({ shorthand }),
            });
            if (nested)
                captureDestructuredProperties(nested, `${path}.${name.name}`);
        }
    }

    // A pattern's static keys, w/the pattern that unpacks each one's value,
    // if any
    function patternKeys(pattern: acorn.ObjectPattern) {
        return pattern.properties.flatMap((prop) => {
            if (prop.type !== "Property") return [];
            const name = staticKeyName(prop.key, prop.computed);
            if (!name) return [];
            const target =
                prop.value.type === "AssignmentPattern"
                    ? prop.value.left
                    : prop.value;
            return [
                {
                    name,
                    shorthand: prop.shorthand,
                    nested:
                        target.type === "ObjectPattern" ? target : undefined,
                },
            ];
        });
    }

    variables.sort((a, b) => a.at - b.at);
    properties.sort((a, b) => a.at - b.at);
    return { variables, properties };
}
