/**
 * SugarCube's API objects, global functions, task objects, `l10nStrings`,
 * & story data objects SugarCube provides, with the version
 * each was introduced in and any deprecation.
 *
 * This includes `this`-rooted `MacroContext` and `Passage` members.
 */

import { jQueryGlobals } from "../host-globals";

/**
 * What kind of SugarCube API is this?
 *
 * - `object`: an API object or a namespace in one (`Save`, `Save.browser`).
 * - `method`: a function member of an API object.
 * - `property`: a non-function member of an API object.
 * - `config`: a `Config` setting.
 * - `function`: a global function (`clone`).
 * - `task-object`: a global task object (`prerender`).
 * - `story-data-object`: `setup` or `settings`.
 */
export type SugarCubeApiKind =
    | "object"
    | "method"
    | "property"
    | "config"
    | "function"
    | "task-object"
    | "story-data-object";

/**
 * How a SugarCube API is deprecated.
 */
export interface ApiDeprecation {
    /** SugarCube version it was deprecated in. */
    since: string;
    /** What to use instead, as Markdown for a diagnostic message. */
    replacement?: string;
    /**
     * Path that can replace this one without changing behavior, if there is
     * one.
     */
    dropIn?: string;
    /**
     * True if `dropIn` can also replace a read of this setting because the
     * two read the same value. A setting's drop-in otherwise replaces only
     * an assignment.
     */
    dropInOnRead?: boolean;
    /**
     * What to do instead of reading this setting (Markdown for a
     * diagnostic message0. Used in place of `replacement` for a read when
     * the replacement reads a different value.
     */
    readAdvice?: string;
    /** True if reading it throws (e.g. `Config` settings). */
    throwsOnRead?: boolean;
}

/**
 * A catalog node: one SugarCube API plus its members (if it has any).
 */
interface ApiNode {
    kind: SugarCubeApiKind;
    /**
     * SugarCube version it was introduced in, if it differs from its
     * parent's. A top-level node w/o one was introduced in 2.0.0.
     */
    since?: string;
    /**
     * False for a top-level API that isn't on the `SugarCube` object, so
     * `SugarCube.<name>` is always `undefined`.
     */
    exported?: false;
    /**
     * True for a host object that SugarCube only adds members to (`JSON`).
     * The object itself isn't a SugarCube API; its members are.
     */
    host?: true;
    deprecated?: ApiDeprecation;
    members?: Readonly<Record<string, ApiNode>>;
}

type Fields = Omit<ApiNode, "kind" | "members">;

const object = (
    members: Record<string, ApiNode> = {},
    fields: Fields = {},
): ApiNode => ({ kind: "object", ...fields, members });
const method = (fields: Fields = {}): ApiNode => ({
    kind: "method",
    ...fields,
});
const property = (fields: Fields = {}): ApiNode => ({
    kind: "property",
    ...fields,
});
const config = (fields: Fields = {}): ApiNode => ({
    kind: "config",
    ...fields,
});
const globalFunction = (fields: Fields = {}): ApiNode => ({
    kind: "function",
    exported: false,
    ...fields,
});
const taskObject = (fields: Fields = {}): ApiNode => ({
    kind: "task-object",
    exported: false,
    ...fields,
});

/**
 * SugarCube globals whose properties are indexed in script code.
 */
export const storyDataObjects = ["setup", "settings"] as const;
export type StoryDataObject = (typeof storyDataObjects)[number];

export function isStoryDataObject(name: string): name is StoryDataObject {
    return (storyDataObjects as readonly string[]).includes(name);
}

/**
 * Names of the methods SugarCube adds to the prototypes of JavaScript's
 * built-in types, which can be called on any variable. Ones that share a name
 * with a JavaScript method (`delete`, `splice`) are left out.
 *
 * Taken from `src/extensions/ecmascript-extensions.js` at v2.37.3.
 */
