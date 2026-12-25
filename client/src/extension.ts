import * as path from "path";
import * as vscode from "vscode";
import { URI as VSCodeURI, Utils as UriUtils } from "vscode-uri";
import {
    LanguageClient,
    LanguageClientOptions,
    ServerOptions,
    State,
    TransportKind,
    URI,
} from "vscode-languageclient/node";

import {
    createSC2CloseContainerMacroPattern,
    createSC2OpenContainerMacroPattern,
    CustomMessages,
    FindFilesRequest,
    ReadDocumentRequest,
    FindProjectFilesRequest,
    ReadFileRequest,
    ReindexRequestInfo,
    SC2MacroInfo,
    StatFileRequest,
    StoryFormat,
} from "@tt3/shared";
import { clearAnnotationOnChangeEvent } from "./annotations";
import {
    build,
    downloadLocalStoryFormatIfNeeded,
    buildProjectDirectoriesIfNeeded,
} from "./build-system";
import { DisableDiagnosticCodeActionProvider } from "./code-actions";
import { ConfigFilename, currentConfig, updateConfig } from "./config";
import { createConfigFileDeps } from "./config-file";
import {
    ConfigReloader,
    configReady,
    loadConfigFile,
    loadInitialConfig,
    refreshConfig,
    watchConfigFile,
} from "./config-lifecycle";
import { Configuration, CustomCommands, CustomWhenContext } from "./constants";
import { addListener, signalContextEvent } from "./context";
import { setEditorDecorationRanges, updateDecoration } from "./decorations";
import { resolveFileSets } from "./file-sets";
import { watchFoldersAndDeletions } from "./folder-watcher";
import { reloadRunningGame, viewCompiledGame } from "./game-view";
import { LegacySettings, migrateLegacyConfig } from "./legacy-config";
import {
    cachedStoryFormat,
    cacheStoryFormat,
    onlyNewStoryFormats,
    storyFormatToLanguageID,
} from "./manage-storyformats";
import * as notifications from "./notifications";
import { createStatusBarItems } from "./status-bar-items";
import { findStoryToRun } from "./story-uris";
import { TwineTaskProvider } from "./tasks";
import { VSCodeWorkspaceProvider } from "./vscode-workspace-provider";

let client: LanguageClient | undefined;
let configReloader: ConfigReloader | undefined; // Undefined if no folder is open
let currentStoryTitle: string | undefined;
let lastBuiltStory: VSCodeURI | undefined;
let currentStoryFormatLanguageID: string;
let currentStoryFormatLanguageConfiguration: vscode.Disposable | undefined; // Any current language settings

const workspaceProvider = new VSCodeWorkspaceProvider();

/**
 * If the server's running, ask it to reindex the project.
 *
 * @param byAuthor Whether the author asked for this and so should be told if it fails.
 */
function requestReindex(byAuthor: boolean) {
    client?.sendNotification(CustomMessages.RequestReindex, {
        byAuthor,
    } satisfies ReindexRequestInfo);
}

/**
 * Register the extension's custom commands.
 *
 * @param context Context to manage the commands.
 */
