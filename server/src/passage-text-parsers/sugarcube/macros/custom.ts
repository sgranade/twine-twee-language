/**
 * Custom-defined macros and enums as sent to the language server.
 */

import * as YAML from "yaml";

import { hasOwnProperty } from "../../../utilities";
import { parseMacroParameters } from "../sc2/t3lt-parameters";
import { EnumRecord } from "../types";
import { MacroInfo, MacroParent } from "./types";

export interface MacrosAndEnums {
    macros: MacroInfo[];
    enums: EnumRecord;
}

// Mapping of document URIs to the macros and enums they define
const customMacroAndEnumCache: Record<string, MacrosAndEnums> = {};

/**
 * Set the custom macros and enums defined by a document.
 *
 * @param uri URI to the document that has the custom macros and enums.
 * @param macrosAndEnums Custom macros and enums.
 */
export function setCustomMacrosAndEnums(
    uri: string,
    macrosAndEnums: MacrosAndEnums,
) {
    let enumsChanged = false;

    // See if any of the macro values have changed
    const oldEnums = customMacroAndEnumCache[uri]?.enums ?? {};
    if (
        Object.keys(oldEnums).length !==
        Object.keys(macrosAndEnums.enums).length
    ) {
        enumsChanged = true;
    } else
        for (const [oldName, oldValue] of Object.entries(oldEnums)) {
            if (oldValue !== macrosAndEnums.enums[oldName]) {
                enumsChanged = true;
                break;
            }
        }

    customMacroAndEnumCache[uri] = macrosAndEnums;

    // If the macro enums have changed, re-parse all custom macros
    resolveParameters(
        enumsChanged ? allDocumentsMacros() : macrosAndEnums.macros,
    );
}

/**
 * Get every document's custom macros, including ones overridden by a macro with the
 * same name in another document.
 */
function allDocumentsMacros(): MacroInfo[] {
    return Object.values(customMacroAndEnumCache).flatMap((m) => m.macros);
}

/**
 * Parse custom macros' parameters using the current enums.
 */
function resolveParameters(macros: MacroInfo[]) {
    const allEnums = getAllCustomMacroEnums();
    for (const macro of macros) {
        if (Array.isArray(macro.arguments)) {
            const parsedArguments = parseMacroParameters(
                macro.arguments,
                allEnums,
            );
            // Parameters that no longer parse (say, because an enum they use
            // went away) don't get to keep their old meaning
            if (parsedArguments instanceof Error) delete macro.parsedArguments;
            else macro.parsedArguments = parsedArguments;
        }
    }
}

/**
 * Get all custom macros.
 *
 * @returns All custom macros as an object with the macros' names as the keys.
 */
export function getAllCustomMacros(): Readonly<Record<string, MacroInfo>> {
    return Object.fromEntries(allDocumentsMacros().map((el) => [el.name, el]));
}

/**
 * Get all custom macro enums.
 *
 * @returns All custom macro enums.
 */
export function getAllCustomMacroEnums(): Readonly<EnumRecord> {
    let ret = {};

    for (const macrosAndEnums of Object.values(customMacroAndEnumCache)) {
        ret = { ...ret, ...macrosAndEnums.enums };
    }

    return ret;
}

/**
 * Remove custom macros and enums defined in a document.
 *
 * @param uri Document URI to remove custom macros and enums for.
 */
export function removeDocument(uri: string) {
    const removed = customMacroAndEnumCache[uri];
    delete customMacroAndEnumCache[uri];
    // Other documents' macros may have used the enums
    if (removed !== undefined && Object.keys(removed.enums).length > 0) {
        resolveParameters(allDocumentsMacros());
    }
}

/**
 * Twee-3-Language-Tools [custom macro definition](https://github.com/cyrusfirheir/twee3-language-tools?tab=readme-ov-file#custom-macro-definitions-for-sugarcube)
 */
interface T3LTMacroInfo {
    name?: string;
    description?: string;
    container?: boolean;
    children?: string | object[];
    parents?: string[];
    deprecated?: boolean;
    deprecatedSuggestions?: unknown[];
    parameters?: string[];
}

/**
 * Convert an object with Twee-3-Language-Tools macro objects into a MacroInfo array.
 *
 * The object's keys should be macro names and values whould match the T3LTMacroInfo interface.
 *
 * @param t3ltMacros T3LT macros.
 * @returns Macro information corresponding to the T3LT macros.
 */
