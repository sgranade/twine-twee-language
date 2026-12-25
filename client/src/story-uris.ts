import { URI, Utils as UriUtils } from "vscode-uri";

import { currentConfig } from "./config";
import { WorkspaceProvider } from "./workspace-provider";

interface BuildDirAndStoryUris {
    /**
     * URI to the build directory.
     */
    build: URI;
    /**
     * URI to the story file.
     */
    story: URI;
}

/**
 * Get URIs to the build directory and story file.
 *
 * @param workspaceProvider Workspace provider.
 * @param storyName Name (title) of the story, if known.
 * @returns URIs to the build directory and story file.
 */
export function getBuildAndStoryUris(
    workspaceProvider: WorkspaceProvider,
    storyName?: string,
): BuildDirAndStoryUris {
    const buildDir = currentConfig.build.outputPath;
    let storyFilename = currentConfig.build.outputFilename;
    if (!storyFilename) {
        storyFilename = (storyName ?? "story").replace(/ /g, "-");
        if (!storyFilename.endsWith(".")) {
            storyFilename += ".";
        }
        storyFilename += "html";
    }
    const buildDirUri = UriUtils.joinPath(
        workspaceProvider.rootWorkspaceUri() ?? URI.file("."),
        buildDir,
    );
    const storyUri = UriUtils.joinPath(buildDirUri, storyFilename);
    return { build: buildDirUri, story: storyUri };
}

/**
 * Find the story file to run.
 *
 * Unlike a build, which has to name the file it writes, this doesn't guess at
 * a filename.
 *
 * @param workspaceProvider Workspace provider.
 * @param storyTitle Title of the story, if known.
 * @param lastBuiltStory URI of the last successfully-built story, if any.
 * @returns URI to the story file, or undefined if it isn't known.
 */
export function findStoryToRun(
    workspaceProvider: WorkspaceProvider,
    storyTitle: string | undefined,
    lastBuiltStory: URI | undefined,
): URI | undefined {
    if (currentConfig.build.outputFilename || storyTitle) {
        return getBuildAndStoryUris(workspaceProvider, storyTitle).story;
    }
    return lastBuiltStory;
}
