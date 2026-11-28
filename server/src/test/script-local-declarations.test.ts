import "mocha";
import { expect } from "chai";
import { Diagnostic } from "vscode-languageserver";
import type { TextDocument } from "vscode-languageserver-textdocument";

import { updateProjectIndex, updateScriptFileIndex } from "../indexer";
import { ParseLevel } from "../parser-types";
import { Index, ScriptFileRole } from "../project-index";
import { getReferencesToSymbolAt } from "../references";
import { generateRenames, prepareRename } from "../renames";
import { generateDiagnostics } from "../validator";

import { buildDocument } from "./builders";

const code = "script-declaration-not-global";

describe("Script-local declarations (SugarCube)", () => {
    interface ScriptFile {
        js: string;
        role?: ScriptFileRole;
    }

    // Index a story with one passage file and some script files
    function build(
        scripts: (string | ScriptFile)[],
        twee: string,
        { formatVersion = "2.37.3" }: { formatVersion?: string | null } = {},
    ) {
        const index = new Index();
        const version =
            formatVersion === null
                ? ""
                : `, "format-version": "${formatVersion}"`;
        const tw = buildDocument({
            content:
                `:: StoryData\n{"ifid": "x", "format": "SugarCube"${version}}\n\n` +
                twee,
        });
        updateProjectIndex(tw, ParseLevel.Full, index);
        const docs = scripts.map((s, i) => {
            const { js, role = "story-script" } =
                typeof s === "string" ? { js: s } : s;
            const doc = buildDocument({
                uri: `file:///s${i}.js`,
                languageId: "javascript",
                content: js,
            });
            updateScriptFileIndex(doc, role, ParseLevel.Full, index);
            return doc;
        });
        return { index, tw, scripts: docs };
    }

    async function warnings(
        doc: TextDocument,
        index: Index,
    ): Promise<Diagnostic[]> {
        return (await generateDiagnostics(doc, index)).filter(
            (d) => d.code === code,
        );
    }

    async function warnedNames(doc: TextDocument, index: Index) {
        return (await warnings(doc, index)).map((d) => doc.getText(d.range));
    }

    it("should warn on a passage's use of a function declared in a story script file", async () => {
        const { index, tw, scripts } = build(
            ["function helper() {}\n"],
            ":: Start\n<<set $y to helper()>>\n",
        );

        const result = await warnings(tw, index);

        expect(result.map((d) => tw.getText(d.range))).to.eql(["helper"]);
        expect(result[0].relatedInformation?.[0].location).to.eql({
            uri: scripts[0].uri,
            range: {
                start: { line: 0, character: 9 },
                end: { line: 0, character: 15 },
            },
        });
    });

    for (const declaration of [
        "var helper = 1;",
        "let helper = 1;",
        "const helper = 1;",
        "class helper {}",
    ]) {
        it(`should warn on a passage's use of \`${declaration}\``, async () => {
            const { index, tw } = build(
                [declaration + "\n"],
                ":: Start\n<<set $y to helper>>\n",
            );

            const result = await warnedNames(tw, index);

            expect(result).to.eql(["helper"]);
        });
    }

    it("should warn on a passage's use of a declaration in a script passage", async () => {
        const { index, tw } = build(
            [],
            ":: Code [script]\nfunction helper() {}\n\n:: Start\n<<set $y to helper()>>\n",
        );

        const result = await warnings(tw, index);

        expect(result.map((d) => tw.getText(d.range))).to.eql(["helper"]);
        expect(
            tw.getText(result[0].relatedInformation![0].location.range),
        ).to.equal("helper");
        expect(
            result[0].relatedInformation![0].location.range.start.line,
        ).to.be.lessThan(result[0].range.start.line);
    });

    it("should warn on a bare use of a name bound by destructuring", async () => {
        const { index, tw } = build(
            ["const { a } = obj;\n"],
            ":: Start\n<<print a>>\n",
        );

        const result = await warnedNames(tw, index);

        expect(result).to.eql(["a"]);
    });

    it("should warn on a use in a <<script>> body", async () => {
        const { index, tw } = build(
            ["function helper() {}\n"],
            ":: Start\n<<script>>helper();<</script>>\n",
        );

        const result = await warnedNames(tw, index);

        expect(result).to.eql(["helper"]);
    });

    it("should not warn on a name an arrow function's parameter binds", async () => {
        const { index, tw } = build(
            ["function helper() {}\n"],
            ":: Start\n<<run [1].forEach(helper => helper)>>\n",
        );

        const result = await warnedNames(tw, index);

        expect(result).to.eql([]);
    });

    describe("suppression", () => {
        const use = ":: Start\n<<set $y to helper()>>\n";

        for (const write of [
            "window.helper = helper;",
            "globalThis.helper = helper;",
        ]) {
            it(`should not warn when the same file has \`${write}\``, async () => {
                const { index, tw } = build(
                    [`function helper() {}\n${write}\n`],
                    use,
                );

                const result = await warnedNames(tw, index);

                expect(result).to.eql([]);
            });
        }

        it("should not warn when an included script writes `window.helper`", async () => {
            const { index, tw } = build(
                [
                    "function helper() {}\n",
                    { js: "window.helper = 1;\n", role: "included-script" },
                ],
                use,
            );

            const result = await warnedNames(tw, index);

            expect(result).to.eql([]);
        });

        it("should not warn when a script passage writes `window.helper`", async () => {
            const { index, tw } = build(
                ["function helper() {}\n"],
                ":: Code [script]\nwindow.helper = 1;\n\n" + use,
            );

            const result = await warnedNames(tw, index);

            expect(result).to.eql([]);
        });

        for (const write of [
            "window[k] = helper;",
            "Object.assign(window, { helper });",
        ]) {
            it(`should still warn with \`${write}\``, async () => {
                const { index, tw } = build(
                    [`function helper() {}\n${write}\n`],
                    use,
                );

                const result = await warnedNames(tw, index);

                expect(result).to.eql(["helper"]);
            });
        }

        it("should not warn on a name only an included script declares", async () => {
            const { index, tw } = build(
                [{ js: "function helper() {}\n", role: "included-script" }],
                use,
            );

            const result = await warnedNames(tw, index);

            expect(result).to.eql([]);
        });

        it("should not warn when an included script also declares the name", async () => {
            const { index, tw } = build(
                [
                    "function helper() {}\n",
                    { js: "function helper() {}\n", role: "included-script" },
                ],
                use,
            );

            const result = await warnedNames(tw, index);

            expect(result).to.eql([]);
        });

        it("should not count a declaration nested in a function", async () => {
            const { index, tw } = build(
                ["(function () { var helper; })();\n"],
                use,
            );

            const result = await warnedNames(tw, index);

            expect(result).to.eql([]);
        });

        it("should not count a declaration nested in a block", async () => {
            const { index, tw } = build(["{ let helper = 1; }\n"], use);

            const result = await warnedNames(tw, index);

            expect(result).to.eql([]);
        });
    });

    it("should not warn on a bare use in another story script file", async () => {
        const { index, scripts } = build(
            ["function helper() {}\n", "helper();\n"],
            ":: Start\nHi\n",
        );

        const result = await warnedNames(scripts[1], index);

        expect(result).to.eql([]);
    });

    it("should not warn on a bare use in a script passage", async () => {
        const { index, tw } = build(
            ["function helper() {}\n"],
            ":: Code [script]\nhelper();\n",
        );

        const result = await warnedNames(tw, index);

        expect(result).to.eql([]);
    });

    it("should warn on a name that's also a host global", async () => {
        const { index, tw } = build(
            ['var name = "Ann";\n'],
            ":: Start\n<<print name>>\n",
        );

        const result = await warnedNames(tw, index);

        expect(result).to.eql(["name"]);
    });

    it("should suggest `window` or `setup` in the message", async () => {
        const { index, tw } = build(
            ["function helper() {}\n"],
            ":: Start\n<<set $y to helper()>>\n",
        );

        const result = await warnedNames(tw, index);

        expect((await warnings(tw, index))[0].message).to.equal(
            "`helper` is declared in Story JavaScript, so passages can't see it; assign it to `window.helper` or `setup.helper` instead",
        );
    });

    it("should clear the warning when the story script file drops the declaration", async () => {
        const { index, tw } = build(
            ["function helper() {}\n"],
            ":: Start\n<<set $y to helper()>>\n",
        );
        expect(await warnedNames(tw, index)).to.eql(["helper"]);

        updateScriptFileIndex(
            buildDocument({
                uri: "file:///s0.js",
                languageId: "javascript",
                version: 2,
                content: "// gone\n",
            }),
            "story-script",
            ParseLevel.Full,
            index,
        );

        expect(await warnedNames(tw, index)).to.eql([]);
    });

    it("should warn without a format version", async () => {
        const { index, tw } = build(
            ["function helper() {}\n"],
            ":: Start\n<<set $y to helper()>>\n",
            { formatVersion: null },
        );

        const result = await warnedNames(tw, index);

        expect(result).to.eql(["helper"]);
    });

    it("should not warn in a passage that disables the code", async () => {
        const { index, tw } = build(
            ["function helper() {}\n"],
            `:: Start [tt3-disable ${code}]\n<<set $y to helper()>>\n`,
        );

        const result = await warnedNames(tw, index);

        expect(result).to.eql([]);
    });

    describe("indexing", () => {
        function buildUse() {
            const built = build(
                ["function helper() {}\nhelper();\n"],
                ":: Start\n<<set $y to helper()>>\n<<print helper>>\n",
            );
            const { tw, scripts } = built;
            return {
                ...built,
                passageAt: tw.positionAt(tw.getText().indexOf("helper")),
                scriptAt: scripts[0].positionAt(
                    scripts[0].getText().indexOf("helper"),
                ),
            };
        }

        it("should find no references from a passage use", () => {
            const { index, tw, passageAt } = buildUse();

            const result = getReferencesToSymbolAt(
                tw.uri,
                passageAt,
                index,
                true,
            );

            expect(result).to.be.undefined;
        });

        it("should find no references from a declaration", () => {
            const { index, scripts, scriptAt } = buildUse();

            const result = getReferencesToSymbolAt(
                scripts[0].uri,
                scriptAt,
                index,
                true,
            );

            expect(result).to.be.undefined;
        });

        it("should not rename a passage use", () => {
            const { index, tw, passageAt } = buildUse();

            expect(prepareRename(tw.uri, passageAt, index)).to.be.undefined;
            expect(generateRenames(tw.uri, passageAt, "other", index)).to.be
                .null;
        });

        it("should not rename a declaration", () => {
            const { index, scripts, scriptAt } = buildUse();

            expect(prepareRename(scripts[0].uri, scriptAt, index)).to.be
                .undefined;
            expect(generateRenames(scripts[0].uri, scriptAt, "other", index)).to
                .be.null;
        });

        it("should not report a bare name or declaration as never set", async () => {
            const { index, tw, scripts } = buildUse();

            const result = [
                ...(await generateDiagnostics(tw, index)),
                ...(await generateDiagnostics(scripts[0], index)),
            ].map((d) => d.code);

            expect(result).to.not.include("sugarcube-variable-never-set");
            expect(result).to.not.include("variable-never-set");
        });
    });
});
