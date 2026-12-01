import * as acorn from "acorn";
import * as acornWalk from "acorn-walk";
import * as eslintScope from "eslint-scope";

import { DiagnosticCodes } from "@tt3/shared";
import {
    assignmentShape,
    extractSymbols,
    assignedValue,
    isWriteTarget,
    memberChainProperties,
    objectLiteralProperties,
    parentOf,
    roleOccurrences,
    ScriptDiagnosticOccurrence,
    ScriptPropertyOccurrence,
    ScriptSymbolExtractor,
    ScriptVariableOccurrence,
    StaticPathOf,
    storyPathOf,
    storyVarSetArgumentShape,
} from "../../js-parser";
import { shapeFlags, shorthandFlag, ValueShape } from "../../project-index";
import {
    createScriptAnalysis,
    findGlobalExports,
    findRootDeclarations,
    findUnboundNames,
    isIdentifierName,
    StaticName,
} from "../../script-analysis";
import { isVersionAtLeast, isVersionBefore } from "../../utilities";
import { DeprecatedApiKind, deprecatedApis } from "./sugarcube-deprecations";

/**
 * SugarCube exports: the members of `window.SugarCube` that are story-format
 * built-ins, from `src/sugarcube.js` in SugarCube 2.38.0-alpha.10 (commit
 * ba17b12).
 */
const sugarCubeExports: ReadonlySet<string> = new Set([
    "Browser",
    "Config",
    "Dialog",
    "Engine",
    "Fullscreen",
    "Has",
    "L10n",
    "Macro",
    "Passage",
    "Save",
    "Scripting",
    "Setting",
    "SimpleAudio",
    "State",
    "Story",
    "UI",
    "UIBar",
    "DebugBar",
    "Visibility",
    "Wikifier",
    "session",
    "settings",
    "setup",
    "storage",
    "version",
    "Util",
]);

/**
 * SugarCube's story-format built-in functions from SugarCube
 * 2.38.0-alpha.10's `docs/core/functions.md`. None are exported to the
 * `SugarCube` object.
 */
export const sugarCubeBuiltInFunctions: ReadonlySet<string> = new Set([
    "clone",
    "either",
    "forget",
    "hasVisited",
    "importScripts",
    "importStyles",
    "lastVisited",
    "memorize",
    "passage",
    "previous",
    "random",
    "randomFloat",
    "recall",
    "setPageElement",
    "tags",
    "temporary",
    "time",
    "triggerEvent",
    "turns",
    "variables",
    "visited",
    "visitedTags",
]);

// Story-format built-ins that aren't SugarCube exports, so `SugarCube.<name>`
// is always `undefined`
const nonExportedBuiltIns: ReadonlySet<string> = new Set([
    "LoadScreen",
    "Serial",
    "Template",
    ...sugarCubeBuiltInFunctions,
]);

type Sigil = "$" | "_";

export function isSigil(text: string): text is Sigil {
    return text === "$" || text === "_";
}

function sigilForRootName(name: string | undefined): Sigil | undefined {
    if (name === "variables") return "$";
    if (name === "temporary") return "_";
    return undefined;
}

// SugarCube globals whose properties are indexed in script code
export const objectRoots = ["setup", "settings"] as const;
type ObjectRoot = (typeof objectRoots)[number];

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

// Generate each name under a SugarCube API path
// (`members("Save.onLoad", "add")` gives `Save.onLoad.add`)
function members(path: string, ...names: string[]): string[] {
    return names.map((name) => `${path}.${name}`);
}

// Methods of `SimpleAudio.tracks`, `.groups` and `.lists`, and of
// `Save.browser.auto` and `.slot`
const audioCollectionMethods = ["add", "clear", "delete", "get", "has"];
const browserSaveMethods = [
    "size",
    "clear",
    "delete",
    "entries",
    "get",
    "has",
    "isEnabled",
    "load",
    "save",
];

