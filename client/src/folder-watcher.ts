import type * as vscode from "vscode";

import { FileType } from "./workspace-provider";

/**
 * Filter a file system watcher so it only reports created folders and every deletion.
 *
 * VS Code often reports a change to a folder without reporting its files. Deleted
 * paths are all reported because there's no way to tell if one was a folder.
 *
 * @param watcher Watcher to filter. Disposed of along with the returned watcher.
 * @param stat Get a path's metadata. Throws if the path doesn't exist.
 * @returns Filtered watcher.
 */
export function watchFoldersAndDeletions(
    watcher: vscode.FileSystemWatcher,
    stat: (uri: vscode.Uri) => Thenable<Pick<vscode.FileStat, "type">>,
): vscode.FileSystemWatcher {
    async function isFolder(uri: vscode.Uri): Promise<boolean> {
        try {
            // The type is a bitmask, since a folder can also be a symbolic link
            return ((await stat(uri)).type & FileType.Directory) !== 0;
        } catch {
            return false; // It's already gone
        }
    }

    return {
        ignoreCreateEvents: watcher.ignoreCreateEvents,
        ignoreChangeEvents: watcher.ignoreChangeEvents,
        ignoreDeleteEvents: watcher.ignoreDeleteEvents,
        onDidCreate: (listener, thisArgs, disposables) =>
            watcher.onDidCreate(
                async (uri) => {
                    if (await isFolder(uri)) listener.call(thisArgs, uri);
                },
                undefined,
                disposables,
            ),
        onDidChange: watcher.onDidChange,
        onDidDelete: watcher.onDidDelete,
        dispose: () => watcher.dispose(),
    };
}