function registerCommands(context: vscode.ExtensionContext) {
    const commands = [
        vscode.commands.registerCommand(CustomCommands.BuildGame, () =>
            build({}, workspaceProvider),
        ),
        vscode.commands.registerCommand(CustomCommands.BuildGameTest, () =>
            build({ debug: true }, workspaceProvider),
        ),
        vscode.commands.registerCommand(CustomCommands.RunGame, async () => {
            if (!(await refreshConfig(configFileDeps))) return;
            const story = findStoryToRun(
                workspaceProvider,
                currentStoryTitle,
                lastBuiltStory,
            );
            if (story === undefined) {
                vscode.window.showErrorMessage(
                    "Build the game first, or open a Twee file",
                );
                return;
            }
            await viewCompiledGame(story, undefined, context);
        }),
        vscode.commands.registerCommand(CustomCommands.ReloadGame, () =>
            reloadRunningGame(context),
        ),
        vscode.commands.registerCommand(
            CustomCommands.DownloadStoryFormat,
            () => {
                if (cachedStoryFormat === undefined) {
                    const message = `Can't download the project's Twine story format because it isn't known`;
                    vscode.window.showErrorMessage(
                        client === undefined
                            ? `${message}. Open a Twee file first.`
                            : message,
                    );
                } else {
                    downloadLocalStoryFormatIfNeeded(
                        cachedStoryFormat.format,
                        true,
                        workspaceProvider,
                    );
                }
            },
        ),
        vscode.commands.registerCommand(CustomCommands.ReindexProject, () =>
            configReloader === undefined
                ? requestReindex(true)
                : configReloader.reindexForAuthor(),
        ),
        vscode.commands.registerCommand(
            CustomCommands.DisableDiagnosticGlobally,
            async (diagnosticCode: string) => {
                // We're about to write the config file, so don't lose any changes to it
                if (!(await refreshConfig(configFileDeps))) return;
                const disabledDiagnostics = new Set(
                    currentConfig.tt3.disabledDiagnostics,
                );
                if (!disabledDiagnostics.has(diagnosticCode)) {
                    const newConfig = {
                        ...currentConfig,
                        tt3: {
                            disabledDiagnostics: [
                                ...currentConfig.tt3.disabledDiagnostics,
                                diagnosticCode,
                            ],
                        },
                    };
                    updateConfig(newConfig);
                    await writeConfigToFile();
                }
            },
        ),
    ];

    context.subscriptions.push(...commands);
}

/**
 * Update the cached story format language based on the value in currentStoryFormat.
 *
 * @param format Story format we're updating the story format language to match.
 * @returns True if the story format language changed; false otherwise.
 */
async function updateStoryFormatLanguage(
    format: StoryFormat,
): Promise<boolean> {
    const previousStoryFormatLanguage = currentStoryFormatLanguageID;
    currentStoryFormatLanguageID = storyFormatToLanguageID(
        format,
        await vscode.languages.getLanguages(),
    );
    return currentStoryFormatLanguageID !== previousStoryFormatLanguage;
}

/**
 * If a document is a Twee 3 document, adjust its specific language if needed.
 *
 * This function allows us to adjust document languages for specific
 * Twine story formats.
 *
 * @param document Document whose language might need to be updated.
 * @returns Document.
 */
async function updateTweeDocumentLanguage(
    document: vscode.TextDocument,
): Promise<vscode.TextDocument> {
    // N.B. that currentStoryFormatLanguage may not be set due to
    // the parser not yet having encountered the StoryData passage
    if (
        currentStoryFormatLanguageID !== undefined &&
        /^twee3.*/.test(document.languageId) &&
        document.languageId !== currentStoryFormatLanguageID
    ) {
        return await vscode.languages.setTextDocumentLanguage(
            document,
            currentStoryFormatLanguageID,
        );
    }
    return document;
}

/**
 * Settings that have moved from the extension's configuration to the config file.
 */
const legacySettings: LegacySettings = {
    inspect: (item) =>
        vscode.workspace
            .getConfiguration(Configuration.BaseSection)
            .inspect<string>(item),
    erase: async (item) => {
        const config = vscode.workspace.getConfiguration(
            Configuration.BaseSection,
        );
        for (const scope of [
            vscode.ConfigurationTarget.Global,
            vscode.ConfigurationTarget.Workspace,
            vscode.ConfigurationTarget.WorkspaceFolder,
        ]) {
            try {
                await config.update(item, undefined, scope);
            } catch {
                // Ignore
            }
        }
    },
};

const configFileDeps = createConfigFileDeps(workspaceProvider);

/**
 * Write the current configuration to a file.
 *
 * @param uri URI to write the configuration to. If undefined, the default URI will be used
 */