// SugarCube version each API-object method and global function was introduced
// in, keyed by full path (`Save.browser.slot.save`, `triggerEvent`).
// Pulled from the `#### History:` "Introduced" lines in SugarCube
// 2.38.0-alpha.10's documentation (commit ba17b12) minus APIs introduced
// in 2.38.0 since that's in pre-release (2026/11/27).
// N.B. This and `apiObjectIntroducedIn` need to be kept synchronized
export const apiIntroducedIn: ReadonlyMap<string, string> = new Map(
    (
        [
            [
                "2.0.0",
                [
                    ...members(
                        "Config",
                        "addVisitedLinkClass",
                        "cleanupWikifierOutput",
                        "debug",
                        "loadDelay",
                        "navigation",
                        "passages",
                        "saves",
                        "ui",
                    ),
                    ...members("Config.history", "controls", "maxStates"),
                    ...members(
                        "Config.macros",
                        "maxLoopIterations",
                        "ifAssignmentError",
                    ),
                    ...members(
                        "Config.passages",
                        "displayTitles",
                        "start",
                        "transitionOut",
                        "descriptions",
                    ),
                    ...members(
                        "Config.saves",
                        "id",
                        "isAllowed",
                        "version",
                        "autoload",
                        "autosave",
                        "onLoad",
                        "onSave",
                        "slots",
                    ),
                    "Config.ui.updaetStoryElements",
                    ...members(
                        "Dialog",
                        "body",
                        "close",
                        "isOpen",
                        "open",
                        "setup",
                    ),
                    ...members(
                        "Engine",
                        "lastPlay",
                        "state",
                        "backward",
                        "forward",
                        "go",
                        "goTo",
                        "play",
                        "restart",
                        "show",
                    ),
                    ...members("Macro", "add", "delete", "get", "has"),
                    ...members("Macro.tags", "get", "has"),
                    ...members(
                        "Save",
                        "clear",
                        "get",
                        "ok",
                        "import",
                        "export",
                    ),
                    ...members(
                        "Save.autosave",
                        "delete",
                        "get",
                        "has",
                        "load",
                        "ok",
                        "save",
                    ),
                    ...members(
                        "Save.slots",
                        "length",
                        "count",
                        "delete",
                        "get",
                        "has",
                        "isEmpty",
                        "load",
                        "ok",
                        "save",
                    ),
                    ...members(
                        "Setting",
                        "addList",
                        "addToggle",
                        "load",
                        "reset",
                        "save",
                    ),
                    ...members(
                        "State",
                        "active",
                        "bottom",
                        "length",
                        "passage",
                        "size",
                        "top",
                        "turns",
                        "variables",
                        "has",
                        "hasPlayed",
                        "index",
                        "isEmpty",
                        "peek",
                        "random",
                    ),
                    ...members(
                        "Story",
                        "get",
                        "has",
                        "domId",
                        "title",
                        "lookup",
                    ),
                    ...members(
                        "UI",
                        "alert",
                        "restart",
                        "saves",
                        "settings",
                        "jumpto",
                        "share",
                    ),
                ],
            ],
            ["2.2.0", members("Config", "debug")],
            ["2.5.0", ["Story.ifId"]],
            ["2.7.0", ["hasVisited"]],
            ["2.7.1", ["Setting.addHeader"]],
            ["2.8.0", ["State.current"]],
            ["2.9.0", members("Dialog", "append", "wiki")],
            ["2.11.0", ["Config.ui.stowBarInitially", "Story.lookupWith"]],
            ["2.13.0", ["Config.navigation.override", "State.temporary"]],
            ["2.15.0", members("LoadScreen", "lock", "unlock")],
            [
                "2.16.0",
                [
                    ...members("Engine", "isIdle", "isPlaying", "isRendering"),
                    "importScripts",
                    "importStyles",
                ],
            ],
            ["2.17.0", members("UIBar", "destroy", "stow", "unstow")],
            ["2.19.0", ["Config.passages.nobr", "temporary"]],
            ["2.21.0", members("Save", "serialize", "deserialize")],
            ["2.22.0", members("State", "getVar", "setVar")],
            ["2.26.0", ["Setting.addRange"]],
            [
                "2.28.0",
                [
                    ...members(
                        "Config.audio",
                        "pauseOnFadeToZero",
                        "preloadMetadata",
                    ),
                    ...members(
                        "SimpleAudio",
                        "load",
                        "loadWithScreen",
                        "mute",
                        "muteOnHidden",
                        "select",
                        "stop",
                        "unload",
                        "volume",
                    ),
                    ...["tracks", "groups", "lists"].flatMap((collection) =>
                        members(
                            `SimpleAudio.${collection}`,
                            ...audioCollectionMethods,
                        ),
                    ),
                ],
            ],
            [
                "2.29.0",
                [
                    ...members(
                        "State.metadata",
                        "clear",
                        "delete",
                        "get",
                        "has",
                        "set",
                    ),
                    ...members(
                        "State.prng",
                        "init",
                        "isEnabled",
                        "pull",
                        "seed",
                    ),
                    ...members("Template", "add", "delete", "get", "has"),
                    ...members(
                        "UIBar",
                        "hide",
                        "isHidden",
                        "isStowed",
                        "show",
                        "update",
                    ),
                    ...members(
                        "Template",
                        "size",
                        "add",
                        "delete",
                        "get",
                        "has",
                    ),
                    ...members(
                        "UIBar",
                        "hide",
                        "isHidden",
                        "isStowed",
                        "show",
                        "update",
                    ),
                    "forget",
                    "memorize",
                    "recall",
                ],
            ],
            ["2.30.0", ["Config.passages.onProcess", "State.metadata.size"]],
            [
                "2.31.0",
                members(
                    "Fullscreen",
                    "element",
                    "isEnabled",
                    "isFullscreen",
                    "request",
                    "exit",
                    "toggle",
                    "onChange",
                    "offChange",
                    "onError",
                    "offError",
                ),
            ],
            ["2.33.0", ["Save.Type"]],
            ["2.33.1", ["Config.macros.typeSkipKey"]],
            ["2.32.0", ["Config.macros.typeVisitedPassages"]],
            ["2.34.0", ["Config.saves.tryDiskOnMobile"]],
            [
                "2.36.0",
                [
                    ...members("Save.onLoad", "size", "add", "clear", "delete"),
                    ...members("Save.onSave", "size", "add", "clear", "delete"),
                    ...members("State.metadata", "entries", "keys"),
                ],
            ],
            [
                "2.37.0",
                [
                    ...members("Config", "enableOptionalDebugging"),
                    ...members(
                        "Config.saves",
                        "descriptions",
                        "maxAutoSaves",
                        "maxSlotSaves",
                    ),
                    ...members("Dialog", "create", "empty", "wikiPassage"),
                    ...members(
                        "Save.browser",
                        "size",
                        "clear",
                        "continue",
                        "isEnabled",
                    ),
                    ...members("Save.browser.auto", ...browserSaveMethods),
                    ...members("Save.browser.slot", ...browserSaveMethods),
                    ...members("Save.disk", "export", "import", "load", "save"),
                    ...members(
                        "Save.base64",
                        "export",
                        "import",
                        "load",
                        "save",
                    ),
                    "Serial.createReviver",
                    ...members("Setting", "addValue", "getValue", "setValue"),
                    ...members(
                        "Story",
                        "id",
                        "name",
                        "add",
                        "delete",
                        "filter",
                        "find",
                    ),
                    "UI.update",
                    "triggerEvent",
                ],
            ],
        ] as const
    ).flatMap(([version, paths]) =>
        paths.map((path): [string, string] => [path, version]),
    ),
);

