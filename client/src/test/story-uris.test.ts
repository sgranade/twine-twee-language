import "mocha";
import { expect } from "chai";
import { URI } from "vscode-uri";

import { buildWorkspaceProvider } from "./builders";
import { resetConfig, updateConfigFromJson } from "../config";
import * as uut from "../story-uris";

describe("Story URIs", () => {
    beforeEach(() => {
        resetConfig();
    });

    describe("Story to Run", () => {
        const configured =
            '{"build":{"outputPath":"out","outputFilename":"game.html"}}';
        const lastBuilt = "file:///old/last.html";

        for (const [description, config, title, built, expected] of [
            [
                "the configured filename over everything else",
                configured,
                "My Story",
                lastBuilt,
                "file://placeholder/out/game.html",
            ],
            [
                "the story title's file over the last build",
                "{}",
                "My Story",
                lastBuilt,
                "file://placeholder/build/My-Story.html",
            ],
            [
                "the last build when nothing else is known",
                "{}",
                undefined,
                lastBuilt,
                lastBuilt,
            ],
            [
                "nothing when nothing is known",
                "{}",
                undefined,
                undefined,
                undefined,
            ],
        ] as const) {
            it(`should pick ${description}`, () => {
                updateConfigFromJson(config);

                const result = uut.findStoryToRun(
                    buildWorkspaceProvider({}),
                    title,
                    built === undefined ? undefined : URI.parse(built),
                );

                expect(result?.toString()).to.equal(expected);
            });
        }
    });
});
