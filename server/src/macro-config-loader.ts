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
    constructor(private readonly deps: MacroConfigLoaderDeps) {}

    /**
     * Load changed T3LT config files and forget deleted ones, then report that
     * the macros changed.
     *
     * A file that fails to load is logged and doesn't affect the others.
     *
     * @param changed URIs of config files to load or reload.
     * @param deleted URIs of config files that no longer exist.
     */
    async update(changed: string[], deleted: string[] = []): Promise<void> {
        for (const uri of deleted) this.remove(uri);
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
        removeCustomMacroDocument(uri);
        this.deps.sendDiagnostics(uri, []);
    }
}
