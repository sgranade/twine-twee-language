import "mocha";
import { expect } from "chai";
import { URI } from "vscode-uri";

import { buildWorkspaceProvider } from "./builders";
import {
    findMissingProjectFolders,
    ProjectFolderConfig,
} from "../project-folders";

/**
 * Find the missing folders in a project.
 *
 * @param build Settings that differ from an empty project's.
 * @param errorCodes Codes of the errors from listing paths, or undefined for folders that exist. Paths that aren't here don't exist.
 * @returns Paths of the missing folders, and of the folders whose errors were logged.
 */
async function findMissing(
    build: Partial<ProjectFolderConfig["build"]>,
    errorCodes: Record<string, string | undefined> = {},
) {
    const relative = (uri: URI) => uri.path.replace(/^\/proj\/?/, "");
    const provider = buildWorkspaceProvider({});
    provider.rootWorkspaceUri = () => URI.parse("file:///proj");
    provider.fs.readDirectory = async (uri) => {
        const path = relative(uri);
        const code = path in errorCodes ? errorCodes[path] : "FileNotFound";
        if (code !== undefined) throw Object.assign(new Error(code), { code });
        return [];
    };
    const logged: string[] = [];
    const missing = await findMissingProjectFolders(
        {
            build: {
                storySourceFiles: [],
                includeSourcePaths: [],
                storyFormatPaths: [],
                outputPath: "",
                ...build,
            },
        },
        provider,
        (folder) => logged.push(relative(folder)),
    );
    return { missing: missing.map(relative), logged };
}

describe("Missing Project Folders", () => {
    for (const [pattern, expected] of [
        ["art/**", ["art"]],
        ["sub/*/a.js", ["sub"]],
        ["src/{a,b}/*.js", ["src"]],
        ["src/**/*.twee", ["src"]],
        ["story/*.tw", ["story"]],
        ["v1.2/*.tw", ["v1.2"]],
        ["src/main.tw", ["src"]],
        ["src/.assets", ["src/.assets"]],
        [" src/**/*.tw ", ["src"]],
        ["src/", ["src"]],
        ["**/*.tw", []],
        ["main.tw", []],
        ["./*.tw", []],
    ] as [string, string[]][]) {
        it(`should find ${JSON.stringify(expected)} for the story source "${pattern}"`, async () => {
            const { missing } = await findMissing({
                storySourceFiles: [pattern],
            });

            expect(missing).to.eql(expected);
        });
    }

    it("should find folders from every setting, each only once", async () => {
        const { missing } = await findMissing({
            storySourceFiles: ["src/**/*.tw", "src/**/*.js"],
            includeSourcePaths: ["include/", ".assets", "./src", "v1.2/"],
            storyFormatPaths: [".storyformats", "formats.d"],
            outputPath: "build",
        });

        expect(missing).to.have.members([
            "src",
            "include",
            ".assets",
            "v1.2",
            ".storyformats",
            "formats.d",
            "build",
        ]);
    });

    it("should skip folders that exist", async () => {
        const { missing } = await findMissing(
            { includeSourcePaths: ["include"], outputPath: "build" },
            { include: undefined },
        );

        expect(missing).to.eql(["build"]);
    });

    it("should neither check nor find include entries that look like files", async () => {
        const result = await findMissing(
            { includeSourcePaths: ["singel.js", "lib/single.js"] },
            { "lib/single.js": "FileNotADirectory" },
        );

        expect(result).to.eql({ missing: [], logged: [] });
    });

    it("should log folders that can't be checked and still find the others", async () => {
        const result = await findMissing(
            {
                includeSourcePaths: ["locked", "LICENSE", "include"],
                outputPath: "build",
            },
            { locked: "NoPermissions", LICENSE: "FileNotADirectory" },
        );

        expect(result).to.eql({
            missing: ["include", "build"],
            logged: ["locked", "LICENSE"],
        });
    });
});
