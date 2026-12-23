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
import { isWidgetEndTag } from "./sugarcube-widgets";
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
    const allWidgetDefs = getSugarCubeDefinitions(
        OSugarCubeSymbolKind.Widget,
        index,
    );
    const widgetNames = allWidgetDefs.map((d) => d.contents);

    // Check for bad widget definitions
    const localWidgetDefs = index.getDefinitions(
        document.uri,
        OSugarCubeSymbolKind.Widget,
    );
    if (localWidgetDefs?.length) {
        for (const widgetDef of localWidgetDefs) {
            // See if we're undefined and don't have the same name as a built-in macro
            if (
                builtInMacros[widgetDef.contents] !== undefined &&
                !index.diagnosticIsDisabled(
                    document.uri,
                    DiagnosticCodes.SugarCubeNoWidgetWithBuiltInMacroName,
                    widgetDef.location.range,
                )
            ) {
                diagnostics.push(
                    createDiagnosticFromRange(
                        DiagnosticCodes.SugarCubeNoWidgetWithBuiltInMacroName,
                        widgetDef.location.range,
                    ),
                );
            } else {
                // See if we got defined twice
                const ndx1 = widgetNames.indexOf(widgetDef.contents);
                const ndx2 = widgetNames.lastIndexOf(widgetDef.contents);
                if (
                    ndx1 !== ndx2 &&
                    !index.diagnosticIsDisabled(
                        document.uri,
                        DiagnosticCodes.SugarCubeNoMultipleWidgetDefinitions,
                        widgetDef.location.range,
                    )
                ) {
                    const diagnostic = createDiagnosticFromRange(
                        DiagnosticCodes.SugarCubeNoMultipleWidgetDefinitions,
                        widgetDef.location.range,
                    );
                    // Find the other location where it's been defined
                    let loc = allWidgetDefs[ndx1].location;
                    if (
                        loc.uri === widgetDef.location.uri &&
                        loc.range.start.line ===
                            widgetDef.location.range.start.line &&
                        loc.range.start.character ===
                            widgetDef.location.range.start.character
                    ) {
                        loc = allWidgetDefs[ndx2].location;
                    }
                    diagnostic.relatedInformation = [
                        DiagnosticRelatedInformation.create(
                            loc,
                            `Other definition of "${widgetDef.contents}"`,
                        ),
                    ];
                    diagnostics.push(diagnostic);
                }
            }
        }
    }

    // Unknown macros are widget uses w/no widget definition
    for (const macroRef of index.getReferences(
        document.uri,
        OSugarCubeSymbolKind.Widget,
    ) ?? []) {
        if (
            macros[macroRef.contents] === undefined &&
            widgetNames.indexOf(macroRef.contents) === -1 &&
            !isWidgetEndTag(macroRef.contents, index)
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