// SugarCube version each API object and namespace was introduced in, for
// those introduced after 2.0.0, keyed by full path (`Save.browser.slot`).
// I'm keeping this separate instead of auto-generated from `apiIntroducedIn`,
// because that leaves out 2.0.0 members (since we don't have history info for
// them). I'll have to keep this synchronized with `apiIntroducedIn`.
const apiObjectIntroducedIn: ReadonlyMap<string, string> = new Map([
    ["LoadScreen", "2.15.0"],
    ["UIBar", "2.17.0"],
    ["SimpleAudio", "2.28.0"],
    ["SimpleAudio.tracks", "2.28.0"],
    ["SimpleAudio.groups", "2.28.0"],
    ["SimpleAudio.lists", "2.28.0"],
    ["Template", "2.29.0"],
    ["State.metadata", "2.29.0"],
    ["State.prng", "2.29.0"],
    ["Fullscreen", "2.31.0"],
    ["Save.onLoad", "2.36.0"],
    ["Save.onSave", "2.36.0"],
    // `Serial.createReviver` is its only member
    ["Serial", "2.37.0"],
    ["Save.browser", "2.37.0"],
    ["Save.browser.auto", "2.37.0"],
    ["Save.browser.slot", "2.37.0"],
    ["Save.disk", "2.37.0"],
    ["Save.base64", "2.37.0"],
]);

