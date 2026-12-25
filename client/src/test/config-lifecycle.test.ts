import "mocha";
import { expect } from "chai";
import * as sinon from "sinon";

import { currentConfig, resetConfig, updateConfigFromJson } from "../config";
import * as uut from "../config-lifecycle";

type Event = "create" | "change" | "delete";

function buildWatcher() {
    const listeners: Record<Event, (() => unknown)[]> = {
        create: [],
        change: [],
        delete: [],
    };
    const listen = (event: Event) => (listener: () => unknown) => {
        listeners[event].push(listener);
        return {
            dispose: () => {
                listeners[event] = listeners[event].filter(
                    (l) => l !== listener,
                );
            },
        };
    };
    return {
        watcher: {
            onDidCreate: listen("create"),
            onDidChange: listen("change"),
            onDidDelete: listen("delete"),
        },
        fire: (event: Event) => listeners[event].forEach((l) => l()),
    };
}

function buildDeps(contents: string | undefined) {
    const deps = {
        contents,
        readError: undefined as Error | undefined,
        reads: 0,
        errors: [] as string[],
        reindexes: 0,
        reindexesByAuthor: 0,
        readConfigFile: async () => {
            deps.reads++;
            if (deps.readError) throw deps.readError;
            return deps.contents;
        },
        showError: (message: string) => deps.errors.push(message),
        requestReindex: (byAuthor: boolean) => {
            deps.reindexes++;
            if (byAuthor) deps.reindexesByAuthor++;
        },
    };
    return deps;
}

/** Make the first read of the config file last until the returned function is called. */
function holdFirstRead(deps: ReturnType<typeof buildDeps>): () => void {
    let finishFirstRead: () => void = () => {};
    const fastRead = deps.readConfigFile;
    deps.readConfigFile = async () => {
        if (deps.reads > 0) return fastRead();
        const contents = deps.contents;
        deps.reads++;
        await new Promise<void>((r) => (finishFirstRead = r));
        return contents;
    };
    return () => finishFirstRead();
}

/** Start an initial load that lasts until the returned function is called. */
function startInitialLoad(): () => void {
    let finishLoading: () => void = () => {};
    uut.loadInitialConfig(
        () => new Promise<void>((r) => (finishLoading = r)),
        () => {},
    );
    return finishLoading;
}

