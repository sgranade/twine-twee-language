import "mocha";
import { expect } from "chai";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
    Diagnostic,
    DiagnosticTag,
    Location,
    MarkupContent,
    Range,
    ResponseError,
    WorkspaceEdit,
} from "vscode-languageserver";

import { generateCompletions } from "../completions";
import { getDefinitionAt } from "../definition";
import { generateHover } from "../hover";
import { updateProjectIndex, updateScriptFileIndex } from "../indexer";
import { ParseLevel } from "../parser-types";
import { ConfigFileText } from "../passage-text-parsers/types";
import { Index, ScriptFileRole } from "../project-index";
import {
    removeCustomMacroDocument,
    setCustomMacrosAndEnums,
} from "../passage-text-parsers/sugarcube/macros";
import { OChapbookSymbolKind } from "../passage-text-parsers/chapbook/types";
import { getReferencesToSymbolAt } from "../references";
import { generateRenames, prepareRename } from "../renames";
import {
    generateDiagnostics,
    generateScriptFileDiagnostics,
} from "../validator";

// Essentially e2e tests for how JS vars affect Twee parsing

describe(".js File Story Variable References", () => {
    function build(
        js: string,
        passageText = "<<print $gold>>",
        {
            format = "SugarCube",
            formatVersion = "2.36.1",
            role = "story-script",
        }: {
            format?: string;
            formatVersion?: string;
            role?: ScriptFileRole;
        } = {},
    ) {
        const index = new Index();
        const tw = TextDocument.create(
            "file:///story.tw",
            "twee3",
            1,
            `:: StoryData\n{"ifid": "x", "format": "${format}", "format-version": "${formatVersion}"}\n\n` +
                `:: Start\n${passageText}\n`,
        );
        const script = TextDocument.create("file:///s.js", "javascript", 1, js);
        updateProjectIndex(tw, ParseLevel.Full, index);
        updateScriptFileIndex(script, role, ParseLevel.Full, index);
        return { index, tw, script };
    }

    // Get the text in the .tw file of each name that's reported as never set
    async function neverSetTexts(...args: Parameters<typeof build>) {
        const { index, tw } = build(...args);
        return (await generateDiagnostics(tw, index))
            .filter((d) => d.code === "variable-never-set")
            .map((d) => tw.getText(d.range));
    }

    it("should find .tw and .js references from a story variable in a .js file", () => {
        const { index, script } = build("State.variables.gold = 2;\n");

        const result = getReferencesToSymbolAt(
            script.uri,
            script.positionAt(script.getText().indexOf("gold")),
            index,
            true,
        );

        expect(result?.map((r) => r.uri).sort()).to.eql([
            "file:///s.js",
            "file:///story.tw",
        ]);
    });

    it("should go from a story variable in a .js file to where its assignment in .tw and .js files", () => {
        const { index, script } = build(
            "State.variables.gold = 2;\n",
            "<<set $gold to 1>>",
        );

        const definition = getDefinitionAt(
            script,
            script.positionAt(script.getText().indexOf("gold")),
            index,
        );

        expect(
            [definition]
                .flat()
                .map((d) => d?.uri)
                .sort(),
        ).to.eql(["file:///s.js", "file:///story.tw"]);
    });

    it("should clear variable-never-set in an open .tw once a .js sets the variable", async () => {
        const { index, tw } = build("// nothing\n");
        const codes = async () =>
            (await generateDiagnostics(tw, index)).map((d) => d.code);
        expect(await codes()).to.include("variable-never-set");

        updateScriptFileIndex(
            TextDocument.create(
                "file:///s.js",
                "javascript",
                2,
                "State.variables.gold = 2;\n",
            ),
            "story-script",
            ParseLevel.Full,
            index,
        );

        expect(await codes()).to.not.include("variable-never-set");
    });

    describe("Completions", () => {
        const passageText =
            '<<set $gold to 1>><<set $player to { name: "Pat" }>>' +
            "<<set _tmp to 1>><<set setup.difficulty to 1>>";

        /** Completions' labels at the `|` in a script file. */
        async function labelsAt(
            jsWithCursor: string,
            options?: Parameters<typeof build>[2],
            itemDefaults = true,
        ) {
            const offset = jsWithCursor.indexOf("|");
            const { index, script } = build(
                jsWithCursor.replace("|", ""),
                passageText,
                options,
            );
            const list = await generateCompletions(
                script,
                script.positionAt(offset),
                index,
                itemDefaults,
            );
            return { list, labels: list?.items.map((i) => i.label) ?? [] };
        }

        for (const [js, expected] of [
            // State roots and story data objects
            ["State.variables.go|", ["gold"]],
            ["State.variables.player.|", ["name"]],
            ["State.temporary.|", ["tmp"]],
            ["setup.d|", ["difficulty"]],
            ['Setting.addToggle("hints", {});\nsettings.|', ["hints"]],
            // Aliases, including in half-typed code
            ["const v = State.variables;\nv.|", ["gold", "player"]],
            ["const v = State.variables;\nif (v.player.|", ["name"]],
            ["const s = setup;\ns.|\nconst t = 1;", ["difficulty"]],
            // APIs
            ["Sa|", ["Save"]],
            ["Save.b|", ["Save.base64", "Save.browser"]],
            ['Macro.add("m", { handler() { this.err| } });', ["error"]],
            ['Story.get("A").te|', ["text"]],
            // Modules
            [
                'import x from "./x.js";\nconst v = State.variables;\nv.go|',
                ["gold"],
            ],
            ["export const v = State.variables;\nif (v.|", ["gold", "player"]],
            [
                "const v = State.variables;\nawait f(v.go|);\nexport default v;",
                ["gold"],
            ],
            // Lines that look like Twee
            [
                "const v = State.variables;\n/*\n:: Not a passage\n*/\nv.go|",
                ["gold"],
            ],
            ['const s = "<<set ";\nState.variables.go|', ["gold"]],
            // Nothing from Twee. Every API is offered where no name is typed.
            ["// [[|", "every API"],
            ["const a = [[|]];", "every API"],
            ["const a = '<<pri|", []],
            ["const a = '<</|", "every API"],
            ["const a = '?|", "every API"],
            [":: Star|", []],
            [":: Start [sc|]", []],
            ["$go|", []],
        ] as [string, string[] | "every API"][]) {
            it(`should ${expected === "every API" ? "offer APIs and nothing from Twee" : `offer ${JSON.stringify(expected)}`} at ${JSON.stringify(js)} in a SugarCube project`, async () => {
                const { labels } = await labelsAt(js, {
                    formatVersion: "2.37.0",
                });

                if (expected !== "every API") {
                    expect(labels).to.have.members(expected);
                } else {
                    expect(labels).to.include("Save");
                    expect(labels).to.not.include("Start");
                    expect(labels).to.not.include("set");
                }
            });
        }

        it("should complete in an included script", async () => {
            const { labels } = await labelsAt("State.variables.go|", {
                role: "included-script",
            });

            expect(labels).to.eql(["gold"]);
        });

        it("should put the edit range on each item for clients without item defaults", async () => {
            const { list } = await labelsAt(
                "State.variables.go|",
                undefined,
                false,
            );

            expect(list?.itemDefaults).to.be.undefined;
            expect(list?.items[0].textEdit).to.eql({
                range: Range.create(0, 16, 0, 18),
                newText: "gold",
            });
        });

        for (const js of ["engine.state.|", "// [[|", "go|", "// {|"]) {
            it(`should offer nothing at ${JSON.stringify(js)} in a Chapbook project`, async () => {
                const { list } = await labelsAt(js, {
                    format: "Chapbook",
                    formatVersion: "2.3.0",
                });

                expect(list).to.be.null;
            });
        }
    });

    describe("Go to Story Property Definitions", () => {
        // Each definition as "<file>: <text>"
        function definitionsAt(
            js: string,
            passageText: string,
            at: string,
            options: { format?: string; formatVersion?: string } = {},
        ) {
            const { index, tw, script } = build(js, passageText, options);
            const definition = getDefinitionAt(
                tw,
                tw.positionAt(tw.getText().indexOf(at) + at.length - 1),
                index,
            );
            return [definition]
                .flat()
                .filter((d) => d !== undefined)
                .map((d) => {
                    const doc = d.uri === script.uri ? script : tw;
                    return `${d.uri.slice(-4)}: ${doc.getText(d.range)}`;
                })
                .sort();
        }

        const chapbook = { format: "Chapbook", formatVersion: "2.3.0" };

        it("should list a SugarCube property's direct writes, including an object-literal key and a .js write", () => {
            expect(
                definitionsAt(
                    "State.variables.player.hp = 2;\n",
                    "<<set $player.hp to 1>><<set $player to {hp: 3}>><<print $player.hp>>",
                    "<<print $player.hp",
                ),
            ).to.eql(["s.js: hp", "y.tw: hp", "y.tw: hp"]);
        });

        it("should list a Chapbook property's direct writes, including an object-literal key and a .js write", () => {
            expect(
                definitionsAt(
                    "engine.state.get('player').hp = 2;\nengine.state.set('player', {hp: 4});\n",
                    "player.hp: 1\nplayer: {hp: 3}\n--\n{player.hp}",
                    "{player.hp",
                    chapbook,
                ),
            ).to.eql(["s.js: hp", "s.js: hp", "y.tw: hp", "y.tw: hp"]);
        });

        it("should not find a SugarCube property written only beneath an opaque path", () => {
            expect(
                definitionsAt(
                    "State.variables.player = JSON.parse('{}');\n",
                    "<<print $player.hp>>",
                    "$player.hp",
                ),
            ).to.be.empty;
        });

        it("should not find a Chapbook property written only beneath an opaque path", () => {
            expect(
                definitionsAt(
                    "engine.state.set('player', JSON.parse('{}'));\n",
                    "{player.hp}",
                    "{player.hp",
                    chapbook,
                ),
            ).to.be.empty;
        });

        it("should not find a SugarCube property written only through a shape source", () => {
            expect(
                definitionsAt(
                    "State.variables.player.hp = 1;\n",
                    "<<set $p to $player>><<print $p.hp>>",
                    "$p.hp",
                ),
            ).to.be.empty;
        });

        it("should not find a Chapbook property written only through a shape source", () => {
            expect(
                definitionsAt(
                    "engine.state.set('player.hp', 1);\n",
                    "p: player\n--\n{p.hp}",
                    "{p.hp",
                    chapbook,
                ),
            ).to.be.empty;
        });

        it("should not find a SugarCube property that is never set", () => {
            expect(definitionsAt("", "<<print $player.hp>>", "$player.hp")).to
                .be.empty;
        });

        it("should not find a Chapbook property that is never set", () => {
            expect(definitionsAt("", "{player.hp}", "{player.hp", chapbook)).to
                .be.empty;
        });
    });

    describe("Chapbook vars-Section Object Literals", () => {
        const chapbook = { format: "Chapbook", formatVersion: "2.3.0" };

        it("should count a literal's keys, nested keys included, as property writes", async () => {
            expect(
                await neverSetTexts(
                    "",
                    "player: {hp: 3, stats: {str: 1}}\n--\n{player.hp} {player.stats.str} {player.mp}",
                    chapbook,
                ),
            ).to.eql(["mp"]);
        });

        it("should count the keys of a literal on a conditional line", async () => {
            expect(
                await neverSetTexts(
                    "",
                    "hasHp: true\nplayer (hasHp): {hp: 3}\n--\n{player.hp}",
                    chapbook,
                ),
            ).to.eql([]);
        });

        it("should make only an opaque key's path opaque", async () => {
            expect(
                await neverSetTexts(
                    "",
                    "src.fn: 1\nplayer: {inv: src.fn(), hp: 1}\n--\n{player.inv.size} {player.hpp}",
                    chapbook,
                ),
            ).to.eql(["hpp"]);
        });

        it("should check a spread against its shape source", async () => {
            expect(
                await neverSetTexts(
                    "",
                    "base.hp: 1\nplayer: {...base}\n--\n{player.hp} {player.hpp}",
                    chapbook,
                ),
            ).to.eql(["hpp"]);
        });

        it("should find and rename a literal's key along with the property", () => {
            const { index, tw } = build(
                "",
                "player: {hp: 3, 'mp': 1}\n--\n{player.hp} {player.mp}",
                chapbook,
            );
            const at = tw.positionAt(tw.getText().indexOf("hp"));

            const refs = getReferencesToSymbolAt(tw.uri, at, index, true);
            const edits = generateRenames(
                tw.uri,
                at,
                "health",
                index,
            ) as WorkspaceEdit;

            expect(refs?.map((r) => tw.getText(r.range))).to.eql(["hp", "hp"]);
            expect(
                edits?.changes?.[tw.uri].map((e) => tw.getText(e.range)),
            ).to.eql(["hp", "hp"]);
        });

        it("should find a quoted key's name, not its quotes", () => {
            const { index, tw } = build(
                "",
                "player: {'mp': 1}\n--\n{player.mp}",
                chapbook,
            );

            const refs = getReferencesToSymbolAt(
                tw.uri,
                tw.positionAt(tw.getText().indexOf("mp")),
                index,
                true,
            );

            expect(refs?.map((r) => tw.getText(r.range))).to.eql(["mp", "mp"]);
        });

        it("should ignore a literal on a line with no variable name", () => {
            const { index } = build("", ": {hp: 1}\n--\nText", chapbook);

            expect(
                index.getProjectReferences([OChapbookSymbolKind.PropertySet]),
            ).to.be.empty;
        });
    });

    describe("Shape Sources", () => {
        it("should check a .tw read of a copy a .js made against its source", async () => {
            expect(
                await neverSetTexts(
                    "State.variables.player.hp = 1;\nState.variables.p = State.variables.player;\n",
                    "<<print $p.hp + $p.hpp>>",
                ),
            ).to.eql(["hpp"]);
        });

        it("should check a .tw read of a copy a Chapbook .js made against its source", async () => {
            expect(
                await neverSetTexts(
                    "engine.state.set('player.hp', 1);\nengine.state.set('p', engine.state.get('player'));\n",
                    "{p.hp} {p.hpp}",
                    { format: "Chapbook", formatVersion: "2.3.0" },
                ),
            ).to.eql(["hpp"]);
        });

        it("should not include a copy's properties in a property's references", () => {
            const { index, tw } = build(
                "",
                "<<set $player to {hp: 1}>><<set _p to $player>><<print $player.hp + _p.hp>>",
            );

            const refs = getReferencesToSymbolAt(
                tw.uri,
                tw.positionAt(tw.getText().indexOf("hp")),
                index,
                true,
            );

            expect(refs?.map((r) => tw.getText(r.range))).to.eql(["hp", "hp"]);
        });
    });

    describe("Chained engine.state.get in Chapbook", () => {
        const chapbook = { format: "Chapbook", formatVersion: "2.3.0" };

        it("should count a write through a chained get as setting the path", async () => {
            expect(
                await neverSetTexts(
                    "engine.state.set('player.name', 'a');\nengine.state.get('player').hp = 3;\n",
                    "{player.hp}",
                    chapbook,
                ),
            ).to.eql([]);
        });

        it("should check a read through a chained get", async () => {
            const { index, script } = build(
                "engine.state.set('player.name', 'a');\nengine.state.get('player').hpp;\n",
                "{player.name}",
                chapbook,
            );

            expect(
                (await generateDiagnostics(script, index))
                    .filter((d) => d.code === "variable-never-set")
                    .map((d) => script.getText(d.range)),
            ).to.eql(["hpp"]);
        });

        it("should check a copy of a chained get against its source", async () => {
            expect(
                await neverSetTexts(
                    "engine.state.set('player.stats.str', 1);\nengine.state.set('s', engine.state.get('player').stats);\n",
                    "{s.str} {s.stt}",
                    chapbook,
                ),
            ).to.eql(["stt"]);
        });

        it("should not warn past an indexed segment or a method call", async () => {
            const { index, script } = build(
                "engine.state.set('list', []);\nengine.state.set('inv', []);\nengine.state.get('list')[0].x;\nengine.state.get('inv').push(1).y;\n",
                "{list} {inv}",
                chapbook,
            );

            expect(
                (await generateDiagnostics(script, index)).filter(
                    (d) => d.code === "variable-never-set",
                ),
            ).to.be.empty;
        });

        it("should find and rename a chained property", () => {
            const { index, tw, script } = build(
                "engine.state.set('player.hp', 1);\nengine.state.get('player').hp = 2;\n",
                "{player.hp}",
                chapbook,
            );
            const chained = script.positionAt(
                script.getText().lastIndexOf("hp"),
            );

            const refs = getReferencesToSymbolAt(
                tw.uri,
                tw.positionAt(tw.getText().indexOf("hp}")),
                index,
                true,
            );
            const renames = generateRenames(
                script.uri,
                chained,
                "health",
                index,
            ) as WorkspaceEdit;

            expect(refs?.filter((r) => r.uri === script.uri)).to.have.length(2);
            expect(
                TextDocument.applyEdits(
                    script,
                    renames.changes?.[script.uri] ?? [],
                ),
            ).to.equal(
                "engine.state.set('player.health', 1);\nengine.state.get('player').health = 2;\n",
            );
        });
    });

    describe("Object Literals Written to Story State", () => {
        it("should count a .js literal's keys as property writes", async () => {
            expect(
                await neverSetTexts(
                    "State.variables.player = {hp: 1};\n",
                    "<<print $player.hp + $player.hpp>>",
                ),
            ).to.eql(["hpp"]);
        });

        it("should count a .js literal's nested keys and make only an opaque key's path opaque", async () => {
            expect(
                await neverSetTexts(
                    "State.variables.player = {stats: {str: 1}, inv: fn()};\n",
                    "<<print $player.stats.str + $player.inv.x + $player.stats.x + $player.x>>",
                ),
            ).to.eql(["x", "x"]);
        });

        it("should check a .js literal's spread against its shape source", async () => {
            expect(
                await neverSetTexts(
                    "State.variables.base = {b: 1};\nState.variables.o = {...State.variables.base, a: 1};\n",
                    "<<print $o.a + $o.b + $o.c>>",
                ),
            ).to.eql(["c"]);
        });

        it("should count the keys of a literal a .js passes to setVar", async () => {
            expect(
                await neverSetTexts(
                    "State.setVar('$player', {hp: 1});\n",
                    "<<print $player.hp + $player.hpp>>",
                ),
            ).to.eql(["hpp"]);
        });

        it("should count a <<script>> literal's keys as property writes", async () => {
            expect(
                await neverSetTexts(
                    "",
                    "<<script>>State.variables.player = {hp: 1};<</script>><<print $player.hp + $player.hpp>>",
                ),
            ).to.eql(["hpp"]);
        });

        for (const method of ["set", "setDefault"]) {
            it(`should count the keys of a literal a Chapbook .js passes to engine.state.${method}`, async () => {
                const { index, tw } = build(
                    `engine.state.${method}('player', {hp: 1, stats: {str: 1}, inv: fn()});\n`,
                    "{player.hp} {player.stats.str} {player.inv.x} {player.hpp}",
                    { format: "Chapbook", formatVersion: "2.3.0" },
                );
                expect(
                    (await generateDiagnostics(tw, index))
                        .filter((d) => d.code === "variable-never-set")
                        .map((d) => tw.getText(d.range)),
                ).to.eql(["hpp"]);
            });
        }

        it("should count the keys of a literal a Chapbook [JavaScript] modifier passes to engine.state.set", async () => {
            const { index, tw } = build(
                "",
                "[JavaScript]\nengine.state.set('player', {hp: 1});\n[continue]\n{player.hp} {player.hpp}",
                { format: "Chapbook", formatVersion: "2.3.0" },
            );
            expect(
                (await generateDiagnostics(tw, index))
                    .filter((d) => d.code === "variable-never-set")
                    .map((d) => tw.getText(d.range)),
            ).to.eql(["hpp"]);
        });

        it("should include a .js literal's key in a property's references", () => {
            const { index, tw } = build(
                "State.variables.player = {hp: 1};\n",
                "<<print $player.hp>>",
            );

            const refs = getReferencesToSymbolAt(
                tw.uri,
                tw.positionAt(tw.getText().indexOf("hp")),
                index,
                true,
            );

            expect(refs?.map((r) => r.uri).sort()).to.eql([
                "file:///s.js",
                "file:///story.tw",
            ]);
        });

        it("should rename a .js literal's key along with the property", () => {
            const { index, tw, script } = build(
                "State.variables.player = {hp: 1};\n",
                "<<print $player.hp>>",
            );

            const edit = generateRenames(
                tw.uri,
                tw.positionAt(tw.getText().indexOf("hp")),
                "health",
                index,
            ) as WorkspaceEdit;

            expect(
                TextDocument.applyEdits(
                    script,
                    edit.changes?.[script.uri] ?? [],
                ),
            ).to.equal("State.variables.player = {health: 1};\n");
        });

        it("should count a <<run>> literal's keys as property writes", async () => {
            expect(
                await neverSetTexts(
                    "",
                    "<<run State.variables.player = {hp: 1, stats: {str: 1}, inv: JSON.parse('{}')}>>" +
                        "<<print $player.hp + $player.stats.str + $player.inv.x + $player.hpp>>",
                ),
            ).to.eql(["hpp"]);
        });
    });

    describe("Built-in Methods", () => {
        const formats = {
            SugarCube: {
                formatVersion: "2.37.3",
                set: "<<set $x to [1]>>",
                use: (code: string) => `<<run $${code}>>`,
            },
            Chapbook: {
                formatVersion: "2.3.0",
                set: "x: [1]\n--\n",
                use: (code: string) => `{${code}}`,
            },
        };
        type Format = keyof typeof formats;

        const jsMethods = `
            at copyWithin fill findLast findLastIndex flatMap reduceRight
            toReversed toSorted toSpliced with
            charCodeAt codePointAt isWellFormed localeCompare match matchAll
            normalize replaceAll search substr substring toLocaleLowerCase
            toLocaleUpperCase toWellFormed trimEnd trimLeft trimRight trimStart
            toExponential toFixed toPrecision
            getDate getDay getFullYear getHours getMilliseconds getMinutes
            getMonth getSeconds getTime getTimezoneOffset getUTCDate getUTCDay
            getUTCFullYear getUTCHours getUTCMilliseconds getUTCMinutes
            getUTCMonth getUTCSeconds
            setDate setFullYear setHours setMilliseconds setMinutes setMonth
            setSeconds setTime setUTCDate setUTCFullYear setUTCHours
            setUTCMilliseconds setUTCMinutes setUTCMonth setUTCSeconds
            toDateString toISOString toJSON toLocaleDateString toLocaleString
            toLocaleTimeString toTimeString toUTCString
            exec test
            difference intersection isDisjointFrom isSubsetOf isSupersetOf
            symmetricDifference union
            apply bind call
            isPrototypeOf propertyIsEnumerable
        `
            .trim()
            .split(/\s+/);
        const sugarCubeMethods = `
            concatUnique count countWith deleteAll deleteAt deleteFirst
            deleteLast deleteWith first includesAll includesAny last pluck
            pluckMany pushUnique random randomMany shuffle toShuffled toUnique
            unshiftUnique
            splitOrEmpty toLocaleUpperFirst toUpperFirst
            clamp
            partial
        `
            .trim()
            .split(/\s+/);

        for (const [format, desc, methods, warns] of [
            ["SugarCube", "JavaScript's", jsMethods, false],
            ["Chapbook", "JavaScript's", jsMethods, false],
            ["SugarCube", "SugarCube's", sugarCubeMethods, false],
            ["Chapbook", "SugarCube's", sugarCubeMethods, true],
        ] as [Format, string, string[], boolean][]) {
            it(`should ${warns ? "" : "not "}warn on calls to ${desc} methods in ${format}`, async () => {
                const { formatVersion, set, use } = formats[format];

                const result = await neverSetTexts(
                    "",
                    set + methods.map((name) => use(`x.${name}()`)).join(" "),
                    { format, formatVersion },
                );

                expect(result).to.eql(warns ? methods : []);
            });
        }

        for (const [desc, uses, expected] of [
            [
                "a method called through an alias",
                "<<run const l = $x; l.first(); l.at(0)>>",
                [],
            ],
            [
                "a method called on a property",
                "<<set $x.bag to [1]>><<run $x.bag.first()>>",
                [],
            ],
            ["an unknown method", "<<run $x.nope()>>", ["nope"]],
            [
                "uncalled methods",
                "<<print $x.first + $x.map + $x.at>>",
                ["first", "map", "at"],
            ],
            [
                "destructured methods",
                "<<run const { map, first } = $x>>",
                ["map", "first"],
            ],
        ] as [string, string, string[]][]) {
            it(`should ${expected.length ? "" : "not "}warn on ${desc} in SugarCube`, async () => {
                const { formatVersion, set } = formats.SugarCube;

                const result = await neverSetTexts("", set + uses, {
                    formatVersion,
                });

                expect(result).to.eql(expected);
            });
        }
    });

    describe("Opaque Assignments", () => {
        describe("SugarCube", () => {
            async function sugarCubeNeverSetCodes(js: string) {
                const { index, tw } = build(js, "<<print $r.isError>>");
                return (await generateDiagnostics(tw, index))
                    .map((d) => d.code)
                    .filter((c) => c === "variable-never-set");
            }

            it("should not warn in a .tw on a property of a value a .js set from a call", async () => {
                expect(
                    await sugarCubeNeverSetCodes("State.variables.r = fn();\n"),
                ).to.eql([]);
            });

            it("should still warn in a .tw on a property of a known-shape value a .js set", async () => {
                expect(
                    await sugarCubeNeverSetCodes("State.variables.r = 5;\n"),
                ).to.eql(["variable-never-set"]);
            });
        });

        describe("Chapbook", () => {
            async function chapbookNeverSetCodes(
                js: string,
                role: ScriptFileRole,
            ) {
                const { index, tw } = build(js, "{r.isError}", {
                    format: "Chapbook",
                    formatVersion: "2.3.0",
                    role,
                });
                return (await generateDiagnostics(tw, index))
                    .map((d) => d.code)
                    .filter((c) => c === "variable-never-set");
            }

            for (const role of ["story-script", "included-script"] as const) {
                it(`should not warn in a .tw on a property of a value a ${role} file set from a call`, async () => {
                    expect(
                        await chapbookNeverSetCodes(
                            "engine.state.set('r', fn());\n",
                            role,
                        ),
                    ).to.eql([]);
                });
            }

            it("should still warn in a .tw on a property of a known-shape value a .js set", async () => {
                expect(
                    await chapbookNeverSetCodes(
                        "engine.state.set('r', 5);\n",
                        "story-script",
                    ),
                ).to.eql(["variable-never-set"]);
            });
        });
    });

    describe("object literal writes in SugarCube", () => {
        it("should count a literal's keys assigned to a sigiled variable in TwineScript", async () => {
            expect(
                await neverSetTexts(
                    "",
                    "<<set $inv to {}>><<run Object.assign($inv, { sword: 1, bag: { gem: 1 } })>><<print $inv.sword + $inv.bag.gem + $inv.typo>>",
                ),
            ).to.eql(["typo"]);
        });

        for (const target of ["State.variables.inv", "setup.inv"]) {
            const read = target.startsWith("setup") ? "setup.inv" : "$inv";
            it(`should count a literal's keys assigned to ${target} in TwineScript`, async () => {
                expect(
                    await neverSetTexts(
                        "",
                        `<<set ${read} to {}>><<run Object.assign(${target}, { sword: 1 })>><<print ${read}.sword + ${read}.typo>>`,
                    ),
                ).to.eql(["typo"]);
            });
        }

        for (const target of ["State.variables.inv", "variables().inv"]) {
            it(`should count a .js literal's keys assigned to ${target}`, async () => {
                expect(
                    await neverSetTexts(
                        `State.variables.inv = {};\nObject.assign(${target}, { sword: 1 }, { bag: { gem: 1 } });\n`,
                        "<<print $inv.sword + $inv.bag.gem + $inv.typo>>",
                    ),
                ).to.eql(["typo"]);
            });
        }

        it("should count a literal's keys assigned in a script passage", async () => {
            expect(
                await neverSetTexts(
                    "",
                    "<<print $inv.sword + $inv.typo>>\n\n:: Init [script]\nState.variables.inv = {};\nObject.assign(State.variables.inv, { sword: 1 });",
                ),
            ).to.eql(["typo"]);
        });

        it("should count a .js literal's keys assigned through a state-root alias", async () => {
            expect(
                await neverSetTexts(
                    "const v = State.variables;\nv.inv = {};\nObject.assign(v.inv, { sword: 1 });\n",
                    "<<print $inv.sword + $inv.typo>>",
                ),
            ).to.eql(["typo"]);
        });

        for (const [desc, js, passageText, expected] of [
            [
                "a literal assigned to State.variables in a .js",
                "Object.assign(State.variables, { gold: 1 }, { 'hp': 2 });\n",
                "<<print $gold + $hp + $typo>>",
                "$typo",
            ],
            [
                "a literal assigned to State.variables in <<script>>",
                "",
                "<<script>>Object.assign(State.variables, { gold: 1 });<</script>><<print $gold + $typo>>",
                "$typo",
            ],
            [
                "a literal assigned to State.variables in <<run>>",
                "",
                "<<run Object.assign(State.variables, { gold: 1 })>><<print $gold + $typo>>",
                "$typo",
            ],
            [
                "a literal assigned to variables()",
                "Object.assign(variables(), { gold: 1 });\n",
                "<<print $gold + $typo>>",
                "$typo",
            ],
            [
                "a literal assigned to a state-root alias",
                "const v = State.variables;\nObject.assign(v, { gold: 1 });\n",
                "<<print $gold + $typo>>",
                "$typo",
            ],
            [
                "a write to State.active.variables in a .js",
                "State.active.variables.gold = 1;\n",
                "<<print $gold + $typo>>",
                "$typo",
            ],
            [
                "a write to State.active.variables in <<script>>",
                "",
                "<<script>>State.active.variables.gold = 1;<</script>><<print $gold + $typo>>",
                "$typo",
            ],
            [
                "a write to State.active.variables in <<run>>",
                "",
                "<<run State.active.variables.gold = 1>><<print $gold + $typo>>",
                "$typo",
            ],
            [
                "a literal assigned to State.active.variables",
                "Object.assign(State.active.variables, { gold: 1 });\n",
                "<<print $gold + $typo>>",
                "$typo",
            ],
            [
                "a literal assigned to State.temporary",
                "Object.assign(State.temporary, { gold: 1 });\n",
                "<<print _gold + _typo>>",
                "_typo",
            ],
            [
                "a nested literal assigned to State.variables",
                "Object.assign(State.variables, { inv: { sword: 1 } });\n",
                "<<print $inv.sword + $inv.typo>>",
                "typo",
            ],
            [
                "a member write through State.getVar",
                "State.variables.inv = {};\nState.getVar('$inv').sword = 1;\n",
                "<<print $inv.sword + $inv.typo>>",
                "typo",
            ],
            [
                "a literal written to a member through State.getVar",
                "State.variables.inv = {};\nState.getVar('$inv').bag = { gem: 1 };\n",
                "<<print $inv.bag.gem + $inv.bag.typo>>",
                "typo",
            ],
            ...[
                "const p = State.variables.player; p.hp = 1;",
                "const p = variables().player; p.hp = 1;",
                "const p = State.getVar('$player'); p.hp = 1;",
                "const { player } = State.variables; player.hp = 1;",
                "const p = State.variables.player; Object.assign(p, { hp: 1 });",
            ].flatMap((code) => {
                const set = '<<set $player to {name: "x"}>>';
                const print = "<<print $player.hp + $player.typo>>";
                return [
                    [`${code} in a .js`, code, set + print],
                    [
                        `${code} in a script passage`,
                        "",
                        `${set}${print}\n\n:: Init [script]\n${code}`,
                    ],
                    [
                        `${code} in <<script>>`,
                        "",
                        `${set}<<script>>${code}<</script>>${print}`,
                    ],
                    [`${code} in <<run>>`, "", `${set}<<run ${code}>>${print}`],
                ].map((row) => [...row, "typo"]);
            }),
            [
                "an alias of a sigiled variable in <<run>>",
                "",
                '<<set $player to {name: "x"}>><<run const p = $player; p.hp = 1>><<print $player.hp + $player.typo>>',
                "typo",
            ],
            [
                "Object.assign to an alias of a sigiled variable in <<run>>",
                "",
                '<<set $player to {name: "x"}>><<run const p = $player; Object.assign(p, { hp: 1 })>><<print $player.hp + $player.typo>>',
                "typo",
            ],
            [
                "a copy of an alias in <<run>>",
                "",
                "<<set $player to {hp: 1}>><<run const p = $player; $foe = p>><<print $foe.hp + $foe.typo>>",
                "typo",
            ],
            [
                "an alias of a setup property in a .js",
                "setup.shop = {};\nconst s = setup.shop; s.hp = 1;\n",
                "<<print setup.shop.hp + setup.shop.typo>>",
                "typo",
            ],
            [
                "an alias of a setup property in <<run>>",
                "",
                "<<set setup.shop to {}>><<run const s = setup.shop; s.hp = 1;>><<print setup.shop.hp + setup.shop.typo>>",
                "typo",
            ],
            [
                "a member write through State.getVar in <<run>>",
                "",
                "<<set $inv to {}>><<run State.getVar('$inv').sword = 1>><<print $inv.sword + $inv.typo>>",
                "typo",
            ],
            [
                "a literal after ||",
                "",
                "<<set $inv to $inv || {gold: 1}>><<print $inv.gold + $inv.typo>>",
                "typo",
            ],
            [
                "a literal after ??",
                "",
                "<<set $inv to $inv ?? {gold: 1}>><<print $inv.gold + $inv.typo>>",
                "typo",
            ],
            [
                "a literal after ??=",
                "",
                "<<set $inv ??= {gold: 1}>><<print $inv.gold + $inv.typo>>",
                "typo",
            ],
            [
                "a literal in either branch of a conditional",
                "",
                "<<set $c to 1, $inv to $c ? {gold: 1} : {hp: 2}>><<print $inv.gold + $inv.hp + $inv.typo>>",
                "typo",
            ],
            [
                "a nested key's conditional literal",
                "",
                "<<set $c to 1, $inv to {a: $c ? {gold: 1} : {}}>><<print $inv.a.gold + $inv.a.typo>>",
                "typo",
            ],
            [
                "a conditional literal in a .js",
                "State.variables.inv = c ? {gold: 1} : {};\n",
                "<<print $inv.gold + $inv.typo>>",
                "typo",
            ],
            [
                "a conditional literal passed to State.setVar",
                "State.setVar('$inv', c ? {gold: 1} : {});\n",
                "<<print $inv.gold + $inv.typo>>",
                "typo",
            ],
            [
                "a conditional literal assigned to a member through State.getVar",
                "State.variables.inv = {};\nState.getVar('$inv').bag = c ? {gold: 1} : {};\n",
                "<<print $inv.bag.gold + $inv.bag.typo>>",
                "typo",
            ],
            [
                "a conditional Object.assign source in <<run>>",
                "",
                "<<set $c to 1, $inv to {}>><<run Object.assign($inv, $c ? {gold: 1} : {})>><<print $inv.gold + $inv.typo>>",
                "typo",
            ],
            [
                "a conditional Object.assign source in a .js",
                "State.variables.inv = {};\nObject.assign(State.variables.inv, c ? {gold: 1} : {});\n",
                "<<print $inv.gold + $inv.typo>>",
                "typo",
            ],
            [
                "an unknown Object.assign source in <<run>>",
                "",
                "<<set $inv to {}, $o to {}>><<run Object.assign($inv, someFn())>><<print $inv.gold + $o.typo>>",
                "typo",
            ],
            [
                "an unknown Object.assign source in a .js",
                "State.variables.inv = {};\nState.variables.o = {};\nObject.assign(State.variables.inv, {hp: 1}, data);\n",
                "<<print $inv.gold + $o.typo>>",
                "typo",
            ],
            [
                "a spread argument to Object.assign",
                "",
                "<<set $inv to {}, $o to {}>><<run Object.assign($inv, ...$list)>><<set $list to []>><<print $inv.gold + $o.typo>>",
                "typo",
            ],
            [
                "an unknown Object.assign source for a nested target",
                "",
                "<<set $inv to {bag: {}}>><<run Object.assign($inv.bag, someFn())>><<print $inv.bag.gem + $inv.typo>>",
                "typo",
            ],
            [
                "an unknown Object.assign source for a State.getVar target",
                "State.variables.inv = {bag: {}};\nObject.assign(State.getVar('$inv').bag, data);\n",
                "<<print $inv.bag.gem + $inv.typo>>",
                "typo",
            ],
            [
                "a story variable Object.assign source in <<run>>",
                "",
                "<<set $inv to {}, $base to {gold: 1}>><<run Object.assign($inv, $base)>><<print $inv.gold + $inv.typo>>",
                "typo",
            ],
            [
                "a story variable Object.assign source in a .js",
                "State.variables.inv = {};\nObject.assign(State.variables.inv, State.variables.base);\n",
                "<<set $base to {gold: 1}>><<print $inv.gold + $inv.typo>>",
                "typo",
            ],
            [
                "a spread in a literal Object.assign source",
                "",
                "<<set $inv to {}, $base to {gold: 1}>><<run Object.assign($inv, {...$base, hp: 1})>><<print $inv.gold + $inv.hp + $inv.typo>>",
                "typo",
            ],
            [
                "a story variable Object.assign source for setup in <<run>>",
                "",
                "<<set $base to {gold: 1}>><<run Object.assign(setup, $base)>><<print setup.gold + setup.typo>>",
                "typo",
            ],
            [
                "an unknown Object.assign source for a setting",
                "settings.inv = {};\nObject.assign(settings.inv, data);\n",
                "<<print settings.inv.gold + settings.typo>>",
                "typo",
            ],
            [
                "an unknown Object.assign source for a variable that's never set",
                "Object.assign(State.variables.inv, data);\n",
                "<<print $inv.gold>>",
                "$inv",
            ],
            [
                "an Object.assign source after && to State.variables",
                "State.variables.inv = {};\nObject.assign(State.variables, c && {inv: c ? {gold: 1} : {}});\n",
                "<<print $inv.gold + $inv.typo>>",
                "typo",
            ],
            [
                "a literal after || assigned to setup",
                "setup.inv = setup.inv || {gold: 1};\n",
                "<<print setup.inv.gold + setup.inv.typo>>",
                "typo",
            ],
            [
                "a literal after || assigned to setup in <<run>>",
                "",
                "<<run setup.inv = setup.inv || {gold: 1}>><<print setup.inv.gold + setup.inv.typo>>",
                "typo",
            ],
            [
                "a conditional literal assigned to a setting",
                "settings.inv = c ? {gold: 1} : {};\n",
                "<<print settings.inv.gold + settings.inv.typo>>",
                "typo",
            ],
            [
                "a conditional literal passed to Setting.setValue",
                "Setting.setValue('inv', c ? {gold: 1} : {});\n",
                "<<print settings.inv.gold + settings.inv.typo>>",
                "typo",
            ],
        ]) {
            it(`should count only what's set by ${desc}`, async () => {
                expect(await neverSetTexts(js, passageText)).to.eql([expected]);
            });
        }

        for (const [desc, js, passageText] of [
            [
                "a TwineScript copy of a variable without the property",
                "",
                "<<set $inv to {}, _data to {}>><<run Object.assign($inv, _data)>><<print $inv.sword>>",
            ],
            [
                "a variable assigned to itself",
                "State.variables.inv = {};\nObject.assign(State.variables.inv, State.variables.inv);\n",
                "<<run Object.assign($inv, $inv)>><<print $inv.sword>>",
            ],
            [
                "a variable assigned to itself through a state root in <<run>>",
                "",
                "<<set $inv to {}>><<run Object.assign($inv, State.variables.inv); Object.assign(State.getVar('$inv'), $inv)>><<print $inv.sword>>",
            ],
            [
                "a variable defaulted to itself through a state root in <<set>>",
                "",
                "<<set $inv to State.variables.inv || {}>><<print $inv.sword>>",
            ],
            [
                "a non-literal source assigned to State.variables in <<run>>",
                "",
                "<<set $inv to {}>><<run Object.assign(State.variables, fn())>><<print $inv.sword>>",
            ],
            [
                "a non-literal source assigned to a bare name in <<run>>",
                "",
                "<<set $inv to {}>><<run Object.assign(inv, fn())>><<print $inv.sword>>",
            ],
            [
                "a shadowed Object in a .js",
                "const Object = { assign() {} };\nState.variables.inv = {};\nObject.assign(State.variables.inv, { sword: 1 });\n",
                "<<print $inv.sword>>",
            ],
            [
                "a shadowed Object in TwineScript",
                "",
                "<<set $inv to {}, _o to {}>><<run (Object => Object.assign($inv, { sword: 1 }))(_o)>><<print $inv.sword>>",
            ],
            [
                "a non-literal source assigned to State.variables",
                "State.variables.inv = {};\nObject.assign(State.variables, data);\n",
                "<<print $inv.sword>>",
            ],
            [
                "a shadowed Object assigning to State.variables",
                "const Object = { assign() {} };\nState.variables.inv = {};\nObject.assign(State.variables, { inv: { sword: 1 } });\n",
                "<<print $inv.sword>>",
            ],
            [
                "a read through State.getVar",
                "State.variables.inv = {};\nState.getVar('$inv').sword;\n",
                "<<print $inv.sword>>",
            ],
        ]) {
            it(`should still warn after ${desc}`, async () => {
                expect(await neverSetTexts(js, passageText)).to.eql(["sword"]);
            });
        }

        for (const [format, passageText, at, expected] of [
            [
                "SugarCube",
                "<<run Object.assign($inv, fn())>>",
                "$inv",
                ["$inv"],
            ],
            ["SugarCube", "<<run Object.assign(setup, fn())>>", "setup", []],
            ["Chapbook", "x: Object.assign(inv, y)\n--\n", "inv", ["inv"]],
        ] as const) {
            it(`should find ${expected.length} reference(s) from the target in ${passageText}`, () => {
                const { index, tw } = build("", passageText, {
                    format,
                    formatVersion: format === "Chapbook" ? "2.3.0" : "2.36.1",
                });

                const refs = getReferencesToSymbolAt(
                    tw.uri,
                    tw.positionAt(tw.getText().indexOf(at)),
                    index,
                    true,
                );

                expect((refs ?? []).map((r) => tw.getText(r.range))).to.eql(
                    expected,
                );
            });
        }

        for (const [format, passageText] of [
            [
                "SugarCube",
                "<<set $base to {gold: 1}>><<run Object.assign($inv, $base)>><<print $inv.|>>",
            ],
            [
                "Chapbook",
                "base: {gold: 1}\nx: Object.assign(inv, base)\n--\n{inv.|}",
            ],
        ] as const) {
            it(`should offer an Object.assign source's properties on its target in ${format}`, async () => {
                const { index, tw } = build("", passageText.replace("|", ""), {
                    format,
                    formatVersion: format === "Chapbook" ? "2.3.0" : "2.36.1",
                });

                const completions = await generateCompletions(
                    tw,
                    tw.positionAt(tw.getText().lastIndexOf("inv.") + 4),
                    index,
                    true,
                );

                expect(completions?.items.map((i) => i.label)).to.include(
                    "gold",
                );
            });
        }

        for (const [from, to, before, after] of [
            // Properties
            [
                "sword",
                "blade",
                "Object.assign(State.variables.inv, { sword: 1 });",
                "Object.assign(State.variables.inv, { blade: 1 });",
            ],
            [
                "sword",
                "blade",
                "Object.assign(State.variables, { inv: { sword: 1 } });",
                "Object.assign(State.variables, { inv: { blade: 1 } });",
            ],
            [
                "sword",
                "blade",
                "Object.assign(State.variables, { inv: { sword } });",
                "Object.assign(State.variables, { inv: { blade: sword } });",
            ],
            [
                "sword",
                "blade",
                "Object.assign(State.getVar('$inv'), { sword }, { 'sword': 2 });",
                "Object.assign(State.getVar('$inv'), { blade: sword }, { 'blade': 2 });",
            ],
            [
                "sword",
                "blade",
                "State.getVar('$inv').sword = 1; f(State.getVar('$inv')['sword']);",
                "State.getVar('$inv').blade = 1; f(State.getVar('$inv')['blade']);",
            ],
            [
                "sword",
                "blade",
                "State.variables.inv = f() ? { sword } : { 'sword': 2 } ?? { sword: 3 };",
                "State.variables.inv = f() ? { blade: sword } : { 'blade': 2 } ?? { blade: 3 };",
            ],
            // Variables
            [
                "$gold",
                "$coins",
                "Object.assign(State.variables, { gold: 1 }, { 'gold': 2 });",
                "Object.assign(State.variables, { coins: 1 }, { 'coins': 2 });",
            ],
            [
                "$gold",
                "$coins",
                "Object.assign(State.variables, f() ? { gold } : { 'gold': 2 });",
                "Object.assign(State.variables, f() ? { coins: gold } : { 'coins': 2 });",
            ],
            [
                "$gold",
                "$coins",
                "const gold = 5; Object.assign(State.variables, { gold });",
                "const gold = 5; Object.assign(State.variables, { coins: gold });",
            ],
        ]) {
            const read = from === "sword" ? "$inv.sword" : from;
            // Number of the code's keys and members that name the symbol
            const written = after.split(to.replace("$", "")).length - 1;

            for (const [where, js, passageText, renamed] of [
                ["a .js", before, `<<print ${read}>>`, after],
                [
                    "<<script>>",
                    "",
                    `<<print ${read}>><<script>>${before}<</script>>`,
                    `<<print ${read.replace(from, to)}>><<script>>${after}<</script>>`,
                ],
                [
                    "<<run>>",
                    "",
                    `<<print ${read}>><<run ${before}>>`,
                    `<<print ${read.replace(from, to)}>><<run ${after}>>`,
                ],
            ]) {
                it(`should find and rename ${from} in ${where} with ${before}`, () => {
                    const { index, tw, script } = build(js, passageText);
                    const code = js ? script : tw;
                    const at = tw.positionAt(tw.getText().indexOf(from));

                    const refs = getReferencesToSymbolAt(
                        tw.uri,
                        at,
                        index,
                        true,
                    );
                    const renames = generateRenames(
                        tw.uri,
                        at,
                        to,
                        index,
                    ) as WorkspaceEdit;

                    expect(refs).to.have.length(written + 1);
                    expect(
                        TextDocument.applyEdits(
                            code,
                            renames.changes?.[code.uri] ?? [],
                        ),
                    ).to.equal(
                        code
                            .getText()
                            .replace(js || passageText, () => renamed),
                    );
                });
            }
        }

        it("should rename from a shorthand key in <<script>>", () => {
            const { index, tw } = build(
                "",
                "<<print $gold + $inv.sword>><<script>>Object.assign(State.variables, { gold, inv: { sword } });<</script>>",
            );
            const rename = (key: string, newName: string) => {
                const edit = generateRenames(
                    tw.uri,
                    tw.positionAt(tw.getText().indexOf(key) + 2),
                    newName,
                    index,
                ) as WorkspaceEdit;
                return TextDocument.applyEdits(
                    tw,
                    edit.changes?.[tw.uri] ?? [],
                );
            };

            expect(rename("{ gold", "coins")).to.include(
                "<<print $coins + $inv.sword>><<script>>Object.assign(State.variables, { coins: gold, inv: { sword } });",
            );
            expect(rename("{ sword", "blade")).to.include(
                "<<print $gold + $inv.blade>><<script>>Object.assign(State.variables, { gold, inv: { blade: sword } });",
            );
        });

        it("should rename only a sigiled name that's a shorthand value", () => {
            // It's a mistake, as SugarCube turns `$gold` into `State.variables.gold`
            const { index, tw } = build(
                "",
                "<<set $gold to 1>><<set $x to { $gold }>>",
            );

            const edit = generateRenames(
                tw.uri,
                tw.positionAt(tw.getText().indexOf("$gold")),
                "$coins",
                index,
            ) as WorkspaceEdit;

            expect(
                TextDocument.applyEdits(tw, edit.changes?.[tw.uri] ?? []),
            ).to.include("<<set $coins to 1>><<set $x to { $coins }>>");
        });

        describe("object literal writes in Chapbook", () => {
            const chapbook = { format: "Chapbook", formatVersion: "2.3.0" };

            it("should count a .js literal's keys assigned to engine.state.get", async () => {
                expect(
                    await neverSetTexts(
                        "engine.state.set('inv', {});\nObject.assign(engine.state.get('inv'), { sword: 1 });\n",
                        "{inv.sword} {inv.typo}",
                        chapbook,
                    ),
                ).to.eql(["typo"]);
            });

            it("should not count a .js literal's keys assigned to a bare name", async () => {
                expect(
                    await neverSetTexts(
                        "engine.state.set('inv', {});\nObject.assign(inv, { sword: 1 });\n",
                        "{inv.sword}",
                        chapbook,
                    ),
                ).to.eql(["sword"]);
            });

            for (const [desc, js, passageText] of [
                [
                    "a vars-section Object.assign to a bare name",
                    "",
                    "inv: {}\nx: Object.assign(inv, { sword: 1 })\n--\n{inv.sword} {inv.typo}",
                ],
                [
                    "a vars-section literal after ||",
                    "",
                    "inv: inv || {sword: 1}\n--\n{inv.sword} {inv.typo}",
                ],
                [
                    "a vars-section conditional literal",
                    "",
                    "c: true\ninv: c ? {sword: 1} : {}\n--\n{inv.sword} {inv.typo}",
                ],
                [
                    "a conditional literal passed to engine.state.set",
                    "engine.state.set('inv', c ? {sword: 1} : {});\n",
                    "{inv.sword} {inv.typo}",
                ],
                [
                    "an unknown Object.assign source in a vars section",
                    "",
                    "inv: {}\no: {}\nx: Object.assign(inv, JSON.parse('{}'))\n--\n{inv.sword} {o.typo}",
                ],
                [
                    "an unknown Object.assign source in a .js",
                    "engine.state.set('inv', {bag: {}});\nObject.assign(engine.state.get('inv').bag, data);\n",
                    "{inv.bag.gem} {inv.typo}",
                ],
                [
                    "a story variable Object.assign source in a vars section",
                    "",
                    "inv: {}\nbase: {sword: 1}\nx: Object.assign(inv, base)\n--\n{inv.sword} {inv.typo}",
                ],
                [
                    "a story variable Object.assign source in a .js",
                    "engine.state.set('inv', {});\nengine.state.set('base', {sword: 1});\nObject.assign(engine.state.get('inv'), engine.state.get('base'));\n",
                    "{inv.sword} {inv.typo}",
                ],
                [
                    "a conditional Object.assign source in a .js",
                    "engine.state.set('inv', {});\nObject.assign(engine.state.get('inv'), c ? {sword: 1} : {});\n",
                    "{inv.sword} {inv.typo}",
                ],
            ]) {
                it(`should count only what's set by ${desc}`, async () => {
                    expect(
                        await neverSetTexts(js, passageText, chapbook),
                    ).to.eql(["typo"]);
                });
            }

            it("should find and rename a key in every branch of a vars-section value", () => {
                const passageText =
                    "c: true\ninv: c ? {sword: 1} : {'sword': 2}\n--\n{inv.sword}";
                const { index, tw } = build("", passageText, chapbook);
                const at = tw.positionAt(tw.getText().indexOf("sword"));

                const refs = getReferencesToSymbolAt(tw.uri, at, index, true);
                const edit = generateRenames(
                    tw.uri,
                    at,
                    "blade",
                    index,
                ) as WorkspaceEdit;

                expect(refs).to.have.length(3);
                expect(
                    TextDocument.applyEdits(tw, edit.changes?.[tw.uri] ?? []),
                ).to.equal(tw.getText().replaceAll("sword", "blade"));
            });

            for (const [newName, js] of [
                ["class", "engine.state.set('inv', { sword });\n"],
                ["window", "engine.state.set('inv', { sword });\n"],
                [
                    "blade",
                    "const blade = 2;\nengine.state.set('inv', { sword });\n",
                ],
            ]) {
                it(`should refuse to rename a variable to ${newName} when it's a set literal's shorthand value in a .js`, () => {
                    const { index, tw } = build(
                        js,
                        "sword: 1\n--\n{sword}",
                        chapbook,
                    );

                    const result = generateRenames(
                        tw.uri,
                        tw.positionAt(tw.getText().indexOf("sword")),
                        newName,
                        index,
                    );

                    expect(result).to.be.instanceOf(ResponseError);
                });
            }

            // Each row is [what, .js, passage, renamed .js, renamed passage],
            // where `sword` becomes `blade` and `^` marks where the rename starts
            for (const [desc, js, passageText, jsAfter, passageAfter] of [
                // Properties
                [
                    "a property from its read, with a shorthand key in a vars section",
                    "",
                    "sword: 1\ninv: { sword }\n--\n{inv.^sword}",
                    "",
                    "sword: 1\ninv: { blade: sword }\n--\n{inv.blade}",
                ],
                [
                    "a property from its quoted key, with plain and shorthand keys in branches",
                    "",
                    "c: 1\ninv: c ? { '^sword': 1 } : c ? { sword: 2 } : { a: 1, sword }\n--\n{inv.sword}",
                    "",
                    "c: 1\ninv: c ? { 'blade': 1 } : c ? { blade: 2 } : { a: 1, blade: sword }\n--\n{inv.blade}",
                ],
                [
                    "a property from its read, with a shorthand key in a modifier",
                    "",
                    "inv: {}\n--\n{inv.^sword}\n\n[if Object.assign(inv, { sword })]\nHi",
                    "",
                    "inv: {}\n--\n{inv.blade}\n\n[if Object.assign(inv, { blade: sword })]\nHi",
                ],
                [
                    "a property from its read, with a shorthand key in a [JavaScript] block",
                    "",
                    "{inv.^sword}\n\n[JavaScript]\nengine.state.set('inv', { sword });\n",
                    "",
                    "{inv.blade}\n\n[JavaScript]\nengine.state.set('inv', { blade: sword });\n",
                ],
                [
                    "a property from its read, with a shorthand key in a .js",
                    "engine.state.set('inv', { sword });\n",
                    "{inv.^sword}",
                    "engine.state.set('inv', { blade: sword });\n",
                    "{inv.blade}",
                ],
                [
                    "a property from its shorthand key in a .js",
                    "const sword = 1;\nengine.state.set('inv', { ^sword });\n",
                    "{inv.sword}",
                    "const sword = 1;\nengine.state.set('inv', { blade: sword });\n",
                    "{inv.blade}",
                ],
                [
                    "a property next to a variable that's also a shorthand key",
                    "",
                    "sword: 1\ninv: { sword: { sword } }\n--\n{inv.sword.^sword}",
                    "",
                    "sword: 1\ninv: { sword: { blade: sword } }\n--\n{inv.sword.blade}",
                ],
                // Variables
                [
                    "a variable that's a shorthand value in a vars section",
                    "",
                    "^sword: 1\ninv: { sword }\n--\n{inv.sword}",
                    "",
                    "blade: 1\ninv: { sword: blade }\n--\n{inv.sword}",
                ],
                [
                    "a variable from its shorthand value in a vars section",
                    "",
                    "sword: 1\ninv: { ^sword, a: sword, b: { sword: sword } }\n--\n{sword}",
                    "",
                    "blade: 1\ninv: { sword: blade, a: blade, b: { sword: blade } }\n--\n{blade}",
                ],
                [
                    "a variable that's a shorthand value in a modifier, and is an insert in spaced braces",
                    "",
                    "^sword: 1\ninv: {}\n--\n{ sword }\n\n[if Object.assign(inv, { sword })]\nHi",
                    "",
                    "blade: 1\ninv: {}\n--\n{ blade }\n\n[if Object.assign(inv, { sword: blade })]\nHi",
                ],
                [
                    "a variable that's a shorthand value in a [JavaScript] block",
                    "",
                    "^sword: 1\n--\n[JavaScript]\nengine.state.set('inv', { sword }); f({ sword });\n",
                    "",
                    "blade: 1\n--\n[JavaScript]\nengine.state.set('inv', { sword: blade }); f({ sword: blade });\n",
                ],
                [
                    "a variable that's a shorthand value or destructuring target in a .js",
                    "f({ sword }, { a: sword });\n({ sword } = o);\n({ sword = sword } = o);\n",
                    "^sword: 1\n--\n{sword}",
                    "f({ sword: blade }, { a: blade });\n({ sword: blade } = o);\n({ sword: blade = blade } = o);\n",
                    "blade: 1\n--\n{blade}",
                ],
            ]) {
                it(`should rename ${desc}`, () => {
                    const { index, tw, script } = build(
                        js.replace("^", ""),
                        passageText.replace("^", ""),
                        chapbook,
                    );
                    const expected = build(jsAfter, passageAfter, chapbook);
                    const [doc, start] = js.includes("^")
                        ? [script, js.indexOf("^")]
                        : [
                              tw,
                              tw.getText().indexOf(":: Start\n") +
                                  ":: Start\n".length +
                                  passageText.indexOf("^"),
                          ];

                    const edit = generateRenames(
                        doc.uri,
                        doc.positionAt(start),
                        "blade",
                        index,
                    ) as WorkspaceEdit;

                    const applied = (d: TextDocument) =>
                        TextDocument.applyEdits(d, edit.changes?.[d.uri] ?? []);
                    expect(applied(script)).to.equal(jsAfter);
                    expect(applied(tw)).to.equal(expected.tw.getText());
                });
            }
        });
    });

    describe("SugarCube setup Object Properties", () => {
        it("should count a .js write to a setup property and still warn on a typo", async () => {
            expect(
                await neverSetTexts(
                    "setup.maxHp = 10;\n",
                    "<<print setup.maxHp + setup.maxHP>>",
                ),
            ).to.eql(["maxHP"]);
        });

        it("should count a setup property written in an included script", async () => {
            expect(
                await neverSetTexts(
                    "setup.maxHp = 10;\n",
                    "<<print setup.maxHp>>",
                    { role: "included-script" },
                ),
            ).to.eql([]);
        });

        for (const [desc, passageText] of [
            [
                "a script passage",
                "<<print setup.maxHp>>\n\n:: Init [script]\nsetup.maxHp = 10;",
            ],
            [
                "a <<script>> block",
                "<<script>>setup.maxHp = 10;<</script>><<print setup.maxHp>>",
            ],
        ]) {
            it(`should count a setup property written in ${desc}`, async () => {
                expect(await neverSetTexts("", passageText)).to.eql([]);
            });
        }

        it("should count a .js object literal's keys as setup property writes", async () => {
            expect(
                await neverSetTexts(
                    "setup.items = { sword: { damage: 1 } };\n",
                    "<<print setup.items.sword.damage + setup.items.shield>>",
                ),
            ).to.eql(["shield"]);
        });

        it("should count the keys of a literal Object.assign copies into setup", async () => {
            expect(
                await neverSetTexts(
                    "Object.assign(setup, { maxHp: 10, items: { sword: 1 } });\nObject.assign(setup.items, { shield: 2 });\n",
                    "<<print setup.maxHp + setup.items.sword + setup.items.shield + setup.typo>>",
                ),
            ).to.eql(["typo"]);
        });

        it("should ignore a setup property's self-reference when a .js defaults it", async () => {
            expect(
                await neverSetTexts(
                    "setup.inv = setup.inv || {};\nsetup.inv.sword = 1;\n",
                    "<<print setup.inv.sword + setup.inv.typo>>",
                ),
            ).to.eql(["typo"]);
        });

        it("should check a .js copy of a setup property against its source", async () => {
            expect(
                await neverSetTexts(
                    "setup.base = { hp: 1 };\nsetup.copy = setup.base;\n",
                    "<<set _s to setup.base>><<print setup.copy.hp + setup.copy.typo + _s.hp + _s.typo>>",
                ),
            ).to.eql(["typo", "typo"]);
        });

        it("should make a setup property opaque when a .js assigns it a value of unknown shape", async () => {
            expect(
                await neverSetTexts(
                    "setup.items = loadItems();\n",
                    "<<print setup.items.sword + setup.typo>>",
                ),
            ).to.eql(["typo"]);
        });

        for (const [target, expected] of [
            ["setup", []],
            ["setup.items", ["typo"]],
        ] as const) {
            it(`should make ${target} opaque when a .js copies a value of unknown shape into it`, async () => {
                expect(
                    await neverSetTexts(
                        `setup.items = {};\nObject.assign(${target}, data);\n`,
                        "<<print setup.items.sword + setup.typo>>",
                    ),
                ).to.eql(expected);
            });
        }

        for (const escape of ["setup.items[k] = 1;", "fill(setup.items);"]) {
            it(`should still warn on a setup property after ${escape}`, async () => {
                expect(
                    await neverSetTexts(
                        `setup.items = {};\n${escape}\n`,
                        "<<print setup.items.sword>>",
                    ),
                ).to.eql(["sword"]);
            });
        }

        describe("across .tw and .js files", () => {
            const js = "setup.maxHp = 10;\nconst hp = setup.maxHp;\n";
            const passageText = "<<set setup.maxHp to 5>><<print setup.maxHp>>";
            const atMaxHp = (doc: TextDocument) =>
                doc.positionAt(doc.getText().indexOf("maxHp"));

            it("should find a setup property's references in both files", () => {
                const { index, tw } = build(js, passageText);

                const refs = getReferencesToSymbolAt(
                    tw.uri,
                    atMaxHp(tw),
                    index,
                    true,
                );

                expect(refs?.map((r) => r.uri).sort()).to.eql([
                    "file:///s.js",
                    "file:///s.js",
                    "file:///story.tw",
                    "file:///story.tw",
                ]);
            });

            it("should rename a setup property's reads and writes in a .js", () => {
                const { index, tw, script } = build(js, passageText);

                const edit = generateRenames(
                    tw.uri,
                    atMaxHp(tw),
                    "maxHealth",
                    index,
                ) as WorkspaceEdit;

                expect(
                    TextDocument.applyEdits(
                        script,
                        edit.changes?.[script.uri] ?? [],
                    ),
                ).to.equal(
                    "setup.maxHealth = 10;\nconst hp = setup.maxHealth;\n",
                );
            });

            it("should go from a setup property in a .js to its writes in both files", () => {
                const { index, tw, script } = build(js, passageText);

                const definition = getDefinitionAt(
                    script,
                    atMaxHp(script),
                    index,
                );

                expect(
                    [definition]
                        .flat()
                        .filter((d) => d !== undefined)
                        .map((d) => {
                            const doc = d.uri === script.uri ? script : tw;
                            return `${d.uri}: ${doc.getText(d.range)}@${d.range.start.line}`;
                        })
                        .sort(),
                ).to.eql([
                    "file:///s.js: maxHp@0",
                    "file:///story.tw: maxHp@4",
                ]);
            });
        });
    });

    describe("SugarCube Setting Object", () => {
        it("should count a Setting.addValue even when the project targets a version before 2.37.0", async () => {
            expect(
                await neverSetTexts(
                    'Setting.addValue("music", {});\n',
                    "<<if settings.music>><</if>>",
                    { formatVersion: "2.20.0" },
                ),
            ).to.eql([]);
        });

        it("should count a .js Setting.addToggle and still warn on a typo", async () => {
            expect(
                await neverSetTexts(
                    'Setting.addToggle("music", { label: "Music" });\n',
                    "<<if settings.music>><</if>><<if settings.musc>><</if>>",
                ),
            ).to.eql(["musc"]);
        });

        it("should report a too-new Setting call in a .js file but not its syntax errors", () => {
            const { index, script } = build(
                'Setting.addValue("music", {});\nlet = ;\n',
                "<<if settings.music>><</if>>",
            );

            expect(
                index
                    .getParseErrors(script.uri)
                    .map((d) => [d.code, script.getText(d.range)]),
            ).to.eql([["not-available-yet", "addValue"]]);
        });

        it("should report a deprecated method call in a .js file", () => {
            const { index, script } = build("UIBar.update();\n", "", {
                formatVersion: "2.37.0",
            });

            expect(
                index
                    .getParseErrors(script.uri)
                    .map((d) => [d.code, script.getText(d.range), d.tags]),
            ).to.eql([["deprecated", "update", [DiagnosticTag.Deprecated]]]);
        });

        it("should report a deprecated property read in a .js file", () => {
            const { index, script } = build("Story.title;\n", "", {
                formatVersion: "2.37.0",
            });

            expect(
                index
                    .getParseErrors(script.uri)
                    .map((d) => [d.code, script.getText(d.range), d.tags]),
            ).to.eql([["deprecated", "title", [DiagnosticTag.Deprecated]]]);
        });

        it("should report an assignment to a deprecated Config setting in a .js file", () => {
            const { index, script } = build("Config.saves.slots = 4;\n", "", {
                formatVersion: "2.37.0",
            });

            expect(
                index
                    .getParseErrors(script.uri)
                    .map((d) => [d.code, script.getText(d.range), d.tags]),
            ).to.eql([["deprecated", "slots", [DiagnosticTag.Deprecated]]]);
        });

        it("should report a built-in method used through SugarCube that isn't exported in a .js file", () => {
            const { index, script } = build(
                'SugarCube.Template.add("t", f);\n',
                "",
            );

            expect(
                index
                    .getParseErrors(script.uri)
                    .map((d) => [d.code, script.getText(d.range)]),
            ).to.eql([["not-exported", "Template"]]);
        });

        it("should count a Setting.addToggle in an included script", async () => {
            expect(
                await neverSetTexts(
                    'Setting.addToggle("music", {});\n',
                    "<<if settings.music>><</if>>",
                    { role: "included-script" },
                ),
            ).to.eql([]);
        });

        for (const [desc, passageText] of [
            [
                "a script passage",
                '<<if settings.music>><</if>>\n\n:: Init [script]\nSetting.addToggle("music", {});',
            ],
            [
                "a <<script>> block",
                '<<script>>Setting.addToggle("music", {});<</script>><<if settings.music>><</if>>',
            ],
        ]) {
            it(`should count a Setting.addToggle in ${desc}`, async () => {
                expect(await neverSetTexts("", passageText)).to.eql([]);
            });
        }

        for (const js of [
            'Setting.addHeader("music");\n',
            "Setting.addToggle(key, {});\n",
        ]) {
            it(`should still warn on a setting after only ${js.trim()}`, async () => {
                expect(
                    await neverSetTexts(js, "<<if settings.music>><</if>>"),
                ).to.eql(["music"]);
            });
        }

        it("should count a direct .js write and Setting.setValue as setting a setting", async () => {
            expect(
                await neverSetTexts(
                    'settings.music = true;\nSetting.setValue("volume", 3);\n',
                    "<<print settings.music + settings.volume>>",
                ),
            ).to.eql([]);
        });

        it("should check a copy of settings against the settings' definitions", async () => {
            expect(
                await neverSetTexts(
                    'Setting.addToggle("music", {});\n',
                    "<<set _s to settings>><<print _s.music + _s.musc>>",
                ),
            ).to.eql(["musc"]);
        });

        describe("across .tw and .js files", () => {
            const js =
                'Setting.addToggle("music", {});\nif (settings.music) { Setting.getValue("music"); }\n';
            const passageText = "<<if settings.music>><</if>>";
            const atMusic = (doc: TextDocument) =>
                doc.positionAt(doc.getText().indexOf("music"));

            it("should go from a setting in a passage to its Setting.addToggle name", () => {
                const { index, tw, script } = build(js, passageText);

                const definition = getDefinitionAt(tw, atMusic(tw), index);

                expect(
                    [definition]
                        .flat()
                        .filter((d) => d !== undefined)
                        .map(
                            (d) =>
                                `${d.uri}: ${script.getText(d.range)}@${d.range.start.line}:${d.range.start.character}`,
                        ),
                ).to.eql(["file:///s.js: music@0:19"]);
            });

            it("should find a setting's references in both files", () => {
                const { index, tw } = build(js, passageText);

                const refs = getReferencesToSymbolAt(
                    tw.uri,
                    atMusic(tw),
                    index,
                    true,
                );

                expect(refs?.map((r) => r.uri).sort()).to.eql([
                    "file:///s.js",
                    "file:///s.js",
                    "file:///s.js",
                    "file:///story.tw",
                ]);
            });

            it("should rename a setting's Setting call strings and reads in a .js", () => {
                const { index, tw, script } = build(js, passageText);

                const edit = generateRenames(
                    tw.uri,
                    atMusic(tw),
                    "sound",
                    index,
                ) as WorkspaceEdit;

                expect(
                    TextDocument.applyEdits(
                        script,
                        edit.changes?.[script.uri] ?? [],
                    ),
                ).to.equal(
                    'Setting.addToggle("sound", {});\nif (settings.sound) { Setting.getValue("sound"); }\n',
                );
                expect(
                    TextDocument.applyEdits(tw, edit.changes?.[tw.uri] ?? []),
                ).to.contain("<<if settings.sound>>");
            });
        });
    });

    describe("SugarCube templates, audio IDs, widgets and passages across files", () => {
        const js =
            'Template.add("yolo", "YOLO");\nTemplate.has("yolo");\n' +
            'SimpleAudio.groups.add(":ui", "bgm");\nSimpleAudio.tracks.add("sfx", "s.mp3");\n' +
            'Macro.add("shout", { tags: ["loud"], handler() {} });\n' +
            'Macro.add("conf", { tags: ["confkid"] });\nMacro.add("print", {});\n' +
            'Macro.add("fold", { tags: null });\nMacro.add("paper", { tags: ["endfold", "endpleat"] });\n' +
            'Macro.add("base", {});\nMacro.add(["b", "c"], "base");\nMacro.add(name, `base`);\n' +
            'Macro.add("when", "if");\nMacro.add("crib", "box");\n';
        const passageText =
            "Say ?yolo, then ?yolo again. " +
            '<<cacheaudio "bgm" "a.mp3">><<audio ":ui:not(bgm) bgm sfx" play>><<removeaudiogroup ":ui">>' +
            " <<say>> and <<say>><<twice>><<box>>in<</box>><<box>>out<<endbox>> [[Dup]]\n" +
            ":: Widgets [widget]\n" +
            '<<widget "say">>hi<</widget>>\n' +
            '<<widget "twice">>a<</widget>>\n' +
            '<<widget "twice">>b<</widget>>\n' +
            '<<widget "box" container>>_contents<</widget>>\n' +
            ":: Dup\nfirst\n:: Dup\nsecond\n" +
            ':: Tidy [widget]\n<<widget "endtidy">>t<</widget>>\n' +
            ":: Shouty\n<<shout>>x<<loud>>y<<endshout>>\n" +
            ':: Configured [widget]\n<<widget "gadget">>g<</widget>>\n' +
            ":: Uses\n<<conf>>x<<confkid>>y<</conf>><<conf>>z<</conf>><<gadget>><<bare>><<print 1>> <<fold>>x<<endfold>>\n" +
            ':: Aliases [script]\nMacro.add("d", \'base\');\nMacro.add("nude", "bare");\n' +
            ':: Scripted\n<<script>>Macro.add("e", "base");<</script>><<base>><<if 1>>i<</if>>';
        const options = { formatVersion: "2.37.3" };

        // Custom macros, some of which are also story macros. They're global.
        const configUri = "file:///t3lt.twee-config.json";
        beforeEach(() => {
            setCustomMacrosAndEnums(configUri, {
                macros: [
                    {
                        name: "conf",
                        container: true,
                        description: "Conf docs",
                    },
                    { name: "confkid", parents: ["conf"] },
                    { name: "gadget" },
                    { name: "bare", description: "Bare docs" },
                    { name: "print" },
                    { name: "zed" },
                ],
                enums: {},
            });
        });
        afterEach(() => removeCustomMacroDocument(configUri));
        const configs: ConfigFileText[] = [
            {
                uri: configUri,
                version: null,
                text: '{"sugarcube-2": {"macros": {"conf": {"container": true, "children": ["confkid"]}, "confkid": {}, "gadget": {}, "bare": {}, "print": {}, "zed": {}}}}',
            },
            {
                uri: "file:///lists.twee-config.yml",
                version: null,
                text: "sugarcube-2:\n  macros:\n    other: # conf\n      children: [conf, gadget, twice]\n    box: {container: true}\n",
            },
        ];

        // Position just inside the first occurrence of some text
        const at = (doc: TextDocument, text: string) =>
            doc.positionAt(doc.getText().indexOf(text) + 1);

        // Each row is [text at which to look, definition, file the text is in
        // if not the passage]
        for (const [text, expected, file = "tw"] of [
            ["?yolo", "file:///s.js: yolo@0:14"],
            [":ui:not", "file:///s.js: :ui@2:24"],
            ['sfx" play', "file:///s.js: sfx@3:24"],
            ["bgm sfx", "file:///story.tw: bgm@4:43"],
            ["<say>> and", "file:///story.tw: say@6:10"],
            [
                "<twice>>",
                [
                    "file:///story.tw: twice@7:10",
                    "file:///story.tw: twice@8:10",
                ],
            ],
            ["<box>>", "file:///story.tw: box@9:10"],
            ["<shout>>", "file:///s.js: shout@4:11"],
            ["<loud>>", "file:///s.js: loud@4:29"],
            ["<conf>>", "file:///s.js: conf@5:11"],
            ["<confkid>>", "file:///s.js: confkid@5:28"],
            ["<gadget>>", "file:///story.tw: gadget@19:10"],
            ["<bare>>", []],
            ["<print 1", []],
            ["/box>>", []],
            [
                "[Dup]]",
                ["file:///story.tw: Dup@10:3", "file:///story.tw: Dup@12:3"],
            ],
            ["<audio", []],
            ["base');", "file:///s.js: base@9:11"],
            ['base");<', "file:///s.js: base@9:11"],
            ['base");', "file:///s.js: base@9:11", "js"],
            ['box");', "file:///story.tw: box@9:10", "js"],
            ['if");', [], "js"],
        ] as [string, string | string[], string?][]) {
            it(`should go from ${JSON.stringify(text)} in the ${file} file to ${expected}`, () => {
                const { index, tw, script } = build(js, passageText, options);
                const doc = file === "js" ? script : tw;

                const definition = getDefinitionAt(doc, at(doc, text), index);

                expect(
                    [definition]
                        .flat()
                        .filter((d) => d !== undefined)
                        .map(
                            (d) =>
                                `${d.uri}: ${(d.uri === script.uri ? script : tw).getText(d.range)}@${d.range.start.line}:${d.range.start.character}`,
                        )
                        .sort(),
                ).to.eql([expected].flat());
            });
        }

        // Each row is [file, text in it at which to look, references]
        for (const [file, text, expected] of [
            [
                "tw",
                "?yolo",
                [
                    "file:///s.js@0:14",
                    "file:///s.js@1:14",
                    "file:///story.tw@4:17",
                    "file:///story.tw@4:5",
                ],
            ],
            [
                "js",
                'yolo", "YOLO',
                [
                    "file:///s.js@0:14",
                    "file:///s.js@1:14",
                    "file:///story.tw@4:17",
                    "file:///story.tw@4:5",
                ],
            ],
            [
                "tw",
                "bgm sfx",
                [
                    "file:///story.tw@4:43",
                    "file:///story.tw@4:74",
                    "file:///story.tw@4:79",
                ],
            ],
            [
                "tw",
                "<say>> and",
                [
                    "file:///story.tw@4:123",
                    "file:///story.tw@4:135",
                    "file:///story.tw@6:10",
                ],
            ],
            [
                "tw",
                'twice">>a',
                [
                    "file:///story.tw@4:142",
                    "file:///story.tw@7:10",
                    "file:///story.tw@8:10",
                ],
            ],
            [
                "tw",
                "<conf>>",
                [
                    "file:///s.js@5:11",
                    "file:///story.tw@21:2",
                    "file:///story.tw@21:32",
                ],
            ],
            [
                "tw",
                "<confkid>>",
                ["file:///s.js@5:28", "file:///story.tw@21:11"],
            ],
            [
                "tw",
                "<gadget>>",
                ["file:///story.tw@19:10", "file:///story.tw@21:50"],
            ],
            [
                "js",
                'conf"',
                [
                    "file:///s.js@5:11",
                    "file:///story.tw@21:2",
                    "file:///story.tw@21:32",
                ],
            ],
            ...(
                [
                    ["tw", "<base>>"],
                    ["js", 'base"'],
                    ["js", 'base");'],
                ] as const
            ).map(
                ([file, text]) =>
                    [
                        file,
                        text,
                        [
                            "file:///s.js@10:23",
                            "file:///s.js@11:17",
                            "file:///s.js@9:11",
                            "file:///story.tw@23:16",
                            "file:///story.tw@26:26",
                            "file:///story.tw@26:46",
                        ],
                    ] as const,
            ),
            ["tw", "<if 1", ["file:///s.js@12:19", "file:///story.tw@26:54"]],
        ] as const) {
            it(`should find the references from ${JSON.stringify(text)} in the ${file} file`, () => {
                const { index, tw, script } = build(js, passageText, options);
                const doc = file === "js" ? script : tw;

                const refs = getReferencesToSymbolAt(
                    doc.uri,
                    at(doc, text),
                    index,
                    true,
                );

                expect(
                    refs
                        ?.map(
                            (r) =>
                                `${r.uri}@${r.range.start.line}:${r.range.start.character}`,
                        )
                        .sort(),
                ).to.eql(expected);
            });
        }

        it("should not report custom macros, or a Macro.add container's uses, child tags or <<endname>>, as unknown macros", async () => {
            const { index, tw } = build(js, passageText, options);

            const codes = (await generateDiagnostics(tw, index)).map(
                (d) => d.code,
            );

            expect(codes).not.to.include("unknown-macro");
        });

        // Every JavaScript object has properties with these names. Each row
        // is [.js file, passage text for the name, codes reported on it]
        for (const name of [
            "constructor",
            "toString",
            "valueOf",
            "hasOwnProperty",
        ]) {
            for (const [js, passageText, expected] of [
                ["", `<<${name}>>`, ["unknown-macro"]],
                ["", `<<${name} 1>>`, ["unknown-macro"]],
                ["", `<<end${name}>>`, ["unknown-macro"]],
                ["", `<</${name}>>`, []],
                [`Macro.add("${name}", {});`, `<<${name} 1>>`, []],
                [
                    `Macro.add("${name}", { tags: [] });`,
                    `<<${name}>>x<</${name}>>`,
                    [],
                ],
            ] as const) {
                it(`should report ${expected[0] ?? "nothing"} on ${passageText} with ${js || "no definition"}`, async () => {
                    const { index, tw } = build(js, passageText);

                    const result = await generateDiagnostics(tw, index);

                    // `build`'s placeholder ifid gets a diagnostic with no code
                    const codes = result
                        .map((d) => d.code)
                        .filter((code) => code !== undefined);
                    expect(codes).to.eql(expected);
                });
            }
        }

        // Whether `<<b>>` is a container. Each row is [.js file, T3LT config's
        // macros as [name, container?], whether completing `<<b` closes it,
        // whether `<<endb>>` is an unknown macro]
        for (const [js, configured, closes, warns] of [
            // Built-in targets
            ['Macro.add("b", "set");', [], false, true],
            ['Macro.add("b", "if");', [], true, false],
            // Story macro targets, including another alias
            ['Macro.add("a", {}); Macro.add("b", "a");', [], false, true],
            [
                'Macro.add("a", { tags: [] }); Macro.add("b", "a");',
                [],
                true,
                false,
            ],
            ['Macro.add("b", "a"); Macro.add("a", "set");', [], false, true],
            ['Macro.add("b", "a"); Macro.add("a", "if");', [], true, false],
            // A definition we can't read isn't a container
            ['Macro.add("a", def); Macro.add("b", "a");', [], false, true],
            // Unknown targets: undefined, unreadable, only a child tag, and
            // cycles
            ['Macro.add("b", "a");', [], false, false],
            ['Macro.add("b", `${x}`);', [], false, false],
            [
                'Macro.add("m", { tags: ["a"] }); Macro.add("b", "a");',
                [],
                false,
                false,
            ],
            ['Macro.add("b", "b");', [], false, false],
            ['Macro.add("b", "a"); Macro.add("a", "b");', [], false, false],
            // Any definition can make a macro a container
            [
                'Macro.add("a", {}); Macro.add("a", { tags: [] }); Macro.add("b", "a");',
                [],
                true,
                false,
            ],
            ['Macro.add("b", "set"); Macro.add("b", "if");', [], true, false],
            // So can a config, for the target or the alias itself
            ['Macro.add("b", "a");', [["a", true]], true, false],
            ['Macro.add("b", "a");', [["a"]], false, true],
            [
                'Macro.add("a", def); Macro.add("b", "a");',
                [["a", true]],
                true,
                false,
            ],
            ['Macro.add("b", "set");', [["b", true]], true, false],
            ['Macro.add("b", "if");', [["b"]], true, false],
            // A config can't stop a built-in macro being a container
            ['Macro.add("b", "if");', [["if"]], true, false],
        ] as [string, [string, boolean?][], boolean, boolean][]) {
            it(`should ${closes ? "" : "not "}close a completed <<b>> and ${warns ? "" : "not "}report <<endb>> with ${js} and a config of ${JSON.stringify(configured)}`, async () => {
                setCustomMacrosAndEnums(configUri, {
                    macros: configured.map(([name, container]) => ({
                        name,
                        container,
                    })),
                    enums: {},
                });
                const { index, tw } = build(js, "<<b>>x<<endb>> <<b", options);

                const diagnostics = await generateDiagnostics(tw, index);
                const completions = await generateCompletions(
                    tw,
                    tw.positionAt(tw.getText().lastIndexOf("<<b") + 3),
                    index,
                    true,
                );

                const item = completions?.items.find((i) => i.label === "b");
                expect(item).to.not.be.undefined;
                expect(item?.textEdit?.newText).to.equal(
                    closes ? "b${1}>>${0}<</b>>" : undefined,
                );
                expect(
                    diagnostics
                        .filter((d) => d.code === "unknown-macro")
                        .map((d) => tw.getText(d.range)),
                ).to.eql(warns ? ["endb"] : []);
            });
        }

        it("should follow a change to an alias's target in another file without reparsing the alias", async () => {
            const { index, tw } = build(
                'Macro.add("b", "a");',
                "<<b>>x<<endb>>",
                options,
            );
            const unknownWithTarget = async (widget: string) => {
                updateProjectIndex(
                    TextDocument.create(
                        "file:///widgets.tw",
                        "twee3",
                        1,
                        `:: More Widgets [widget]\n${widget}hi<</widget>>\n`,
                    ),
                    ParseLevel.Full,
                    index,
                );
                return (await generateDiagnostics(tw, index))
                    .filter((d) => d.code === "unknown-macro")
                    .map((d) => tw.getText(d.range));
            };

            expect(await unknownWithTarget('<<widget "a">>')).to.eql(["endb"]);
            expect(await unknownWithTarget('<<widget "a" container>>')).to.eql(
                [],
            );
        });

        // Each row is [script code, names reported as unknown macros]
        for (const [code, expected] of [
            ['Macro.add("b", "ghost");', ["ghost"]],
            ['Macro.add(["b", "c"], `ghost`);', ["ghost"]],
            ['Macro.add(name, "ghost");', ["ghost"]],
            ['Macro.add("b", "9x");', ["9x"]],
            ['Macro.add("b", "constructor");', ["constructor"]],
            // `<<endm>>` and `<<endb>>` can close macros, but aren't macros
            ['Macro.add("m", { tags: [] }); Macro.add("b", "endm");', ["endm"]],
            ['Macro.add("b", "endb");', ["endb"]],
            [
                'Macro.add("m", { tags: [] }); Macro.add("endm", {}); Macro.add("b", "endm");',
                [],
            ],
            ['Macro.add("b", "if");', []],
            ['Macro.add("a", {}); Macro.add("b", "a");', []],
            ['Macro.add("b", "wid");', []],
            ['Macro.add("b", "bare");', []],
            ['Macro.add("b", ""); Macro.add("c", `${x}`);', []],
            [
                'Macro.has("ghost"); Macro.get("ghost"); Macro.delete("ghost");',
                [],
            ],
        ] as [string, string[]][]) {
            it(`should report ${JSON.stringify(expected)} as unknown macros with ${code} in a script passage and a .js file`, async () => {
                const widget = ':: W [widget]\n<<widget "wid">>w<</widget>>';
                const inPassage = build(
                    "",
                    `Hi\n:: S [script]\n${code}\n${widget}`,
                    options,
                );
                const inFile = build(code, `Hi\n${widget}`, options);

                const passageResult = await generateDiagnostics(
                    inPassage.tw,
                    inPassage.index,
                );
                const fileResult = generateScriptFileDiagnostics(
                    inFile.script.uri,
                    inFile.index,
                );

                const found = (doc: TextDocument, result: Diagnostic[]) =>
                    result
                        // `build`'s placeholder ifid gets a diagnostic with no code
                        .filter((d) => d.code !== undefined)
                        .map((d) => [d.code, doc.getText(d.range)]);
                const reports = expected.map((name) => ["unknown-macro", name]);
                expect(found(inPassage.tw, passageResult)).to.eql(reports);
                expect(found(inFile.script, fileResult)).to.eql(reports);
            });
        }

        it("should report an alias's target but not a closing tag with the same name", async () => {
            const { index, tw } = build(
                "",
                'Hi <<m>>x<<endm>>\n:: S [script]\nMacro.add("m", { tags: [] });\nMacro.add("b", "endm");',
                options,
            );

            const result = await generateDiagnostics(tw, index);

            expect(
                result
                    .filter((d) => d.code === "unknown-macro")
                    .map((d) => d.range),
            ).to.eql([Range.create(7, 16, 7, 20)]);
        });

        it("should not report an alias's missing target in a passage that disables unknown-macro", async () => {
            const { index, tw } = build(
                "",
                'Hi\n:: S [script tt3-disable unknown-macro]\nMacro.add("b", "ghost");',
                options,
            );

            const result = await generateDiagnostics(tw, index);

            expect(result.map((d) => d.code)).not.to.include("unknown-macro");
        });

        // Each row is [alias's target, passage after renaming the alias]
        for (const [target, expected] of [
            ["set", "<<c>>x<<endb>>"],
            ["if", "<<c>>x<<endc>>"],
            ["ghost", "<<c>>x<<endc>>"],
        ]) {
            it(`should rename an alias of ${target} so that <<b>>x<<endb>> becomes ${expected}`, () => {
                const { index, tw } = build(
                    `Macro.add("b", "${target}");`,
                    "<<b>>x<<endb>>",
                    options,
                );

                const edit = generateRenames(
                    tw.uri,
                    at(tw, "<b>>"),
                    "c",
                    index,
                ) as WorkspaceEdit;

                expect(
                    TextDocument.applyEdits(tw, edit.changes?.[tw.uri] ?? []),
                ).to.contain(expected);
            });
        }

        it("should leave a widget's definition out of its references when asked", () => {
            const { index, tw } = build(js, passageText, options);

            const refs = getReferencesToSymbolAt(
                tw.uri,
                at(tw, "<say>> and"),
                index,
                false,
            );

            expect(
                refs
                    ?.map(
                        (r) =>
                            `${r.uri}@${r.range.start.line}:${r.range.start.character}`,
                    )
                    .sort(),
            ).to.eql(["file:///story.tw@4:123", "file:///story.tw@4:135"]);
        });

        it("should go from a widget use to its definition in another .tw file", () => {
            const { index, tw } = build(js, passageText, options);
            const widgets = TextDocument.create(
                "file:///widgets.tw",
                "twee3",
                1,
                ':: More Widgets [widget]\n<<widget "elsewhere">>hi<</widget>>\n',
            );
            updateProjectIndex(widgets, ParseLevel.Full, index);
            const story = TextDocument.create(
                tw.uri,
                "twee3",
                2,
                tw.getText() + "\n:: Caller\n<<elsewhere>>\n",
            );
            updateProjectIndex(story, ParseLevel.Full, index);

            const definition = getDefinitionAt(
                story,
                at(story, "<elsewhere>>"),
                index,
            );

            expect(definition).to.eql(
                Location.create(
                    "file:///widgets.tw",
                    Range.create(1, 10, 1, 19),
                ),
            );
        });

        it("should rename a widget's definition and closing tags in another .tw file", () => {
            const { index, tw } = build(js, passageText, options);
            const widgets = TextDocument.create(
                "file:///widgets.tw",
                "twee3",
                1,
                ':: More Widgets [widget]\n<<widget "wrap" container>>_contents<</widget>>\n' +
                    ':: Inner [widget]\n<<widget "inner">><<wrap>>x<</wrap>><</widget>>\n',
            );
            updateProjectIndex(widgets, ParseLevel.Full, index);
            const story = TextDocument.create(
                tw.uri,
                "twee3",
                2,
                tw.getText() + "\n:: Caller\n<<wrap>>y<</wrap>>\n",
            );
            updateProjectIndex(story, ParseLevel.Full, index);

            const edit = generateRenames(
                story.uri,
                at(story, "<wrap>>y"),
                "shell",
                index,
            ) as WorkspaceEdit;

            expect(
                TextDocument.applyEdits(
                    widgets,
                    edit.changes?.[widgets.uri] ?? [],
                ),
            ).to.eql(
                ':: More Widgets [widget]\n<<widget "shell" container>>_contents<</widget>>\n' +
                    ':: Inner [widget]\n<<widget "inner">><<shell>>x<</shell>><</widget>>\n',
            );
            expect(
                TextDocument.applyEdits(story, edit.changes?.[story.uri] ?? []),
            ).to.contain(":: Caller\n<<shell>>y<</shell>>\n");
        });

        // Each row is [file, text in it at which to rename, new name, .js file
        // after renaming, text the passage then contains]
        for (const [file, text, newName, renamedJs, renamedPassage] of [
            [
                "tw",
                "?yolo",
                "hey",
                'Template.add("hey", "YOLO");\nTemplate.has("hey");\n',
                "Say ?hey, then ?hey again.",
            ],
            [
                "tw",
                ":ui:not",
                ":menu",
                'SimpleAudio.groups.add(":menu", "bgm");',
                '<<audio ":menu:not(bgm) bgm sfx" play>><<removeaudiogroup ":menu">>',
            ],
            [
                "tw",
                "bgm sfx",
                "music",
                'SimpleAudio.groups.add(":ui", "bgm");',
                '<<cacheaudio "music" "a.mp3">><<audio ":ui:not(music) music sfx" play>>',
            ],
            [
                "tw",
                "[Dup]]",
                "Gone",
                'Template.add("yolo", "YOLO");',
                ":: Gone\nfirst\n:: Gone\nsecond",
            ],
            [
                "tw",
                "<say>> and",
                "greet",
                'Template.add("yolo", "YOLO");',
                '<<greet>> and <<greet>><<twice>><<box>>in<</box>><<box>>out<<endbox>> [[Dup]]\n:: Widgets [widget]\n<<widget "greet">>hi<</widget>>',
            ],
            [
                "tw",
                "<box>>in",
                "crate",
                'Template.add("yolo", "YOLO");',
                '<<crate>>in<</crate>><<crate>>out<<endcrate>> [[Dup]]\n:: Widgets [widget]\n<<widget "say">>hi<</widget>>\n<<widget "twice">>a<</widget>>\n<<widget "twice">>b<</widget>>\n<<widget "crate" container>>',
            ],
            [
                "tw",
                'say">>hi',
                "greet",
                'Template.add("yolo", "YOLO");',
                '<<greet>> and <<greet>><<twice>><<box>>in<</box>><<box>>out<<endbox>> [[Dup]]\n:: Widgets [widget]\n<<widget "greet">>hi<</widget>>',
            ],
            [
                // Only the T3LT config has a macro with the new name
                "tw",
                "<say>> and",
                "zed",
                'Template.add("yolo", "YOLO");',
                "<<zed>> and <<zed>>",
            ],
            [
                "js",
                'shout"',
                "yell",
                'Macro.add("yell", { tags: ["loud"], handler() {} });',
                "<<yell>>x<<loud>>y<<endyell>>",
            ],
            [
                // Another macro has a child tag `endfold`
                "tw",
                "<fold>>",
                "crease",
                'Macro.add("crease", { tags: null });',
                "<<crease>>x<<endcrease>>",
            ],
            // From a use, the definition and an alias's target
            ...(
                [
                    ["tw", "<base>>"],
                    ["js", 'base"'],
                    ["js", 'base");'],
                    ["tw", "base');"],
                ] as const
            ).map(
                ([file, text]) =>
                    [
                        file,
                        text,
                        "root",
                        'Macro.add("root", {});\nMacro.add(["b", "c"], "root");\nMacro.add(name, `root`);\n',
                        ':: Aliases [script]\nMacro.add("d", \'root\');\nMacro.add("nude", "bare");\n' +
                            ':: Scripted\n<<script>>Macro.add("e", "root");<</script>><<root>>',
                    ] as const,
            ),
        ] as const) {
            it(`should rename ${JSON.stringify(text)} to ${newName} in its definition and references from the ${file} file`, () => {
                const { index, tw, script } = build(js, passageText, options);
                const doc = file === "js" ? script : tw;

                const edit = generateRenames(
                    doc.uri,
                    at(doc, text),
                    newName,
                    index,
                    undefined,
                    undefined,
                    configs,
                ) as WorkspaceEdit;

                expect(
                    TextDocument.applyEdits(
                        script,
                        edit.changes?.[script.uri] ?? [],
                    ),
                ).to.contain(renamedJs);
                expect(
                    TextDocument.applyEdits(tw, edit.changes?.[tw.uri] ?? []),
                ).to.contain(renamedPassage);
            });
        }

        // Each row is [text at which to rename, a new name SugarCube rejects,
        // text the refusal includes if not just that name, file the text is
        // in if not the passage]
        for (const [text, newName, message = newName, file = "tw"] of [
            ["?yolo", "9x"],
            [":ui:not", "ui"],
            [":ui:not", ":all"],
            ["bgm sfx", "a:b"],
            ["bgm sfx", "a b"],
            ["<say>> and", "9x"],
            ["<say>> and", "a b"],
            ['say">>hi', "-"],
            ['say">>hi', "set"],
            ["<say>> and", "twice"],
            ["<audio", "sound"],
            ["<endbox>>", "endcrate"],
            ["<box>>in", "tidy"],
            ["<say>> and", "conf"],
            ["<bare>>", "naked"],
            ["<gadget>>", "*x"],
            ["<say>> and", "loud", "a macro or child tag named `loud`"],
            ["<box>>in", "pleat", "a macro or child tag named `endpleat`"],
            ['if");', "root", "`<<if>>` is a built-in macro", "js"],
            ['base");', "9x", "9x", "js"],
        ] as [string, string, string?, string?][]) {
            it(`should refuse to rename ${JSON.stringify(text)} to ${JSON.stringify(newName)} in the ${file} file`, () => {
                const { index, tw, script } = build(js, passageText, options);
                const doc = file === "js" ? script : tw;

                const result = generateRenames(
                    doc.uri,
                    at(doc, text),
                    newName,
                    index,
                    undefined,
                    undefined,
                    configs,
                );

                expect(result).to.be.instanceOf(ResponseError);
                expect((result as ResponseError).message).to.include(message);
            });
        }

        // Each row is [file, text in it at which to rename a macro that's both
        // a custom macro and a story macro, renamable range, text the passage,
        // the .js file and the two configs then contain]
        const renamedConf = [
            "<<fresh>>x<<confkid>>y<</fresh>><<fresh>>z<</fresh>>",
            'Macro.add("fresh", { tags: ["confkid"] });',
            '{"fresh": {"container": true, "children": ["confkid"]}',
            "other: # conf\n      children: [fresh, gadget,",
        ];
        const renamedConfkid = [
            "<<conf>>x<<fresh>>y<</conf>>",
            'Macro.add("conf", { tags: ["fresh"] });',
            '{"conf": {"container": true, "children": ["fresh"]}, "fresh": {}',
            "children: [conf, gadget,",
        ];
        const renamedGadget = [
            '<<widget "fresh">>g<</widget>>\n:: Uses\n<<conf>>x<<confkid>>y<</conf>><<conf>>z<</conf>><<fresh>>',
            'Macro.add("conf"',
            '"fresh": {}, "bare"',
            "children: [conf, fresh,",
        ];
        const renamedBox = [
            '<<fresh>>in<</fresh>><<fresh>>out<<endfresh>> [[Dup]]\n:: Widgets [widget]\n<<widget "say">>hi<</widget>>\n<<widget "twice">>a<</widget>>\n<<widget "twice">>b<</widget>>\n<<widget "fresh" container>>',
            'Macro.add("crib", "fresh");',
            '"conf"',
            "    fresh: {container: true}\n",
        ];
        for (const [file, text, range, expected] of [
            ["tw", "<box>>in", Range.create(4, 151, 4, 154), renamedBox],
            ["tw", 'box" container', Range.create(9, 10, 9, 13), renamedBox],
            ["js", 'box");', Range.create(13, 19, 13, 22), renamedBox],
            ["tw", "<conf>>", Range.create(21, 2, 21, 6), renamedConf],
            ["js", 'conf"', Range.create(5, 11, 5, 15), renamedConf],
            ["tw", "<confkid>>", Range.create(21, 11, 21, 18), renamedConfkid],
            ["js", 'confkid"', Range.create(5, 28, 5, 35), renamedConfkid],
            ["tw", "<gadget>>", Range.create(21, 50, 21, 56), renamedGadget],
            ["tw", 'gadget">>', Range.create(19, 10, 19, 16), renamedGadget],
        ] as const) {
            it(`should rename in the story and the T3LT configs from ${JSON.stringify(text)} in the ${file} file`, () => {
                const { index, tw, script } = build(js, passageText, options);
                const doc = file === "js" ? script : tw;

                const prepared = prepareRename(doc.uri, at(doc, text), index);
                const edit = generateRenames(
                    doc.uri,
                    at(doc, text),
                    "fresh",
                    index,
                    undefined,
                    undefined,
                    configs,
                ) as WorkspaceEdit;

                expect(prepared).to.eql(range);
                const docs = [
                    tw,
                    script,
                    ...configs.map((c) =>
                        TextDocument.create(c.uri, "yaml", 1, c.text!),
                    ),
                ];
                docs.forEach((d, i) =>
                    expect(
                        TextDocument.applyEdits(d, edit.changes?.[d.uri] ?? []),
                    ).to.contain(expected[i]),
                );
            });
        }

        // Each row is [description, configs' macros as YAML (undefined if the
        // file can't be read), new name, what the refusal says]
        for (const [what, texts, newName, expected] of [
            [
                "one config declares both names",
                ["{gadget: {}, fresh: {}}"],
                "fresh",
                ["c0.twee-config.yaml", "both"],
            ],
            [
                "two configs declare one name each",
                ["{gadget: {}}", "{k: {name: fresh}}"],
                "fresh",
                ["c0.twee-config.yaml", "c1.twee-config.yaml"],
            ],
            [
                "a config can't be read",
                ["{gadget: {}}", undefined],
                "fresh",
                ["c1.twee-config.yaml", "read"],
            ],
            [
                "a config that has the old name can't be parsed",
                ["{gadget: {"],
                "fresh",
                ["c0.twee-config.yaml", "syntax"],
            ],
            [
                "a config declares the old name and one that can't be parsed has the new one",
                ["{gadget: {}}", "{fresh: {"],
                "fresh",
                ["c1.twee-config.yaml", "may declare `fresh`", "syntax"],
            ],
            [
                "the old name comes from a YAML merge",
                ["{a: &a {children: [gadget]}, b: {<<: *a}}"],
                "fresh",
                ["c0.twee-config.yaml", "merge or alias"],
            ],
            [
                "the new name is another macro's key",
                ["{gadget: {}, fresh: {name: x}}"],
                "fresh",
                ["c0.twee-config.yaml", "key"],
            ],
        ] as [string, (string | undefined)[], string, string[]][]) {
            it(`should refuse to rename when ${what}`, () => {
                const { index, tw } = build(js, passageText, options);

                const result = generateRenames(
                    tw.uri,
                    at(tw, "<gadget>>"),
                    newName,
                    index,
                    undefined,
                    undefined,
                    texts.map((macros, i) => ({
                        uri: `file:///c${i}.twee-config.yaml`,
                        text: macros && `sugarcube-2: {macros: ${macros}}`,
                        version: null,
                    })),
                );

                expect(result).to.be.instanceOf(ResponseError);
                for (const text of expected) {
                    expect((result as ResponseError).message).to.include(text);
                }
            });
        }

        it("should rename when no config declares the old name and one that can't be parsed has the new one", () => {
            const { index, tw } = build(js, passageText, options);

            const edit = generateRenames(
                tw.uri,
                at(tw, "<gadget>>"),
                "fresh",
                index,
                undefined,
                undefined,
                [
                    {
                        uri: "file:///c.twee-config.yaml",
                        text: "sugarcube-2: {macros: {fresh: {",
                        version: null,
                    },
                ],
            ) as WorkspaceEdit;

            expect(Object.keys(edit.changes ?? {})).to.eql([tw.uri]);
        });

        for (const [file, text] of [
            ["tw", "<print 1"],
            ["tw", "<bare>>"],
            ["tw", 'bare");'],
            ["js", 'if");'],
        ] as const) {
            it(`should not offer to rename ${JSON.stringify(text)} in the ${file} file`, () => {
                const { index, tw, script } = build(js, passageText, options);
                const doc = file === "js" ? script : tw;

                expect(prepareRename(doc.uri, at(doc, text), index)).to.be
                    .undefined;
            });
        }

        // Each row is [text in the passage at which to hover, hover text]
        for (const [text, expected] of [
            ["?yolo", "template `yolo`"],
            ["bgm sfx", "audio track `bgm`"],
            [":ui:not", "audio group `:ui`"],
            ["<conf>>", "Conf docs"],
            ["<bare>>", "Bare docs"],
        ] as const) {
            it(`should show ${expected} when hovering over ${JSON.stringify(text)}`, async () => {
                const { index, tw } = build(js, passageText, options);

                const hover = await generateHover(tw, at(tw, text), index);

                expect(
                    (hover?.contents as MarkupContent | undefined)?.value,
                ).to.include(expected);
            });
        }
    });

    describe("Chapbook script diagnostics", () => {
        for (const role of ["story-script", "included-script"] as const) {
            describe(`with role ${role}`, () => {
                function parseErrors(js: string) {
                    const { index, script } = build(js, "Hi.", {
                        format: "Chapbook",
                        formatVersion: "2.0.0",
                        role,
                    });
                    return index
                        .getParseErrors(script.uri)
                        .map((d) => [d.code, script.getText(d.range)]);
                }

                it("should report an engine.extend version newer than the project's format version", () => {
                    expect(
                        parseErrors("engine.extend('3.0.0', () => {});\n"),
                    ).to.eql([["ignored-in-this-version", "3.0.0"]]);
                });

                it("should report a non-numeric engine.extend version", () => {
                    expect(
                        parseErrors("engine.extend('abc', () => {});\n"),
                    ).to.eql([["non-numeric-engine-extension-version", "abc"]]);
                });

                it("should report an unknown engine.template function inside engine.extend", () => {
                    expect(
                        parseErrors(
                            "engine.extend('1.0.0', () => { engine.template.foo.add({}); });\n",
                        ),
                    ).to.eql([
                        [
                            "unknown-engine-template-function",
                            "engine.template.foo",
                        ],
                    ]);
                });

                it("should report an engine.state.set name shadowed by a host global", () => {
                    expect(
                        parseErrors("engine.state.set('document', 1);\n"),
                    ).to.eql([
                        ["chapbook-variable-shadowed-by-browser", "document"],
                    ]);
                });
            });
        }
    });
});
