import { URI, Utils as UriUtils } from "vscode-uri";

import { fixedPath, isFileNotFound, removeEndingSlash } from "./file-sets";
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
        ...includeSourcePaths.filter((entry) => !looksLikeFile(entry)),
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