export const prototypeMethodNames: ReadonlySet<string> = new Set([
    // Array (`count`, `first` and `last` are on String too)
    "concatUnique",
    "count",
    "countWith",
    "deleteAll",
    "deleteAt",
    "deleteFirst",
    "deleteLast",
    "deleteWith",
    "first",
    "includesAll",
    "includesAny",
    "last",
    "pluck",
    "pluckMany",
    "pushUnique",
    "random",
    "randomMany",
    "shuffle",
    "toShuffled",
    "toUnique",
    "unshiftUnique",
    // String
    "splitOrEmpty",
    "toLocaleUpperFirst",
    "toUpperFirst",
    // Number
    "clamp",
    // Function
    "partial",
]);

const inlineCode = (path: string) => `\`${path}\``;

/*
 * Deprecations. Replacements without a drop-in path need different
 * arguments or return different values: `Save.autosave.delete`/`has`
 * replacements need an index, the `load` and `deserialize` replacements
 * return a Promise, the `Save.slots.get`/`autosave.get` replacements return a
 * different save object, `Story.filter` takes a predicate, `Dialog.create`
 * returns the Dialog object, `Save.disk.save` requires a filename, and
 * `Config.passages.descriptions` and the `Save.onLoad`/`onSave` APIs take
 * different values. So far, nothing in 2.x is removed outright.
 */

// Deprecated in favor of a path that isn't a drop-in
const replacedBy = (
    since: string,
    path: string,
    extra: Partial<ApiDeprecation> = {},
): ApiDeprecation => ({ since, replacement: inlineCode(path), ...extra });

// Deprecated in favor of a drop-in path
const dropIn = (
    since: string,
    path: string,
    extra: Partial<ApiDeprecation> = {},
): ApiDeprecation => replacedBy(since, path, { dropIn: path, ...extra });

// Methods of `SimpleAudio.tracks`, `.groups` and `.lists`
const audioCollectionMembers = {
    add: method(),
    clear: method(),
    delete: method(),
    get: method(),
    has: method(),
};

// Members of `Save.browser.auto` and `.slot`
const browserSaveMembers = {
    size: property(),
    clear: method(),
    delete: method(),
    entries: method(),
    get: method(),
    has: method(),
    isEnabled: method(),
    load: method(),
    save: method(),
};

// Members of `Save.onLoad` and `.onSave`
const saveHandlerMembers = {
    size: property(),
    add: method(),
    clear: method(),
    delete: method(),
};

// Methods of `Save.disk` and `.base64`
const saveFormatMembers = {
    export: method(),
    import: method(),
    load: method(),
    save: method(),
};

const deprecatedTaskObject = taskObject({ deprecated: { since: "2.31.0" } });

/**
 * The catalog. Keys are top-level names.
 */