function t3ltMacrosToMacroInfos(t3ltMacros: any): MacroInfo[] {
    const macros: MacroInfo[] = [];

    // Mapping of child macros to parent info
    // (Strictly speaking this should use a MacroChild interface, but it would
    // have the same info as MacroParent, so just re-purpose MacroParent)
    const childToParentInfo: Record<string, (string | MacroParent)[]> = {};
    for (const [name, rawInfo] of Object.entries(t3ltMacros)) {
        const t3ltInfo = rawInfo as T3LTMacroInfo;
        const macroInfo: MacroInfo = { name: name };

        if (t3ltInfo.name !== undefined) {
            macroInfo.name = t3ltInfo.name;
        }
        if (typeof t3ltInfo.description === "string") {
            macroInfo.description = t3ltInfo.description;
        }
        if (typeof t3ltInfo.container === "boolean") {
            macroInfo.container = t3ltInfo.container;
        }
        if (t3ltInfo.deprecated === true) {
            macroInfo.deprecated = true;
            const suggestions = Array.isArray(t3ltInfo.deprecatedSuggestions)
                ? t3ltInfo.deprecatedSuggestions.filter(
                      (s): s is string => typeof s === "string",
                  )
                : [];
            if (suggestions.length > 0) {
                macroInfo.replacements = suggestions.map((name) => ({ name }));
            }
        }
        if (Array.isArray(t3ltInfo.parameters)) {
            macroInfo.arguments = [
                ...t3ltInfo.parameters.map((p) => p.toString()),
            ];
        }
        macros.push(macroInfo);

        // Record children info
        if (Array.isArray(t3ltInfo.children)) {
            for (const child of t3ltInfo.children) {
                let childName: string | undefined;
                let parentInfo: string | MacroParent | undefined;

                if (typeof child === "string") {
                    childName = child;
                    parentInfo = macroInfo.name;
                } else if (typeof child === "object") {
                    const childInfo = child as MacroParent;
                    if (typeof childInfo.name === "string") {
                        childName = childInfo.name;
                        if (typeof childInfo.max === "number") {
                            parentInfo = {
                                name: macroInfo.name,
                                max: childInfo.max,
                            };
                        } else {
                            parentInfo = macroInfo.name;
                        }
                    }
                }

                if (parentInfo !== undefined && childName !== undefined) {
                    const infoMapping: (string | MacroParent)[] =
                        childToParentInfo[childName] ?? [];
                    infoMapping.push(parentInfo);
                    childToParentInfo[childName] = infoMapping;
                }
            }
        }
    }

    // Move the child info into the actual macro info
    for (const macro of macros) {
        const parents = childToParentInfo[macro.name];
        if (parents !== undefined) {
            macro.parents = parents;
        }
    }

    return macros;
}

/**
 * Is a T3LT config file YAML (as opposed to JSON)?
 *
 * @param uri Config file's URI.
 */
export function isYamlMacroConfig(uri: string): boolean {
    return /\.ya?ml$/.test(uri);
}

interface TweeConfigFileConversionResults {
    macrosAndEnums?: MacrosAndEnums;
    errors: string[];
}

/**
 * Convert a T3LT JSON or YAML macro definition file into langauge-server-native MacroInfo objects and enums.
 *
 * @param str Contents of a *.twee-config.yaml/json file.
 * @param isYaml True if the contents are from a YAML file; false if from a JSON file.
 * @returns Macros and enums in the file, and any parsing errors.
 */
export function tweeConfigFileToMacrosAndEnums(
    str: string,
    isYaml: boolean,
): TweeConfigFileConversionResults {
    const ret: TweeConfigFileConversionResults = {
        errors: [],
    };
    try {
        let output: any;
        if (isYaml) {
            output = YAML.parse(str, { merge: true });
        } else {
            output = JSON.parse(str);
        }

        if (typeof output !== "object" || output["sugarcube-2"] === undefined) {
            ret.errors.push("No `sugarcube-2` key found");
        } else {
            const macrosAndEnums: MacrosAndEnums = { macros: [], enums: {} };

            if (output["sugarcube-2"]) {
                // Macro definitions are in a "sugarcube-2" key, followed by "macros"
                const rawMacros = output["sugarcube-2"].macros;
                if (rawMacros !== undefined) {
                    macrosAndEnums.macros = t3ltMacrosToMacroInfos(rawMacros);
                }

                // Macro enum definitions are in a "sugarcube-2" key, followed by "enums"
                const rawEnums = output["sugarcube-2"].enums;
                if (rawEnums !== undefined) {
                    if (typeof rawEnums !== "object") {
                        ret.errors.push(
                            "enums must be a mapping of string keys to string values",
                        );
                    } else {
                        const badEnumNames: string[] = [];
                        const nonStringEnumNames: string[] = [];
                        const nonStringEnumVals: string[] = [];

                        for (const [k, v] of Object.entries(rawEnums)) {
                            if (typeof k !== "string") {
                                nonStringEnumNames.push(`${k}`);
                            } else if (!/^\w+$/.test(k)) {
                                badEnumNames.push(k);
                            } else if (typeof v !== "string") {
                                nonStringEnumVals.push(k);
                            } else {
                                macrosAndEnums.enums[k] = v;
                            }
                        }

                        if (
                            badEnumNames.length ||
                            nonStringEnumNames.length ||
                            nonStringEnumVals.length
                        ) {
                            let msg = "The enums had the following errors:";
                            if (badEnumNames.length) {
                                msg += `\nEnums whose names have illegal characters: ${badEnumNames.join(", ")}`;
                            }
                            if (nonStringEnumNames.length) {
                                msg += `\nEnums whose names aren't strings: ${nonStringEnumNames.join(", ")}`;
                            }
                            if (nonStringEnumVals.length) {
                                msg += `\nEnums whose values aren't strings: ${nonStringEnumVals.join(", ")}`;
                            }
                            ret.errors.push(msg);
                        }
                    }
                }
            }

            ret.macrosAndEnums = macrosAndEnums;
        }

        return ret;
    } catch (ex) {
        if (ex instanceof Error || hasOwnProperty(ex, "message")) {
            ret.errors.push(`${ex.message}`);
        } else {
            ret.errors.push("Unknown YAML parsing error");
        }

        return ret;
    }
}
