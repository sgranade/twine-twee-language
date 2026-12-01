/**
 * What kind of SugarCube API does a deprecated path correspond to? Options:
 * a call for a method, any property reference, an assignment or read for a
 * `Config` setting, or any reference to the bare name for a task object.
 */
export type DeprecatedApiKind =
    "method" | "property" | "config" | "task-object";

/**
 * A deprecated SugarCube API.
 */
export interface DeprecatedApi {
    kind: DeprecatedApiKind;
    /** SugarCube version it was deprecated in. */
    since: string;
    /** What to use instead, as Markdown for a diagnostic message. */
    replacement?: string;
    /** True if reading it throws (e.g. `Config` settings). */
    throwsOnRead?: boolean;
    /**
     * Path that can replace this one without changing behavior, if there is
     * one.
     */
    dropIn?: string;
}

const inlineCode = (path: string) => `\`${path}\``;

// A deprecated API whose replacement is a drop-in path
const withDropIn = (
    kind: DeprecatedApiKind,
    since: string,
    dropIn: string,
    extra: Partial<DeprecatedApi> = {},
): DeprecatedApi => ({
    kind,
    since,
    replacement: inlineCode(dropIn),
    dropIn,
    ...extra,
});

/**
 * Deprecated SugarCube APIs by full path (`Save.slots.save`, or the
 * bare name for a task object). Taken from the `#### History:` lines in
 * SugarCube 2.38.0-alpha.10's documentation (`docs/api/*.md`,
 * `docs/core/methods.md` and `docs/core/special-names.md`) and the
 * `warnDeprecated` calls in its source (commit ba17b12). So far, nothing
 * in 2.x is removed outright.
 *
 * Replacements without a drop-in path need different arguments or return
 * different values: `Save.autosave.delete`/`has` replacements need an index,
 * the `load` and `deserialize` replacements return a Promise, the
 * `Save.slots.get`/`autosave.get` replacements return a different save
 * object, `Story.filter` takes a predicate, `Dialog.create` returns the
 * Dialog object, `Save.disk.save` requires a filename, and
 * `Config.passages.descriptions` and the `Save.onLoad`/`onSave` APIs take
 * different values.
 */
export const deprecatedApis: ReadonlyMap<string, DeprecatedApi> = new Map<
    string,
    DeprecatedApi
>([
    [
        "Config.macros.ifAssignmentError",
        withDropIn("config", "2.37.0", "Config.enableOptionalDebugging", {
            throwsOnRead: true,
        }),
    ],
    [
        "Config.passages.descriptions",
        {
            kind: "config",
            since: "2.37.0",
            replacement: inlineCode("Config.saves.descriptions"),
            throwsOnRead: true,
        },
    ],
    ["Config.saves.autoload", { kind: "config", since: "2.37.0" }],
    [
        "Config.saves.autosave",
        { kind: "config", since: "2.37.0", throwsOnRead: true },
    ],
    [
        "Config.saves.onLoad",
        {
            kind: "config",
            since: "2.36.0",
            replacement: "the `Save.onLoad` API",
            throwsOnRead: true,
        },
    ],
    [
        "Config.saves.onSave",
        {
            kind: "config",
            since: "2.36.0",
            replacement: "the `Save.onSave` API",
            throwsOnRead: true,
        },
    ],
    [
        "Config.saves.slots",
        withDropIn("config", "2.37.0", "Config.saves.maxSlotSaves", {
            throwsOnRead: true,
        }),
    ],
    ["Config.saves.tryDiskOnMobile", { kind: "config", since: "2.37.0" }],
    [
        "Dialog.setup",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Dialog.create"),
        },
    ],
    ["Dialog.setup", withDropIn("method", "2.37.0", "Dialog.create")],
    [
        "JSON.reviveWrapper",
        withDropIn("method", "2.37.0", "Serial.createReviver"),
    ],
    ["Save.clear", withDropIn("method", "2.37.0", "Save.browser.clear")],
    ["Save.get", { kind: "method", since: "2.37.0" }],
    ["Save.ok", withDropIn("method", "2.37.0", "Save.browser.isEnabled")],
    [
        "Save.autosave.delete",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Save.browser.auto.delete"),
        },
    ],
    [
        "Save.autosave.get",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Save.browser.auto.get"),
        },
    ],
    [
        "Save.autosave.has",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Save.browser.auto.has"),
        },
    ],
    [
        "Save.autosave.load",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Save.browser.auto.load"),
        },
    ],
    [
        "Save.autosave.ok",
        withDropIn("method", "2.37.0", "Save.browser.auto.isEnabled"),
    ],
    [
        "Save.autosave.save",
        withDropIn("method", "2.37.0", "Save.browser.auto.save"),
    ],
    [
        "Save.slots.length",
        withDropIn("property", "2.37.0", "Save.browser.slot.size"),
    ],
    ["Save.slots.count", { kind: "method", since: "2.37.0" }],
    [
        "Save.slots.delete",
        withDropIn("method", "2.37.0", "Save.browser.slot.delete"),
    ],
    [
        "Save.slots.get",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Save.browser.slot.get"),
        },
    ],
    ["Save.slots.has", withDropIn("method", "2.37.0", "Save.browser.slot.has")],
    ["Save.slots.isEmpty", { kind: "method", since: "2.37.0" }],
    [
        "Save.slots.load",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Save.browser.slot.load"),
        },
    ],
    [
        "Save.slots.ok",
        withDropIn("method", "2.37.0", "Save.browser.slot.isEnabled"),
    ],
    [
        "Save.slots.save",
        withDropIn("method", "2.37.0", "Save.browser.slot.save"),
    ],
    [
        "Save.import",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Save.disk.load"),
        },
    ],
    [
        "Save.export",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Save.disk.save"),
        },
    ],
    [
        "Save.deserialize",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Save.base64.load"),
        },
    ],
    [
        "Save.serialize",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Save.base64.save"),
        },
    ],
    ["Story.domId", withDropIn("property", "2.37.0", "Story.id")],
    ["Story.title", withDropIn("property", "2.37.0", "Story.name")],
    [
        "Story.lookup",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Story.filter"),
        },
    ],
    [
        "Story.lookupWith",
        {
            kind: "method",
            since: "2.37.0",
            replacement: inlineCode("Story.filter"),
        },
    ],
    ["UI.jumpto", { kind: "method", since: "2.37.0" }],
    ["UI.share", { kind: "method", since: "2.37.0" }],
    ["UIBar.update", withDropIn("method", "2.37.0", "UI.update")],
    ...[
        "predisplay",
        "prerender",
        "postrender",
        "postdisplay",
        "prehistory",
    ].map((name): [string, DeprecatedApi] => [
        name,
        { kind: "task-object", since: "2.31.0" },
    ]),
]);