const catalog: Readonly<Record<string, ApiNode>> = {
    Browser: object(),
    Config: object({
        addVisitedLinkClass: config(),
        cleanupWikifierOutput: config(),
        debug: config({ since: "2.2.0" }),
        enableOptionalDebugging: config({ since: "2.37.0" }),
        loadDelay: config(),
        audio: object({
            pauseOnFadeToZero: config({ since: "2.28.0" }),
            preloadMetadata: config({ since: "2.28.0" }),
        }),
        history: object({
            controls: config(),
            maxStates: config(),
        }),
        macros: object({
            ifAssignmentError: config({
                deprecated: dropIn("2.37.0", "Config.enableOptionalDebugging", {
                    throwsOnRead: true,
                    readAdvice: `to check whether ${inlineCode("<<if>>")} reports assignments, read ${inlineCode("Config.debug || Config.enableOptionalDebugging")}`,
                }),
            }),
            maxLoopIterations: config(),
            typeSkipKey: config({ since: "2.33.1" }),
            typeVisitedPassages: config({ since: "2.32.0" }),
        }),
        navigation: object({
            override: config({ since: "2.13.0" }),
        }),
        passages: object({
            descriptions: config({
                deprecated: replacedBy("2.37.0", "Config.saves.descriptions", {
                    throwsOnRead: true,
                }),
            }),
            displayTitles: config(),
            nobr: config({ since: "2.19.0" }),
            onProcess: config({ since: "2.30.0" }),
            start: config(),
            transitionOut: config(),
        }),
        saves: object({
            autoload: config({ deprecated: { since: "2.37.0" } }),
            autosave: config({
                deprecated: { since: "2.37.0", throwsOnRead: true },
            }),
            descriptions: config({ since: "2.37.0" }),
            id: config(),
            isAllowed: config(),
            maxAutoSaves: config({ since: "2.37.0" }),
            maxSlotSaves: config({ since: "2.37.0" }),
            metadata: config({ since: "2.37.0" }),
            onLoad: config({
                deprecated: {
                    since: "2.36.0",
                    replacement: "the `Save.onLoad` API",
                    throwsOnRead: true,
                },
            }),
            onSave: config({
                deprecated: {
                    since: "2.36.0",
                    replacement: "the `Save.onSave` API",
                    throwsOnRead: true,
                },
            }),
            slots: config({
                deprecated: dropIn("2.37.0", "Config.saves.maxSlotSaves", {
                    throwsOnRead: true,
                    dropInOnRead: true,
                }),
            }),
            tryDiskOnMobile: config({
                since: "2.34.0",
                deprecated: { since: "2.37.0" },
            }),
            version: config(),
        }),
        ui: object({
            stowBarInitially: config({ since: "2.11.0" }),
            updateStoryElements: config(),
        }),
    }),
    DebugBar: object(),
    Dialog: object({
        append: method({ since: "2.9.0" }),
        body: method(),
        close: method(),
        create: method({ since: "2.37.0" }),
        empty: method({ since: "2.37.0" }),
        isOpen: method(),
        open: method(),
        setup: method({ deprecated: replacedBy("2.37.0", "Dialog.create") }),
        wiki: method({ since: "2.9.0" }),
        wikiPassage: method({ since: "2.37.0" }),
    }),
    Engine: object({
        lastPlay: property(),
        state: property({ since: "2.7.0" }),
        // Internal since 2.0.0; a public API as of 2.37.0
        State: object(
            {
                Idle: property(),
                Playing: property(),
                Rendering: property(),
            },
            { since: "2.37.0" },
        ),
        backward: method(),
        forward: method(),
        go: method(),
        goTo: method(),
        isIdle: method({ since: "2.16.0" }),
        isPlaying: method({ since: "2.16.0" }),
        isRendering: method({ since: "2.16.0" }),
        play: method(),
        restart: method(),
        show: method(),
    }),
    Fullscreen: object(
        {
            element: property(),
            exit: method(),
            isEnabled: method(),
            isFullscreen: method(),
            offChange: method(),
            offError: method(),
            onChange: method(),
            onError: method(),
            request: method(),
            toggle: method(),
        },
        { since: "2.31.0" },
    ),
    Has: object(),
    L10n: object(),
    LoadScreen: object(
        { lock: method(), unlock: method() },
        { since: "2.15.0", exported: false },
    ),
    Macro: object({
        add: method(),
        delete: method(),
        get: method(),
        has: method(),
        tags: object({ get: method(), has: method() }),
    }),
    Passage: object(),
    Save: object({
        Type: property({ since: "2.33.0" }),
        clear: method({ deprecated: dropIn("2.37.0", "Save.browser.clear") }),
        deserialize: method({
            since: "2.21.0",
            deprecated: replacedBy("2.37.0", "Save.base64.load"),
        }),
        export: method({ deprecated: replacedBy("2.37.0", "Save.disk.save") }),
        get: method({ deprecated: { since: "2.37.0" } }),
        import: method({ deprecated: replacedBy("2.37.0", "Save.disk.load") }),
        ok: method({ deprecated: dropIn("2.37.0", "Save.browser.isEnabled") }),
        serialize: method({
            since: "2.21.0",
            deprecated: replacedBy("2.37.0", "Save.base64.save"),
        }),
        autosave: object({
            delete: method({
                deprecated: replacedBy("2.37.0", "Save.browser.auto.delete"),
            }),
            get: method({
                deprecated: replacedBy("2.37.0", "Save.browser.auto.get"),
            }),
            has: method({
                deprecated: replacedBy("2.37.0", "Save.browser.auto.has"),
            }),
            load: method({
                deprecated: replacedBy("2.37.0", "Save.browser.auto.load"),
            }),
            ok: method({
                deprecated: dropIn("2.37.0", "Save.browser.auto.isEnabled"),
            }),
            save: method({
                deprecated: dropIn("2.37.0", "Save.browser.auto.save"),
            }),
        }),
        base64: object(saveFormatMembers, { since: "2.37.0" }),
        browser: object(
            {
                size: property(),
                clear: method(),
                continue: method(),
                isEnabled: method(),
                auto: object(browserSaveMembers),
                slot: object(browserSaveMembers),
            },
            { since: "2.37.0" },
        ),
        disk: object(saveFormatMembers, { since: "2.37.0" }),
        onLoad: object(saveHandlerMembers, { since: "2.36.0" }),
        onSave: object(saveHandlerMembers, { since: "2.36.0" }),
        slots: object({
            length: property({
                deprecated: dropIn("2.37.0", "Save.browser.slot.size"),
            }),
            count: method({ deprecated: { since: "2.37.0" } }),
            delete: method({
                deprecated: dropIn("2.37.0", "Save.browser.slot.delete"),
            }),
            get: method({
                deprecated: replacedBy("2.37.0", "Save.browser.slot.get"),
            }),
            has: method({
                deprecated: dropIn("2.37.0", "Save.browser.slot.has"),
            }),
            isEmpty: method({ deprecated: { since: "2.37.0" } }),
            load: method({
                deprecated: replacedBy("2.37.0", "Save.browser.slot.load"),
            }),
            ok: method({
                deprecated: dropIn("2.37.0", "Save.browser.slot.isEnabled"),
            }),
            save: method({
                deprecated: dropIn("2.37.0", "Save.browser.slot.save"),
            }),
        }),
    }),
    Scripting: object(),
    Serial: object(
        { createReviver: method() },
        { since: "2.37.0", exported: false },
    ),
    Setting: object({
        addHeader: method({ since: "2.7.1" }),
        addList: method(),
        addRange: method({ since: "2.26.0" }),
        addToggle: method(),
        addValue: method({ since: "2.37.0" }),
        getValue: method({ since: "2.37.0" }),
        load: method(),
        reset: method(),
        save: method(),
        setValue: method({ since: "2.37.0" }),
    }),
    SimpleAudio: object(
        {
            load: method(),
            loadWithScreen: method(),
            mute: method(),
            muteOnHidden: method(),
            select: method(),
            stop: method(),
            unload: method(),
            volume: method(),
            groups: object(audioCollectionMembers),
            lists: object(audioCollectionMembers),
            tracks: object(audioCollectionMembers),
        },
        { since: "2.28.0" },
    ),
    State: object({
        active: property(),
        bottom: property(),
        current: property({ since: "2.8.0" }),
        length: property(),
        passage: property(),
        size: property(),
        temporary: property({ since: "2.13.0" }),
        top: property(),
        turns: property(),
        variables: property(),
        getVar: method({ since: "2.22.0" }),
        has: method(),
        hasPlayed: method(),
        index: method(),
        isEmpty: method(),
        peek: method(),
        random: method(),
        setVar: method({ since: "2.22.0" }),
        metadata: object(
            {
                size: property({ since: "2.30.0" }),
                clear: method(),
                delete: method(),
                entries: method({ since: "2.36.0" }),
                get: method(),
                has: method(),
                keys: method({ since: "2.36.0" }),
                set: method(),
            },
            { since: "2.29.0" },
        ),
        prng: object(
            {
                pull: property(),
                seed: property(),
                init: method(),
                isEnabled: method(),
            },
            { since: "2.29.0" },
        ),
    }),
    Story: object({
        domId: property({ deprecated: dropIn("2.37.0", "Story.id") }),
        id: property({ since: "2.37.0" }),
        ifId: property({ since: "2.5.0" }),
        name: property({ since: "2.37.0" }),
        title: property({ deprecated: dropIn("2.37.0", "Story.name") }),
        add: method({ since: "2.37.0" }),
        delete: method({ since: "2.37.0" }),
        filter: method({ since: "2.37.0" }),
        find: method({ since: "2.37.0" }),
        get: method(),
        has: method(),
        lookup: method({ deprecated: replacedBy("2.37.0", "Story.filter") }),
        lookupWith: method({
            since: "2.11.0",
            deprecated: replacedBy("2.37.0", "Story.filter"),
        }),
    }),
    Template: object(
        {
            size: property(),
            add: method(),
            delete: method(),
            get: method(),
            has: method(),
        },
        { since: "2.29.0", exported: false },
    ),
    UI: object({
        alert: method(),
        jumpto: method({ deprecated: { since: "2.37.0" } }),
        restart: method(),
        saves: method(),
        settings: method(),
        share: method({ deprecated: { since: "2.37.0" } }),
        update: method({ since: "2.37.0" }),
    }),
    UIBar: object(
        {
            destroy: method(),
            hide: method({ since: "2.29.0" }),
            isHidden: method({ since: "2.29.0" }),
            isStowed: method({ since: "2.29.0" }),
            show: method({ since: "2.29.0" }),
            stow: method(),
            unstow: method(),
            update: method({
                since: "2.29.0",
                deprecated: dropIn("2.37.0", "UI.update"),
            }),
        },
        { since: "2.17.0" },
    ),
    Util: object(),
    Visibility: object(),
    Wikifier: object(),

    l10nStrings: object({}, { since: "2.10.0", exported: false }),
    session: object(),
    storage: object(),
    version: object(),
    // Global functions
    clone: globalFunction(),
    either: globalFunction(),
    forget: globalFunction({ since: "2.29.0" }),
    hasVisited: globalFunction({ since: "2.7.0" }),
    importScripts: globalFunction({ since: "2.16.0" }),
    importStyles: globalFunction({ since: "2.16.0" }),
    lastVisited: globalFunction(),
    memorize: globalFunction({ since: "2.29.0" }),
    passage: globalFunction(),
    previous: globalFunction(),
    random: globalFunction(),
    randomFloat: globalFunction(),
    recall: globalFunction({ since: "2.29.0" }),
    setPageElement: globalFunction(),
    tags: globalFunction(),
    temporary: globalFunction({ since: "2.19.0" }),
    time: globalFunction(),
    triggerEvent: globalFunction({ since: "2.37.0" }),
    turns: globalFunction(),
    variables: globalFunction(),
    visited: globalFunction(),
    visitedTags: globalFunction(),

    // Task objects
    postdisplay: deprecatedTaskObject,
    postrender: deprecatedTaskObject,
    predisplay: deprecatedTaskObject,
    prehistory: deprecatedTaskObject,
    prerender: deprecatedTaskObject,

    // SugarCube's extensions to host objects
    JSON: object(
        {
            reviveWrapper: method({
                deprecated: dropIn("2.37.0", "Serial.createReviver"),
            }),
        },
        { host: true, exported: false },
    ),

    // Story data objects
    ...Object.fromEntries(
        storyDataObjects.map((name): [string, ApiNode] => [
            name,
            { kind: "story-data-object" },
        ]),
    ),
};