async function writeConfigToFile(uri?: VSCodeURI) {
    if (!uri) {
        uri = UriUtils.joinPath(
            workspaceProvider.rootWorkspaceUri() ?? VSCodeURI.file("."),
            ConfigFilename,
        );
    }

    let indent = "    ";
    let eol = "\n";
    // See if we can get the indent and line endings from an existing config file
    try {
        const configContents = new TextDecoder().decode(
            await workspaceProvider.fs.readFile(uri),
        );
        const match = configContents.match(/^([ \t]+)(?=\S)/m);
        // Assume the first ever match sets the indent
        if (match?.[1]) {
            indent = match[1];
        }
        // Also get whether the file uses CRLF
        if (configContents.includes("\r\n")) eol = "\r\n";
    } catch (e) {
        if (
            !(e instanceof vscode.FileSystemError) ||
            e.code !== "FileNotFound"
        ) {
            vscode.window.showErrorMessage(
                `Unable to read config file ${ConfigFilename}:\n${(e as Error).message}`,
            );
            return;
        }
    }

    const output =
        JSON.stringify(currentConfig, null, indent).replaceAll("\n", eol) + eol;

    try {
        await workspaceProvider.fs.writeFile(uri, Buffer.from(output));
    } catch (e) {
        vscode.window.showErrorMessage(
            `Unable to save config file ${ConfigFilename}:\n${(e as Error).message}`,
        );
    }
}

// Only do all of this if the story format changes
const onUpdatedStoryFormat = onlyNewStoryFormats(async (e: StoryFormat) => {
    if (await updateStoryFormatLanguage(e)) {
        // If the story format ID changed, get rid of any previous language configuration.
        if (currentStoryFormatLanguageConfiguration) {
            currentStoryFormatLanguageConfiguration.dispose();
            currentStoryFormatLanguageConfiguration = undefined;
        }
    }
    // If we have an active text window, adjust its language if necessary
    if (vscode.window.activeTextEditor !== undefined) {
        updateTweeDocumentLanguage(vscode.window.activeTextEditor.document);
    }

    // Offer to download the story format, but only if it hasn't
    // already been downloaded. Once done, cache the story format.
    downloadLocalStoryFormatIfNeeded(e, false, workspaceProvider).then(() =>
        cacheStoryFormat(e, workspaceProvider),
    );
});

async function onUpdatedSugarCube2MacroInfo(e: SC2MacroInfo[]) {
    // Create a bunch of onEnterRules to indent/outdent container macros and kids
    const onEnterRules: vscode.OnEnterRule[] = [];
    for (const info of e) {
        if (info.isContainer) {
            onEnterRules.push(
                {
                    beforeText: new RegExp(
                        createSC2OpenContainerMacroPattern(info.name),
                        "gm",
                    ),
                    afterText: new RegExp(
                        createSC2CloseContainerMacroPattern(info.name),
                        "gm",
                    ),
                    action: {
                        indentAction: vscode.IndentAction.IndentOutdent,
                    },
                },
                {
                    beforeText: new RegExp(
                        createSC2CloseContainerMacroPattern(info.name),
                        "gm",
                    ),
                    action: {
                        indentAction: vscode.IndentAction.None,
                    },
                },
                {
                    beforeText: new RegExp(
                        createSC2OpenContainerMacroPattern(info.name),
                        "gm",
                    ),
                    action: {
                        indentAction: vscode.IndentAction.Indent,
                    },
                },
            );
        }
        if (info.isChild) {
            onEnterRules.push({
                beforeText: new RegExp(
                    createSC2OpenContainerMacroPattern(info.name),
                    "gm",
                ),
                action: {
                    indentAction: vscode.IndentAction.Indent,
                },
            });
        }
    }

    currentStoryFormatLanguageConfiguration =
        vscode.languages.setLanguageConfiguration(
            currentStoryFormatLanguageID,
            {
                onEnterRules: onEnterRules,
            },
        );
}

/**
 * Set up the TT3 project configuration.
 */
async function setupProjectConfiguration() {
    // Step one: load from config file
    if ((await loadConfigFile(configFileDeps)) === "invalid") {
        // Leave the file for the user to fix instead of overwriting it below
        return;
    }

    // Step two: see if there's a legacy config
    const configUpdated = await migrateLegacyConfig(legacySettings);

    // Step three: if the legacy config changed values, write the new values to the config file
    if (configUpdated) {
        await writeConfigToFile();
    }
}

/**
 * Load the project's configuration and keep it up to date.
 *
 * @param context Extension context.
 * @param root Project's root folder.
 */