type RootTracer = ReturnType<typeof createRootTracer>;

/**
 * Create scope-aware helpers that recognize SugarCube's roots in script code
 * and the story paths reached through them: state roots, which reach story
 * variables, `setup`, which reaches setup properties, and `settings`, which
 * reaches settings.
 *
 * @param text Text the AST was parsed from.
 * @param scopeManager Scope analysis of the AST.
 * @returns Root helpers.
 */
function createRootTracer(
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

    // The API path a member expression names (`Save.browser.slot.save`), if
    // it's a static member path rooted at a SugarCube global.
    const sugarCubeApiChain = (
        node: acorn.MemberExpression,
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
            const root = sugarCubeGlobalName(member.object);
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

    const isStateObject = (node: acorn.Node): boolean =>
        isSugarCubeGlobal(node, "State");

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
        isWindowGlobal(node, "SugarCube");

    // Sigil of the state root an expression is, if it is one
    const rootSigil = (node: acorn.Node): Sigil | undefined => {
        switch (node.type) {
            case "MemberExpression": {
                const member = node as acorn.MemberExpression;
                if (!isStateObject(member.object)) return undefined;
                return sigilForRootName(memberName(member)?.name);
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
    // `variables().a` or `State.getVar("$a")`), if it names one
    const stateRootPath = (node: acorn.AnyNode): string | undefined => {
        if (node.type === "MemberExpression") {
            const name = memberName(node);
            const sigil = name && rootSigil(node.object);
            return sigil ? sigil + name.name : undefined;
        }
        if (node.type === "CallExpression") {
            const call = stateVarCall(node);
            return call?.method === "getVar" ? call.key.name : undefined;
        }
        return undefined;
    };

    // The object root an expression is, if it's SugarCube's `setup` or
    // `settings` or a never-reassigned alias of one.
    const objectRootPath = (node: acorn.Node): ObjectRoot | undefined => {
        const root = objectRoots.find((name) => isSugarCubeGlobal(node, name));
        if (root) return root;
        // This doesn't include `window.setup` or `window.settings`, since
        // SugarCube doesn't add them there
        return node.type === "Identifier"
            ? aliasRoot(node as acorn.Identifier, objectRootPath)
            : undefined;
    };

    // Build a getter for the path an expression stands for: the path its
    // root gives, extended by each static member after it (`$a.b` for
    // `variables().a.b`)
    const pathThrough = (
        rootPath: (node: acorn.AnyNode) => string | undefined,
    ): StaticPathOf => {
        const pathOf: StaticPathOf = (node) => {
            const root = rootPath(node);
            if (root) return root;
            if (node.type === "ChainExpression") return pathOf(node.expression);
            if (node.type !== "MemberExpression") return undefined;
            const name = memberName(node);
            const parent = name && pathOf(node.object as acorn.AnyNode);
            return parent ? `${parent}.${name.name}` : undefined;
        };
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
        rootSigil,
        statePathOf: pathThrough(stateRootPath),
        objectPathOf: pathThrough(objectRootPath),
        objectRootPath,
        settingCall,
        stateVarCall,
        staticKeyName,
        memberName,
        objectAssignCall,
    };
}

/**
 * Find plain calls to SugarCube API object methods and global functions that
 * a format version doesn't have yet, such as `Save.browser.slot.save(…)`
 * before 2.37.0.
 *
 * @param ast Parsed code.
 * @param tracer Root helpers for the code.
 * @param formatVersion The project's SugarCube version. If it's missing or
 * doesn't parse, nothing is reported.
 * @returns Diagnostics for the calls.
 */
function findUnavailableApiCalls(
    ast: acorn.Node,
    { sugarCubeApiChain, memberName, isUnbound }: RootTracer,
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
        // `window.SugarCube.Save`). Bare member reads aren't reported, and
        // neither is a call guarded by an optional chain (`Save.browser?.slot.save()`).
        // Bare member reads aren't reported.

        const name = memberName(callee);
        const chain = name && sugarCubeApiChain(callee);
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
            code: DiagnosticCodes.SugarCubeApiNotAvailable,
            message: `\`${call.path}\` isn't available until SugarCube version ${since} but your StoryFormat version is ${formatVersion}`,
            text: call.name.name,
            at: call.name.start,
        });
    });
    return diagnostics;
}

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
    { sugarCubeApiChain, memberName, isWindowGlobal, isUnbound }: RootTracer,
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
     * - A `Config` setting's use is an assignment or a read, matched as for a
     *   property. A read of a setting that throws on read, including the read
     *   half of a compound assignment (`+=`, `++`), is a
     *   `deprecated-api-removed` Error instead of a `deprecated-api` Warning.
     * - A task object's use is any reference to its bare, unbound name. The task
     *   objects aren't SugarCube exports and aren't on `window`, so
     *   `SugarCube.prerender` and `window.prerender` aren't matched.
     */

    // Report a use of `path` if it's an API of the given kind that the format
    // version has deprecated.  A read of a setting that throws on read is
    // reported as removed. If the API has a drop-in replacement and `fixStart`
    // is given, the diagnostic gets a fix that replaces the text from
    // `fixStart` through `name` with it.
    const report = (
        path: string,
        kind: DeprecatedApiKind,
        name: StaticName,
        { read = false, fixStart }: { read?: boolean; fixStart?: number } = {},
    ): void => {
        const deprecated = deprecatedApis.get(path);
        if (
            deprecated?.kind !== kind ||
            !isVersionAtLeast(formatVersion, deprecated.since)
        )
            return;
        const replacement = deprecated.replacement
            ? `; use ${deprecated.replacement} instead`
            : "";
        const removed = read && deprecated.throwsOnRead === true;
        const status = removed ? "can't be read" : "is deprecated";
        diagnostics.push({
            code: removed
                ? DiagnosticCodes.SugarCubeDeprecatedApiRemoved
                : DiagnosticCodes.SugarCubeDeprecatedApi,
            message: `\`${path}\` ${status} as of SugarCube version ${deprecated.since}${replacement}`,
            text: name.name,
            at: name.start,
            ...(deprecated.dropIn !== undefined && fixStart !== undefined
                ? {
                      fix: {
                          start: fixStart,
                          end: name.start + name.name.length,
                          newText: deprecated.dropIn,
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
        | { path: string; name: StaticName; fixStart: number | undefined }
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
        return names
            ? {
                  path: names.join("."),
                  name,
                  fixStart: fixStartOf(node, names.length, false),
              }
            : undefined;
    };

    // Is a member expression read? Only the target of a plain assignment
    // or a `delete` isn't: a compound assignment or update reads before it
    // writes.
    const isRead = (
        node: acorn.MemberExpression,
        ancestors: acorn.Node[],
    ): boolean => {
        const parent = parentOf(ancestors);
        if (parent?.type === "UnaryExpression" && parent.operator === "delete")
            return false;
        if (!isWriteTarget(node, ancestors, true)) return true;
        return (
            parent?.type === "UpdateExpression" ||
            (parent?.type === "AssignmentExpression" && parent.operator !== "=")
        );
    };

    acornWalk.fullAncestor(ast, (rawNode, _, ancestors) => {
        const node = rawNode as acorn.AnyNode;
        if (node.type === "CallExpression") {
            if (node.callee.type !== "MemberExpression") return;
            const use = memberPath(node.callee);
            if (use)
                report(use.path, "method", use.name, {
                    fixStart: use.fixStart,
                });
        } else if (node.type === "MemberExpression") {
            const use = memberPath(node);
            if (!use) return;
            report(use.path, "property", use.name, {
                fixStart: use.fixStart,
            });
            // A setting's replacement is drop-in only for an assignment
            const read = isRead(node, ancestors);
            const parent = parentOf(ancestors);
            const deleted =
                parent?.type === "UnaryExpression" &&
                parent.operator === "delete";
            report(use.path, "config", use.name, {
                read,
                fixStart: read || deleted ? undefined : use.fixStart,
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
            message: `\`${name.name}\` isn't on the \`SugarCube\` object; use \`${name.name}\` directly`,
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
         * `State.variables`, `State.temporary`, `variables()`, `temporary()`,
         * `SugarCube.State.*` (w/ or w/o `window.`), or `State.getVar`/`setVar`
         * w/ a literal key. A setup property is reached through `setup`, or
         * `SugarCube.setup` (w/ or w/o `window.`), and a setting the same way
         * through `settings`. A `Setting` call with a literal name (`addToggle`,
         * `getValue`, …) also reaches a setting. A never-reassigned binding
         * initialized with any kind of root is also that kind of root. Bare
         * identifiers are never story variables.
         *
         * We also record names for the script-local declaration check. Story
         * JavaScript (`scriptLocal: "declarations"`) records its root-level
         * declarations and its `window`/`globalThis` writes. A passage's
         * `<<script>>` body (`scriptLocal: "uses"`) records its unbound bare
         * names.
         */
        const tracer = createRootTracer(text, scopeManager);
        const pathOf: StaticPathOf = (node) =>
            tracer.statePathOf(node) ?? tracer.objectPathOf(node);
        const stateRooted = extractStateRootSymbols(ast, tracer, pathOf);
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
            variables: [...stateRooted.variables, ...scriptLocalNames].sort(
                (a, b) => a.at - b.at,
            ),
            properties: [
                ...stateRooted.properties,
                ...extractObjectRootAndAssignedProperties(ast, tracer, pathOf),
            ].sort((a, b) => a.at - b.at),
            diagnostics: findScriptDiagnostics(ast, tracer, formatVersion),
        };
    };
}

/**
 * Extract setup properties and settings from SugarCube JavaScript code, along
 * w/the keys of literal `Object.assign` sources.
 *
 * @param ast Parsed code.
 * @param tracer Root helpers for the code.
 * @param pathOf Gets an expression's story, setup, or settings path, to find
 * shape sources and recognize a self-reference.
 * @returns Property occurrences.
 */
function extractObjectRootAndAssignedProperties(
    ast: acorn.Node,
    {
        objectRootPath,
        objectPathOf,
        settingCall,
        memberName,
        staticKeyName,
        objectAssignCall,
    }: RootTracer,
    pathOf: StaticPathOf,
): ScriptPropertyOccurrence[] {
    const properties: ScriptPropertyOccurrence[] = [];

    // Reads of a destructured setup or setting path's keys (`a` in
    // `const { a } = setup`)
    const captureDestructuring = (
        pattern: acorn.ObjectPattern,
        source: acorn.AnyNode,
    ) => {
        const path = objectPathOf(source);
        if (!path) return;
        for (const prop of pattern.properties) {
            if (prop.type !== "Property") continue;
            const name = staticKeyName(prop.key, prop.computed);
            if (name) {
                properties.push({
                    text: name.name,
                    at: name.start,
                    scope: path,
                    assigned: false,
                    isCallee: false,
                });
            }
        }
    };

    acornWalk.fullAncestor(ast, (rawNode, _, ancestors) => {
        const node = rawNode as acorn.AnyNode;
        switch (node.type) {
            case "MemberExpression": {
                const root = objectRootPath(node.object);
                if (!root) break;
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
                    const value = node.arguments[1];
                    const isSet = use === "set";
                    properties.push({
                        text: key.name,
                        at: key.start,
                        scope: "settings",
                        assigned: use !== "read",
                        isCallee: false,
                        ...shapeFlags(
                            isSet
                                ? storyVarSetArgumentShape(value, path, pathOf)
                                : {},
                        ),
                    });
                    if (isSet) {
                        properties.push(
                            ...objectLiteralProperties(value, path, pathOf, {
                                assigned: true,
                            }),
                        );
                    }
                    break;
                }
                // A literal source's keys are written to any target with a
                // story, setup or settings path
                const assign = objectAssignCall(node);
                const path = assign && pathOf(assign.target);
                if (!assign || !path) break;
                for (const source of assign.sources) {
                    properties.push(
                        ...objectLiteralProperties(source, path, pathOf, {
                            assigned: true,
                        }),
                    );
                }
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
        }
    });
    return properties;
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
        // root as in script code. For copies of either, we'll capture their
        // story path as a shape source, with state root's path sigiled (`$a`)
        // and a sigiled name left desugared (`Xa`). Its unbound bare names
        // are recorded for the script-local declaration check, also located
        // in the desugared text.
        const tracer = createRootTracer(text, scopeManager);
        const defaultPathOf = storyPathOf(isGlobalName);
        const pathOf: StaticPathOf = (node) =>
            tracer.statePathOf(node) ??
            tracer.objectPathOf(node) ??
            defaultPathOf(node);
        const sigiled = extractSymbols(ast, isGlobalName, {
            isAssignmentContext,
            objectAssignCall: tracer.objectAssignCall,
            pathOf,
        });
        const stateRooted = extractStateRootSymbols(ast, tracer, pathOf);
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
 * Extract story variables and properties reached through state roots.
 *
 * @param ast Parsed code.
 * @param tracer Root helpers for the code.
 * @param pathOf Gets an expression's story path, to find shape sources.
 * @returns Variable and property occurrences, in ascending order of position.
 */
function extractStateRootSymbols(
    ast: acorn.Node,
    { rootSigil, stateVarCall, staticKeyName, memberName }: RootTracer,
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
            shorthand = false,
            shape = {},
        }: { assigned: boolean; shorthand?: boolean; shape?: ValueShape },
    ) => {
        if (!isIdentifierName(name.name)) return;
        variables.push({
            text: sigil + name.name,
            rangeText: name.name,
            at: name.start,
            assigned,
            sigilOutsideRange: true,
            ...shorthandFlag({ shorthand }),
            ...shapeFlags(shape),
        });
    };

    acornWalk.fullAncestor(ast, (rawNode, _, ancestors) => {
        const node = rawNode as acorn.AnyNode;
        switch (node.type) {
            case "MemberExpression": {
                const sigil = rootSigil(node.object);
                if (!sigil) break;
                const name = memberName(node);
                if (!name) break;

                const written = isWriteTarget(node, ancestors, true);
                addVariable(sigil, name, {
                    assigned: written,
                    shape: written
                        ? assignmentShape(node, ancestors, pathOf)
                        : {},
                });
                if (written) {
                    properties.push(
                        ...objectLiteralProperties(
                            assignedValue(node, ancestors),
                            sigil + name.name,
                            pathOf,
                            { assigned: true },
                        ),
                    );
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

            case "VariableDeclarator": {
                if (node.id.type !== "ObjectPattern" || !node.init) break;
                const sigil = rootSigil(node.init);
                if (sigil) captureDestructuring(node.id, sigil);
                break;
            }

            case "AssignmentExpression": {
                if (node.left.type !== "ObjectPattern") break;
                const sigil = rootSigil(node.right);
                if (sigil) captureDestructuring(node.left, sigil);
                break;
            }

            case "CallExpression": {
                const call = stateVarCall(node);
                if (!call) break;
                const literal = call.key;
                const sigil = literal.name[0];
                if (!isSigil(sigil)) break;
                const isSet = call.method === "setVar";
                addVariable(
                    sigil,
                    { name: literal.name.slice(1), start: literal.start + 1 },
                    {
                        assigned: isSet,
                        shape: isSet
                            ? storyVarSetArgumentShape(
                                  node.arguments[1],
                                  literal.name,
                                  pathOf,
                              )
                            : {},
                    },
                );
                if (isSet && isIdentifierName(literal.name.slice(1))) {
                    properties.push(
                        ...objectLiteralProperties(
                            node.arguments[1],
                            literal.name,
                            pathOf,
                            { assigned: true },
                        ),
                    );
                }
                break;
            }
        }
    });

    function captureDestructuring(pattern: acorn.ObjectPattern, sigil: Sigil) {
        for (const prop of pattern.properties) {
            if (prop.type !== "Property") continue;
            const name = staticKeyName(prop.key, prop.computed);
            if (name)
                addVariable(sigil, name, {
                    assigned: false,
                    shorthand: prop.shorthand,
                });
        }
    }

    variables.sort((a, b) => a.at - b.at);
    properties.sort((a, b) => a.at - b.at);
    return { variables, properties };
}