/**
 * Type of a non-global object whose members are contained in the root
 * catalog.
 */
export type RootType = "<MacroContext>" | "<Passage>";

/**
 * Members of objects that aren't globals, keyed by root type: a
 * MacroContext and a Passage object (see GLOSSARY.md). Their flattened
 * paths are spelled as in SugarCube's docs (`<MacroContext>.contextSome`).
 * The roots themselves aren't APIs.
 */
const rootCatalog: Readonly<Record<RootType, ApiNode>> = {
    "<MacroContext>": object({
        args: {
            ...property(),
            members: { full: property(), raw: property() },
        },
        name: property(),
        output: property(),
        parent: property(),
        parser: property(),
        payload: property(),
        self: property(),
        contextFilter: method({ since: "2.37.0" }),
        contextFind: method({ since: "2.37.0" }),
        contextSome: method({ since: "2.37.0" }),
        error: method(),
        shadowHandler: method({ since: "2.37.0" }),
        contextHas: method({
            deprecated: dropIn("2.37.0", "<MacroContext>.contextSome"),
        }),
        contextSelect: method({
            deprecated: dropIn("2.37.0", "<MacroContext>.contextFind"),
        }),
        contextSelectAll: method({
            deprecated: dropIn("2.37.0", "<MacroContext>.contextFilter"),
        }),
        createShadowWrapper: method({
            since: "2.14.0",
            deprecated: dropIn("2.37.0", "<MacroContext>.shadowHandler"),
        }),
    }),
    "<Passage>": object({
        id: property({ since: "2.37.0" }),
        name: property({ since: "2.37.0" }),
        tags: property(),
        text: property(),
        processText: method(),
        domId: property({ deprecated: dropIn("2.37.0", "<Passage>.id") }),
        title: property({ deprecated: dropIn("2.37.0", "<Passage>.name") }),
        description: method({ deprecated: { since: "2.37.0" } }),
    }),
};

