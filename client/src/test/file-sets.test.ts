import "mocha";
import { expect } from "chai";
import { URI } from "vscode-uri";

import {
    fixedPath,
    includeCopies,
    resolveFileSets,
    resolveIncludeEntry,
    FileSetConfig,
    toProjectFiles,
} from "../file-sets";
import { FileType, WorkspaceProvider } from "../workspace-provider";
import { buildWorkspaceProvider } from "./builders";

function globToRegExp(glob: string): RegExp {
    let re = "";
    for (let i = 0; i < glob.length; i++) {
        const c = glob[i];
        if (c === "*" && glob[i + 1] === "*") {
            if (glob[i + 2] === "/") {
                re += "(?:.*/)?";
                i += 2;
            } else {
                re += ".*";
                i += 1;
            }
        } else if (c === "*") re += "[^/]*";
        else if (c === "{") re += "(?:";
        else if (c === "}") re += ")";
        else if (c === ",") re += "|";
        else if (".+?^$()|[]\\".includes(c)) re += "\\" + c;
        else re += c;
    }
    return new RegExp("^" + re + "$");
}

function fakeWorkspace(
    files: string[],
    directories: string[] = [],
): WorkspaceProvider {
    const isDirectory = (uri: URI) =>
        uri.path === "/proj" ||
        directories.includes(uri.path.replace("/proj/", ""));
    const provider = buildWorkspaceProvider({});
    provider.rootWorkspaceUri = () => URI.parse("file:///proj");
    provider.findFiles = async (include, exclude) => {
        const inc = globToRegExp(include);
        const exc = exclude ? globToRegExp(exclude) : undefined;
        return files
            .filter((f) => inc.test(f) && !exc?.test(f))
            .map((f) => URI.parse(`file:///proj/${f}`));
    };
    provider.fs.stat = async (uri) => ({
        type: isDirectory(uri) ? FileType.Directory : FileType.File,
        ctime: 0,
        mtime: 0,
        size: 0,
    });
    provider.fs.readDirectory = async (uri) => {
        if (!isDirectory(uri)) throw new Error("not a directory");
        return [];
    };
    return provider;
}

/** Make a fake workspace give a path a specific type. */
function setType(workspace: WorkspaceProvider, path: string, type: FileType) {
    const { stat } = workspace.fs;
    workspace.fs.stat = async (uri) => ({
        ...(await stat(uri)),
        ...(uri.path === `/proj/${path}` ? { type } : {}),
    });
}

function names(uris: URI[]): string[] {
    return uris.map((u) => u.path.replace("/proj/", "")).sort();
}

const files = [
    "src/a.tw",
    "src/b.twee",
    "src/story.js",
    "src/vendor/lib.js",
    "inc/x.js",
    "inc/sub/y.js",
    "inc/style.css",
    "single.js",
    "other.txt",
];

function config(build: Partial<FileSetConfig["build"]>): FileSetConfig {
    return {
        build: {
            storySourceFiles: ["src/**/*"],
            outputPath: "dist",
            ...build,
        },
    };
}

describe("Fixed Paths", () => {
    for (const [pattern, expected] of [
        ["src/ch*/**/*.tw", "src"],
        ["src/deep/**/*.tw", "src/deep"],
        ["src/ch?/a.tw", "src"],
        ["src/{a,b}/*.js", "src"],
        ["src/{a/b,c}/*.js", "src"],
        ["src/[ab]/a.tw", "src"],
        ["src/main.{tw,twee}", "src"],
        ["**/*.tw", ""],
        ["*.tw", ""],
        ["src/main.tw", "src/main.tw"],
        ["src", "src"],
    ]) {
        it(`should find that the fixed path of "${pattern}" is "${expected}"`, () => {
            expect(fixedPath(pattern)).to.equal(expected);
        });
    }
});

