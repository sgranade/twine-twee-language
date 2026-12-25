import { URI, Utils as UriUtils } from "vscode-uri";

import { isScriptFile, isTweeFile, ProjectFiles } from "@tt3/shared";
import { FileType, WorkspaceProvider } from "./workspace-provider";

/**
 * The parts of the project config that set a story's files.
 */
export interface FileSetConfig {
    build: {
        storySourceFiles: string[];
        includeSourcePaths?: string[];
        ignores?: string[];
    };
}

/**
 * Files required to build the story.
 */
export interface FileSets extends Omit<
    ProjectFiles<URI>,
    "failedIncludeEntries"
> {
    /** `storySource` files */
    storySourceFiles: URI[];
    /** `includeSourcePaths` entries in config order */
    includeEntries: (IncludeEntry | UnresolvedIncludeEntry)[];
}

/**
 * Remove the ending slash from a string, if it exists.
 *
 * @param str String to remove slash from.
 * @returns String without any ending slash.
 */
export function removeEndingSlash(str: string): string {
    return str.endsWith("/") ? str.slice(0, -1) : str;
}

/**
 * Whether an error is the one VS Code's file system gives for a path that doesn't exist.
 */
export function isFileNotFound(error: unknown): boolean {
    // The code of a VS Code `FileSystemError`
    return (error as { code?: unknown })?.code === "FileNotFound";
}

/**
 * Get a glob pattern's fixed path (i.e. the whole path segments before the first
 * segment that contains a wildcard).
 *
 * @param pattern Glob pattern.
 * @returns The fixed path, which is empty if it's the project's root. With no wildcard, it's the whole pattern.
 */
