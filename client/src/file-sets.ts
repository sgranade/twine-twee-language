import { URI, Utils as UriUtils } from "vscode-uri";

import { isScriptFile, isTweeFile, ProjectFiles } from "@tt3/shared";
import { getDefaultConfig } from "./config";
import { FileType, WorkspaceProvider } from "./workspace-provider";

/**
 * The parts of the project config that set a story's files.
 */
export interface FileSetConfig {
    build: {
        storySourceFiles: string[];
        includeSourcePaths?: string[];
        ignores?: string[];
        outputPath: string;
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
 * Whether a path's type is that of a symbolic link to something that doesn't exist.
 */
function isBrokenLink(type: FileType): boolean {
    // The type is a bitmask, so links that work also have their target's type
    return type === FileType.SymbolicLink;
}

/** Matches the characters that make a path a glob pattern. */
const wildcard = /[*?{[]/;

/**
 * Whether a path from the project's settings is a glob pattern.
 */
export function isGlobPattern(path: string): boolean {
    return wildcard.test(path);
}

/**
 * Get a glob pattern's fixed path: the whole path segments before the first
 * segment that contains a wildcard.
 *
 * @param pattern Glob pattern.
 * @returns The fixed path, which is empty if it's the project's root. With no wildcard, it's the whole pattern.
 */
export function fixedPath(pattern: string): string {
    const segments = pattern.split("/");
    const firstWildcard = segments.findIndex(isGlobPattern);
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
    const includes = joinGlobs(sources);
    // `null` means that nothing's excluded
    const excludes = ignores === undefined ? [null] : joinGlobs(ignores);

    const found = await Promise.all(
        includes.map(async (include) => {
            const [first, ...others] = await Promise.all(
                excludes.map((exclude) =>
                    workspaceProvider.findFiles(include, exclude),
                ),
            );
            // Each search applies only one exclude, so keep what's in them all.
            // Compare strings, since each search returns its own URI objects.
            const otherKeys = others.map(
                (uris) => new Set(uris.map((uri) => uri.toString())),
            );
            return first.filter((uri) =>
                otherKeys.every((keys) => keys.has(uri.toString())),
            );
        }),
    );
    return [
        ...new Map(found.flat().map((uri) => [uri.toString(), uri])).values(),
    ];
}

/**
 * Join glob patterns into one, if they can be.
 *
 * @param patterns Glob patterns.
 * @returns A single pattern, or all of them if any has a group, since groups can't be nested.
 */
function joinGlobs(patterns: string[]): string[] {
    const trimmed = patterns.map((pattern) => pattern.trim());
    return trimmed.some((pattern) => pattern.includes("{"))
        ? trimmed
        : ["{" + trimmed.join(",") + "}"];
}

/**
 * A resolved entry in `includeSourcePaths`.
 */
interface IncludeEntry {
    /** The entry w/o any trailing slash */
    entry: string;
    /** Whether `sourceUri` is a folder, which it always is for a pattern */
    isDirectory: boolean;
    /** The file or folder that the entry names, or a pattern's fixed path */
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
 * @param build Build settings that limit which files the entry yields.
 * @param workspaceProvider Workspace provider.
 * @returns The resolved entry.
 * @throws If the entry, or a pattern's fixed path, can't be stat'd, or is a broken link or a folder that can't be listed. Also if a pattern's fixed path isn't a folder.
 */
export async function resolveIncludeEntry(
    entry: string,
    build: Pick<FileSetConfig["build"], "ignores" | "outputPath">,
    workspaceProvider: WorkspaceProvider,
): Promise<IncludeEntry> {
    entry = removeEndingSlash(entry);
    const rootUri = workspaceProvider.rootWorkspaceUri() ?? URI.file(".");
    const sourceUri = UriUtils.joinPath(rootUri, fixedPath(entry));
    // The type is a bitmask, since a folder can also be a symbolic link
    const { type } = await workspaceProvider.fs.stat(sourceUri);
    const isFolder = (type & FileType.Directory) !== 0;
    const isBrokenLink = type === FileType.SymbolicLink;
    if (isFolder || isBrokenLink || isGlobPattern(entry)) {
        // This also fails if a pattern's fixed path isn't a folder.
        // `findFiles` finds nothing in a folder it can't list or a broken link,
        // instead of failing. This fails, with `FileNotFound` for a broken link.
        await workspaceProvider.fs.readDirectory(sourceUri);
    }
    const files = await getFilesFromSources(
        [isFolder && !isGlobPattern(entry) ? entry + "/**/*" : entry],
        build.ignores,
        workspaceProvider,
    );
    return {
        entry,
        isDirectory: isFolder,
        sourceUri,
        files: withoutBuildFolder(files, rootUri, build.outputPath),
    };
}

/**
 * Leave out files in the build folder so that builds don't include earlier builds' output.
 *
 * @param files Files to filter.
 * @param rootUri URI of the project's root.
 * @param outputPath Path of the build folder, relative to the root.
 * @returns The files outside the build folder, or every file if the whole project is in it.
 */
function withoutBuildFolder(
    files: URI[],
    rootUri: URI,
    outputPath: string,
): URI[] {
    const withSlash = (path: string) => removeEndingSlash(path) + "/";
    const buildPath = withSlash(UriUtils.joinPath(rootUri, outputPath).path);
    return withSlash(rootUri.path).startsWith(buildPath)
        ? files
        : files.filter((file) => !file.path.startsWith(buildPath));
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
 * Find the fixed paths of `storySourceFiles` patterns that don't exist.
 *
 * @param patterns Patterns from `storySourceFiles`.
 * @param workspaceProvider Workspace provider.
 * @param logError Called with each path that can't be checked. It isn't counted as missing.
 * @returns The missing paths, each listed once.
 */
async function findMissingSourcePaths(
    patterns: string[],
    workspaceProvider: WorkspaceProvider,
    logError: (path: string, error: unknown) => void,
): Promise<string[]> {
    const rootUri = workspaceProvider.rootWorkspaceUri() ?? URI.file(".");
    const toKey = (uri: URI) => removeEndingSlash(uri.toString());
    // Compare URIs, not paths, so that `./src` is the same as `src`
    const seen = new Set([toKey(rootUri)]); // The root is never missing
    const missing: string[] = [];
    for (const pattern of patterns) {
        // Trimmed since that's how it's used to find files
        const path = removeEndingSlash(fixedPath(pattern.trim()));
        const uri = UriUtils.joinPath(rootUri, path);
        if (seen.has(toKey(uri))) continue;
        seen.add(toKey(uri));
        try {
            const { type } = await workspaceProvider.fs.stat(uri);
            if (isBrokenLink(type)) {
                // This fails, with `FileNotFound`
                await workspaceProvider.fs.readDirectory(uri);
            }
        } catch (error) {
            if (isFileNotFound(error)) missing.push(path);
            else logError(path, error);
        }
    }
    return missing;
}

/**
 * Resolve the project's Twee files, story script files, and included scripts.
 * @param config Project config.
 * @param workspaceProvider Workspace provider.
 * @param logError Called with each `storySourceFiles` path that can't be checked.
 */
export async function resolveFileSets(
    config: FileSetConfig,
    workspaceProvider: WorkspaceProvider,
    logError = (path: string, error: unknown): void =>
        console.error(
            `Couldn't check the storySourceFiles path ${path}:`,
            error,
        ),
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

    // If includeFiles matches the default and the directory is missing,
    // we won't warn about it
    const includeSourcePaths = (
        config.build.includeSourcePaths ?? []
    ).toSorted();
    const defaultIncludeSourcePaths =
        getDefaultConfig().build.includeSourcePaths.toSorted();
    const includeSourcePathsMatchDefault =
        defaultIncludeSourcePaths.length === includeSourcePaths.length &&
        defaultIncludeSourcePaths.every(
            (p, ndx) => p === includeSourcePaths[ndx],
        );

    const includeEntries: (IncludeEntry | UnresolvedIncludeEntry)[] = [];
    const includedScripts = new Map<string, URI>();
    for (const entry of config.build.includeSourcePaths ?? []) {
        try {
            const include = await resolveIncludeEntry(
                entry,
                config.build,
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
            if (!includeSourcePathsMatchDefault) {
                includeEntries.push({
                    entry: removeEndingSlash(entry),
                    error,
                    missing: isFileNotFound(error),
                });
            }
        }
    }

    return {
        tweeFiles,
        storyScriptFiles,
        includedScripts: [...includedScripts.values()],
        storySourceFiles,
        includeEntries,
        missingSourcePaths: await findMissingSourcePaths(
            config.build.storySourceFiles,
            workspaceProvider,
            logError,
        ),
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
        missingSourcePaths: fileSets.missingSourcePaths,
    };
}
