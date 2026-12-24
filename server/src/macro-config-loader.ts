import { Diagnostic, Range } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { DiagnosticCodes } from "@tt3/shared";
import { createDiagnosticFromRange } from "./diagnostics";
import {
    isYamlMacroConfig,
    removeCustomMacroDocument,
    setCustomMacrosAndEnums,
    tweeConfigFileToMacrosAndEnums,
} from "./passage-text-parsers/sugarcube/macros";

/** Glob that matches T3LT config files. */
export const macroConfigGlob = "**/*.twee-config.{json,yaml,yml}";

/**
 * Everything the loader needs from the outside world.
 */
export interface MacroConfigLoaderDeps {
    /** Find every T3LT config file in the workspace. */
    findMacroConfigs(): Promise<string[]>;
    /** Read a file's saved contents, ignoring unsaved edits. */
    readFile(uri: string, langId: string): Promise<TextDocument | undefined>;
    sendDiagnostics(uri: string, diagnostics: Diagnostic[]): void;
    /** Told once after each update, when the custom macros may have changed. */
    macrosChanged(): void;
    logError(message: string): void;
}

/**
 * Loads the SugarCube custom macros and enums in T3LT config files, and
 * publishes those files' diagnostics.
 */
export class MacroConfigLoader {
    private readonly known = new Set<string>();
    private updateChain: Promise<unknown> = Promise.resolve();

    constructor(private readonly deps: MacroConfigLoaderDeps) {}

    /**
     * Get every config we've tried to load and that hasn't been deleted since,
     * even if it never parsed.
     */
    getKnownUris(): string[] {
        return [...this.known];
    }

    /**
     * Load every T3LT config file in the workspace, forget ones that no longer
     * exist, then report that the macros changed.
     *
     * If the search for files fails, nothing changes.
     *
     * @returns Whether the search worked.
     */
    loadAll(): Promise<boolean> {
        // Updates wait for the search, so a config that's created during the
        // search is loaded afterwards instead of being forgotten
        return this.serialize(async () => {
            let found: string[];
            try {
                found = await this.deps.findMacroConfigs();
            } catch (err) {
                this.deps.logError(
                    `Client couldn't find SugarCube 2 macro files: ${err}`,
                );
                return false;
            }
            const existing = new Set(found);
            await this.applyUpdate(
                found,
                this.getKnownUris().filter((uri) => !existing.has(uri)),
            );
            return true;
        });
    }

    /**
     * Load changed T3LT config files and forget deleted ones, then report that
     * the macros changed.
     *
     * A file that fails to load is logged and doesn't affect the others.
     *
     * @param changed URIs of config files to load or reload.
     * @param deleted URIs of config files that no longer exist.
     */
    update(changed: string[], deleted: string[] = []): Promise<void> {
        return this.serialize(() => this.applyUpdate(changed, deleted));
    }

    /**
     * Run a task once any earlier ones are done.
     */
    private serialize<T>(task: () => Promise<T>): Promise<T> {
        const result = this.updateChain.then(task);
        this.updateChain = result.catch(() => undefined);
        return result;
    }

    private async applyUpdate(
        changed: string[],
        deleted: string[],
    ): Promise<void> {
        for (const uri of deleted) this.remove(uri);
        for (const uri of changed) this.known.add(uri);
        for (const uri of changed) {
            try {
                await this.load(uri);
            } catch (err) {
                this.deps.logError(`Couldn't load ${uri}: ${err}`);
            }
        }
        this.deps.macrosChanged();
    }

    /**
     * Load or reload a T3LT config file.
     *
     * If the file can't be parsed, its previous macros and enums are kept.
     *
     * @param uri URI to the YAML or JSON config file.
     */
    private async load(uri: string): Promise<void> {
        const isYaml = isYamlMacroConfig(uri);
        const doc = await this.deps.readFile(uri, isYaml ? "yaml" : "json");
        if (doc === undefined) return;

        const { macrosAndEnums, errors } = tweeConfigFileToMacrosAndEnums(
            doc.getText(),
            isYaml,
        );
        if (macrosAndEnums !== undefined) {
            setCustomMacrosAndEnums(uri, macrosAndEnums);
        }
        // Send diagnostics even if there are none, to clear any earlier error
        this.deps.sendDiagnostics(
            uri,
            errors.length === 0
                ? []
                : [
                      createDiagnosticFromRange(
                          DiagnosticCodes.SugarCubeMacroFileError,
                          Range.create(0, 0, 1, 0),
                          `Problems with the configuration file: ${errors.join("\n")}`,
                      ),
                  ],
        );
    }

    /**
     * Forget a deleted T3LT config file.
     *
     * @param uri URI to the config file.
     */
    private remove(uri: string): void {
        this.known.delete(uri);
        removeCustomMacroDocument(uri);
        this.deps.sendDiagnostics(uri, []);
    }
}
