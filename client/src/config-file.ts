import * as vscode from "vscode";
import { URI, Utils as UriUtils } from "vscode-uri";

import { ConfigFilename } from "./config";
import { ConfigFileDeps } from "./config-lifecycle";
import { WorkspaceProvider } from "./workspace-provider";

/**
 * Create what's needed to load the project's config file.
 *
 * @param workspaceProvider Workspace provider.
 * @returns Dependencies that read the file and show errors in VS Code.
 */
export function createConfigFileDeps(
    workspaceProvider: WorkspaceProvider,
): ConfigFileDeps {
    return {
        readConfigFile: async (): Promise<string | undefined> => {
            const uri = UriUtils.joinPath(
                workspaceProvider.rootWorkspaceUri() ?? URI.file("."),
                ConfigFilename,
            );
            try {
                return new TextDecoder().decode(
                    await workspaceProvider.fs.readFile(uri),
                );
            } catch (e) {
                if (
                    e instanceof vscode.FileSystemError &&
                    e.code === "FileNotFound"
                ) {
                    return undefined;
                }
                throw e;
            }
        },
        showError: (message: string) => {
            vscode.window.showErrorMessage(message);
        },
    };
}