function startProjectConfiguration(
    context: vscode.ExtensionContext,
    root: VSCodeURI,
) {
    loadInitialConfig(setupProjectConfiguration, configFileDeps.showError);

    const configWatcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(root, ConfigFilename),
    );
    configReloader = watchConfigFile(configWatcher, {
        ...configFileDeps,
        // The new configuration can change what files are part of the story
        requestReindex,
    });
    context.subscriptions.push(configWatcher, configReloader);
}

export function activate(context: vscode.ExtensionContext) {
    // We activate in every window. Anything that doesn't need the server is
    // set up here. We only start the server when we detect an open Twee file.
    registerCommands(context);
    context.subscriptions.push(
        vscode.tasks.registerTaskProvider(
            TwineTaskProvider.TwineBuildScriptType,
            new TwineTaskProvider(),
        ),
        addListener("buildSuccessful", ([story]) => (lastBuiltStory = story)),
        // If a text document changes, see if we need to clear annotations
        // (which failed builds add)
        vscode.workspace.onDidChangeTextDocument(clearAnnotationOnChangeEvent),
    );
    createStatusBarItems(context);

    // With no folder open, there's no project to configure
    const root = workspaceProvider.rootWorkspaceUri();
    if (root !== undefined) {
        startProjectConfiguration(context, root);
        configReady().then(() =>
            buildProjectDirectoriesIfNeeded(workspaceProvider),
        );
    }

    const tweeFileOpen = vscode.workspace.textDocuments.some(
        (doc) =>
            doc.languageId === "twee3" || doc.languageId.startsWith("twee3-"),
    );
    if (tweeFileOpen) {
        startClient(context);
    } else {
        context.subscriptions.push(
            vscode.workspace.onDidOpenTextDocument((doc) => {
                if (
                    doc.languageId === "twee3" ||
                    doc.languageId.startsWith("twee3-")
                ) {
                    startClient(context);
                }
            }),
        );
    }
}