describe("Config Lifecycle", () => {
    beforeEach(() => {
        resetConfig();
    });

    describe("Config File Version", () => {
        for (const [description, before, after, changes] of [
            ["change if the file changes", "{}", "{ }", true],
            ["change if the file becomes invalid", "{}", "{", true],
            ["change if the file is created", undefined, "{}", true],
            ["change if the file is deleted", "{}", undefined, true],
            ["stay the same if the file does", "{}", "{}", false],
        ] as [string, string | undefined, string | undefined, boolean][]) {
            it(`should ${description}`, async () => {
                const deps = buildDeps(before);
                await uut.loadConfigFile(deps);
                const version = uut.configFileVersion();

                deps.contents = after;
                await uut.loadConfigFile(deps);

                expect(uut.configFileVersion() !== version).to.equal(changes);
            });
        }

        it("should stay the same if the file can't be read for a moment", async () => {
            const deps = buildDeps("{}");
            await uut.loadConfigFile(deps);
            const version = uut.configFileVersion();

            deps.readError = new Error("boom");
            await uut.loadConfigFile(deps);
            deps.readError = undefined;
            await uut.loadConfigFile(deps);

            expect(uut.configFileVersion()).to.equal(version);
        });
    });

    describe("Load Config File", () => {
        it("should apply a valid file and report that it exists", async () => {
            const deps = buildDeps('{"build":{"outputPath":"out"}}');

            const result = await uut.loadConfigFile(deps);

            expect(result).to.equal("loaded");
            expect(currentConfig.build.outputPath).to.equal("out");
            expect(deps.errors).to.be.empty;
        });

        it("should keep the last good config and show an error for an invalid file", async () => {
            updateConfigFromJson('{"build":{"outputPath":"good"}}');
            const deps = buildDeps('{"build":{"outputPath":');

            const result = await uut.loadConfigFile(deps);

            expect(result).to.equal("invalid");
            expect(currentConfig.build.outputPath).to.equal("good");
            expect(deps.errors).to.have.length(1);
            expect(deps.errors[0]).to.include("tt3.config.json");
        });

        it("should keep the last good config and show an error for an unreadable file", async () => {
            updateConfigFromJson('{"build":{"outputPath":"good"}}');
            const deps = buildDeps(undefined);
            deps.readError = new Error("permission denied");

            const result = await uut.loadConfigFile(deps);

            expect(result).to.equal("invalid");
            expect(currentConfig.build.outputPath).to.equal("good");
            expect(deps.errors[0]).to.include("permission denied");
        });

        it("should report a missing file without changing the config", async () => {
            updateConfigFromJson('{"build":{"outputPath":"good"}}');
            const deps = buildDeps(undefined);

            const result = await uut.loadConfigFile(deps);

            expect(result).to.equal("missing");
            expect(currentConfig.build.outputPath).to.equal("good");
            expect(deps.errors).to.be.empty;
        });
    });

    describe("Initial Config", () => {
        it("should make those who need the config wait until it has loaded", async () => {
            const finishLoading = startInitialLoad();
            let ready = false;
            const waiting = uut.configReady().then(() => (ready = true));

            await new Promise((r) => setImmediate(r));
            expect(ready).to.be.false;
            finishLoading();
            await waiting;

            expect(ready).to.be.true;
        });

        it("should show an error and stop waiting if loading fails", async () => {
            const errors: string[] = [];
            uut.loadInitialConfig(
                async () => {
                    throw new Error("oh no");
                },
                (message) => errors.push(message),
            );

            await uut.configReady();

            expect(errors).to.have.length(1);
            expect(errors[0]).to.include("oh no");
        });
    });

    describe("Refresh Config", () => {
        for (const [description, contents, usable, outputPath] of [
            [
                "use the file's settings",
                '{"build":{"outputPath":"new"}}',
                true,
                "new",
            ],
            ["use the defaults if there's no file", undefined, true, "build"],
            ["refuse a file with an error", "{", false, "old"],
            [
                "accept a file whose only problem is an unknown diagnostic",
                '{"build":{"outputPath":"new"},"tt3":{"disabledDiagnostics":["nope"]}}',
                true,
                "new",
            ],
        ] as const) {
            it(`should ${description}`, async () => {
                updateConfigFromJson('{"build":{"outputPath":"old"}}');

                const result = await uut.refreshConfig(buildDeps(contents));

                expect(result).to.equal(usable);
                expect(currentConfig.build.outputPath).to.equal(outputPath);
            });
        }

        it("should wait for the initial config to load", async () => {
            const finishLoading = startInitialLoad();
            const deps = buildDeps("{}");

            const refreshing = uut.refreshConfig(deps);
            await new Promise((r) => setImmediate(r));
            const readsWhileLoading = deps.reads;
            finishLoading();
            await refreshing;

            expect(readsWhileLoading).to.equal(0);
            expect(deps.reads).to.equal(1);
        });
    });

    describe("Watch Config File", () => {
        let clock: sinon.SinonFakeTimers;

        beforeEach(() => {
            clock = sinon.useFakeTimers();
        });

        afterEach(() => {
            clock.restore();
        });

        it("should load the file and reindex when the file is created", async () => {
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps('{"build":{"outputPath":"out"}}');
            uut.watchConfigFile(watcher, deps);

            fire("create");
            await clock.tickAsync(uut.ConfigReloadDelayMs);

            expect(currentConfig.build.outputPath).to.equal("out");
            expect(deps.reindexes).to.equal(1);
        });

        it("should load the file and reindex when the file is changed", async () => {
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps('{"build":{"outputPath":"out"}}');
            uut.watchConfigFile(watcher, deps);

            fire("change");
            await clock.tickAsync(uut.ConfigReloadDelayMs);

            expect(currentConfig.build.outputPath).to.equal("out");
            expect(deps.reindexes).to.equal(1);
        });

        it("should reset to schema defaults and reindex when the file is deleted", async () => {
            updateConfigFromJson('{"build":{"outputPath":"old"}}');
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps(undefined);
            uut.watchConfigFile(watcher, deps);

            fire("delete");
            await clock.tickAsync(uut.ConfigReloadDelayMs);

            expect(currentConfig.build.outputPath).to.equal("build");
            expect(deps.reindexes).to.equal(1);
        });

        it("should keep the last good config, show the error, and reindex when the file becomes invalid", async () => {
            updateConfigFromJson('{"build":{"outputPath":"good"}}');
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps("{");
            uut.watchConfigFile(watcher, deps);

            fire("change");
            await clock.tickAsync(uut.ConfigReloadDelayMs);

            expect(currentConfig.build.outputPath).to.equal("good");
            expect(deps.errors).to.have.length(1);
            expect(deps.reindexes).to.equal(1);
        });

        it("should do nothing before the debounce delay elapses", async () => {
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps("{}");
            uut.watchConfigFile(watcher, deps);

            fire("change");
            await clock.tickAsync(uut.ConfigReloadDelayMs - 1);

            expect(deps.reads).to.equal(0);
            expect(deps.reindexes).to.equal(0);
        });

        it("should reload and reindex exactly once for a burst of events", async () => {
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps("{}");
            uut.watchConfigFile(watcher, deps);

            fire("delete");
            await clock.tickAsync(uut.ConfigReloadDelayMs - 1);
            fire("create");
            await clock.tickAsync(uut.ConfigReloadDelayMs - 1);
            fire("change");
            await clock.tickAsync(uut.ConfigReloadDelayMs * 10);

            expect(deps.reads).to.equal(1);
            expect(deps.reindexes).to.equal(1);
        });

        it("should reload again but reindex once when an event arrives mid-reload", async () => {
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps('{"build":{"outputPath":"first"}}');
            const finishFirstRead = holdFirstRead(deps);
            uut.watchConfigFile(watcher, deps);

            fire("change");
            await clock.tickAsync(uut.ConfigReloadDelayMs);
            deps.contents = '{"build":{"outputPath":"second"}}';
            fire("change");
            await clock.tickAsync(uut.ConfigReloadDelayMs);
            finishFirstRead();
            await clock.tickAsync(uut.ConfigReloadDelayMs * 10);

            expect(deps.reads).to.equal(2);
            expect(deps.reindexes).to.equal(1);
            expect(currentConfig.build.outputPath).to.equal("second");
        });

        it("should not reload until the initial config has loaded", async () => {
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps("{}");
            const finishLoading = startInitialLoad();
            uut.watchConfigFile(watcher, deps);

            fire("change");
            await clock.tickAsync(uut.ConfigReloadDelayMs);
            const readsWhileLoading = deps.reads;
            finishLoading();
            await clock.tickAsync(0);

            expect(readsWhileLoading).to.equal(0);
            expect(deps.reads).to.equal(1);
        });

        it("should not say the author asked for a reindex when the file changes", async () => {
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps("{}");
            const reloader = uut.watchConfigFile(watcher, deps);
            await reloader.reindexForAuthor();

            fire("change");
            await clock.tickAsync(uut.ConfigReloadDelayMs);

            expect(deps.reindexes).to.equal(2);
            expect(deps.reindexesByAuthor).to.equal(1);
        });

        for (const [description, contents, outputPath, errors] of [
            ["new settings", '{"build":{"outputPath":"new"}}', "new", 0],
            ["the defaults if there's no file", undefined, "build", 0],
            ["the last good settings if the file's invalid", "{", "old", 1],
        ] as const) {
            it(`should reindex for the author at once with ${description}`, async () => {
                updateConfigFromJson('{"build":{"outputPath":"old"}}');
                const deps = buildDeps(contents);
                const reloader = uut.watchConfigFile(
                    buildWatcher().watcher,
                    deps,
                );

                await reloader.reindexForAuthor();

                expect(currentConfig.build.outputPath).to.equal(outputPath);
                expect(deps.errors).to.have.length(errors);
                expect(deps.reindexesByAuthor).to.equal(1);
            });
        }

        it("should reread the file and reindex once for the author if they ask mid-reload", async () => {
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps('{"build":{"outputPath":"first"}}');
            const finishFirstRead = holdFirstRead(deps);
            const reloader = uut.watchConfigFile(watcher, deps);

            fire("change");
            await clock.tickAsync(uut.ConfigReloadDelayMs);
            deps.contents = '{"build":{"outputPath":"second"}}';
            void reloader.reindexForAuthor();
            await clock.tickAsync(0);
            const readsMidReload = deps.reads;
            finishFirstRead();
            await clock.tickAsync(uut.ConfigReloadDelayMs * 10);

            expect(readsMidReload).to.equal(1);
            expect(deps.reads).to.equal(2);
            expect(deps.reindexes).to.equal(1);
            expect(deps.reindexesByAuthor).to.equal(1);
            expect(currentConfig.build.outputPath).to.equal("second");
        });

        it("should reindex only once if the author asks right after the file changes", async () => {
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps("{");
            const reloader = uut.watchConfigFile(watcher, deps);

            fire("change");
            await reloader.reindexForAuthor();
            await clock.tickAsync(uut.ConfigReloadDelayMs * 10);

            expect(deps.errors).to.have.length(1);
            expect(deps.reindexes).to.equal(1);
        });

        it("should stop reacting to events once disposed", async () => {
            const { watcher, fire } = buildWatcher();
            const deps = buildDeps("{}");
            const reloader = uut.watchConfigFile(watcher, deps);

            fire("change");
            reloader.dispose();
            fire("change");
            await clock.tickAsync(uut.ConfigReloadDelayMs * 10);

            expect(deps.reads).to.equal(0);
            expect(deps.reindexes).to.equal(0);
        });
    });
});
