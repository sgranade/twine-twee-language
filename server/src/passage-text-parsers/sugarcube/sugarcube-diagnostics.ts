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
import { allMacros, isBuiltInChildTag, isBuiltInMacro } from "./macros";
import {
    builtinVars,
    builtInVarsAndProperties,
    prototypeMethodNames,
    storyDataObjects,
} from "./sugarcube-api";
import { getSugarCubeDefinitions } from "./sugarcube-parser";
import { isStoryMacroEndTag } from "./sugarcube-macro-containment";
import { isChildTag, storyMacroExists } from "./sugarcube-story-macros";
import { OSugarCubeSymbolKind } from "./types";

/**
 * Generate diagnostics for story macro definitions that SugarCube throws on.
 *
 * @param uri URI of the document to generate diagnostics for.
 * @param index Index of the Twine project.
 * @returns List of diagnostic messages.
 */
function generateMacroDefinitionDiagnostics(
    uri: string,
    index: ProjectIndex,
): Diagnostic[] {
    const macroDefs =
        index.getDefinitions(uri, OSugarCubeSymbolKind.StoryMacro) ?? [];
    if (macroDefs.length === 0) return [];

    const diagnostics: Diagnostic[] = [];
    const storyMacroDefs = getSugarCubeDefinitions(
        OSugarCubeSymbolKind.StoryMacro,
        index,
    );

    for (const macroDef of macroDefs) {
        const { contents: name, location } = macroDef;
        // SugarCube allows the names of built-in child tags as child tags
        const clashesWithBuiltIn =
            isBuiltInMacro(name) &&
            !(isChildTag(macroDef) && isBuiltInChildTag(name));
        if (
            clashesWithBuiltIn &&
            !index.diagnosticIsDisabled(
                uri,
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
                uri,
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

    return diagnostics;
}

/**
 * Generate diagnostics involving macros. In script files, the only macro uses
 * are the targets of aliases (`Macro.add("b", "a")`).
 *
 * @param uri URI of the document to generate diagnostics for.
 * @param index Index of the Twine project.
 * @returns List of diagnostic messages.
 */
export function generateMacroDiagnostics(
    uri: string,
    index: ProjectIndex,
): Diagnostic[] {
    const diagnostics = generateMacroDefinitionDiagnostics(uri, index);
    const macros = allMacros();

    // Unknown macros are story macro uses with no story macro definition. A
    // use can be a closing tag (`<<endname>>`), but an alias's target can't.
    for (const macroRef of index.getReferences(
        uri,
        OSugarCubeSymbolKind.StoryMacro,
    ) ?? []) {
        if (
            macros[macroRef.contents] === undefined &&
            !storyMacroExists(macroRef.contents, index) &&
            (macroRef.isAliasTarget ||
                !isStoryMacroEndTag(macroRef.contents, index, macros))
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
            objectAssignTargetKind: OSugarCubeSymbolKind.ObjectAssignTarget,
            builtInVariables: builtinVars,
            builtInProperties: builtInVarsAndProperties,
            indexedBuiltInVariables: storyDataObjects,
            builtInMethodNames: prototypeMethodNames,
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
    diagnostics.push(...generateMacroDiagnostics(document.uri, index));

    return diagnostics;
}
