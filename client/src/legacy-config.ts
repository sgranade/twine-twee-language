import {
    ConfigFilename,
    currentConfig,
    SupportedStoryFileTypes,
    updateConfig,
} from "./config";
import { Configuration } from "./constants";

/**
 * A setting's value in each place it can be set.
 */
export interface InspectedSetting {
    defaultValue?: string;
    globalValue?: string;
    workspaceValue?: string;
    workspaceFolderValue?: string;
}

/**
 * The extension settings that the config file replaces.
 */
export interface LegacySettings {
    /** Get a setting's value in each place it can be set. */
    inspect: (item: Configuration) => InspectedSetting | undefined;
    /** Erase a setting everywhere it's set. */
    erase: (item: Configuration) => Promise<void>;
}

/**
 * Update a project's configuration from the legacy extension configuration.
 *
 * Settings that are migrated are erased, so that they don't override later
 * changes to the config file.
 *
 * @param settings Legacy settings.
 * @returns True if any configuration value changed.
 * @throws Error if the settings aren't valid in the config file. Nothing is changed or erased.
 */
export async function migrateLegacyConfig(
    settings: LegacySettings,
): Promise<boolean> {
    const newConfig = structuredClone(currentConfig);
    const { build } = newConfig;
    const migrated: Configuration[] = [];

    // Get the value that the user set. Ignores the setting's default, since
    // that would override the config file even if the user never set it.
    function get(item: Configuration): string | undefined {
        const inspected = settings.inspect(item);
        const value =
            inspected?.workspaceFolderValue ??
            inspected?.workspaceValue ??
            inspected?.globalValue;
        if (value !== undefined) migrated.push(item);
        return value;
    }

    // The config file doesn't allow blank paths, which used to mean the root
    const storyFilesDirectory = get(Configuration.StoryFilesDirectory);
    if (storyFilesDirectory !== undefined) {
        const prefix = storyFilesDirectory && `${storyFilesDirectory}/`;
        build.storySourceFiles = SupportedStoryFileTypes.map(
            (type) => `${prefix}**/${type}`,
        );
    }
    const storyFormatsDirectory = get(Configuration.StoryFormatsDirectory);
    if (storyFormatsDirectory !== undefined) {
        build.storyFormatPaths = [storyFormatsDirectory || "."];
    }
    const outputFile = get(Configuration.OutputFile);
    if (outputFile !== undefined) {
        // A blank output file is the same as not setting one
        build.outputFilename = outputFile || undefined;
    }
    const buildDirectory = get(Configuration.BuildDirectory);
    if (buildDirectory !== undefined) {
        build.outputPath = buildDirectory || ".";
    }
    const includeDirectory = get(Configuration.IncludeDirectory);
    if (includeDirectory !== undefined) {
        // A blank include directory means not to include anything
        build.includeSourcePaths = includeDirectory ? [includeDirectory] : [];
    }

    if (migrated.length === 0) return false;

    const before = JSON.stringify(currentConfig);
    const error = updateConfig(newConfig);
    if (error !== undefined) {
        throw new Error(
            `The extension's old settings can't be moved to ${ConfigFilename}:\n${error}`,
        );
    }
    for (const item of migrated) await settings.erase(item);
    return JSON.stringify(currentConfig) !== before;
}
