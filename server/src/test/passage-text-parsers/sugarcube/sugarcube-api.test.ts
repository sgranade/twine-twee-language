import "mocha";
import { expect } from "chai";

import * as uut from "../../../passage-text-parsers/sugarcube/sugarcube-api";

describe("SugarCube API Catalog", () => {
    describe("Root Members", () => {
        const dropIn = (path: string) => ({
            since: "2.37.0",
            replacement: `\`${path}\``,
            dropIn: path,
        });
        const members: [string, uut.RootMemberApi][] = [
            ["<MacroContext>.args", { since: "2.0.0", kind: "property" }],
            ["<MacroContext>.args.full", { since: "2.0.0", kind: "property" }],
            ["<MacroContext>.args.raw", { since: "2.0.0", kind: "property" }],
            ["<MacroContext>.name", { since: "2.0.0", kind: "property" }],
            ["<MacroContext>.output", { since: "2.0.0", kind: "property" }],
            ["<MacroContext>.parent", { since: "2.0.0", kind: "property" }],
            ["<MacroContext>.parser", { since: "2.0.0", kind: "property" }],
            ["<MacroContext>.payload", { since: "2.0.0", kind: "property" }],
            ["<MacroContext>.self", { since: "2.0.0", kind: "property" }],
            ["<MacroContext>.error", { since: "2.0.0", kind: "method" }],
            [
                "<MacroContext>.contextFilter",
                { since: "2.37.0", kind: "method" },
            ],
            ["<MacroContext>.contextFind", { since: "2.37.0", kind: "method" }],
            ["<MacroContext>.contextSome", { since: "2.37.0", kind: "method" }],
            [
                "<MacroContext>.shadowHandler",
                { since: "2.37.0", kind: "method" },
            ],
            [
                "<MacroContext>.contextHas",
                {
                    since: "2.0.0",
                    kind: "method",
                    deprecated: dropIn("<MacroContext>.contextSome"),
                },
            ],
            [
                "<MacroContext>.contextSelect",
                {
                    since: "2.0.0",
                    kind: "method",
                    deprecated: dropIn("<MacroContext>.contextFind"),
                },
            ],
            [
                "<MacroContext>.contextSelectAll",
                {
                    since: "2.0.0",
                    kind: "method",
                    deprecated: dropIn("<MacroContext>.contextFilter"),
                },
            ],
            [
                "<MacroContext>.createShadowWrapper",
                {
                    since: "2.14.0",
                    kind: "method",
                    deprecated: dropIn("<MacroContext>.shadowHandler"),
                },
            ],
            ["<Passage>.tags", { since: "2.0.0", kind: "property" }],
            ["<Passage>.text", { since: "2.0.0", kind: "property" }],
            ["<Passage>.processText", { since: "2.0.0", kind: "method" }],
            ["<Passage>.id", { since: "2.37.0", kind: "property" }],
            ["<Passage>.name", { since: "2.37.0", kind: "property" }],
            [
                "<Passage>.domId",
                {
                    since: "2.0.0",
                    kind: "property",
                    deprecated: dropIn("<Passage>.id"),
                },
            ],
            [
                "<Passage>.title",
                {
                    since: "2.0.0",
                    kind: "property",
                    deprecated: dropIn("<Passage>.name"),
                },
            ],
            [
                "<Passage>.description",
                {
                    since: "2.0.0",
                    kind: "method",
                    deprecated: { since: "2.37.0" },
                },
            ],
        ];

        for (const [path, expected] of members) {
            it(`should catalog ${path}`, () => {
                const result = uut.rootMemberApis.get(path);

                expect(result).to.eql(expected);
            });
        }

        it("should catalog only the documented members", () => {
            const result = [...uut.rootMemberApis.keys()];

            expect(result).to.have.members(members.map(([path]) => path));
        });
    });

    describe("Global Lookups", () => {
        const names = [
            "<MacroContext>",
            "<MacroContext>.name",
            "<MacroContext>.contextHas",
            "<Passage>",
            "<Passage>.tags",
            "<Passage>.title",
            "name",
            "args",
            "args.full",
            "contextHas",
            "domId",
            "title",
        ];

        const lookups: Record<string, { has(key: string): boolean }> = {
            apiIntroducedIn: uut.apiIntroducedIn,
            apiObjectIntroducedIn: uut.apiObjectIntroducedIn,
            completableApis: uut.completableApis,
            apiKinds: uut.apiKinds,
            deprecatedApis: uut.deprecatedApis,
            builtInVarsAndProperties: uut.builtInVarsAndProperties,
            builtinVars: uut.builtinVars,
            sugarCubeExports: uut.sugarCubeExports,
        };

        for (const name of names) {
            it(`should leave ${name} out of the global-path lookups`, () => {
                const result = Object.entries(lookups)
                    .filter(([, lookup]) => lookup.has(name))
                    .map(([lookupName]) => lookupName);

                expect(result).to.be.empty;
            });
        }

        it("should keep the global tags() function in the global lookups", () => {
            const result = [
                uut.apiIntroducedIn.get("tags"),
                uut.builtInVarsAndProperties.has("tags"),
                uut.completableApis.has("tags"),
            ];

            expect(result).to.eql(["2.0.0", true, true]);
        });
    });
});