describe("File-Set Resolution", () => {
    it("should split story source files into Twee files and story scripts", async () => {
        const result = await resolveFileSets(
            config({}),
            fakeWorkspace(files, ["inc"]),
        );

        expect(names(result.tweeFiles)).to.eql(["src/a.tw", "src/b.twee"]);
        expect(names(result.storyScriptFiles)).to.eql([
            "src/story.js",
            "src/vendor/lib.js",
        ]);
    });

    it("should subtract ignores from story scripts and Twee files", async () => {
        const result = await resolveFileSets(
            config({ ignores: ["src/vendor/**", "src/b.twee"] }),
            fakeWorkspace(files, ["inc"]),
        );

        expect(names(result.storyScriptFiles)).to.eql(["src/story.js"]);
        expect(names(result.tweeFiles)).to.eql(["src/a.tw"]);
    });

    it("should expand a directory entry recursively and keep only .js files", async () => {
        const result = await resolveFileSets(
            config({ includeSourcePaths: ["inc/"] }),
            fakeWorkspace(files, ["inc"]),
        );

        expect(names(result.includedScripts)).to.eql([
            "inc/sub/y.js",
            "inc/x.js",
        ]);
    });

    it("should keep a file entry as written and drop it if it isn't .js", async () => {
        const result = await resolveFileSets(
            config({ includeSourcePaths: ["single.js", "other.txt"] }),
            fakeWorkspace(files, ["inc"]),
        );

        expect(names(result.includedScripts)).to.eql(["single.js"]);
    });

    it("should follow links to folders and files", async () => {
        const workspace = fakeWorkspace(files, ["inc"]);
        setType(workspace, "inc", FileType.Directory | FileType.SymbolicLink);
        setType(workspace, "single.js", FileType.File | FileType.SymbolicLink);

        const result = await resolveFileSets(
            config({ includeSourcePaths: ["inc", "single.js"] }),
            workspace,
        );

        expect(names(result.includedScripts)).to.eql([
            "inc/sub/y.js",
            "inc/x.js",
            "single.js",
        ]);
    });

    it("should subtract ignores from included scripts", async () => {
        const result = await resolveFileSets(
            config({ includeSourcePaths: ["inc"], ignores: ["inc/sub/**"] }),
            fakeWorkspace(files, ["inc"]),
        );

        expect(names(result.includedScripts)).to.eql(["inc/x.js"]);
    });

    it("should keep only the .js files that a pattern matches", async () => {
        const result = await resolveFileSets(
            config({ includeSourcePaths: ["inc/*"] }),
            fakeWorkspace(files, ["inc"]),
        );

        expect(names(result.includedScripts)).to.eql(["inc/x.js"]);
    });

    for (const [entry, outputPath, expected] of [
        ["pub", "pub/out", ["pub/a.js", "pub/outer.js"]],
        ["pub/**", "pub/out/", ["pub/a.js", "pub/outer.js"]],
        ["**/*.js", "./pub", ["b.js"]],
        ["pub/out", "pub", []],
        ["pub/a.js", "pub", []],
        ["pub", ".", ["pub/a.js", "pub/out/a.js", "pub/outer.js"]],
        ["pub", "..", ["pub/a.js", "pub/out/a.js", "pub/outer.js"]],
    ] as [string, string, string[]][]) {
        it(`should find ${JSON.stringify(expected)} for the include entry "${entry}" when building to "${outputPath}"`, async () => {
            const result = await resolveFileSets(
                config({ includeSourcePaths: [entry], outputPath }),
                fakeWorkspace(
                    ["pub/a.js", "pub/out/a.js", "pub/outer.js", "b.js"],
                    ["pub", "pub/out"],
                ),
            );

            expect(names(result.includedScripts)).to.eql(expected);
        });
    }

    it("should list a file in both sets only as a story script", async () => {
        const result = await resolveFileSets(
            config({ includeSourcePaths: ["src", "inc"] }),
            fakeWorkspace(files, ["src", "inc"]),
        );

        expect(names(result.storyScriptFiles)).to.include("src/story.js");
        expect(names(result.includedScripts)).to.eql([
            "inc/sub/y.js",
            "inc/x.js",
        ]);
    });

    it("should skip include entries that don't exist", async () => {
        const workspace = fakeWorkspace(files, ["inc"]);
        workspace.fs.stat = async () => {
            throw new Error("not found");
        };

        const result = await resolveFileSets(
            config({ includeSourcePaths: ["missing"] }),
            workspace,
        );

        expect(result.includedScripts).to.eql([]);
    });

    it("should resolve an empty folder w/o an error", async () => {
        const result = await resolveFileSets(
            config({ includeSourcePaths: ["empty"] }),
            fakeWorkspace(files, ["empty"]),
        );

        expect(result.includeEntries).to.eql([
            {
                entry: "empty",
                isDirectory: true,
                sourceUri: URI.parse("file:///proj/empty"),
                files: [],
            },
        ]);
    });

    it("should record a pattern whose fixed path is a file as unreadable", async () => {
        const result = await resolveFileSets(
            config({ includeSourcePaths: ["single.js/**"] }),
            fakeWorkspace(files),
        );

        expect(toProjectFiles(result).failedIncludeEntries).to.eql([
            {
                entry: "single.js/**",
                missing: false,
                reason: "not a directory",
            },
        ]);
    });

    for (const [description, failing, code, missing, type] of [
        ["missing if it doesn't exist", "stat", "FileNotFound", true],
        ["unreadable if it can't be accessed", "stat", "NoPermissions", false],
        ["unreadable if the error has no code", "stat", undefined, false],
        [
            "unreadable if it's a folder that can't be listed",
            "readDirectory",
            "NoPermissions",
            false,
        ],
        [
            "missing if it's a folder that's deleted before it's listed",
            "readDirectory",
            "FileNotFound",
            true,
        ],
        [
            "unreadable if it's a link to a folder that can't be listed",
            "readDirectory",
            "NoPermissions",
            false,
            FileType.Directory | FileType.SymbolicLink,
        ],
        [
            "missing if it's a broken link",
            "readDirectory",
            "FileNotFound",
            true,
            FileType.SymbolicLink,
        ],
    ] as [
        string,
        "stat" | "readDirectory",
        string | undefined,
        boolean,
        FileType?,
    ][]) {
        for (const [written, entry] of [
            ["bad/", "bad"],
            ["bad/**/*.js", "bad/**/*.js"],
        ]) {
            it(`should record the include entry "${written}" as ${description}`, async () => {
                const error = Object.assign(new Error("boom"), { code });
                const workspace = fakeWorkspace(files, ["bad", "inc"]);
                if (type !== undefined) setType(workspace, "bad", type);
                const original: (uri: URI) => Thenable<unknown> =
                    workspace.fs[failing];
                Object.assign(workspace.fs, {
                    [failing]: async (uri: URI) => {
                        if (uri.path.endsWith("/bad")) throw error;
                        return original(uri);
                    },
                });

                const result = await resolveFileSets(
                    config({ includeSourcePaths: [written, "inc"] }),
                    workspace,
                );
                const sent = toProjectFiles(result);

                expect(result.includeEntries[0]).to.eql({
                    entry,
                    error,
                    missing,
                });
                expect(sent.failedIncludeEntries).to.eql([
                    { entry, missing, reason: "boom" },
                ]);
                expect(sent.includedScripts).to.eql([
                    "file:///proj/inc/x.js",
                    "file:///proj/inc/sub/y.js",
                ]);
                expect(names(result.tweeFiles)).to.eql([
                    "src/a.tw",
                    "src/b.twee",
                ]);
            });
        }
    }

    for (const [description, patterns, expected, expectedLog = []] of [
        [
            "one for patterns that share a fixed path",
            ["gone/**/*.tw", "gone/**/*.js", " gone/*.css ", "./gone/*.vtt"],
            ["gone"],
        ],
        ["one w/o its trailing slash", ["gone/"], ["gone"]],
        ["a file", ["src/mian.tw"], ["src/mian.tw"]],
        [
            "several in config order",
            ["scirpts/**/*.js", "src/**/*.tw", "src/gone/*.tw"],
            ["scirpts", "src/gone"],
        ],
        ["a broken link", ["broken/**/*.tw"], ["broken"]],
        ["none if nothing matches", ["src/**/*.twe", "src/a.tw"], []],
        ["none for the root", ["**/*.twe", "*.twe", "./*.twe"], []],
        ["none if a path can't be checked", ["locked/**/*.tw"], [], ["locked"]],
    ] as [string, string[], string[], string[]?][]) {
        it(`should find missing source paths: ${description}`, async () => {
            const existing = ["/proj/src", "/proj/src/a.tw", "/proj/broken"];
            const fail = (code: string) => {
                throw Object.assign(new Error(code), { code });
            };
            const workspace = fakeWorkspace(files, ["src"]);
            setType(workspace, "broken", FileType.SymbolicLink);
            const { stat } = workspace.fs;
            workspace.fs.stat = async (uri) => {
                if (uri.path === "/proj/locked") fail("NoPermissions");
                if (!existing.includes(uri.path)) fail("FileNotFound");
                return stat(uri);
            };
            workspace.fs.readDirectory = async () => fail("FileNotFound");
            const logged: string[] = [];

            const result = await resolveFileSets(
                config({ storySourceFiles: patterns }),
                workspace,
                (path) => logged.push(path),
            );

            expect(result.missingSourcePaths).to.eql(expected);
            expect(toProjectFiles(result).missingSourcePaths).to.eql(expected);
            expect(logged).to.eql(expectedLog);
        });
    }

    it("should list as included scripts the .js files the build copies w/o story scripts", async () => {
        const workspace = fakeWorkspace(files, ["inc", "src"]);
        const cfg = config({
            includeSourcePaths: ["inc/", "single.js", "src"],
            ignores: ["inc/sub/**"],
        });

        const result = await resolveFileSets(cfg, workspace);
        const copiedScripts = result.includeEntries
            .flatMap((include) =>
                "error" in include
                    ? []
                    : includeCopies(include, URI.parse("file:///proj/dist")),
            )
            .map((copy) => copy.source)
            .filter((f) => f.path.endsWith(".js"));

        expect(names(result.includedScripts)).to.eql(
            names(copiedScripts).filter(
                (f) => !names(result.storyScriptFiles).includes(f),
            ),
        );
    });
});

