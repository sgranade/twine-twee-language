/**
 * Run the extension's startup tests in real VS Code.
 *
 * Usage: tsx client/vscode-tests/run.ts [stable | minimum | <version>] [<suite>...]
 *
 * "minimum" is the oldest version that package.json's `engines.vscode` allows.
 * With no suites listed, all of them run.
 */
import * as esbuild from "esbuild";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Writable } from "node:stream";
import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";

import { ConfigFilename } from "../src/config";

const root = path.resolve(import.meta.dirname, "../..");
// Under the extension's folder so the tests share its `vscode` API object
const bundledTests = path.join(root, ".vscode-test", "startup-tests.cjs");

async function resolveVersion(which: string): Promise<string> {
    if (which !== "minimum") return which;
    const { engines } = JSON.parse(
        await fs.readFile(path.join(root, "package.json"), "utf8"),
    );
    const match = /^\^(\d+\.\d+\.\d+)$/.exec(engines.vscode);
    if (match === null) {
        throw new Error(
            `Can't find the minimum version in engines.vscode: ${engines.vscode}`,
        );
    }
    return match[1];
}

/** A script that ends with an alias whose members VS Code also knows */
const aliasScript =
    "/** @type {{ fromJsDoc: number }} */\nconst v = State.variables;\nv";

/** Files in each suite's project. A suite that isn't here opens no folder. */
const projects: Record<string, Record<string, string>> = {
    // The settings all differ from the defaults
    project: {
        [ConfigFilename]: JSON.stringify({
            build: {
                storySourceFiles: ["story/**/*.{twee,tw}"],
                storyFormatPaths: ["formats"],
                includeSourcePaths: ["extras"],
                outputPath: "out",
            },
        }),
        // Lets the tests change files without the extension hearing of it
        ".vscode/settings.json": JSON.stringify({
            "files.watcherExclude": { "**/unwatched/**": true },
        }),
        "extras/readme.txt": "Copied as is",
        "story/story.twee":
            ':: StoryTitle\nTest Story\n\n:: StoryData\n{"ifid": "11111111-DEFA-4F70-B7A2-27742230C0FC", "format": "Test", "format-version": "1.0.0", "start": "Start"}\n\n:: Start\nHello.\n',
        "formats/test-1-0-0/format.js":
            'window.storyFormat({"name":"Test","version":"1.0.0","source":"<html><head></head><body>{{STORY_DATA}}</body></html>"});',
    },
    scripts: {
        [ConfigFilename]: JSON.stringify({
            build: {
                storySourceFiles: ["story/**/*.{twee,js}"],
                storyFormatPaths: ["formats"],
                includeSourcePaths: [],
                outputPath: "out",
            },
        }),
        "story/story.twee":
            ':: StoryTitle\nTest Story\n\n:: StoryData\n{"ifid": "11111111-DEFA-4F70-B7A2-27742230C0FC", "format": "SugarCube", "format-version": "2.37.3", "start": "Start"}\n\n:: Start\n<<set $gold to 1>>\n',
        "story/typing.twee":
            ':: Box [widget]\n<<widget "box" container>>_contents<</widget>>\n\n:: Typing\n',
        "story/script.js": aliasScript,
        "elsewhere/other.js": aliasScript,
        // Keeps the extension from offering to download it
        "formats/sugarcube-2-37-3/format.js": "",
    },
    // Most of the folders in the settings are missing
    folders: {
        [ConfigFilename]: JSON.stringify({
            build: {
                storySourceFiles: [
                    "art/**",
                    "sub/*/a.js",
                    "src/{a,b}/*.js",
                    "**/*.tw",
                ],
                storyFormatPaths: ["formats"],
                includeSourcePaths: [
                    "LICENSE",
                    "singel.js",
                    "extras",
                    "assets/**/*.png",
                ],
                outputPath: "out",
            },
        }),
        LICENSE: "Can't be listed, since it's a file",
    },
    // Also has a read-only folder, `read-only`
    "read-only-folder": {
        [ConfigFilename]: JSON.stringify({
            build: {
                storySourceFiles: ["*.twee"],
                storyFormatPaths: ["formats"],
                includeSourcePaths: ["read-only/new"],
                outputPath: "out",
            },
        }),
    },
};