export function startClient(context: vscode.ExtensionContext) {
    // If the `client` variable exists, we've already started the client
    if (client) {
        return;
    }

    // The server is implemented in node
    const serverModule = context.asAbsolutePath(
        path.join("dist", "server", "src", "server.js"),
    );

    // If the extension is launched in debug mode then the debug server
    // options are used; otherwise the run options are used
    const serverOptions: ServerOptions = {
        run: { module: serverModule, transport: TransportKind.ipc },
        debug: {
            module: serverModule,
            transport: TransportKind.ipc,
        },
    };

    // The client doesn't dispose of the watchers we give it
    const folderWatcher = watchFoldersAndDeletions(
        vscode.workspace.createFileSystemWatcher("**", false, true, false),
        (uri) => workspaceProvider.fs.stat(uri),
    );
    context.subscriptions.push(folderWatcher);

    // Options to control the language client
    const clientOptions: LanguageClientOptions = {
        documentSelector: [{ scheme: "file", pattern: "**/*.{tw,twee}" }],
        synchronize: {
            // Notify the server about file changes to SugarCube 2 macro
            // definition files, Twee files, and JavaScript files, and to
            // folders that may hold them
            fileEvents: [
                vscode.workspace.createFileSystemWatcher(
                    "**/*.twee-config.{json,yaml,yml}",
                ),
                vscode.workspace.createFileSystemWatcher("**/*.{tw,twee}"),
                vscode.workspace.createFileSystemWatcher("**/*.js"),
                folderWatcher,
            ],
        },
        middleware: {
            handleDiagnostics(uri, diagnostics, next) {
                // Strip out any disabled diagnostics
                const disabledConfigs = new Set(
                    currentConfig.tt3.disabledDiagnostics,
                );
                const filtered = diagnostics.filter((diagnostic) => {
                    if (typeof diagnostic.code === "string")
                        return !disabledConfigs.has(diagnostic.code);
                    return true;
                });

                next(uri, filtered);
            },
        },
    };

    // Create the language client
    client = new LanguageClient(
        "twineTwee3",
        "Twine (Twee 3)",
        serverOptions,
        clientOptions,
    );

    // Commands that need the server are hidden while it isn't running
    context.subscriptions.push(
        client.onDidChangeState(({ newState }) => {
            vscode.commands.executeCommand(
                "setContext",
                CustomWhenContext.ServerRunning,
                newState === State.Running,
            );
        }),
    );

    // Handle notifications
    context.subscriptions.push(notifications.initNotifications(client));
    notifications.addNotificationHandler(
        CustomMessages.UpdatedStoryTitle,
        (e) => (currentStoryTitle = e[0]),
    );
    notifications.addNotificationHandler(
        CustomMessages.UpdatedStoryFormat,
        async (e) => await onUpdatedStoryFormat(e[0]),
    );
    notifications.addNotificationHandler(
        CustomMessages.UpdatedSugarCubeMacroList,
        async (e) => await onUpdatedSugarCube2MacroInfo(e[0]),
    );
    notifications.addNotificationHandler(
        CustomMessages.DecorationRanges,
        (e) => {
            if (
                vscode.window.activeTextEditor &&
                vscode.window.activeTextEditor.document.uri.toString() ===
                    e[0].uri
            ) {
                setEditorDecorationRanges(e[0].ranges);
                updateDecoration(vscode.window.activeTextEditor);
            }
        },
    );
    notifications.addNotificationHandler(CustomMessages.IndexingStarted, () =>
        signalContextEvent("indexingStarts"),
    );
    notifications.addNotificationHandler(CustomMessages.IndexingComplete, () =>
        signalContextEvent("indexingEnds"),
    );

    // Adjust document languages and decorations on editor change if needed
    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(
            async (e: vscode.TextEditor | undefined) => {
                if (e !== undefined) {
                    await updateTweeDocumentLanguage(e.document);
                    client?.sendNotification(
                        CustomMessages.RequestDecorationRanges,
                        e.document.uri.toString(),
                    );
                }
            },
        ),
    );

    // Adjust decorations on text editor selection change
    context.subscriptions.push(
        vscode.window.onDidChangeTextEditorSelection(
            (e: vscode.TextEditorSelectionChangeEvent) => {
                updateDecoration(e.textEditor);
            },
        ),
    );

    // Handle file requests
    client.onRequest(FindProjectFilesRequest, async () => {
        await configReady();
        const { tweeFiles, storyScriptFiles, includedScripts } =
            await resolveFileSets(currentConfig, workspaceProvider);
        return {
            tweeFiles: tweeFiles.map((f) => f.toString()),
            storyScriptFiles: storyScriptFiles.map((f) => f.toString()),
            includedScripts: includedScripts.map((f) => f.toString()),
        };
    });
    client.onRequest(FindFilesRequest, async (glob: string) => {
        return (
            await workspaceProvider.findFiles(glob, "**/{node_modules,.git}/**")
        ).map((f) => f.toString());
    });
    const readFile = async (uri: URI) =>
        new TextDecoder().decode(
            await workspaceProvider.fs.readFile(vscode.Uri.parse(uri)),
        );
    client.onRequest(
        ReadFileRequest,
        async (args: { uri: URI; encoding?: string }) => readFile(args.uri),
    );
    client.onRequest(ReadDocumentRequest, async (args: { uri: URI }) => {
        const doc = vscode.workspace.textDocuments.find(
            (d) => !d.isClosed && d.uri.toString() === args.uri,
        );
        return doc !== undefined
            ? { text: doc.getText(), version: doc.version }
            : { text: await readFile(args.uri), version: null };
    });
    client.onRequest(StatFileRequest, async (args: { uri: URI }) => {
        const { size } = await workspaceProvider.fs.stat(
            vscode.Uri.parse(args.uri),
        );
        return { size };
    });

    // Add our code actions
    context.subscriptions.push(
        vscode.languages.registerCodeActionsProvider(
            [
                { language: "twee3" },
                { language: "twee3-chapbook-2" },
                { language: "twee3-sugarcube-2" },
                { language: "javascript" }, // For story script files & included scripts
            ],
            new DisableDiagnosticCodeActionProvider(),
            {
                providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
            },
        ),
    );

    // Start the client. This will also launch the server
    client.start();
}

export function deactivate(): Thenable<void> | undefined {
    return client?.stop();
}
