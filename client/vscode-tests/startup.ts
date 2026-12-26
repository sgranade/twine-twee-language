/**
 * Startup tests that run inside VS Code. See `run.ts`.
 *
 * The tests in a suite share one window, so they run in order: the server
 * can't be stopped once a Twee file has been opened.
 */
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as vscode from "vscode";

import {
    name as PackageName,
    publisher as PackagePublisher,
} from "../../package.json";
import { ConfigFilename } from "../src/config";
import { CustomCommands } from "../src/constants";

type Tests = Record<string, () => Promise<void>>;

const EXTENSION_ID = `${PackagePublisher}.${PackageName}`;

const errors: string[] = []; // Error messages the extension has shown
const warnings: string[] = []; // Warning messages the extension has shown
const offers: string[] = []; // Offers the extension has made in suites that accept them

function projectFile(name: string): vscode.Uri {
    return vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, name);
}

async function read(name: string): Promise<string | undefined> {
    try {
        return new TextDecoder().decode(
            await vscode.workspace.fs.readFile(projectFile(name)),
        );
    } catch {
        return undefined;
    }
}

/** Run a command and return the error messages it showed. */
async function runCommand(command: string): Promise<string[]> {
    errors.length = 0;
    await vscode.commands.executeCommand(command);
    return [...errors];
}

/** Get the config file's contents with a different output path. */
async function configWithOutputPath(outputPath: string): Promise<string> {
    const config = JSON.parse((await read(ConfigFilename))!);
    config.build.outputPath = outputPath;
    return JSON.stringify(config);
}

/** Change build settings in the config file and wait for the reindex that follows. */
async function changeBuildSettings(settings: Record<string, unknown>) {
    const config = JSON.parse((await read(ConfigFilename))!);
    Object.assign(config.build, settings);
    await vscode.workspace.fs.writeFile(
        projectFile(ConfigFilename),
        Buffer.from(JSON.stringify(config)),
    );
    // Longer than it takes to reindex after the config file changes
    await new Promise((r) => setTimeout(r, 2000));
}

/** Start one of the extension's tasks. */
async function startTask(name: string) {
    const tasks = await vscode.tasks.fetchTasks({ type: "twine" });
    const ended = new Promise<void>((resolve) => {
        const listener = vscode.tasks.onDidEndTask(() => {
            listener.dispose();
            resolve();
        });
    });
    const execution = await vscode.tasks.executeTask(
        tasks.find((t) => t.name === name)!,
    );
    return { execution, ended };
}

/** Run the Build task and wait for it to end. */
async function runBuildTask() {
    const { ended } = await startTask("Build");
    await ended;
}

async function waitUntil(what: string, check: () => Promise<boolean>) {
    const deadline = Date.now() + 10_000;
    while (!(await check())) {
        assert.ok(Date.now() < deadline, `Timed out waiting until ${what}`);
        await new Promise((r) => setTimeout(r, 200));
    }
}

/** Whether the server has started, judging by what the author's told. */
async function serverStarted(): Promise<boolean> {
    const shown = await runCommand(CustomCommands.DownloadStoryFormat);
    return !shown.some((e) => e.includes("Open a Twee file first"));
}