export function fixedPath(pattern: string): string {
    const segments = pattern.split("/");
    const firstWildcard = segments.findIndex((s) => /[*?{[]/.test(s));
    return firstWildcard === -1
        ? pattern
        : segments.slice(0, firstWildcard).join("/");
}

/**
 * Find files that match a source list of globs w/optional ignored patterns.
 * @param sources Files to find as a list of glob patterns.
 * @param ignores Files to be ignored, also as a list of glob patterns.
 * @param workspaceProvider Workspace provider.
 * @returns List of found files.
 */
export async function getFilesFromSources(
    sources: string[],
    ignores: string[] | undefined,
    workspaceProvider: WorkspaceProvider,
): Promise<URI[]> {
    sources = sources.map((source) => source.trim());
    ignores = ignores?.map((ignore) => ignore.trim());

    const joinedSources = !sources.some((p) => p.includes("{"))
        ? "{" + sources.join(",") + "}"
        : undefined;
    // There's no ignores, just sources
    if (ignores === undefined) {
        if (joinedSources) {
            // Simple case: no groups in sources, so we can concatenate them
            return await workspaceProvider.findFiles(joinedSources, null);
        } else {
            // Moderate case: iterate over sources
            const sourceURIs = (
                await Promise.all(
                    sources.map(async (source) => {
                        return await workspaceProvider.findFiles(source, null);
                    }),
                )
            ).flat();
            return [...new Set(sourceURIs)];
        }
    }

    const joinedIgnores = !ignores.some((p) => p.includes("{"))
        ? "{" + ignores.join(",") + "}"
        : undefined;
    // There's ignores, and they can be concatentated
    if (joinedIgnores) {
        if (joinedSources) {
            // Simple case: no groups in sources or ignores
            return await workspaceProvider.findFiles(
                joinedSources,
                joinedIgnores,
            );
        } else {
            // Moderate case: iterate over sources w/a single ignores
            const sourceURIs = (
                await Promise.all(
                    sources.map(async (source) => {
                        return await workspaceProvider.findFiles(
                            source,
                            joinedIgnores,
                        );
                    }),
                )
            ).flat();
            return [...new Set(sourceURIs)];
        }
    }

    // There's ignores, and we need to iterate over them
    if (joinedSources) {
        // Moderate case: iterate over ignores w/a single sources
        const sourceURIs = (
            await Promise.all(
                ignores.map(async (ignore) => {
                    return await workspaceProvider.findFiles(
                        joinedSources,
                        ignore,
                    );
                }),
            )
        ).flat();
        return [...new Set(sourceURIs)];
    } else {
        // Complex case: iterate over sources and ignores
        // (sigh, hello combinatoric explosion)
        // TODO When we target es2024 (starting w/VS Code 1.123 2026-06-03), use Set operations
        const sourceURIs: URI[] = [];
        for (const source of sources) {
            // For any given source, find the set intersection of files
            // that are present in every iteration of `ignores`
            let singleSourceList = await workspaceProvider.findFiles(
                source,
                ignores[0],
            );
            for (const ignore of ignores.slice(1)) {
                const newSourceList = await workspaceProvider.findFiles(
                    source,
                    ignore,
                );
                singleSourceList = singleSourceList.filter((source) =>
                    newSourceList.includes(source),
                );
            }
            sourceURIs.push(...singleSourceList);
        }
        return [...new Set(sourceURIs)];
    }
}

/**
 * A resolved entry in `includeSourcePaths`.
 */
interface IncludeEntry {
    /** The entry w/o any trailing slash */
    entry: string;
    isDirectory: boolean;
    sourceUri: URI;
    /** Every file the entry yields */
    files: URI[];
}

/**
 * An unresolved `includeSourcePaths` entry.
 */
export interface UnresolvedIncludeEntry {
    /** The entry w/o any trailing slash */
    entry: string;
    error: unknown;
    /** Whether it doesn't exist, as opposed to failing in some other way */
    missing: boolean;
}

/**
 * Resolve one `includeSourcePaths` entry.
 * @param entry Entry from `includeSourcePaths`.
 * @param ignores Glob patterns to ignore.
 * @param workspaceProvider Workspace provider.
 * @returns The resolved entry.
 * @throws If the entry can't be stat'd, or is a broken link or a folder that can't be listed.
 */
export async function resolveIncludeEntry(
    entry: string,
    ignores: string[] | undefined,
    workspaceProvider: WorkspaceProvider,
): Promise<IncludeEntry> {
    entry = removeEndingSlash(entry);
    const sourceUri = UriUtils.joinPath(
        workspaceProvider.rootWorkspaceUri() ?? URI.file("."),
        entry,
    );
    // The type is a bitmask, since a folder can also be a symbolic link
    const { type } = await workspaceProvider.fs.stat(sourceUri);
    const isDirectory = (type & FileType.Directory) !== 0;
    const isBrokenLink = type === FileType.SymbolicLink;
    if (isDirectory || isBrokenLink) {
        // `findFiles` finds nothing in a folder it can't list or a broken link,
        // instead of failing. This fails, with `FileNotFound` for a broken link.
        await workspaceProvider.fs.readDirectory(sourceUri);
    }
    const files = await getFilesFromSources(
        [isDirectory ? entry + "/**/*" : entry],
        ignores,
        workspaceProvider,
    );
    return { entry, isDirectory, sourceUri, files };
}

/**
 * An included file copied during build.
 */
export interface IncludeCopy {
    source: URI;
    destination: URI;
}

/**
 * Work out where the build copies an include entry's files.
 * @param include Resolved include entry.
 * @param buildUri URI to the build directory.
 */
export function includeCopies(
    include: IncludeEntry,
    buildUri: URI,
): IncludeCopy[] {
    if (!include.isDirectory) {
        return include.files.map((source) => ({
            source,
            destination: UriUtils.joinPath(buildUri, UriUtils.basename(source)),
        }));
    }

    // To replicate the structure of an included directory, we
    // can't just copy the file to the build directory. Instead,
    // we need to copy the file to the build directory *plus the
    // sub-directories beneath the includeSourcePath*.
    const includeSourceWorkspacePath = include.sourceUri.toString(true);
    return include.files.map((source) => {
        let fileRelativePath: string;
        const fileWorkspacePath = source.toString(true);
        // First: is the raw include src path in the found file's path?
        const ndx = fileWorkspacePath.indexOf(includeSourceWorkspacePath);
        if (ndx !== -1) {
            fileRelativePath = fileWorkspacePath.slice(
                ndx + includeSourceWorkspacePath.length,
            );
        } else {
            // Fallback: Remove everything before the name of the
            // raw include directory, which can give odd results if
            // that directory's name shows up multiple times in
            // the URI (ex: `file://root/include/fonts/include/font.otf`)
            fileRelativePath = fileWorkspacePath
                .split(include.entry, 1)
                .slice(-1)[0];
        }
        return {
            source,
            destination: UriUtils.joinPath(buildUri, fileRelativePath),
        };
    });
}

/**
 * Resolve the project's Twee files, story script files, and included scripts.
 * @param config Project config.
 * @param workspaceProvider Workspace provider.
 */
export async function resolveFileSets(
    config: FileSetConfig,
    workspaceProvider: WorkspaceProvider,
): Promise<FileSets> {
    const storySourceFiles = await getFilesFromSources(
        config.build.storySourceFiles,
        config.build.ignores,
        workspaceProvider,
    );
    const tweeFiles = storySourceFiles.filter((f) => isTweeFile(f.path));
    const storyScriptFiles = storySourceFiles.filter((f) =>
        isScriptFile(f.path),
    );
    const storyScriptKeys = new Set(storyScriptFiles.map((f) => f.toString()));

    const includeEntries: (IncludeEntry | UnresolvedIncludeEntry)[] = [];
    const includedScripts = new Map<string, URI>();
    for (const entry of config.build.includeSourcePaths ?? []) {
        try {
            const include = await resolveIncludeEntry(
                entry,
                config.build.ignores,
                workspaceProvider,
            );
            includeEntries.push(include);
            for (const f of include.files) {
                const key = f.toString();
                if (isScriptFile(f.path) && !storyScriptKeys.has(key)) {
                    includedScripts.set(key, f);
                }
            }
        } catch (error) {
            includeEntries.push({
                entry: removeEndingSlash(entry),
                error,
                missing: isFileNotFound(error),
            });
        }
    }

    return {
        tweeFiles,
        storyScriptFiles,
        includedScripts: [...includedScripts.values()],
        storySourceFiles,
        includeEntries,
    };
}

/**
 * Convert resolved file sets to the form that's sent to the server.
 */
export function toProjectFiles(fileSets: FileSets): ProjectFiles {
    const toStrings = (uris: URI[]) => uris.map((uri) => uri.toString());
    return {
        tweeFiles: toStrings(fileSets.tweeFiles),
        storyScriptFiles: toStrings(fileSets.storyScriptFiles),
        includedScripts: toStrings(fileSets.includedScripts),
        failedIncludeEntries: fileSets.includeEntries.flatMap((include) =>
            "error" in include
                ? [
                      {
                          entry: include.entry,
                          missing: include.missing,
                          reason:
                              include.error instanceof Error
                                  ? include.error.message
                                  : String(include.error),
                      },
                  ]
                : [],
        ),
    };
}