/** Write a suite's project. */
async function writeProject(dir: string, files: Record<string, string>) {
    for (const [name, contents] of Object.entries(files)) {
        const file = path.join(dir, name);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, contents);
    }
}

/** Suites that can run at the same time. */
const parallelSuites = ["project", "folders", "read-only-folder"];
/** Suites that type, which needs focus, so no other window can be open. */
const typingSuites = ["scripts", "no-folder"];

async function main() {
    const requested = process.argv.slice(3);
    const allSuites = [...parallelSuites, ...typingSuites];
    const unknown = requested.filter((suite) => !allSuites.includes(suite));
    if (unknown.length > 0) {
        throw new Error(
            `Unknown suites: ${unknown.join(", ")}. The suites are ${allSuites.join(", ")}.`,
        );
    }
    const isRequested = (suite: string) =>
        requested.length === 0 || requested.includes(suite);

    const version = await resolveVersion(process.argv[2] ?? "stable");
    await esbuild.build({
        entryPoints: [path.join(import.meta.dirname, "startup.ts")],
        bundle: true,
        format: "cjs",
        platform: "node",
        external: ["vscode"],
        outfile: bundledTests,
    });
    console.log(`Testing on VS Code ${version}`);
    const vscodeExecutablePath = await downloadAndUnzipVSCode(version);

    let suites = parallelSuites.filter(isRequested);
    // Windows ignores the folder's mode, and root can write to it anyway
    if (
        suites.includes("read-only-folder") &&
        (process.platform === "win32" || process.getuid?.() === 0)
    ) {
        console.log("Skipping read-only-folder, which can't work here");
        suites = suites.filter((suite) => suite !== "read-only-folder");
    }
    const results = await Promise.all(
        suites.map((suite) => runSuite(suite, vscodeExecutablePath)),
    );
    for (const suite of typingSuites.filter(isRequested)) {
        results.push(await runSuite(suite, vscodeExecutablePath));
    }
    if (results.includes(false)) process.exitCode = 1;
}

/** Make a stream that adds whatever's written to it to a log. */
function collect(log: string[]): Writable {
    return new Writable({
        write(chunk, _encoding, done) {
            log.push(String(chunk));
            done();
        },
    });
}

/**
 * Run a suite in its own VS Code window.
 *
 * @returns True if every test passed.
 */
async function runSuite(
    suite: string,
    vscodeExecutablePath: string,
): Promise<boolean> {
    // Keep this path short: VS Code puts a socket in the user data directory
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "tt3-"));
    const project = path.join(temp, "project");
    const resultsFile = path.join(temp, "results.txt");
    const log: string[] = [];
    let passed = true;
    try {
        if (suite in projects) await writeProject(project, projects[suite]);
        if (suite === "read-only-folder") {
            // Left empty, since files in it couldn't be deleted afterwards
            await fs.mkdir(path.join(project, "read-only"), { mode: 0o555 });
        }
        await fs.writeFile(resultsFile, "");
        await runTests({
            vscodeExecutablePath,
            extensionDevelopmentPath: root,
            extensionTestsPath: bundledTests,
            extensionTestsEnv: { TT3_SUITE: suite, TT3_RESULTS: resultsFile },
            launchArgs: [
                ...(suite in projects ? [project] : []),
                "--disable-extensions",
                "--disable-workspace-trust",
                `--user-data-dir=${path.join(temp, "user")}`,
                `--extensions-dir=${path.join(temp, "extensions")}`,
            ],
            stdout: collect(log),
            stderr: collect(log),
        });
    } catch (e) {
        passed = false;
        log.push(String(e));
    }
    const results = await fs.readFile(resultsFile, "utf8");
    console.log(`\n${suite}\n${results}`);
    // VS Code logs a lot, so only show it if it failed without saying why
    if (!passed && !results.includes("✘")) console.log(log.join(""));
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 });
    return passed;
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