const project: Tests = {
    "Run Game asks for a build when it doesn't know the file": async () => {
        assert.deepEqual(await runCommand(CustomCommands.RunGame), [
            "Build the game first, or open a Twee file",
        ]);
        assert.equal(
            vscode.window.tabGroups.all.flatMap((g) => g.tabs).length,
            0,
        );
    },

    "builds use the config file's settings and leave it alone": async () => {
        const config = await read(ConfigFilename);

        assert.deepEqual(await runCommand(CustomCommands.BuildGame), []);
        const built = await read("out/Test-Story.html");
        assert.deepEqual(await runCommand(CustomCommands.BuildGameTest), []);
        const builtForTest = await read("out/Test-Story.html");

        assert.match(built ?? "", /Hello\./);
        assert.match(builtForTest ?? "", /options="debug"/);
        assert.equal(await read(ConfigFilename), config);
    },

    "build tasks are offered and work": async () => {
        await vscode.workspace.fs.delete(projectFile("out/Test-Story.html"));
        const tasks = await vscode.tasks.fetchTasks({ type: "twine" });
        assert.deepEqual(tasks.map((t) => t.name).sort(), [
            "Build",
            "Build (test mode)",
            "Watch",
            "Watch (test mode)",
        ]);

        await runBuildTask();

        assert.match((await read("out/Test-Story.html")) ?? "", /Hello\./);
    },

    "the Watch task rebuilds when .twee and .tw files change": async () => {
        const built = async () => (await read("out/Test-Story.html")) ?? "";
        await vscode.workspace.fs.delete(projectFile("out/Test-Story.html"));
        const { execution, ended } = await startTask("Watch");
        try {
            await waitUntil("the first build ends", async () =>
                (await built()).includes("Hello."),
            );
            for (const extension of ["twee", "tw"]) {
                const name = `story/watched.${extension}`;
                const save = (text: string) =>
                    vscode.workspace.fs.writeFile(
                        projectFile(name),
                        Buffer.from(`:: Watched\n${text}\n`),
                    );

                await save("Created.");
                await waitUntil(`${name} is built once created`, async () =>
                    (await built()).includes("Created."),
                );
                await save("Changed.");
                await waitUntil(`${name} is built once changed`, async () =>
                    (await built()).includes("Changed."),
                );
                await vscode.workspace.fs.delete(projectFile(name));
                await waitUntil(
                    `${name} is left out once deleted`,
                    async () => {
                        const html = await built();
                        return (
                            html.includes("Hello.") &&
                            !html.includes("Changed.")
                        );
                    },
                );
            }
        } finally {
            execution.terminate();
            await ended;
            // They're still there if the test failed partway
            for (const extension of ["twee", "tw"]) {
                fs.rmSync(projectFile(`story/watched.${extension}`).fsPath, {
                    force: true,
                });
            }
        }
    },

    "builds use a config file that was only just saved": async () => {
        await vscode.workspace.fs.writeFile(
            projectFile(ConfigFilename),
            Buffer.from(await configWithOutputPath("changed")),
        );

        assert.deepEqual(await runCommand(CustomCommands.BuildGame), []);

        assert.ok(await read("changed/Test-Story.html"));
    },

    "build tasks use config file edits that VS Code saves for them":
        async () => {
            const uri = projectFile(ConfigFilename);
            await vscode.window.showTextDocument(uri);
            // Repeat it, since a build that loses this race only does so sometimes
            for (const outputPath of ["edited1", "edited2", "edited3"]) {
                const edit = new vscode.WorkspaceEdit();
                edit.replace(
                    uri,
                    new vscode.Range(0, 0, 999, 0),
                    await configWithOutputPath(outputPath),
                );
                await vscode.workspace.applyEdit(edit);

                await runBuildTask();

                assert.ok(
                    await read(`${outputPath}/Test-Story.html`),
                    outputPath,
                );
            }
        },

    "builds stop if the config file has an error": async () => {
        const config = (await read(ConfigFilename))!;
        await vscode.workspace.fs.delete(
            projectFile("edited3/Test-Story.html"),
        );
        await vscode.workspace.fs.writeFile(
            projectFile(ConfigFilename),
            Buffer.from("{"),
        );

        const shown = await runCommand(CustomCommands.BuildGame);

        assert.match(shown[0] ?? "", /issues with tt3\.config\.json/);
        assert.equal(await read("edited3/Test-Story.html"), undefined);
        await vscode.workspace.fs.writeFile(
            projectFile(ConfigFilename),
            Buffer.from(config),
        );
    },

    "the server starts only when a Twee file is opened": async () => {
        assert.equal(await serverStarted(), false);

        await vscode.workspace.openTextDocument(
            projectFile("story/story.twee"),
        );

        // The format comes from the server, so this also shows that startup
        // ran to the end, which registering a command twice would prevent
        await waitUntil("the server reports the story format", async () => {
            // The command doesn't wait for this error, so it may come later
            await vscode.commands.executeCommand(
                CustomCommands.DownloadStoryFormat,
            );
            return errors.some((e) =>
                e.includes("story format Test isn't currently supported"),
            );
        });
        const tasks = await vscode.tasks.fetchTasks({ type: "twine" });
        assert.equal(tasks.length, 4);
    },

    "Reindex Project picks up a file that was added without an event":
        async () => {
            const story = projectFile("story/story.twee");
            await vscode.window.showTextDocument(story);
            const duplicateReported = async () =>
                vscode.languages
                    .getDiagnostics(story)
                    .some((d) => d.code === "multiple-passage-definitions");
            const added = projectFile("story/unwatched/added.twee");
            await vscode.workspace.fs.writeFile(
                added,
                Buffer.from(":: Start\nHello again.\n"),
            );
            // Longer than it takes to handle a file event
            await new Promise((r) => setTimeout(r, 2000));
            assert.equal(await duplicateReported(), false);

            assert.deepEqual(
                await runCommand(CustomCommands.ReindexProject),
                [],
            );
            await waitUntil("the added file is indexed", duplicateReported);

            assert.deepEqual(errors, []);
        },

    "Reindex Project warns of include entries that don't exist": async () => {
        warnings.length = 0;
        await changeBuildSettings({
            includeSourcePaths: ["extras", "include/", "scirpts"],
        });
        assert.deepEqual(warnings, []);

        assert.deepEqual(await runCommand(CustomCommands.ReindexProject), []);
        await waitUntil("a warning is shown", async () => warnings.length > 0);

        assert.deepEqual(warnings, [
            "Reindexed the project, but these paths in `tt3.config.json` don't exist: `scirpts`",
        ]);
        assert.deepEqual(errors, []);
    },

    "builds warn once of source paths that don't exist, and Reindex Project always does":
        async () => {
            const { build: original } = JSON.parse(
                (await read(ConfigFilename))!,
            );
            const buildWarnings = async (
                command = CustomCommands.BuildGame,
            ) => {
                warnings.length = 0;
                assert.deepEqual(await runCommand(command), []);
                return [...warnings];
            };
            const storySourceFiles = [
                "story/*.twee", // Not the duplicate passage in `unwatched`
                "story/**/*.nope",
                "scirpts/**/*.js",
                "extra-story/*.tw",
            ];
            await vscode.workspace.fs.createDirectory(
                projectFile("extra-story"),
            );
            warnings.length = 0;
            await changeBuildSettings({
                storySourceFiles,
                includeSourcePaths: ["extras", "extrs"],
                outputPath: "typo-out",
            });
            assert.deepEqual(warnings, []);

            await runCommand(CustomCommands.ReindexProject);
            await waitUntil(
                "a warning is shown",
                async () => warnings.length > 0,
            );
            assert.deepEqual(warnings, [
                "Reindexed the project, but these paths in `tt3.config.json` don't exist: `scirpts`, `extrs`",
            ]);

            await changeBuildSettings({ includeSourcePaths: ["extras"] });
            const scirpts =
                "These paths in `storySourceFiles` don't exist: `scirpts`";
            assert.deepEqual(await buildWarnings(), [scirpts]);
            assert.match(
                (await read("typo-out/Test-Story.html")) ?? "",
                /Hello\./,
            );
            assert.deepEqual(await buildWarnings(), []);
            assert.deepEqual(
                await buildWarnings(CustomCommands.BuildGameTest),
                [],
            );
            warnings.length = 0;
            await runBuildTask();
            assert.deepEqual(warnings, []);

            await vscode.workspace.fs.delete(projectFile("extra-story"), {
                recursive: true,
            });
            assert.deepEqual(await buildWarnings(), [
                "These paths in `storySourceFiles` don't exist: `extra-story`",
            ]);

            // It's shown even if there's nothing to build
            await changeBuildSettings({
                storySourceFiles: ["scirpts/**/*.js"],
            });
            assert.deepEqual(await buildWarnings(), [scirpts]);
            await changeBuildSettings(original);
        },

    "include entries can be links to folders, and broken links are missing":
        async () => {
            // Creating links on Windows needs special permission
            if (process.platform === "win32") return;
            await vscode.workspace.fs.writeFile(
                projectFile("linked-to/sub/linked.js"),
                Buffer.from(""),
            );
            fs.symlinkSync("linked-to", projectFile("link").fsPath);
            fs.symlinkSync("nowhere", projectFile("broken").fsPath);
            await changeBuildSettings({
                includeSourcePaths: ["link", "broken"],
                outputPath: "linked-out",
            });

            const shown = await runCommand(CustomCommands.BuildGame);
            assert.equal(shown.length, 1);
            assert.match(
                shown[0],
                /^Build failed: Problems copying included files\n.*broken/,
            );
            assert.equal(await read("linked-out/sub/linked.js"), "");

            warnings.length = 0;
            await runCommand(CustomCommands.ReindexProject);
            await waitUntil(
                "a warning is shown",
                async () => warnings.length > 0,
            );
            assert.deepEqual(warnings, [
                "Reindexed the project, but these paths in `tt3.config.json` don't exist: `broken`",
            ]);
            assert.deepEqual(errors, []);
        },

    "include entries can be patterns": async () => {
        for (const name of [
            "assets/b.png",
            "assets/ui/icon.png",
            "assets/ui/icon.psd",
            "assets/ui/skip.png",
            "assets/**/odd.png",
        ]) {
            // Windows doesn't allow `*` in names
            if (process.platform === "win32" && name.includes("*")) continue;
            await vscode.workspace.fs.writeFile(
                projectFile(name),
                Buffer.from(""),
            );
        }
        const listBuilt = (folder: string) =>
            fs
                .readdirSync(projectFile(folder).fsPath, { recursive: true })
                .map((name) => String(name).replaceAll("\\", "/"))
                .filter((name) => /\.(png|psd)$/.test(name))
                .sort();
        const odd = process.platform === "win32" ? [] : ["**/odd.png"];

        for (const [index, [entry, expected]] of (
            [
                ["assets/**", [...odd, "b.png", "ui/icon.png", "ui/icon.psd"]],
                ["assets/**/*.png", [...odd, "b.png", "ui/icon.png"]],
                ["assets/ui/*.png", ["icon.png"]],
                ["assets/ui/ico[mn].{png,gif}", ["icon.png"]],
            ] as [string, string[]][]
        ).entries()) {
            const outputPath = `patterns${index}`;
            await changeBuildSettings({
                includeSourcePaths: [entry],
                // Several with a group can't be searched for all at once
                ignores: ["**/skip.{png,gif}", "**/unused/**"],
                outputPath,
            });

            assert.deepEqual(await runCommand(CustomCommands.BuildGame), []);
            assert.deepEqual(listBuilt(outputPath), expected, entry);
        }

        await changeBuildSettings({
            includeSourcePaths: ["scirpts/**/*.js", "extras/*.nope"],
            ignores: undefined,
        });
        const shown = await runCommand(CustomCommands.BuildGame);
        assert.equal(shown.length, 1);
        assert.match(
            shown[0],
            /^Build failed: Problems copying included files\n`scirpts\/\*\*\/\*\.js`: .*scirpts[^\n]*$/,
        );
        warnings.length = 0;
        await runCommand(CustomCommands.ReindexProject);
        await waitUntil("a warning is shown", async () => warnings.length > 0);
        assert.deepEqual(warnings, [
            "Reindexed the project, but these paths in `tt3.config.json` don't exist: `scirpts/**/*.js`",
        ]);
    },

    "builds leave out what earlier builds wrote": async () => {
        await vscode.workspace.fs.writeFile(
            projectFile("pub/page.txt"),
            Buffer.from(""),
        );
        for (const entry of ["pub", "pub/**"]) {
            await changeBuildSettings({
                includeSourcePaths: [entry],
                outputPath: "pub/out",
            });
            for (let i = 0; i < 2; i++) {
                assert.deepEqual(
                    await runCommand(CustomCommands.BuildGame),
                    [],
                );
                assert.deepEqual(
                    fs.readdirSync(projectFile("pub/out").fsPath).sort(),
                    ["Test-Story.html", "page.txt"],
                );
            }
        }
    },

    "builds and Reindex Project report an include folder that can't be listed":
        async () => {
            // Windows ignores the folder's mode, and root can list it anyway
            if (process.platform === "win32" || process.getuid?.() === 0) {
                return;
            }
            const locked = projectFile("locked");
            await vscode.workspace.fs.writeFile(
                projectFile("locked/hidden.js"),
                Buffer.from(""),
            );
            fs.chmodSync(locked.fsPath, 0o000);
            try {
                errors.length = 0;
                await changeBuildSettings({
                    includeSourcePaths: ["locked", "extras"],
                    outputPath: "locked-out",
                });
                assert.deepEqual(errors, []);

                const shown = await runCommand(CustomCommands.BuildGame);
                assert.equal(shown.length, 1);
                assert.match(
                    shown[0],
                    /^Build failed: Problems copying included files\n.*permission denied.*locked/,
                );
                assert.ok(await read("locked-out/Test-Story.html"));
                assert.ok(await read("locked-out/readme.txt"));

                await runCommand(CustomCommands.ReindexProject);
                await waitUntil(
                    "an error is shown",
                    async () => errors.length > 0,
                );
                // Long enough for a second error to be shown
                await new Promise((r) => setTimeout(r, 1000));
                assert.deepEqual(errors, [
                    `Couldn't reindex the project. See the "Twine (Twee 3)" output for details.`,
                ]);
            } finally {
                fs.chmodSync(locked.fsPath, 0o755);
            }
        },
};

