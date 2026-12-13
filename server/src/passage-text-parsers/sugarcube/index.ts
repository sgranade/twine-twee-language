import { SC2MacroInfo } from "@tt3/shared";
import { StoryFormatParser } from "../types";
import { allMacros, allMacroEnums } from "./macros";
import type { SugarCubeParserAPI } from "./types";
import {
    linkSetterStart,
    startsWithVariableSigil,
} from "./sugarcube-completion-context";
import { generateCompletions } from "./sugarcube-completions";
import { getDefinitionAt } from "./sugarcube-definitions";
import { generateDiagnostics } from "./sugarcube-diagnostics";
import { generateHover } from "./sugarcube-hover";
import { getReferencesToSymbolAt, isRenamableAt } from "./sugarcube-references";
import { generateRenames } from "./sugarcube-renames";
import { parsePassageText, parseStylesheetPassage } from "./sugarcube-parser";
import {
    completableNames,
    specialPassageNames,
    specialPassageTags,
} from "./sugarcube-special-names";

const defaultSugarCubeParserAPI: SugarCubeParserAPI = {
    allMacros,
    allMacroEnums,
};

/**
 * Get the names of all the known SugarCube 2 macros.
 *
 * @returns List of all macro names.
 */
export function getSugarCubeMacroInfo(): SC2MacroInfo[] {
    return Object.values(allMacros()).map((info) => {
        return {
            name: info.name,
            isContainer: !!info.container,
            isChild: !!(info.parents && info.parents.length > 0),
        };
    });
}

/**
 * Get passage text parser for the SugarCube story format.
 *
 * @param formatVersion Specific SugarCube version.
 * @returns Parser, or undefined if none is available.
 */
export function getSugarCubeParser(
    formatVersion: string | undefined,
    api: SugarCubeParserAPI = defaultSugarCubeParserAPI,
): StoryFormatParser | undefined {
    return {
        id: "sugarcube-any",
        parsePassageText: (passageText, textIndex, state) =>
            parsePassageText(passageText, textIndex, state, api),
        parseStylesheetPassage: parseStylesheetPassage,
        generateCompletions: (document, position, deferred, index) =>
            generateCompletions(document, position, deferred, index, api),
        getSpecialPassageNames: (index) =>
            completableNames(
                specialPassageNames,
                index.getStoryData()?.storyFormat?.formatVersion,
            ),
        getSpecialPassageTags: (index) =>
            completableNames(
                specialPassageTags,
                index.getStoryData()?.storyFormat?.formatVersion,
            ),
        linkTargetIsCode: startsWithVariableSigil,
        linkSetterStart: linkSetterStart,
        generateDiagnostics: generateDiagnostics,
        generateHover: (document, position, deferred, index) =>
            generateHover(document, position, deferred, index, api),
        getDefinitionAt: getDefinitionAt,
        getReferencesToSymbolAt: getReferencesToSymbolAt,
        isRenamableAt: isRenamableAt,
        generateRenamesAt: generateRenames,
    };
}
