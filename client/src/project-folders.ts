import { posix } from "path";
import { URI, Utils as UriUtils } from "vscode-uri";

import { listPaths } from "@tt3/shared";
import {
    fixedPath,
    isFileNotFound,
    isGlobPattern,
    removeEndingSlash,
} from "./file-sets";
import { WorkspaceProvider } from "./workspace-provider";

/**
 * The parts of the project config that name its folders.
 */
export interface ProjectFolderConfig {
    build: {
        storySourceFiles: string[];
        includeSourcePaths: string[];
        storyFormatPaths: string[];
        outputPath: string;
    };
}

/**
 * Whether a path's last segment looks like a file name: it has a `.` anywhere
 * but at its start. A path that ends in a slash doesn't look like a file.
 */
function looksLikeFile(path: string): boolean {
    return path.slice(path.lastIndexOf("/") + 1).includes(".", 1);
}

/**
 * Get the folder that a `storySourceFiles` pattern starts from.
 *
 * @param pattern Glob pattern.
 * @returns The folder, which is empty if it's the project's root.
 */
function storySourceFolder(pattern: string): string {
    const path = fixedPath(pattern);
    // What's before a wildcard is always a folder, even if it has a `.`
    return path === pattern && looksLikeFile(path)
        ? path.slice(0, path.lastIndexOf("/") + 1)
        : path;
}

/**
 * Get the folder that an `includeSourcePaths` entry names or starts from.
 *
 * @param entry Path or glob pattern.
 * @returns The folder, which is empty if it's the project's root, or undefined if the entry looks like a file.
 */
function includeFolder(entry: string): string | undefined {
    if (isGlobPattern(entry)) return fixedPath(entry);
    return looksLikeFile(entry) ? undefined : entry;
}

/**
 * Find the folders that the project's settings name but that don't exist.
 *
 * @param config Project config.
 * @param workspaceProvider Workspace provider.
 * @param logError Called with each folder that can't be checked. It isn't counted as missing.
 * @returns URIs of the missing folders.
 */
export async function findMissingProjectFolders(
    config: ProjectFolderConfig,
    workspaceProvider: WorkspaceProvider,
    logError: (folder: URI, error: unknown) => void,
): Promise<URI[]> {
    const rootUri = workspaceProvider.rootWorkspaceUri();
    if (rootUri === undefined) {
        // No workspace has been opened
        return [];
    }

    const {
        storyFormatPaths,
        storySourceFiles,
        includeSourcePaths,
        outputPath,
    } = config.build;
    const paths = [
        ...storyFormatPaths,
        // Trimmed since that's how they're used to find files
        ...storySourceFiles.map((source) => storySourceFolder(source.trim())),
        ...includeSourcePaths
            .map(includeFolder)
            .filter((folder) => folder !== undefined),
        outputPath,
    ];

    // Compare URIs, not paths, so that `./src` is the same as `src`
    const toUri = (path: string) =>
        UriUtils.joinPath(rootUri, removeEndingSlash(path));
    const toKey = (uri: URI) => removeEndingSlash(uri.toString());
    const folders = new Map(
        paths.map(toUri).map((uri) => [toKey(uri), uri] as const),
    );
    folders.delete(toKey(rootUri));

    const missing: URI[] = [];
    for (const folder of folders.values()) {
        try {
            await workspaceProvider.fs.readDirectory(folder);
        } catch (error) {
            if (isFileNotFound(error)) {
                missing.push(folder);
            } else {
                logError(folder, error);
            }
        }
    }
    return missing;
}

/**
 * Get a folder's path relative to the project's root.
 */
function relativePath(
    folder: URI,
    workspaceProvider: WorkspaceProvider,
): string {
    const root = workspaceProvider.rootWorkspaceUri()?.path ?? "/";
    return posix.relative(root, folder.path);
}

/**
 * Word the offer to create project folders. It names them, as it's the
 * author's last chance to spot a typo.
 *
 * @param folders URIs of the folders to create.
 * @param workspaceProvider Workspace provider.
 */
export function describeFolderOffer(
    folders: URI[],
    workspaceProvider: WorkspaceProvider,
): string {
    const names = folders.map((f) => relativePath(f, workspaceProvider));
    return `Create these project folders? ${listPaths(names)}`;
}

/**
 * Create project folders, trying each one even if others fail.
 *
 * @param folders URIs of the folders to create.
 * @param workspaceProvider Workspace provider.
 * @param logError Called with each folder that can't be created.
 * @returns Error message that lists the folders that couldn't be created, or undefined if they all were.
 */
export async function createProjectFolders(
    folders: URI[],
    workspaceProvider: WorkspaceProvider,
    logError: (folder: URI, error: unknown) => void,
): Promise<string | undefined> {
    const failures: string[] = [];
    for (const folder of folders) {
        try {
            await workspaceProvider.fs.createDirectory(folder);
        } catch (error) {
            logError(folder, error);
            const name = relativePath(folder, workspaceProvider);
            const reason =
                error instanceof Error ? error.message : "unknown error";
            failures.push(`\`${name}\`: ${reason}`);
        }
    }
    return failures.length === 0
        ? undefined
        : `Couldn't create these project folders:\n${failures.join("\n")}`;
}
