import "mocha";
import { expect } from "chai";

import { Configuration } from "../constants";
import { currentConfig, resetConfig, updateConfigFromJson } from "../config";
import * as uut from "../legacy-config";

/** Build legacy settings, where every setting has a default as in package.json. */
function buildSettings(
    values: Partial<
        Record<Configuration, Omit<uut.InspectedSetting, "defaultValue">>
    >,
) {
    const erased: string[] = [];
    return {
        erased,
        inspect: (item: Configuration) => ({
            defaultValue: "default",
            ...values[item],
        }),
        erase: async (item: Configuration) => {
            erased.push(item);
        },
    };
}

describe("Legacy Config", () => {
    beforeEach(() => {
        resetConfig();
    });

    it("should leave the config alone when no legacy setting was set", async () => {
        updateConfigFromJson(
            '{"build":{"storySourceFiles":["story/*.tw"],"outputPath":"out","outputFilename":"game.html"}}',
        );
        const before = structuredClone(currentConfig);
        const settings = buildSettings({});

        const result = await uut.migrateLegacyConfig(settings);

        expect(result).to.be.false;
        expect(currentConfig).to.eql(before);
        expect(settings.erased).to.be.empty;
    });

    it("should move the settings that were set and erase only those", async () => {
        const settings = buildSettings({
            [Configuration.StoryFilesDirectory]: { globalValue: "story" },
            [Configuration.OutputFile]: { workspaceValue: "game.html" },
        });

        const result = await uut.migrateLegacyConfig(settings);

        expect(result).to.be.true;
        expect(currentConfig.build.storySourceFiles).to.include(
            "story/**/*.{tw,twee}",
        );
        expect(currentConfig.build.outputFilename).to.equal("game.html");
        expect(currentConfig.build.outputPath).to.equal("build");
        expect(settings.erased).to.eql([
            Configuration.StoryFilesDirectory,
            Configuration.OutputFile,
        ]);
    });

    it("should prefer a setting's most specific value", async () => {
        const settings = buildSettings({
            [Configuration.BuildDirectory]: {
                globalValue: "global",
                workspaceValue: "workspace",
                workspaceFolderValue: "folder",
            },
        });

        await uut.migrateLegacyConfig(settings);

        expect(currentConfig.build.outputPath).to.equal("folder");
    });

    it("should turn blank directories into valid paths", async () => {
        const settings = buildSettings({
            [Configuration.StoryFilesDirectory]: { globalValue: "" },
            [Configuration.StoryFormatsDirectory]: { globalValue: "" },
            [Configuration.BuildDirectory]: { globalValue: "" },
            [Configuration.IncludeDirectory]: { globalValue: "" },
        });

        await uut.migrateLegacyConfig(settings);

        const { build } = currentConfig;
        expect(build.storySourceFiles).to.include("**/*.{tw,twee}");
        expect(build.storyFormatPaths).to.eql(["."]);
        expect(build.outputPath).to.equal(".");
        expect(build.includeSourcePaths).to.eql([]);
    });

    it("should keep the config and the settings if a setting isn't valid", async () => {
        const settings = buildSettings({
            [Configuration.BuildDirectory]: { globalValue: "/absolute" },
        });
        let error: Error | undefined;

        try {
            await uut.migrateLegacyConfig(settings);
        } catch (e: any) {
            error = e;
        }

        expect(error?.message).to.include("outputPath");
        expect(currentConfig.build.outputPath).to.equal("build");
        expect(settings.erased).to.be.empty;
    });
});