/**
 * A SugarCube API with its full path (`Save.browser.slot.save`).
 */
interface SugarCubeApi {
    path: string;
    kind: SugarCubeApiKind;
    /** Version it was introduced in, inherited from its parent if unset. */
    since: string;
    /** True if it's a top-level API. */
    topLevel: boolean;
    exported: boolean;
    /** True for a host object or one of its members. */
    host: boolean;
    /** True if the catalog lists members for it. */
    hasMembers: boolean;
    deprecated?: ApiDeprecation;
}

// Flatten the catalog into path-keyed APIs, parents before their members
function flatten(
    nodes: Readonly<Record<string, ApiNode>>,
    parent?: SugarCubeApi,
): SugarCubeApi[] {
    return Object.entries(nodes).flatMap(([name, node]) => {
        const api: SugarCubeApi = {
            path: parent ? `${parent.path}.${name}` : name,
            kind: node.kind,
            since: node.since ?? parent?.since ?? "2.0.0",
            topLevel: parent === undefined,
            exported: node.exported !== false,
            host: node.host === true || parent?.host === true,
            hasMembers: Object.keys(node.members ?? {}).length > 0,
            ...(node.deprecated ? { deprecated: node.deprecated } : {}),
        };
        return [api, ...flatten(node.members ?? {}, api)];
    });
}

