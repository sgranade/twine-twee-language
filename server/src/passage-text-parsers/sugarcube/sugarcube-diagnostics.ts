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
import { allBuiltInMacros, allMacros } from "./macros";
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
    // Macros can share child tags, and SugarCube allows the names of built-in
    // child macros as child tags, so only macros are checked for duplicates
    // and built-in names
    const macroDefs = storyMacroDefs.filter((d) => !isChildTag(d));
    const macroNames = macroDefs.map((d) => d.contents);

    // Check for bad story macro definitions
    const localMacroDefs = index
        .getDefinitions(document.uri, OSugarCubeSymbolKind.StoryMacro)
        ?.filter((d) => !isChildTag(d));
    if (localMacroDefs?.length) {
        for (const macroDef of localMacroDefs) {
            // See if we're undefined and don't have the same name as a built-in macro
            if (
                builtInMacros[macroDef.contents] !== undefined &&
                !index.diagnosticIsDisabled(
                    document.uri,
                    DiagnosticCodes.SugarCubeNoWidgetWithBuiltInMacroName,
                    macroDef.location.range,
                )
            ) {
                diagnostics.push(
                    createDiagnosticFromRange(
                        DiagnosticCodes.SugarCubeNoWidgetWithBuiltInMacroName,
                        macroDef.location.range,
                    ),
                );
            } else {
                // See if we got defined twice
                const ndx1 = macroNames.indexOf(macroDef.contents);
                const ndx2 = macroNames.lastIndexOf(macroDef.contents);
                if (
                    ndx1 !== ndx2 &&
                    !index.diagnosticIsDisabled(
                        document.uri,
                        DiagnosticCodes.SugarCubeNoMultipleWidgetDefinitions,
                        macroDef.location.range,
                    )
                ) {
                    const diagnostic = createDiagnosticFromRange(
                        DiagnosticCodes.SugarCubeNoMultipleWidgetDefinitions,
                        macroDef.location.range,
                    );
                    // Find the other location where it's been defined
                    let loc = macroDefs[ndx1].location;
                    if (
                        loc.uri === macroDef.location.uri &&
                        loc.range.start.line ===
                            macroDef.location.range.start.line &&
                        loc.range.start.character ===
                            macroDef.location.range.start.character
                    ) {
                        loc = macroDefs[ndx2].location;
                    }
                    diagnostic.relatedInformation = [
                        DiagnosticRelatedInformation.create(
                            loc,
                            `Other definition of "${macroDef.contents}"`,
                        ),
                    ];
                    diagnostics.push(diagnostic);
                }
            }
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
