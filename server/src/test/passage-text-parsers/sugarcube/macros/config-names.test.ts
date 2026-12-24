import "mocha";
import { expect } from "chai";
import { TextDocument } from "vscode-languageserver-textdocument";

import * as uut from "../../../../passage-text-parsers/sugarcube/macros/config-names";
import { tweeConfigFileToMacrosAndEnums } from "../../../../passage-text-parsers/sugarcube/macros";

describe("Macro names in T3LT config files", () => {
    const rename = (
        text: string,
        newName = "bar",
        uri = "file:///c.twee-config.yaml",
    ) => {
        const result = uut.renameInMacroConfig(
            { uri, text, version: null },
            "foo",
            newName,
        );
        const doc = TextDocument.create(uri, "yaml", 1, text);
        return { ...result, text: TextDocument.applyEdits(doc, result.edits) };
    };
    const yaml = (macros: string) => `sugarcube-2:\n  macros:\n${macros}`;

    // Each row is [description, macros before renaming foo to bar, after]
    for (const [what, before, after] of [
        ["a key", "    foo: {}\n", "    bar: {}\n"],
        ["a key with no value", "    foo:\n", "    bar:\n"],
        [
            "only `name` when the key differs",
            "    k:\n      name: foo\n",
            "    k:\n      name: bar\n",
        ],
        [
            "both the key and an equal `name`",
            "    foo:\n      name: foo\n",
            "    bar:\n      name: bar\n",
        ],
        [
            "nothing when only the key of a macro with another `name` matches",
            "    foo:\n      name: other\n",
            "    foo:\n      name: other\n",
        ],
        [
            "list entries, and only exact matches",
            "    a:\n      children: [foo, food, {name: foo, max: 1}, {name: a-foo}]\n" +
                "      parents:\n        - foo # Not foo\n        - Foo\n" +
                "      deprecatedSuggestions: ['foo', \"foo\", <<foo>>]\n",
            "    a:\n      children: [bar, food, {name: bar, max: 1}, {name: a-foo}]\n" +
                "      parents:\n        - bar # Not foo\n        - Foo\n" +
                "      deprecatedSuggestions: ['bar', \"bar\", <<foo>>]\n",
        ],
        [
            "only the name, not its comments, quotes, line endings or other text",
            "    # foo\r\n    'foo' :   # foo\r\n      description:  foo\r\n      parameters: [foo]\r\n",
            "    # foo\r\n    'bar' :   # foo\r\n      description:  foo\r\n      parameters: [foo]\r\n",
        ],
        [
            "a block scalar",
            "    k:\n      name: |- # foo\n        foo\n",
            "    k:\n      name: |- # foo\n        bar\n",
        ],
        [
            "a macro whose contents are aliased elsewhere",
            "    foo: &f\n      container: true\n    b: *f\n",
            "    bar: &f\n      container: true\n    b: *f\n",
        ],
        [
            "a macro that overrides a merged `name`",
            "    b: &b\n      name: baz\n    k:\n      <<: *b\n      name: foo\n",
            "    b: &b\n      name: baz\n    k:\n      <<: *b\n      name: bar\n",
        ],
    ]) {
        it(`should rename ${what}`, () => {
            const result = rename(yaml(before));

            expect(result.text).to.equal(yaml(after));
            expect(result.problem).to.be.undefined;
        });
    }

    it("should rename in tab-indented JSON", () => {
        const text =
            '{\r\n\t"sugarcube-2": {\r\n\t\t"macros": {\r\n\t\t\t"foo": { "children": ["foo", "x"] }\r\n\t\t},\r\n\t\t"enums": { "foo": "foo" }\r\n\t}\r\n}';

        const result = rename(text, "null", "file:///c.twee-config.json");

        expect(result.text).to.equal(
            text
                .replace('"foo": { ', '"null": { ')
                .replace('["foo"', '["null"'),
        );
    });

    for (const newName of ["null", "true", "False", "nullable"]) {
        it(`should leave a macro named ${newName} after renaming to it`, () => {
            const result = rename(
                yaml(
                    "    foo:\n      name: foo\n    k: {children: [foo]}\n    'foo2': {}\n",
                ),
                newName,
            );

            const { macrosAndEnums } = tweeConfigFileToMacrosAndEnums(
                result.text,
                true,
            );
            expect(macrosAndEnums?.macros[0].name).to.equal(newName);
            expect(macrosAndEnums?.macros[0].parents).to.eql(["k"]);
            expect(result.text.includes('"')).to.equal(newName !== "nullable");
        });
    }

    it("should quote `yes` only for YAML 1.1", () => {
        const text = yaml("    foo: {}\n");

        expect(rename(text, "yes").text).to.contain("    yes: {}");
        expect(rename(`%YAML 1.1\n---\n${text}`, "yes").text).to.contain(
            '    "yes": {}',
        );
    });

    // Each row is [macros, whether they declare foo, whether they declare bar]
    for (const [macros, declaresOld, declaresNew] of [
        ["    foo: {}\n    k: {name: bar}\n", true, true],
        ["    foo: {name: bar}\n", false, true],
        ["    k: {children: [foo, bar]}\n", false, false],
        ["    k: &k {name: bar}\n    l: {<<: *k, name: foo}\n", true, true],
    ] as const) {
        it(`should report which names ${JSON.stringify(macros)} declares`, () => {
            const result = rename(yaml(macros));

            expect(result.declaresOld).to.equal(declaresOld);
            expect(result.declaresNew).to.equal(declaresNew);
        });
    }

    // Each row is [description, config, problem]
    for (const [what, text, problem] of [
        [
            "a merged `name`",
            yaml("    k: &k {name: foo}\n    l: {<<: *k}\n"),
            "indirect",
        ],
        [
            "merged children, from a list of merges",
            `x: &x {children: [foo]}\ny: &y {}\n${yaml("    l: {<<: [*y, *x]}\n")}`,
            "indirect",
        ],
        [
            "merged macros",
            `x: &x {foo: {}}\n${yaml("    <<: *x\n")}`,
            "indirect",
        ],
        [
            "an aliased list entry",
            yaml("    a: {name: &n foo}\n    b: {children: [*n]}\n"),
            "indirect",
        ],
        ["an aliased key", `x: &x foo\n${yaml("    *x : {}\n")}`, "indirect"],
        [
            "an aliased macro",
            yaml("    a: &a {name: foo}\n    b: *a\n"),
            "indirect",
        ],
        [
            "a name whose anchor something else uses",
            yaml("    a: {name: &n foo, description: *n}\n"),
            "indirect",
        ],
        [
            "a key that another macro already has",
            yaml("    foo: {}\n    bar: {name: other}\n"),
            "key-taken",
        ],
        ["broken YAML", yaml("    foo: {\n"), "unparsable"],
        ["an unresolved alias", yaml("    foo: *nope\n"), "unparsable"],
    ]) {
        it(`should report ${what} as ${problem}`, () => {
            expect(rename(text).problem).to.equal(problem);
        });
    }

    it("should report a JSON config that's only valid as YAML", () => {
        const result = rename(
            '{"sugarcube-2": {"macros": {"foo": {},}}}',
            "bar",
            "file:///c.twee-config.json",
        );

        expect(result.problem).to.equal("unparsable");
    });

    it("should ignore a broken config that only has longer names", () => {
        expect(rename(yaml("    food: {\n    a-foo")).problem).to.be.undefined;
    });

    for (const text of [
        "",
        "[]",
        "x: foo",
        "sugarcube-2:",
        "sugarcube-2: {macros: foo}",
    ]) {
        it(`should find nothing in ${JSON.stringify(text)}`, () => {
            const result = rename(text);

            expect(result.edits).to.eql([]);
            expect(result.problem).to.be.undefined;
        });
    }
});
