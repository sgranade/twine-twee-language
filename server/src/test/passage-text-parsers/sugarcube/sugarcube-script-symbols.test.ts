import "mocha";
import { expect } from "chai";

import { buildParsingState, MockCallbacks } from "../../builders";
import { tokenizeJavaScript } from "../../../js-parser";
import * as uut from "../../../passage-text-parsers/sugarcube/sugarcube-script-symbols";

const extractWithoutVersion = uut.createSugarCubeScriptExtractor();

function extract(
    text: string,
    { formatVersion }: { formatVersion?: string } = {},
) {
    const state = buildParsingState({
        uri: "fake-uri",
        content: text,
        callbacks: new MockCallbacks(),
    });
    const result = tokenizeJavaScript(
        true,
        text,
        0,
        state.textDocument,
        { passageTokens: {} },
        {
            isAssignmentContext: true,
            extractScriptSymbols: uut.createSugarCubeScriptExtractor({
                formatVersion,
            }),
        },
    );
    return {
        // Diagnostics as [code, located text, message]
        diagnostics: (result.diagnostics ?? []).map((d) => [
            d.code,
            text.slice(d.start, d.end),
            d.message,
        ]),
        // Text each diagnostic's fix produces, or undefined if it has none
        fixed: (result.diagnostics ?? []).map((d) =>
            d.preferredFix
                ? text.slice(0, d.preferredFix.start) +
                  d.preferredFix.newText +
                  text.slice(d.preferredFix.end)
                : undefined,
        ),
        // Title of each diagnostic's fix, or undefined if it has none
        fixTitles: (result.diagnostics ?? []).map((d) => d.preferredFix?.title),
        vars: result.variables.map((v) => [
            v.contents,
            text.slice(
                state.textDocument.offsetAt(v.location.range.start),
                state.textDocument.offsetAt(v.location.range.end),
            ),
            !!v.assigned,
            !!v.sigilOutsideRange,
        ]),
        props: result.properties.map((p) => [p.prefix, p.contents]),
        // Templates as [role, name, located text]
        templates: result.variables
            .filter((v) => v.role?.startsWith("template-"))
            .map((v) => [
                v.role,
                v.contents,
                text.slice(
                    state.textDocument.offsetAt(v.location.range.start),
                    state.textDocument.offsetAt(v.location.range.end),
                ),
            ]),
        // Story macros as [role, name, located text], plus an alias's target
        // if it's readable
        macros: result.variables
            .filter((v) => v.role?.includes("macro-"))
            .map((v) => [
                v.role,
                v.contents,
                text.slice(
                    state.textDocument.offsetAt(v.location.range.start),
                    state.textDocument.offsetAt(v.location.range.end),
                ),
                ...(v.aliasTarget !== undefined ? [v.aliasTarget] : []),
            ]),
        // Properties as [prefix, contents, assigned, located text]
        located: result.properties.map((p) => [
            p.prefix,
            p.contents,
            !!p.assigned,
            text.slice(
                state.textDocument.offsetAt(p.location.range.start),
                state.textDocument.offsetAt(p.location.range.end),
            ),
        ]),
        opaque: [
            ...result.variables.filter((v) => v.opaque).map((v) => v.contents),
            ...result.properties
                .filter((p) => p.opaque)
                .map((p) => `${p.prefix}.${p.contents}`),
        ],
    };
}