const apis: readonly SugarCubeApi[] = flatten(catalog);

// SugarCube's own APIs w/o host objects and their members.
const sugarCubeApis = apis.filter((api) => !api.host);

const topLevelApis = sugarCubeApis.filter((api) => api.topLevel);

// Kinds that a call, assignment, or read names directly
const memberKinds: ReadonlySet<SugarCubeApiKind> = new Set([
    "method",
    "property",
    "config",
    "function",
]);

/**
 * SugarCube version each API-object member and global function was
 * introduced in, keyed by full path (`Save.browser.slot.save`,
 * `triggerEvent`).
 */
export const apiIntroducedIn: ReadonlyMap<string, string> = new Map(
    sugarCubeApis
        .filter((api) => memberKinds.has(api.kind))
        .map((api) => [api.path, api.since]),
);

/**
 * SugarCube version each API object and namespace was introduced in, for
 * those introduced after 2.0.0, keyed by full path (`Save.browser.slot`).
 */
export const apiObjectIntroducedIn: ReadonlyMap<string, string> = new Map(
    sugarCubeApis
        .filter((api) => api.kind === "object" && api.since !== "2.0.0")
        .map((api) => [api.path, api.since]),
);

// SugarCube's members of host objects (`JSON.reviveWrapper`) w/o the
// host objects themselves
const hostMemberApis = apis.filter(
    (api) => api.host && memberKinds.has(api.kind),
);

/**
 * An API a completion can name in full.
 */
export interface CompletableApi {
    /** SugarCube version it was introduced in. */
    since: string;
    /**
     * True if only script code uses it.
     */
    scriptOnly: boolean;
}