const scripts: Tests = {
    "SugarCube completions join VS Code's own in the story's .js files":
        async () => {
            await vscode.window.showTextDocument(
                projectFile("story/story.twee"),
            );
            // Add a `.` to the end of a file, then list its completions
            const openAndAddDot = async (name: string) => {
                const editor = await vscode.window.showTextDocument(
                    projectFile(name),
                );
                const { document } = editor;
                const end = document.positionAt(document.getText().length);
                // The `type` command only works if the window has focus
                assert.ok(await editor.edit((edit) => edit.insert(end, ".")));
                return async () => {
                    const list =
                        await vscode.commands.executeCommand<vscode.CompletionList>(
                            "vscode.executeCompletionItemProvider",
                            document.uri,
                            end.translate(0, 1),
                            ".",
                        );
                    return list.items.map(({ label }) =>
                        typeof label === "string" ? label : label.label,
                    );
                };
            };

            const inStory = await openAndAddDot("story/script.js");
            let labels: string[] = [];
            await waitUntil("both kinds of completion are listed", async () => {
                labels = await inStory();
                return labels.includes("gold") && labels.includes("fromJsDoc");
            }).catch((e) => {
                throw new Error(`${e.message}. Listed: ${labels.join(", ")}`);
            });

            // The extension leaves other .js files alone
            const elsewhere = await openAndAddDot("elsewhere/other.js");
            await waitUntil("VS Code's completions are listed", async () =>
                (labels = await elsewhere()).includes("fromJsDoc"),
            );
            assert.ok(!labels.includes("gold"));
            assert.deepEqual(errors, []);
        },
};

