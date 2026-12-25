import "mocha";
import { expect } from "chai";

import * as uut from "../missing-path-warnings";

describe("Missing Path Warnings", () => {
    const inBuilds = (
        ...builds: [configVersion: number, paths: string[]][]
    ) => {
        const warnings = new uut.MissingPathWarnings();
        return builds.map(([version, paths]) =>
            warnings.nextWarning(paths, version),
        );
    };
    const warningOf = (paths: string) =>
        `These paths in \`storySourceFiles\` don't exist: ${paths}`;

    for (const [description, builds, expected] of [
        ["nothing if no path is missing", [[1, []]], [undefined]],
        [
            "every missing path in one warning",
            [[1, ["scirpts", "src/mian.tw"]]],
            [warningOf("`scirpts`, `src/mian.tw`")],
        ],
        [
            "each path once",
            [
                [1, ["scirpts"]],
                [1, ["scirpts"]],
                [1, []],
                [1, ["scirpts"]],
            ],
            [warningOf("`scirpts`"), undefined, undefined, undefined],
        ],
        [
            "only paths that went missing since",
            [
                [1, ["scirpts"]],
                [1, ["scirpts", "src"]],
                [1, ["scirpts", "src"]],
            ],
            [warningOf("`scirpts`"), warningOf("`src`"), undefined],
        ],
        [
            "every path again once the config file changes",
            [
                [1, ["scirpts"]],
                [2, ["scirpts"]],
                [2, ["scirpts"]],
            ],
            [warningOf("`scirpts`"), warningOf("`scirpts`"), undefined],
        ],
        [
            "nothing again if a build that began before a change ends after one that began later",
            [
                [2, ["scirpts"]],
                [1, ["scirpts"]],
                [2, ["scirpts"]],
            ],
            [warningOf("`scirpts`"), undefined, undefined],
        ],
    ] as [string, [number, string[]][], (string | undefined)[]][]) {
        it(`should warn of ${description}`, () => {
            expect(inBuilds(...builds)).to.eql(expected);
        });
    }
});