describe("SugarCube Script Symbols", () => {
    for (const root of [
        "State.variables",
        "SugarCube.State.variables",
        "window.SugarCube.State.variables",
        "variables()",
        "State.active.variables",
        "State['active'].variables",
        "SugarCube.State.active.variables",
        "window.SugarCube.State.active.variables",
    ]) {
        it(`should read a variable through ${root}`, () => {
            const result = extract(`${root}.gold;`);

            expect(result.vars).to.eql([["$gold", "gold", false, true]]);
        });
    }

    it("should map State.temporary to the _ sigil and mark assignments", () => {
        const result = extract("State.temporary.x = 1;");

        expect(result.vars).to.eql([["_x", "x", true, true]]);
    });

    it("should index getVar/setVar string and template keys only", () => {
        const result = extract(
            "State.getVar('$gold'); State.setVar(`_hp`, 1); State.getVar('gold'); State.getVar(`$${k}`);",
        );

        expect(result.vars).to.eql([
            ["$gold", "gold", false, true],
            ["_hp", "hp", true, true],
        ]);
    });

    for (const [code, expected] of [
        ["const v = State.variables; v.gold;", ["$gold"]],
        ["const v = State.active.variables; v.gold;", ["$gold"]],
        ["const m = State.active; m.variables.gold;", ["$gold"]],
        ["const m = State.active, v = m.variables; v.gold;", ["$gold"]],
        ["const { variables: v } = State; v.gold;", ["$gold"]],
        // An alias of a variable isn't a root, so only the variable is read
        ["const v = State.variables.a; v.gold;", ["$a"]],
        // Reassigned
        ["let v = State.variables; v = {}; v.gold;", []],
        ["let m = State.active; m = {}; m.variables.gold;", []],
        // Not initialized to a root
        ["const v = foo(State); v.gold;", []],
    ] as const) {
        it(`should read ${expected.join() || "no variables"} through aliases in ${code}`, () => {
            expect(extract(code).vars).to.eql(
                expected.map((name) => [name, name.slice(1), false, true]),
            );
        });
    }

    for (const code of [
        "State.active.title.length;",
        "State.active.temporary.x;",
        "const m = State.active; m.temporary.x;",
        "State.current.variables.gold;",
        "State.top.variables.gold;",
        "active.variables.gold;",
        "const a = b, b = a; a.variables.gold;",
        "const State = {}; State.active.variables.gold;",
    ]) {
        it(`should not find a state root in ${code}`, () => {
            expect(extract(code).vars).to.eql([]);
        });
    }

    // Properties as [path, assigned], in source order
    for (const [code, expected] of [
        // Nested properties, and aliases of aliases
        [
            "const i = State.variables.player.inv; i.sword = 1;",
            [
                ["$player.inv", false],
                ["$player.inv.sword", true],
            ],
        ],
        [
            "const v = State.variables, p = v.player, q = p; q.inv.sword;",
            [
                ["$player.inv", false],
                ["$player.inv.sword", false],
            ],
        ],
        ["const t = State.temporary.t; t.a++;", [["_t.a", true]]],
        ["const s = setup; const t = s; t.a = 1;", [["setup.a", true]]],
        [
            "const s = settings.sound; s.on = 1;",
            [
                ["settings.sound", false],
                ["settings.sound.on", true],
            ],
        ],
        // Used in a nested function
        [
            "const p = State.variables.player; function f() { return p.hp; }",
            [["$player.hp", false]],
        ],
        // Destructured
        [
            "const { player: { inv: i } } = State.variables; i.sword = 1;",
            [
                ["$player.inv", false],
                ["$player.inv.sword", true],
            ],
        ],
        [
            "const p = State.variables.player; const { inv } = p; inv.sword;",
            [
                ["$player.inv", false],
                ["$player.inv.sword", false],
            ],
        ],
        // The local could be the default or a copy instead
        ["const { player = {} } = State.variables; player.hp = 1;", []],
        ["const { ...rest } = State.variables; rest.hp = 1;", []],
        ["const [a] = State.variables.list; a.hp = 1;", []],
        // Circular
        ["const a = b, b = a; a.hp = 1;", []],
        ["const a = b.x, { b } = a; a.hp = 1;", []],
        // Reassigned or shadowed
        ["let p = State.variables.player; p = {}; p.hp = 1;", []],
        ["let { player } = State.variables; player = {}; player.hp = 1;", []],
        ["const p = State.variables.player; function f(p) { p.hp = 1; }", []],
        // Not a variable's name or a copy, not the object itself
        ["const p = State.getVar('player'); p.hp = 1;", []],
        ["const p = clone(State.variables.player); p.hp = 1;", []],
    ] as [string, [string, boolean][]][]) {
        it(`should index ${expected.map(([path]) => path).join() || "no properties"} through variable aliases in ${code}`, () => {
            expect(
                extract(code).located.map(([prefix, name, assigned]) => [
                    `${prefix}.${name}`,
                    assigned,
                ]),
            ).to.eql(expected);
        });
    }

    it("should not count assigning to an alias as setting its variable", () => {
        expect(extract("let p = State.variables.player; p = 5;").vars).to.eql([
            ["$player", "player", false, true],
        ]);
    });

    it("should index destructured reads", () => {
        const result = extract("const { gold, hp: h } = State.variables;");

        expect(result.vars.map((v) => [v[0], v[1], v[2]])).to.eql([
            ["$gold", "gold", false],
            ["$hp", "hp", false],
        ]);
    });

    it("should index string-keyed access (including accented symbols) but not escaped spellings or non-identifiers", () => {
        expect(extract("State.variables['gold'];").vars).to.eql([
            ["$gold", "gold", false, true],
        ]);
        expect(extract("State.variables['café'];").vars).to.eql([
            ["$café", "café", false, true],
        ]);
        expect(extract("State.variables['\\x66oo'];").vars).to.eql([]);
        expect(extract("State.variables['a b'];").vars).to.eql([]);
    });

    it("shouldn't index anything reached through a MacroContext or Passage object", () => {
        const result = extract(
            'Macro.add(name, { handler() { const self = this; this.args.a = 1; self.b = 2; } }); const p = Story.get("A"); p.c = 3; Story.find(f).d.e;',
        );

        expect([result.vars, result.props]).to.eql([[], []]);
    });

    it("should capture properties of a state variable", () => {
        const result = extract("State.variables.a.b.c = 1;");

        expect(result.props).to.eql([
            ["$a", "b"],
            ["$a.b", "c"],
        ]);
    });

    for (const [text, located] of [
        ["State.getVar('$inv').sword;", [["$inv", "sword", false, "sword"]]],
        [
            "State.getVar('$inv').bag.gem = 1;",
            [
                ["$inv", "bag", false, "bag"],
                ["$inv.bag", "gem", true, "gem"],
            ],
        ],
        [
            "Object.assign(State.getVar('$inv'), { sword: 1 });",
            [["$inv", "sword", true, "sword"]],
        ],
        [
            "Object.assign(State.getVar('$inv').bag, { gem: 1 });",
            [
                ["$inv", "bag", false, "bag"],
                ["$inv.bag", "gem", true, "gem"],
            ],
        ],
        [
            "Object.assign(State.variables, { inv: { sword: 1 } });",
            [["$inv", "sword", true, "sword"]],
        ],
    ] as const) {
        it(`should capture each property once in ${text}`, () => {
            const result = extract(text);

            expect(result.located).to.eql(located);
            expect(result.vars.map((v) => v[0])).to.eql(["$inv"]);
        });
    }

    it("should mark only the unknown values in a literal assigned to a state root as opaque", () => {
        expect(
            extract(
                "Object.assign(State.variables, { a: fn(), b: 5, c: { d: fn() } });",
            ).opaque,
        ).to.eql(["$a", "$c.d"]);
    });

    describe("Opaque Assignments", () => {
        it("should mark a state-root write of a call's result opaque", () => {
            expect(
                extract("State.variables.x = fn(); State.temporary.y = fn();")
                    .opaque,
            ).to.eql(["$x", "_y"]);
        });

        for (const root of [
            "variables()",
            "SugarCube.State.variables",
            "window.SugarCube.State.variables",
        ]) {
            it(`should mark a write through ${root} as opaque`, () => {
                expect(extract(`${root}.x = fn();`).opaque).to.eql(["$x"]);
            });
        }

        it("should mark a write through an aliased state root as opaque", () => {
            expect(
                extract("const v = State.variables; v.x = fn();").opaque,
            ).to.eql(["$x"]);
        });

        it("should mark a property-path write as opaque at the property, not the variable", () => {
            expect(extract("State.variables.a.b = fn();").opaque).to.eql([
                "$a.b",
            ]);
        });

        it("should judge setVar's opaqueness by its value argument", () => {
            expect(
                extract("State.setVar('$x', fn()); State.setVar('$y', 5);")
                    .opaque,
            ).to.eql(["$x"]);
        });

        it("should ignore a self-reference through any state root", () => {
            expect(
                extract(
                    "variables().inv = variables().inv || {};" +
                        "const v = State.variables; v.bag = State.variables.bag || {};" +
                        "State.setVar('$pack', State.getVar('$pack') ?? {});",
                ).opaque,
            ).to.eql([]);
        });

        it("should record copies of story state through any state root as shape sources", () => {
            const text =
                "State.variables.p = variables().player;" +
                "State.setVar('_q', State.getVar('$player').stats);" +
                "State.variables.a.b = clone(State.temporary.c);";
            const state = buildParsingState({
                uri: "fake-uri",
                content: text,
                callbacks: new MockCallbacks(),
            });
            const result = tokenizeJavaScript(
                true,
                text,
                0,
                state.textDocument,
                { passageTokens: {} },
                {
                    isAssignmentContext: true,
                    extractScriptSymbols: extractWithoutVersion,
                },
            );

            expect(
                [...result.variables, ...result.properties]
                    .filter((l) => l.shapeSources)
                    .map((l) => [l.contents, l.shapeSources]),
            ).to.eql([
                ["$p", ["$player"]],
                ["_q", ["$player.stats"]],
                ["b", ["_c"]],
            ]);
        });
    });

    it("should ignore bare names, declarations, UMD names and shadowed roots", () => {
        const result = extract(
            "var $x = 1; $x; Config.a; module.exports = define(self, global); function State() {} State.variables.q;",
        );

        expect(result.vars).to.eql([]);
    });

    describe("setup Object Properties", () => {
        it("should capture setup properties through setup and SugarCube.setup but not window.setup", () => {
            expect(
                extract(
                    "setup.a = 1; SugarCube.setup.b; window.SugarCube.setup.c.d; window.setup.e;",
                ).props,
            ).to.eql([
                ["setup", "a"],
                ["setup", "b"],
                ["setup", "c"],
                ["setup.c", "d"],
            ]);
        });

        it("should capture writes through SugarCube.setup and window.SugarCube.setup", () => {
            const text = "SugarCube.setup.a = 1; window.SugarCube.setup.b = 1;";
            const state = buildParsingState({
                uri: "fake-uri",
                content: text,
                callbacks: new MockCallbacks(),
            });
            const result = tokenizeJavaScript(
                true,
                text,
                0,
                state.textDocument,
                { passageTokens: {} },
                {
                    isAssignmentContext: true,
                    extractScriptSymbols: extractWithoutVersion,
                },
            );

            expect(
                result.properties.map((p) => [
                    `${p.prefix}.${p.contents}`,
                    !!p.assigned,
                ]),
            ).to.eql([
                ["setup.a", true],
                ["setup.b", true],
            ]);
        });

        it("should capture destructured reads of setup", () => {
            expect(
                extract("const { a, b: c } = setup; ({ d } = SugarCube.setup);")
                    .props,
            ).to.eql([
                ["setup", "a"],
                ["setup", "b"],
                ["setup", "d"],
            ]);
        });

        it("should ignore a local binding named setup", () => {
            expect(extract("function f(setup) { setup.a = 1; }").props).to.eql(
                [],
            );
        });

        it("should follow a never-reassigned alias of setup but not a reassigned one", () => {
            expect(extract("const s = setup; s.a = 1;").props).to.eql([
                ["setup", "a"],
            ]);
            expect(extract("let s = setup; s = {}; s.a = 1;").props).to.eql([]);
        });
    });

    describe("Setting Object", () => {
        it("should capture a Setting.addToggle literal name as a write of the setting", () => {
            const text = 'Setting.addToggle("music", { label: "Music" });';
            const result = extract(text).located;

            expect(result).to.eql([["settings", "music", true, "music"]]);
        });

        for (const method of ["addList", "addRange", "addValue"]) {
            it(`should capture a Setting.${method} literal name as a write`, () => {
                expect(
                    extract(`Setting.${method}('volume', {});`).located,
                ).to.eql([["settings", "volume", true, "volume"]]);
            });
        }

        it("should not capture a Setting.addHeader name", () => {
            expect(extract('Setting.addHeader("music");').located).to.eql([]);
        });

        it("should capture Setting calls through SugarCube and window.SugarCube", () => {
            expect(
                extract(
                    'SugarCube.Setting.addToggle("a", {}); window.SugarCube.Setting.addToggle("b", {});',
                ).props,
            ).to.eql([
                ["settings", "a"],
                ["settings", "b"],
            ]);
        });

        it("should ignore Setting calls on a local binding named Setting", () => {
            expect(
                extract('function f(Setting) { Setting.addToggle("a", {}); }')
                    .props,
            ).to.eql([]);
        });

        it("should ignore a Setting.addToggle with a non-literal name", () => {
            expect(extract("Setting.addToggle(key, {});").props).to.eql([]);
        });

        it("should capture Setting.getValue as a read and Setting.setValue as a write", () => {
            expect(
                extract(
                    'Setting.getValue("music"); Setting.setValue(`volume`, 3);',
                ).located,
            ).to.eql([
                ["settings", "music", false, "music"],
                ["settings", "volume", true, "volume"],
            ]);
        });

        it("should capture settings reads and writes through settings, SugarCube.settings and window.SugarCube.settings but not window.settings", () => {
            expect(
                extract(
                    "settings.a = true; SugarCube.settings.b; window.SugarCube.settings.c = 1; window.settings.d;",
                ).located,
            ).to.eql([
                ["settings", "a", true, "a"],
                ["settings", "b", false, "b"],
                ["settings", "c", true, "c"],
            ]);
        });

        it("should follow a never-reassigned alias of settings but not a reassigned one", () => {
            expect(extract("const s = settings; s.music;").props).to.eql([
                ["settings", "music"],
            ]);
            expect(extract("let s = settings; s = {}; s.music;").props).to.eql(
                [],
            );
        });

        it("should ignore a Setting call whose name isn't an identifier", () => {
            expect(extract('Setting.addToggle("music-on", {});').props).to.eql(
                [],
            );
        });

        it("should capture the keys of an object literal Setting.setValue writes", () => {
            expect(
                extract('Setting.setValue("audio", { volume: 3 });').located,
            ).to.eql([
                ["settings", "audio", true, "audio"],
                ["settings.audio", "volume", true, "volume"],
            ]);
        });
    });

    describe("Template Object", () => {
        const def = "template-definition";
        const ref = "template-reference";
        // Each row is [code, templates as [role, name, located text]]
        for (const [code, templates] of [
            ['Template.add("yolo", "YOLO");', [[def, "yolo", "yolo"]]],
            [
                'Template.add(["a-b", `c`], f);',
                [
                    [def, "a-b", "a-b"],
                    [def, "c", "c"],
                ],
            ],
            ["Template.add('x', f, 1);", [[def, "x", "x"]]],
            // SugarCube throws on an invalid name
            ['Template.add("9lives", "X");', []],
            ['Template.add(["ok", "no way"], "X");', [[def, "ok", "ok"]]],
            // Only literal names
            ['Template.add(name, "X");', []],
            ['Template.add([name, "y"], "X");', [[def, "y", "y"]]],
            ['Template.add(`a${b}`, "X");', []],
            [
                'Template.has("yolo"); Template.get("a"); Template.delete(`b`);',
                [
                    [ref, "yolo", "yolo"],
                    [ref, "a", "a"],
                    [ref, "b", "b"],
                ],
            ],
            ['Template.has(["yolo"]);', []],
            ['Template.size; Template.add; Template.nope("x");', []],
            ['const Template = {}; Template.add("y", "Y");', []],
            ['function f(Template) { Template.has("y"); }', []],
        ] as const) {
            it(`should find templates ${JSON.stringify(templates)} in ${JSON.stringify(code)}`, () => {
                expect(extract(code).templates).to.eql(templates);
            });
        }

        it("should find templates whatever the format version", () => {
            expect(
                extract('Template.add("a", "A");', { formatVersion: "2.28.0" })
                    .templates,
            ).to.eql([[def, "a", "a"]]);
        });
    });

    describe("Macro Object", () => {
        const def = "macro-definition";
        const container = "container-macro-definition";
        const alias = "macro-alias-definition";
        const target = "macro-alias-target";
        const child = "macro-child-tag-definition";
        // Each row is [code, story macros as [role, name, located text, any
        // readable alias target]]
        for (const [code, macros] of [
            ['Macro.add("m", { handler() {} });', [[def, "m", "m"]]],
            ["SugarCube.Macro.add(`m`, {});", [[def, "m", "m"]]],
            ['window.SugarCube.Macro.add("m", {});', [[def, "m", "m"]]],
            // An alias inherits any `tags` of the other macro
            [
                'Macro.add("b", "a");',
                [
                    [alias, "b", "b", "a"],
                    [target, "a", "a"],
                ],
            ],
            [
                "Macro.add(['b', 'c'], `a`);",
                [
                    [alias, "b", "b", "a"],
                    [alias, "c", "c", "a"],
                    [target, "a", "a"],
                ],
            ],
            // The target is a reference whatever the first argument is
            ['Macro.add(name, "a");', [[target, "a", "a"]]],
            [
                'Macro.add("b", "9x");',
                [
                    [alias, "b", "b", "9x"],
                    [target, "9x", "9x"],
                ],
            ],
            ['Macro.add("b", "");', [[alias, "b", "b", ""]]],
            // The string may not be the second argument
            ['Macro.add(...names, "a");', []],
            ['Macro.add("b", `${x}`);', [[alias, "b", "b"]]],
            ['Macro.add("b", a);', [[def, "b", "b"]]],
            [
                'Macro.add(["a", name, "b-c"], {});',
                [
                    [def, "a", "a"],
                    [def, "b-c", "b-c"],
                ],
            ],
            // SugarCube throws on an invalid name
            ['Macro.add("9lives", {});', []],
            ["Macro.add(name, {}); Macro.add(`a${b}`, {});", []],
            ['Macro.has("m"); Macro.delete("m"); Macro.get("m");', []],
            ['const Macro = {}; Macro.add("m", {});', []],
            ['Macro.add("m", { tags: null });', [[container, "m", "m"]]],
            [
                'Macro.add(["m", "n"], { "tags": ["opt", x, `alt`] });',
                [
                    [container, "m", "m"],
                    [container, "n", "n"],
                    [child, "opt", "opt"],
                    [child, "alt", "alt"],
                ],
            ],
            // Can't tell what tags it has, so it may be a container
            ['Macro.add("m", { tags });', [[container, "m", "m"]]],
            ['Macro.add("m", { tags: undefined });', [[def, "m", "m"]]],
            ['Macro.add("m", { [tags]: [] });', [[def, "m", "m"]]],
        ] as const) {
            it(`should find story macros ${JSON.stringify(macros)} in ${JSON.stringify(code)}`, () => {
                expect(extract(code).macros).to.eql(macros);
            });
        }
    });

    describe("Setting Methods Newer than the Format Version", () => {
        it("should report Setting.addValue before 2.37.0 on the method name", () => {
            expect(
                extract('Setting.addValue("x", 1);', {
                    formatVersion: "2.36.1",
                }).diagnostics,
            ).to.eql([
                [
                    "not-available-yet",
                    "addValue",
                    "`Setting.addValue` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                ],
            ]);
        });

        for (const [method, before, since] of [
            ["getValue", "2.36.1", "2.37.0"],
            ["setValue", "2.36.1", "2.37.0"],
            ["addRange", "2.25.0", "2.26.0"],
            ["addHeader", "2.7.0", "2.7.1"],
        ]) {
            it(`should report Setting.${method} at ${before} but not at ${since}`, () => {
                const text = `Setting.${method}("x", 1);`;

                expect(
                    extract(text, { formatVersion: before }).diagnostics,
                ).to.eql([
                    [
                        "not-available-yet",
                        method,
                        `\`Setting.${method}\` isn't available until SugarCube version ${since} but your StoryFormat version is ${before}`,
                    ],
                ]);
                expect(
                    extract(text, { formatVersion: since }).diagnostics,
                ).to.eql([]);
            });
        }

        it("should never report Setting.addToggle or Setting.addList", () => {
            expect(
                extract(
                    'Setting.addToggle("a", {}); Setting.addList("b", {});',
                    {
                        formatVersion: "2.0.0",
                    },
                ).diagnostics,
            ).to.eql([]);
        });

        it("should report calls through SugarCube and window.SugarCube", () => {
            expect(
                extract(
                    'SugarCube.Setting.addValue("a", 1); window.SugarCube.Setting.addValue("b", 1);',
                    { formatVersion: "2.36.1" },
                ).diagnostics.map((d) => d[1]),
            ).to.eql(["addValue", "addValue"]);
        });

        it("should not report calls on a local binding named Setting", () => {
            expect(
                extract('function f(Setting) { Setting.addValue("a", 1); }', {
                    formatVersion: "2.36.1",
                }).diagnostics,
            ).to.eql([]);
        });

        it("should not report optional calls or member reads", () => {
            expect(
                extract(
                    'Setting.addValue?.("a", 1); if (Setting.addValue) {} const f = Setting.addValue;',
                    { formatVersion: "2.36.1" },
                ).diagnostics,
            ).to.eql([]);
        });

        it("should report calls whatever their arguments", () => {
            expect(
                extract(
                    'Setting.addValue(key, 1); Setting.addValue("music-on", 1);',
                    { formatVersion: "2.36.1" },
                ).diagnostics.map((d) => d[1]),
            ).to.eql(["addValue", "addValue"]);
        });

        it("should still index a setting a too-new call defines", () => {
            expect(
                extract('Setting.addValue("music", 1);', {
                    formatVersion: "2.36.1",
                }).located,
            ).to.eql([["settings", "music", true, "music"]]);
        });

        for (const formatVersion of [undefined, "two.thirty"]) {
            it(`should not report anything with a format version of ${formatVersion}`, () => {
                expect(
                    extract('Setting.addValue("a", 1);', { formatVersion })
                        .diagnostics,
                ).to.eql([]);
            });
        }
    });

    describe("API-object methods newer than the format version", () => {
        it("should report Save.browser.slot.save before 2.37.0 on the method name", () => {
            expect(
                extract("Save.browser.slot.save(1);", {
                    formatVersion: "2.36.1",
                }).diagnostics,
            ).to.eql([
                [
                    "not-available-yet",
                    "save",
                    "`Save.browser.slot.save` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                ],
            ]);
        });

        for (const [call, path, method, before, since] of [
            ["Story.filter(f)", "Story.filter", "filter", "2.36.1", "2.37.0"],
            [
                'State.metadata.get("k")',
                "State.metadata.get",
                "get",
                "2.28.0",
                "2.29.0",
            ],
            [
                "Save.browser.auto.load()",
                "Save.browser.auto.load",
                "load",
                "2.36.1",
                "2.37.0",
            ],
            [
                "Fullscreen.request()",
                "Fullscreen.request",
                "request",
                "2.30.0",
                "2.31.0",
            ],
            ['Template.add("t", f)', "Template.add", "add", "2.28.0", "2.29.0"],
        ]) {
            it(`should report ${path} at ${before} but not at ${since}`, () => {
                const text = `${call};`;

                expect(
                    extract(text, { formatVersion: before }).diagnostics,
                ).to.eql([
                    [
                        "not-available-yet",
                        method,
                        `\`${path}\` isn't available until SugarCube version ${since} but your StoryFormat version is ${before}`,
                    ],
                ]);
                expect(
                    extract(text, { formatVersion: since }).diagnostics,
                ).to.eql([]);
            });
        }

        it("should report calls through SugarCube and window.SugarCube with the path from the global", () => {
            expect(
                extract(
                    "SugarCube.Save.browser.slot.save(); window.SugarCube.Story.filter(f);",
                    { formatVersion: "2.36.1" },
                ).diagnostics.map((d) => [d[1], d[2]]),
            ).to.eql([
                [
                    "save",
                    "`Save.browser.slot.save` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                ],
                [
                    "filter",
                    "`Story.filter` isn't available until SugarCube version 2.37.0 but your StoryFormat version is 2.36.1",
                ],
            ]);
        });

        it("should report a method reached through a literal computed key", () => {
            expect(
                extract('Save["browser"].slot["save"]();', {
                    formatVersion: "2.36.1",
                }).diagnostics.map((d) => d[1]),
            ).to.eql(["save"]);
        });

        it("should not report calls on a local binding that shadows the root", () => {
            expect(
                extract("const Save = {}; Save.browser.slot.save();", {
                    formatVersion: "2.36.1",
                }).diagnostics,
            ).to.eql([]);
        });

        it("should not report optional calls or member reads", () => {
            expect(
                extract(
                    "Save.metadata.entries?.(); if (Fullscreen.request) {} const f = Story.filter;",
                    { formatVersion: "2.35.0" },
                ).diagnostics,
            ).to.eql([]);
        });

        describe("optional chains", () => {
            for (const [call, formatVersion] of [
                ["Save.browser?.slot.save()", "2.36.1"],
                ["SugarCube.Save.browser?.auto.load()", "2.36.1"],
                ["State.metadata.entries?.()", "2.35.0"],
                ["SugarCube.Fullscreen?.request()", "2.30.0"],
                ["window.SugarCube.Fullscreen?.request()", "2.30.0"],
            ]) {
                it(`should not report ${call} at ${formatVersion}, where ?. follows the first missing part`, () => {
                    expect(
                        extract(`${call};`, { formatVersion }).diagnostics,
                    ).to.eql([]);
                });
            }

            for (const [call, path, method, formatVersion, since] of [
                // State.metadata exists, so calling the missing entries throws
                [
                    "State.metadata?.entries()",
                    "State.metadata.entries",
                    "entries",
                    "2.35.0",
                    "2.36.0",
                ],
                // Save is never undefined, so reading .slot of the missing
                // Save.browser throws
                [
                    "Save?.browser.slot.save()",
                    "Save.browser.slot.save",
                    "save",
                    "2.36.1",
                    "2.37.0",
                ],
                // Reading .slot of the missing Save.browser throws before
                // either ?. is reached
                [
                    "Save.browser.slot?.save()",
                    "Save.browser.slot.save",
                    "save",
                    "2.36.1",
                    "2.37.0",
                ],
                [
                    "Save.browser.slot.save?.()",
                    "Save.browser.slot.save",
                    "save",
                    "2.36.1",
                    "2.37.0",
                ],
                // A missing bare root throws a ReferenceError whatever ?.
                // follows it
                [
                    "Fullscreen?.request()",
                    "Fullscreen.request",
                    "request",
                    "2.30.0",
                    "2.31.0",
                ],
                [
                    "Fullscreen.request?.()",
                    "Fullscreen.request",
                    "request",
                    "2.30.0",
                    "2.31.0",
                ],
                [
                    'Template?.add("t", f)',
                    "Template.add",
                    "add",
                    "2.28.0",
                    "2.29.0",
                ],
                // Reading .request of the missing SugarCube.Fullscreen throws
                [
                    "window.SugarCube.Fullscreen.request?.()",
                    "Fullscreen.request",
                    "request",
                    "2.30.0",
                    "2.31.0",
                ],
            ]) {
                it(`should report ${call} at ${formatVersion} on the method name`, () => {
                    expect(
                        extract(`${call};`, { formatVersion }).diagnostics,
                    ).to.eql([
                        [
                            "not-available-yet",
                            method,
                            `\`${path}\` isn't available until SugarCube version ${since} but your StoryFormat version is ${formatVersion}`,
                        ],
                    ]);
                });
            }
        });

        it("should never report methods from 2.0.0 or names not in the table", () => {
            expect(
                extract(
                    'Story.get("p"); Save.slots.save(); State.random(); Save.browser.slot.foo();',
                    { formatVersion: "2.0.0" },
                ).diagnostics,
            ).to.eql([]);
        });

        for (const formatVersion of [undefined, "two.thirty"]) {
            it(`should not report anything with a format version of ${formatVersion}`, () => {
                expect(
                    extract("Save.browser.slot.save();", { formatVersion })
                        .diagnostics,
                ).to.eql([]);
            });
        }
    });

    describe("built-ins that aren't SugarCube exports", () => {
        for (const formatVersion of ["2.29.0", "2.37.3"]) {
            it(`should report SugarCube.Template.add at ${formatVersion} as not-exported on Template`, () => {
                expect(
                    extract('SugarCube.Template.add("t", f);', {
                        formatVersion,
                    }).diagnostics,
                ).to.eql([
                    [
                        "not-exported",
                        "Template",
                        "`Template` isn't on the `SugarCube` object; use `Template` directly",
                    ],
                ]);
            });
        }

        it("should report SugarCube.Template.add at 2.28.0 as not-exported only, but Template.add as not-available-yet", () => {
            expect(
                extract(
                    'SugarCube.Template.add("t", f); Template.add("t", f);',
                    {
                        formatVersion: "2.28.0",
                    },
                ).diagnostics.map((d) => [d[0], d[1]]),
            ).to.eql([
                ["not-exported", "Template"],
                ["not-available-yet", "add"],
            ]);
        });

        for (const formatVersion of [undefined, "2.37.3"]) {
            for (const [call, name] of [
                ["window.SugarCube.LoadScreen.lock()", "LoadScreen"],
                ["SugarCube.Serial.createReviver(f)", "Serial"],
                ['SugarCube.recall("k")', "recall"],
                ["SugarCube.either(1, 2)", "either"],
                ["SugarCube.Template.size", "Template"],
                ['SugarCube["Template"].add()', "Template"],
                ["SugarCube.Template.add?.()", "Template"],
            ]) {
                it(`should report ${call} on ${name} with a format version of ${formatVersion}`, () => {
                    expect(
                        extract(`${call};`, { formatVersion }).diagnostics.map(
                            (d) => [d[0], d[1]],
                        ),
                    ).to.eql([["not-exported", name]]);
                });
            }
        }

        for (const code of [
            // Bare reads don't throw
            "if (SugarCube.Template) {}",
            "const t = SugarCube.Template;",
            // ?. right after the undefined name guards it
            "SugarCube.Template?.add();",
            'SugarCube.recall?.("k");',
            // Only static member reads count
            "SugarCube.Template[key];",
            // Not a story-format built-in
            "SugarCube.foo.bar();",
            // Local bindings shadow SugarCube and window
            "function f(SugarCube) { SugarCube.Template.add(); }",
            "function f(window) { window.SugarCube.Template.add(); }",
        ]) {
            it(`should not report ${code}`, () => {
                expect(
                    extract(code, { formatVersion: "2.37.3" }).diagnostics,
                ).to.eql([]);
            });
        }

        it("should still index state, setup and Setting uses through SugarCube", () => {
            const result = extract(
                'SugarCube.State.variables.x; SugarCube.setup.a; SugarCube.Setting.addToggle("m", {});',
            );

            expect(result.vars).to.eql([["$x", "x", false, true]]);
            expect(result.props).to.eql([
                ["setup", "a"],
                ["settings", "m"],
            ]);
        });
    });

    describe("global functions newer than the format version", () => {
        for (const [call, name, before, since] of [
            ['triggerEvent("x")', "triggerEvent", "2.36.1", "2.37.0"],
            ['recall("k")', "recall", "2.28.0", "2.29.0"],
            ['hasVisited("p")', "hasVisited", "2.6.0", "2.7.0"],
        ]) {
            it(`should report ${name} at ${before} but not at ${since}`, () => {
                const text = `${call};`;

                expect(
                    extract(text, { formatVersion: before }).diagnostics,
                ).to.eql([
                    [
                        "not-available-yet",
                        name,
                        `\`${name}\` isn't available until SugarCube version ${since} but your StoryFormat version is ${before}`,
                    ],
                ]);
                expect(
                    extract(text, { formatVersion: since }).diagnostics,
                ).to.eql([]);
            });
        }

        // A missing global throws a ReferenceError whatever `?.` follows it
        it("should report an optional call on the function name", () => {
            expect(
                extract('recall?.("k");', {
                    formatVersion: "2.28.0",
                }).diagnostics.map((d) => d[1]),
            ).to.eql(["recall"]);
        });

        it("should not report a call to a local binding of the same name", () => {
            expect(
                extract('function recall() {} recall("k");', {
                    formatVersion: "2.28.0",
                }).diagnostics,
            ).to.eql([]);
        });

        it("should not report typeof reads or calls through window", () => {
            expect(
                extract('typeof triggerEvent; window.recall("k");', {
                    formatVersion: "2.0.0",
                }).diagnostics,
            ).to.eql([]);
        });

        it("should report a call through SugarCube as not-exported only", () => {
            expect(
                extract('SugarCube.recall("k");', {
                    formatVersion: "2.0.0",
                }).diagnostics.map((d) => d[0]),
            ).to.eql(["not-exported"]);
        });

        it("should report temporary() and still index what it reaches", () => {
            const result = extract("temporary().x;", {
                formatVersion: "2.18.0",
            });

            expect(result.diagnostics.map((d) => [d[1], d[2]])).to.eql([
                [
                    "temporary",
                    "`temporary` isn't available until SugarCube version 2.19.0 but your StoryFormat version is 2.18.0",
                ],
            ]);
            expect(result.vars).to.eql([["_x", "x", false, true]]);
        });
    });
});

describe("SugarCube Deprecated API Calls", () => {
    it("should report Save.slots.save at 2.37.0 on the method name, naming the replacement", () => {
        expect(
            extract("Save.slots.save(1);", { formatVersion: "2.37.0" })
                .diagnostics,
        ).to.eql([
            [
                "deprecated",
                "save",
                "`Save.slots.save` is deprecated as of SugarCube version 2.37.0; use `Save.browser.slot.save` instead",
            ],
        ]);
    });

    it("should not report Save.slots.save before 2.37.0", () => {
        expect(
            extract("Save.slots.save(1);", { formatVersion: "2.36.1" })
                .diagnostics,
        ).to.eql([]);
    });

    it("should end the message at the version when there's no replacement", () => {
        expect(
            extract("UI.jumpto();", { formatVersion: "2.37.0" }).diagnostics,
        ).to.eql([
            [
                "deprecated",
                "jumpto",
                "`UI.jumpto` is deprecated as of SugarCube version 2.37.0",
            ],
        ]);
    });

    it("should report an optional call", () => {
        expect(
            extract("Save.slots.save?.(1);", {
                formatVersion: "2.37.0",
            }).diagnostics.map((d) => [d[0], d[1]]),
        ).to.eql([["deprecated", "save"]]);
    });

    it("should not report bare reads of a method", () => {
        expect(
            extract("if (Save.slots.save) {} typeof UI.jumpto;", {
                formatVersion: "2.37.0",
            }).diagnostics,
        ).to.eql([]);
    });

    it("should report calls through SugarCube, window.SugarCube and literal computed keys", () => {
        expect(
            extract(
                'SugarCube.Save.slots.save(1); window.SugarCube.Story.lookup("tags", "x"); Save["slots"].save(1);',
                { formatVersion: "2.37.0" },
            ).diagnostics.map((d) => [d[1], d[2]]),
        ).to.eql([
            [
                "save",
                "`Save.slots.save` is deprecated as of SugarCube version 2.37.0; use `Save.browser.slot.save` instead",
            ],
            [
                "lookup",
                "`Story.lookup` is deprecated as of SugarCube version 2.37.0; use `Story.filter` instead",
            ],
            [
                "save",
                "`Save.slots.save` is deprecated as of SugarCube version 2.37.0; use `Save.browser.slot.save` instead",
            ],
        ]);
    });

    it("should not report calls on a local binding that shadows the root", () => {
        expect(
            extract("const Save = { slots: {} }; Save.slots.save();", {
                formatVersion: "2.37.0",
            }).diagnostics,
        ).to.eql([]);
    });

    it("should report JSON.reviveWrapper through JSON and window.JSON", () => {
        expect(
            extract(
                'JSON.reviveWrapper("c"); window.JSON.reviveWrapper("c");',
                {
                    formatVersion: "2.37.0",
                },
            ).diagnostics.map((d) => [d[1], d[2]]),
        ).to.eql([
            [
                "reviveWrapper",
                "`JSON.reviveWrapper` is deprecated as of SugarCube version 2.37.0; use `Serial.createReviver` instead",
            ],
            [
                "reviveWrapper",
                "`JSON.reviveWrapper` is deprecated as of SugarCube version 2.37.0; use `Serial.createReviver` instead",
            ],
        ]);
    });

    it("should not report JSON.reviveWrapper on a local JSON binding", () => {
        expect(
            extract('const JSON = {}; JSON.reviveWrapper("c");', {
                formatVersion: "2.37.0",
            }).diagnostics,
        ).to.eql([]);
    });

    for (const formatVersion of [undefined, "two.thirty-seven"]) {
        it(`should not report anything with a format version of ${formatVersion}`, () => {
            expect(
                extract("Save.slots.save(1);", { formatVersion }).diagnostics,
            ).to.eql([]);
        });
    }
});

describe("SugarCube Deprecated Properties and Task Objects", () => {
    it("should report Story.title and a feature-detection read of it on the property name, naming the replacement", () => {
        expect(
            extract("Story.title; if (Story.title) {}", {
                formatVersion: "2.37.0",
            }).diagnostics,
        ).to.eql([
            [
                "deprecated",
                "title",
                "`Story.title` is deprecated as of SugarCube version 2.37.0; use `Story.name` instead",
            ],
            [
                "deprecated",
                "title",
                "`Story.title` is deprecated as of SugarCube version 2.37.0; use `Story.name` instead",
            ],
        ]);
    });

    it("should report a write to a deprecated property", () => {
        expect(
            extract('Story.title = "x";', {
                formatVersion: "2.37.0",
            }).diagnostics.map((d) => [d[0], d[1]]),
        ).to.eql([["deprecated", "title"]]);
    });

    it("should report Story.domId, SugarCube.Story.title and Save.slots.length at 2.37.0", () => {
        expect(
            extract("Story.domId; SugarCube.Story.title; Save.slots.length;", {
                formatVersion: "2.37.0",
            }).diagnostics.map((d) => [d[1], d[2]]),
        ).to.eql([
            [
                "domId",
                "`Story.domId` is deprecated as of SugarCube version 2.37.0; use `Story.id` instead",
            ],
            [
                "title",
                "`Story.title` is deprecated as of SugarCube version 2.37.0; use `Story.name` instead",
            ],
            [
                "length",
                "`Save.slots.length` is deprecated as of SugarCube version 2.37.0; use `Save.browser.slot.size` instead",
            ],
        ]);
    });

    it("should not report deprecated properties before 2.37.0", () => {
        expect(
            extract("Story.domId; SugarCube.Story.title; Save.slots.length;", {
                formatVersion: "2.36.1",
            }).diagnostics,
        ).to.eql([]);
    });

    it("should report task-object references at 2.31.0 on the name", () => {
        expect(
            extract(
                'prerender["x"] = f; predisplay.x = f; delete postrender.x;',
                { formatVersion: "2.31.0" },
            ).diagnostics,
        ).to.eql([
            [
                "deprecated",
                "prerender",
                "`prerender` is deprecated as of SugarCube version 2.31.0",
            ],
            [
                "deprecated",
                "predisplay",
                "`predisplay` is deprecated as of SugarCube version 2.31.0",
            ],
            [
                "deprecated",
                "postrender",
                "`postrender` is deprecated as of SugarCube version 2.31.0",
            ],
        ]);
    });

    it("should not report task-object references before 2.31.0", () => {
        expect(
            extract(
                'prerender["x"] = f; predisplay.x = f; delete postrender.x;',
                { formatVersion: "2.30.0" },
            ).diagnostics,
        ).to.eql([]);
    });

    it("should not report a local task-object binding or task objects through SugarCube or window", () => {
        expect(
            extract(
                "let prerender = {}; prerender.x = f; SugarCube.prerender.x = f; window.prerender.x = f;",
                { formatVersion: "2.37.0" },
            ).diagnostics,
        ).to.eql([]);
    });

    for (const formatVersion of [undefined, "two.thirty-seven"]) {
        it(`should not report properties or task objects with a format version of ${formatVersion}`, () => {
            expect(
                extract("Story.title; prerender.x = f;", { formatVersion })
                    .diagnostics,
            ).to.eql([]);
        });
    }
});

describe("SugarCube Deprecated Config Settings", () => {
    it("should report an assignment to Config.saves.slots at 2.37.0 on the setting name, naming the replacement", () => {
        expect(
            extract("Config.saves.slots = 4;", { formatVersion: "2.37.0" })
                .diagnostics,
        ).to.eql([
            [
                "deprecated",
                "slots",
                "`Config.saves.slots` is deprecated as of SugarCube version 2.37.0; use `Config.saves.maxSlotSaves` instead",
            ],
        ]);
    });

    it("should report reads and compound assignments of Config.saves.slots at 2.37.0 as removed", () => {
        const removed = [
            "removed",
            "slots",
            "`Config.saves.slots` can't be read as of SugarCube version 2.37.0; use `Config.saves.maxSlotSaves` instead",
        ];
        expect(
            extract(
                "const n = Config.saves.slots; Config.saves.slots += 1; Config.saves.slots ??= 4; if (Config.saves.slots) {}",
                { formatVersion: "2.37.0" },
            ).diagnostics,
        ).to.eql([removed, removed, removed, removed]);
    });

    it("should name what <<if>> checks for a read of Config.macros.ifAssignmentError, and the replacement for an assignment", () => {
        expect(
            extract(
                "const n = Config.macros.ifAssignmentError; Config.macros.ifAssignmentError = true;",
                { formatVersion: "2.37.0" },
            ).diagnostics,
        ).to.eql([
            [
                "removed",
                "ifAssignmentError",
                "`Config.macros.ifAssignmentError` can't be read as of SugarCube version 2.37.0; to check whether `<<if>>` reports assignments, read `Config.debug || Config.enableOptionalDebugging`",
            ],
            [
                "deprecated",
                "ifAssignmentError",
                "`Config.macros.ifAssignmentError` is deprecated as of SugarCube version 2.37.0; use `Config.enableOptionalDebugging` instead",
            ],
        ]);
    });

    it("should report deleting a throwing setting as deprecated, not removed", () => {
        expect(
            extract("delete Config.saves.slots;", {
                formatVersion: "2.37.0",
            }).diagnostics.map((d) => [d[0], d[1]]),
        ).to.eql([["deprecated", "slots"]]);
    });

    it("should report a read of a setting that doesn't throw as deprecated, not removed", () => {
        expect(
            extract("const a = Config.saves.autoload;", {
                formatVersion: "2.37.0",
            }).diagnostics,
        ).to.eql([
            [
                "deprecated",
                "autoload",
                "`Config.saves.autoload` is deprecated as of SugarCube version 2.37.0",
            ],
        ]);
    });

    it("should report a feature-detection read of a throwing setting as removed", () => {
        expect(
            extract("if (Config.saves.onLoad) {}", {
                formatVersion: "2.36.0",
            }).diagnostics.map((d) => [d[0], d[1]]),
        ).to.eql([["removed", "onLoad"]]);
    });

    it("should report an assignment to Config.saves.onLoad at 2.36.0 but not 2.35.0", () => {
        expect(
            extract("Config.saves.onLoad = f;", { formatVersion: "2.36.0" })
                .diagnostics,
        ).to.eql([
            [
                "deprecated",
                "onLoad",
                "`Config.saves.onLoad` is deprecated as of SugarCube version 2.36.0; use the `Save.onLoad` API instead",
            ],
        ]);
        expect(
            extract("Config.saves.onLoad = f;", { formatVersion: "2.35.0" })
                .diagnostics,
        ).to.eql([]);
    });

    it("should report a setting through SugarCube but not on a local Config binding", () => {
        expect(
            extract("SugarCube.Config.saves.slots = 4;", {
                formatVersion: "2.37.0",
            }).diagnostics.map((d) => [d[0], d[1]]),
        ).to.eql([["deprecated", "slots"]]);
        expect(
            extract("const Config = { saves: {} }; Config.saves.slots = 4;", {
                formatVersion: "2.37.0",
            }).diagnostics,
        ).to.eql([]);
    });

    for (const formatVersion of [undefined, "two.thirty-seven"]) {
        it(`should not report settings with a format version of ${formatVersion}`, () => {
            expect(
                extract("Config.saves.slots = 4; Config.saves.slots;", {
                    formatVersion,
                }).diagnostics,
            ).to.eql([]);
        });
    }
});

describe("SugarCube Deprecated API Quick Fixes", () => {
    const fixed = (text: string) =>
        extract(text, { formatVersion: "2.37.0" }).fixed;

    it("should fix a drop-in method call by replacing its path", () => {
        expect(fixed("Save.slots.save(1);")).to.eql([
            "Save.browser.slot.save(1);",
        ]);
    });

    const saveTitle = "Replace `Save.slots.save` with `Save.browser.slot.save`";
    const slotsTitle =
        "Replace `Config.saves.slots` with `Config.saves.maxSlotSaves`";
    const reviverTitle =
        "Replace `JSON.reviveWrapper` with `Serial.createReviver`";
    // Text, its fixed text, and the fix's title
    const fixes: [string, string, string][] = [
        [
            "Story.title;",
            "Story.name;",
            "Replace `Story.title` with `Story.name`",
        ],
        [
            "UIBar.update();",
            "UI.update();",
            "Replace `UIBar.update` with `UI.update`",
        ],
        [
            "Save.slots.length;",
            "Save.browser.slot.size;",
            "Replace `Save.slots.length` with `Save.browser.slot.size`",
        ],
        [
            "Config.saves.slots = 4;",
            "Config.saves.maxSlotSaves = 4;",
            slotsTitle,
        ],
        [
            "const n = Config.saves.slots;",
            "const n = Config.saves.maxSlotSaves;",
            slotsTitle,
        ],
        [
            "Config.saves.slots += 1;",
            "Config.saves.maxSlotSaves += 1;",
            slotsTitle,
        ],
        [
            "Config.saves.slots ??= 4;",
            "Config.saves.maxSlotSaves ??= 4;",
            slotsTitle,
        ],
        [
            "if (Config.saves.slots) {}",
            "if (Config.saves.maxSlotSaves) {}",
            slotsTitle,
        ],
        [
            "Config.macros.ifAssignmentError = true;",
            "Config.enableOptionalDebugging = true;",
            "Replace `Config.macros.ifAssignmentError` with `Config.enableOptionalDebugging`",
        ],
        [
            "SugarCube.Save.slots.save(1);",
            "SugarCube.Save.browser.slot.save(1);",
            saveTitle,
        ],
        [
            "window.SugarCube.Save.slots.save(1);",
            "window.SugarCube.Save.browser.slot.save(1);",
            saveTitle,
        ],
        [
            "SugarCube?.Save.slots.save(1);",
            "SugarCube?.Save.browser.slot.save(1);",
            saveTitle,
        ],
        ["Save.slots.save?.(1);", "Save.browser.slot.save?.(1);", saveTitle],
        [
            'JSON.reviveWrapper("c", d);',
            'Serial.createReviver("c", d);',
            reviverTitle,
        ],
        [
            'window.JSON.reviveWrapper("c", d);',
            'Serial.createReviver("c", d);',
            reviverTitle,
        ],
    ];
    for (const [text, expected, title] of fixes) {
        it(`should fix \`${text}\` to \`${expected}\` titled "${title}"`, () => {
            // No arrange

            const result = extract(text, { formatVersion: "2.37.0" });

            expect([result.fixed, result.fixTitles]).to.eql([
                [expected],
                [title],
            ]);
        });
    }

    for (const text of [
        'Story.lookup("tags", "x");',
        'Dialog.setup("Title");',
        "Save.slots.load(0);",
        "Save.autosave.has();",
        "UI.jumpto();",
        "prerender.x = f;",
        "const n = Config.macros.ifAssignmentError;",
        "delete Config.saves.slots;",
        'Save["slots"].save(1);',
        'Save.slots["save"](1);',
        'SugarCube["Save"].slots.save(1);',
        "Save?.slots.save(1);",
        "SugarCube.Save?.slots.save(1);",
        'JSON?.reviveWrapper("c", d);',
        'window?.JSON.reviveWrapper("c", d);',
        'window["JSON"].reviveWrapper("c", d);',
    ]) {
        it(`should offer no fix for \`${text}\``, () => {
            // No arrange

            const result = extract(text, { formatVersion: "2.37.0" });

            expect(result.diagnostics).to.have.length(1);
            expect(result.fixed).to.eql([undefined]);
        });
    }
});
