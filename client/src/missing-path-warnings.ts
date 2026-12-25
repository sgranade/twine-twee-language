import { listPaths } from "@tt3/shared";

/**
 * Words builds' warnings of `storySourceFiles` paths that don't exist, giving
 * each path only once until the config file changes. Otherwise the Watch tasks
 * would warn on every save.
 */
export class MissingPathWarnings {
    private warned = new Set<string>();
    private configVersion = 0;

    /**
     * Get the warning for a build to show and record its paths.
     *
     * @param missingPaths The build's missing paths.
     * @param configVersion Version of the config file that the build uses.
     * @returns The warning, or undefined if there's nothing new to warn of.
     */
    nextWarning(
        missingPaths: string[],
        configVersion: number,
    ): string | undefined {
        // Builds can overlap, so an older version can come after a newer one
        if (configVersion > this.configVersion) {
            this.warned.clear();
            this.configVersion = configVersion;
        }
        const newPaths = missingPaths.filter((path) => !this.warned.has(path));
        if (newPaths.length === 0) return undefined;
        for (const path of newPaths) this.warned.add(path);
        return `These paths in \`storySourceFiles\` don't exist: ${listPaths(newPaths)}`;
    }
}