const folders: Tests = {
    "accepting the offer creates only the folders the settings name":
        async () => {
            const list = async (path: string) =>
                (await vscode.workspace.fs.readDirectory(projectFile(path)))
                    .map(([name]) => name)
                    .sort();
            // It's created last
            await waitUntil("the output folder is created", async () =>
                (await list("")).includes("out"),
            );

            assert.deepEqual(await list(""), [
                "LICENSE",
                "art",
                "assets",
                "extras",
                "formats",
                "out",
                "src",
                "sub",
                ConfigFilename,
            ]);
            assert.deepEqual(offers, [
                "Create these project folders? `formats`, `art`, `sub`, `src`, `extras`, `assets`, `out`",
            ]);
            for (const folder of ["art", "assets", "src", "sub"]) {
                assert.deepEqual(await list(folder), [], folder);
            }
            // Long enough for an error to be shown
            await new Promise((r) => setTimeout(r, 1000));
            assert.deepEqual(errors, []);
        },
};

const readOnlyFolder: Tests = {
    "accepting the offer creates the other folders if one can't be, and says which":
        async () => {
            await waitUntil("an error is shown", async () => errors.length > 0);
            // Long enough for a second error to be shown
            await new Promise((r) => setTimeout(r, 1000));

            assert.equal(errors.length, 1);
            assert.match(
                errors[0],
                /^Couldn't create these project folders:\n`read-only\/new`: .*permission denied.*$/,
            );
            // The first is created before the one that fails, and the second after
            for (const folder of ["formats", "out"]) {
                assert.ok(fs.existsSync(projectFile(folder).fsPath), folder);
            }
        },
};

