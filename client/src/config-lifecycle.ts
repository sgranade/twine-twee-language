import {
    ConfigFilename,
    currentConfig,
    resetConfig,
    updateConfigFromJson,
} from "./config";

/**
 * How long to wait after the last config file event before reloading.
 */
export const ConfigReloadDelayMs = 300;

export interface ConfigFileDeps {
    /**
     * Read the config file's contents.
     *
     * @returns The contents, or undefined if the file doesn't exist.
     * @throws Error if the file exists but can't be read.
     */
    readConfigFile: () => Promise<string | undefined>;
    /** Show an error message to the user. */
    showError: (message: string) => void;
}

let lastContents: string | undefined; // Undefined if the file didn't exist
let fileVersion = 0;

/**
 * Get a number that changes whenever the config file is loaded with different
 * contents than last time, even if they can't be used.
 */
export function configFileVersion(): number {
    return fileVersion;
}

/**
 * Update the project's configuration from the configuration file.
 *
 * @returns Whether the file was loaded, was missing, or couldn't be used, in
 * which case the user's been shown why and the configuration is unchanged.
 */
export async function loadConfigFile(
    deps: ConfigFileDeps,
): Promise<"loaded" | "missing" | "invalid"> {
    let contents: string | undefined;
    try {
        contents = await deps.readConfigFile();
    } catch (e) {
        deps.showError(
            `There are issues with ${ConfigFilename}:\n${(e as Error).message}`,
        );
        return "invalid";
    }
    if (contents !== lastContents) {
        lastContents = contents;
        fileVersion++;
    }
    if (contents === undefined) return "missing";

    const previousConfig = currentConfig;
    const configError = updateConfigFromJson(contents);
    if (configError) {
        deps.showError(
            `There are issues with ${ConfigFilename}:\n${configError}`,
        );
        // Unknown diagnostic codes are reported, but the rest is still used
        if (currentConfig === previousConfig) return "invalid";
    }
    // TODO If disabled diagnostics have changed, let the server know
    return "loaded";
}

let initialConfig: Promise<void> = Promise.resolve();

/**
 * Load the project's configuration for the first time.
 *
 * @param load Function that loads the configuration.
 * @param showError Function to show an error message to the user.
 */
export function loadInitialConfig(
    load: () => Promise<void>,
    showError: (message: string) => void,
): void {
    initialConfig = load().catch((e) =>
        showError(
            `Unable to load the project's configuration:\n${(e as Error).message}`,
        ),
    );
}

/**
 * Wait for the project's initial configuration to load, whether or not it succeeds.
 *
 * Until then, `currentConfig` holds the defaults.
 */
export function configReady(): Promise<void> {
    return initialConfig;
}

/**
 * Bring the project's configuration up to date with the configuration file.
 *
 * VS Code takes a moment to report a changed file and saves files right before
 * it runs a build task, so the config watcher may not have caught up.
 *
 * @returns True if the configuration can be used; false if the file has an
 * error, which the user's been shown.
 */
export async function refreshConfig(deps: ConfigFileDeps): Promise<boolean> {
    await configReady();
    const result = await loadConfigFile(deps);
    if (result === "missing") resetConfig();
    return result !== "invalid";
}

type Listen = (listener: () => unknown) => { dispose(): unknown };

/**
 * The parts of a file system watcher on the config file that we care about.
 */
export interface ConfigFileWatcher {
    onDidCreate: Listen;
    onDidChange: Listen;
    onDidDelete: Listen;
}

export interface ConfigReloaderDeps extends ConfigFileDeps {
    /**
     * Ask the server to reindex.
     *
     * @param byAuthor Whether the author asked for this, and so should be told if it fails.
     */
    requestReindex: (byAuthor: boolean) => void;
}

/**
 * Reloads the config and reindexes the project.
 */
export interface ConfigReloader {
    /** Reload the config now, then reindex, because the author asked to. */
    reindexForAuthor(): Promise<void>;
    /** Stop watching the config file. */
    dispose(): void;
}

/**
 * Reload the config whenever the config file is created, changed, or deleted.
 *
 * @param watcher Config file Watcher.
 * @param deps Dependencies.
 * @returns Reloader that watches until it's disposed.
 */
export function watchConfigFile(
    watcher: ConfigFileWatcher,
    deps: ConfigReloaderDeps,
): ConfigReloader {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reloading = false; // Are we reloading?
    let reloadAgain = false; // Do we need to reload again?
    let byAuthor = false; // Did the author ask for the next reindex?
    let disposed = false;

    async function reload() {
        // We're about to read the file, so don't also do it for an earlier event
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        if (reloading) {
            reloadAgain = true;
            return;
        }
        reloading = true;
        try {
            do {
                reloadAgain = false;
                await refreshConfig(deps);
            } while (reloadAgain && !disposed);
            if (!disposed) {
                deps.requestReindex(byAuthor);
                byAuthor = false;
            }
        } finally {
            reloading = false;
        }
    }

    function trigger() {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => void reload(), ConfigReloadDelayMs);
    }

    const subscriptions = [
        watcher.onDidCreate(trigger),
        watcher.onDidChange(trigger),
        watcher.onDidDelete(trigger),
    ];

    return {
        reindexForAuthor() {
            byAuthor = true;
            return reload();
        },
        dispose() {
            disposed = true;
            if (timer !== undefined) clearTimeout(timer);
            timer = undefined;
            for (const s of subscriptions) s.dispose();
        },
    };
}