/**
 * Every API a completion can name in full, keyed by full path. An object
 * with members isn't listed, since completions offer it through its
 * members' paths.
 */
export const completableApis: ReadonlyMap<string, CompletableApi> = new Map(
    apis
        .filter((api) => !api.hasMembers)
        .map((api) => [
            api.path,
            {
                since: api.since,
                scriptOnly: api.host || api.kind === "task-object",
            },
        ]),
);

/**
 * Kind of each SugarCube API, including namespaces
 * (`Save`, `Save.browser`, `Save.browser.slot.save`, `JSON.reviveWrapper`).
 */
export const apiKinds: ReadonlyMap<string, SugarCubeApiKind> = new Map(
    [...sugarCubeApis, ...hostMemberApis].map((api) => [api.path, api.kind]),
);

/**
 * Name of the global SugarCube exports its APIs on.
 */
export const sugarCubeGlobal = "SugarCube";

/**
 * The members of `window.SugarCube` that are story-format built-ins.
 */
export const sugarCubeExports: ReadonlySet<string> = new Set(
    topLevelApis.filter((api) => api.exported).map((api) => api.path),
);

/**
 * SugarCube's story-format built-in functions. None are exported to the
 * `SugarCube` object.
 */
export const sugarCubeBuiltInFunctions: ReadonlySet<string> = new Set(
    topLevelApis
        .filter((api) => api.kind === "function")
        .map((api) => api.path),
);

/**
 * Story-format built-ins that aren't SugarCube exports, so
 * `SugarCube.<name>` is always `undefined`.
 */
export const nonExportedBuiltIns: ReadonlySet<string> = new Set(
    topLevelApis
        .filter(
            (api) =>
                !api.exported &&
                (api.kind === "object" || api.kind === "function"),
        )
        .map((api) => api.path),
);

/**
 * A deprecated SugarCube API.
 */
export interface DeprecatedApi extends ApiDeprecation {
    kind: SugarCubeApiKind;
}

// The deprecated APIs among some of them, keyed by path
const deprecationsOf = (
    someApis: readonly SugarCubeApi[],
): ReadonlyMap<string, DeprecatedApi> =>
    new Map(
        someApis.flatMap((api): [string, DeprecatedApi][] =>
            api.deprecated
                ? [[api.path, { kind: api.kind, ...api.deprecated }]]
                : [],
        ),
    );

/**
 * Deprecated SugarCube APIs by full path (`Save.slots.save`, or the bare name
 * for a task object).
 */
export const deprecatedApis = deprecationsOf(apis);

/**
 * SugarCube's built-in variables, properties, methods, and functions
 * (i.e. full paths that aren't story variables or story properties).
 */
export const builtInVarsAndProperties: ReadonlySet<string> = new Set(
    sugarCubeApis.map((api) => api.path),
);

/**
 * Names of SugarCube's built-in globals, plus jQuery's.
 */
export const builtinVars: ReadonlySet<string> = new Set([
    ...topLevelApis.map((api) => api.path),
    ...jQueryGlobals,
]);

/**
 * A member of a MacroContext or Passage object.
 */
export interface RootMemberApi {
    kind: SugarCubeApiKind;
    /** SugarCube version it was introduced in. */
    since: string;
    deprecated?: ApiDeprecation;
}

// Members of MacroContexts and Passage objects w/o the roots themselves
const rootMembers = flatten(rootCatalog).filter((api) => !api.topLevel);

/**
 * Members of MacroContexts and Passage objects keyed by root-typed path
 * (`<MacroContext>.args.full`, `<Passage>.title`). None of them is in the
 * global-path lookups above.
 */
export const rootMemberApis: ReadonlyMap<string, RootMemberApi> = new Map(
    rootMembers.map((api) => [
        api.path,
        {
            kind: api.kind,
            since: api.since,
            ...(api.deprecated ? { deprecated: api.deprecated } : {}),
        },
    ]),
);

/**
 * Deprecated members of MacroContexts and Passage objects, keyed by
 * root-typed path (`<Passage>.title`).
 */
export const deprecatedRootMembers = deprecationsOf(rootMembers);