const noFolder: Tests = {
    "starts without errors": async () => {
        // Give anything that startup left running a chance to fail
        await new Promise((r) => setTimeout(r, 1000));
        assert.deepEqual(errors, []);
        assert.deepEqual(await runCommand(CustomCommands.BuildGame), []);
        assert.equal(await serverStarted(), false);
    },
};

const suites: Record<string, Tests> = {
    project,
    scripts,
    folders,
    "read-only-folder": readOnlyFolder,
    "no-folder": noFolder,
};

/** Report a result where `run.ts` will find it, away from VS Code's own output. */
function report(result: string) {
    fs.appendFileSync(process.env.TT3_RESULTS!, `  ${result}\n`);
}

/** Entry point that VS Code calls. */
export async function run(): Promise<void> {
    vscode.window.showErrorMessage = async (message: string) => {
        errors.push(message);
        return undefined;
    };
    vscode.window.showWarningMessage = async (message: string) => {
        warnings.push(message);
        return undefined;
    };
    if (["folders", "read-only-folder"].includes(process.env.TT3_SUITE!)) {
        // Accept the offer to create the project's folders
        vscode.window.showInformationMessage = async (message: string) => {
            offers.push(message);
            return "Yes" as never;
        };
    }
    process.on("unhandledRejection", (e) => {
        errors.push(`Unhandled rejection: ${e}`);
    });
    await vscode.extensions.getExtension(EXTENSION_ID)!.activate();

    let failures = 0;
    const tests = suites[process.env.TT3_SUITE!];
    for (const [name, test] of Object.entries(tests)) {
        try {
            await test();
            report(`✔ ${name}`);
        } catch (e) {
            failures++;
            report(`✘ ${name}\n${(e as Error).stack}`);
        }
    }
    if (failures > 0) throw new Error(`${failures} startup test(s) failed`);
}
