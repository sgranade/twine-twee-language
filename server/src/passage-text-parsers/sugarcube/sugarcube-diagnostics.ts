import {
    Diagnostic,
    DiagnosticRelatedInformation,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { DiagnosticCodes } from "@tt3/shared";
import {
    createDiagnosticFromRange,
    referencesToDiagnostics,
} from "../../diagnostics";
import { ProjectIndex } from "../../project-index";
import { generateNeverAssignedToDiagnostics } from "../assignments";
import { generateScriptLocalDeclarationDiagnostics } from "../script-local-declarations";
import { allBuiltInMacros, allMacros, isBuiltInChildTag } from "./macros";
import {
    builtinVars,
    builtInVarsAndProperties,
    storyDataObjects,
} from "./sugarcube-api";
import { getSugarCubeDefinitions } from "./sugarcube-parser";
import { isChildTag, isStoryMacroEndTag } from "./sugarcube-story-macros";
import { OSugarCubeSymbolKind } from "./types";

/**
 * Generate diagnostics involving macros.
 *
 * @param document Document to validate and generate diagnostics against.
 * @param index Index of the Twine project.
 * @param text Text of the document.
 * @returns List of diagnostic messages.
 */
function generateMacroDiagnostics(
    document: TextDocument,
    index: ProjectIndex,
): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];
    const macros = allMacros();
    const builtInMacros = allBuiltInMacros();
    const storyMacroDefs = getSugarCubeDefinitions(
        OSugarCubeSymbolKind.StoryMacro,
        index,
    );
    const storyMacroNames = storyMacroDefs.map((d) => d.contents);

    // Check for bad story macro definitions
    for (const macroDef of index.getDefinitions(
        document.uri,
        OSugarCubeSymbolKind.StoryMacro,
    ) ?? []) {
        const { contents: name, location } = macroDef;
        // SugarCube allows the names of built-in child tags as child tags
        const clashesWithBuiltIn =
            builtInMacros[name] !== undefined &&
            !(isChildTag(macroDef) && isBuiltInChildTag(name));
        if (
            clashesWithBuiltIn &&
            !index.diagnosticIsDisabled(
                document.uri,
                DiagnosticCodes.SugarCubeNoMacroNamedAfterBuiltIn,
                location.range,
            )
        ) {
            diagnostics.push(
                createDiagnosticFromRange(
                    DiagnosticCodes.SugarCubeNoMacroNamedAfterBuiltIn,
                    location.range,
                ),
            );
            continue;
        }

        // See if we got defined twice. Macros can share child tags, so two
        // child tags don't clash.
        const other = storyMacroDefs.find(
            (d) =>
                d.contents === name &&
                !(isChildTag(d) && isChildTag(macroDef)) &&
                !(
                    d.location.uri === location.uri &&
                    d.location.range.start.line === location.range.start.line &&
                    d.location.range.start.character ===
                        location.range.start.character
                ),
        );
        if (
            other !== undefined &&
            !index.diagnosticIsDisabled(
                document.uri,
                DiagnosticCodes.SugarCubeNoMultipleMacroDefinitions,
                location.range,
            )
        ) {
            const diagnostic = createDiagnosticFromRange(
                DiagnosticCodes.SugarCubeNoMultipleMacroDefinitions,
                location.range,
            );
            diagnostic.relatedInformation = [
                DiagnosticRelatedInformation.create(
                    other.location,
                    `Other definition of "${name}"`,
                ),
            ];
            diagnostics.push(diagnostic);
        }
    }

    // Unknown macros are story macro uses with no story macro definition
    for (const macroRef of index.getReferences(
        document.uri,
        OSugarCubeSymbolKind.StoryMacro,
    ) ?? []) {
        if (
            macros[macroRef.contents] === undefined &&
            storyMacroNames.indexOf(macroRef.contents) === -1 &&
            !isStoryMacroEndTag(macroRef.contents, index)
        ) {
            diagnostics.push(
                ...referencesToDiagnostics(
                    index,
                    macroRef,
                    DiagnosticCodes.SugarCubeUnknownMacro,
                ),
            );
        }
    }

    return diagnostics;
}

/**
 * Generate SugarCube-specific diagnostics.
 *
 * @param document Document to validate and generate diagnostics against.
 * @param index Index of the Twine project.
 * @returns List of diagnostic messages.
 */
export function generateDiagnostics(
    document: TextDocument,
    index: ProjectIndex,
): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];

    // Check for variables/properties that don't have a setter
    diagnostics.push(
        ...generateNeverAssignedToDiagnostics(document.uri, index, {
            variableKind: OSugarCubeSymbolKind.Variable,
            variableSetKind: OSugarCubeSymbolKind.VariableSet,
            propertyKind: OSugarCubeSymbolKind.Property,
            propertySetKind: OSugarCubeSymbolKind.PropertySet,
            builtInVariables: builtinVars,
            builtInProperties: builtInVarsAndProperties,
            indexedBuiltInVariables: storyDataObjects,
            message:
                "This isn't set in any <<set>> macro, setter link, or JavaScript section; make sure you've spelled it correctly.",
        }),
    );
    // Check for passage uses of names that Story JavaScript only declares
    // locally
    diagnostics.push(
        ...generateScriptLocalDeclarationDiagnostics(document.uri, index, {
            declarationKind: OSugarCubeSymbolKind.ScriptRootDeclaration,
            globalExportKind: OSugarCubeSymbolKind.GlobalExport,
            useKinds: [OSugarCubeSymbolKind.UnboundName],
            assignTo: ["window", "setup"],
        }),
    );
    // Check for unrecognized macros
    diagnostics.push(...generateMacroDiagnostics(document, index));

    return diagnostics;
}