describe("Include Copies", () => {
    it("should copy a directory entry's files beneath their sub-directories", async () => {
        const workspace = fakeWorkspace(files, ["inc"]);
        const include = await resolveIncludeEntry(
            "inc/",
            { outputPath: "dist" },
            workspace,
        );

        const result = includeCopies(include, URI.parse("file:///proj/dist"));

        expect(
            result.map((c) => [c.source.path, c.destination.path]).sort(),
        ).to.eql([
            ["/proj/inc/style.css", "/proj/dist/style.css"],
            ["/proj/inc/sub/y.js", "/proj/dist/sub/y.js"],
            ["/proj/inc/x.js", "/proj/dist/x.js"],
        ]);
    });

    it("should copy a linked folder's files as it does a folder's", async () => {
        const workspace = fakeWorkspace(files, ["inc"]);
        setType(workspace, "inc", FileType.Directory | FileType.SymbolicLink);
        const include = await resolveIncludeEntry(
            "inc",
            { outputPath: "dist" },
            workspace,
        );

        const result = includeCopies(include, URI.parse("file:///proj/dist"));

        expect(result.map((c) => c.destination.path).sort()).to.eql([
            "/proj/dist/style.css",
            "/proj/dist/sub/y.js",
            "/proj/dist/x.js",
        ]);
    });

    it("should copy a file entry's file into the build directory", async () => {
        const workspace = fakeWorkspace(["deep/one.js"]);
        const include = await resolveIncludeEntry(
            "deep/one.js",
            { outputPath: "dist" },
            workspace,
        );

        const result = includeCopies(include, URI.parse("file:///proj/dist"));

        expect(result.map((c) => c.destination.path)).to.eql([
            "/proj/dist/one.js",
        ]);
    });

    for (const [entry, expected, ignores] of [
        ["assets/**", ["b.png", "ui/icon.png", "ui/icon.psd"]],
        ["assets/**/*.png", ["b.png", "ui/icon.png"]],
        ["assets/ui/*.png", ["icon.png"]],
        ["assets/**/*.{png,psd}", ["b.png", "ui/icon.png", "ui/icon.psd"]],
        ["**/*.png", ["assets/b.png", "assets/ui/icon.png"]],
        ["assets/**/*.gif", []],
        ["assets/**", ["b.png"], ["assets/ui/**"]],
        ["assets/**", ["b.png"], ["**/*.{psd,gif}", "assets/ui/*.png"]],
        [
            "assets/**/*.{png,psd}",
            ["b.png"],
            ["**/*.{psd,gif}", "assets/ui/*.png"],
        ],
    ] as [string, string[], string[]?][]) {
        it(`should copy the files that match "${entry}"${ignores ? ` w/o ${JSON.stringify(ignores)}` : ""} relative to its fixed path`, async () => {
            const workspace = fakeWorkspace(
                ["assets/b.png", "assets/ui/icon.png", "assets/ui/icon.psd"],
                // The old offer to create folders could leave one named after a pattern
                ["assets", "assets/ui", "assets/**"],
            );
            const include = await resolveIncludeEntry(
                entry,
                { ignores, outputPath: "dist" },
                workspace,
            );

            const result = includeCopies(
                include,
                URI.parse("file:///proj/dist"),
            );

            expect(
                result
                    .map((c) => c.destination.path.replace("/proj/dist/", ""))
                    .sort(),
            ).to.eql(expected);
        });
    }
});
