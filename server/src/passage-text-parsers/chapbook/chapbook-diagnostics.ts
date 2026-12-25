import { Diagnostic, Location } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { DiagnosticCodes } from "@tt3/shared";
import { referencesToDiagnostics } from "../../diagnostics";
import { ProjectIndex } from "../../project-index";
import { generateNeverAssignedToDiagnostics } from "../assignments";
import {
    findScriptGlobals,
    generateScriptLocalDeclarationDiagnostics,
} from "../script-local-declarations";
import {
    findEndOfPartialInsert,
    findEndOfPartialModifier,
    findStartOfModifierOrInsert,
    getChapbookDefinitions,
    tokenizeInsert,
    tokenizeModifier,
    validateFunctionAndFirstArgument,
    validateInsertContents,
} from "./chapbook-parser";
import {
    chapbookProperties,
    chapbookPropertyRoots,
} from "./chapbook-properties";
import { OChapbookSymbolKind } from "./types";

/**
 * Generate diagnostics involving custom inserts.
 *
 * @param document Document to validate and generate diagnostics against.
 * @param index Index of the Twine project.
 * @param text Text of the document.
 * @returns List of diagnostic messages.
 */
function generateCustomInsertDiagnostics(
    document: TextDocument,
    index: ProjectIndex,
    text: string,
): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];

    const customInserts = getChapbookDefinitions(
        OChapbookSymbolKind.CustomInsert,
        index,
    );
    for (const insertRef of index.getReferences(
        document.uri,
        OChapbookSymbolKind.CustomInsert,
    ) ?? []) {
        const insert = customInserts.find((i) =>
            i.match.test(insertRef.contents),
        );
        if (insert !== undefined) {
            // We need to re-parse the custom insert and check for errors
            // if we have information about that custom insert's arguments
            if (
                insert.firstArgument === undefined &&
                insert.requiredProps === undefined &&
                insert.optionalProps === undefined
            )
                continue;

            for (const loc of insertRef.locations) {
                // Find the start of the insert
                const startNdx = findStartOfModifierOrInsert(
                    text,
                    document.offsetAt(loc.range.start),
                );
                if (startNdx === undefined) continue;

                // Extract the insert
                const endNdx = findEndOfPartialInsert(text, startNdx);
                if (endNdx === undefined) continue;
                const insertText = text.substring(startNdx, endNdx + 1);

                // Tokenize the insert and validate its arguments
                const insertTokens = tokenizeInsert(insertText, startNdx);
                diagnostics.push(
                    ...index.reduceDiagnostics(
                        document.uri,
                        validateInsertContents(
                            insert,
                            insertTokens,
                            document,
                            index.getStoryData()?.storyFormat?.formatVersion,
                        ),
                    ),
                );
            }
        } else {
            diagnostics.push(
                ...referencesToDiagnostics(
                    index,
                    insertRef,
                    DiagnosticCodes.ChapbookUnknownInsert,
                ),
            );
        }
    }

    return diagnostics;
}

/**
 * Generate diagnostics involving custom modifiers.
 *
 * @param document Document to validate and generate diagnostics against.
 * @param index Index of the Twine project.
 * @param text Text of the document.
 * @returns List of diagnostic messages.
 */
function generateCustomModifierDiagnostics(
    document: TextDocument,
    index: ProjectIndex,
    text: string,
): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];

    const customModifiers = getChapbookDefinitions(
        OChapbookSymbolKind.CustomModifier,
        index,
    );
    for (const modRef of index.getReferences(
        document.uri,
        OChapbookSymbolKind.CustomModifier,
    ) ?? []) {
        const modifier = customModifiers.find((i) =>
            i.match.test(modRef.contents),
        );
        if (modifier !== undefined) {
            // We only validate arguments if the modifier has ones defined
            if (modifier.firstArgument === undefined) continue;

            for (const loc of modRef.locations) {
                // Find the start of the modifier
                let startNdx = findStartOfModifierOrInsert(
                    text,
                    document.offsetAt(loc.range.start),
                );
                if (startNdx === undefined) continue;

                const endNdx = findEndOfPartialModifier(text, startNdx);
                if (endNdx === undefined) continue;
                startNdx++; // To skip the opening "["
                const modText = text.substring(startNdx, endNdx);

                const modTokens = tokenizeModifier(modText, startNdx, modifier);
                if (modTokens !== undefined) {
                    diagnostics.push(
                        ...index.reduceDiagnostics(
                            document.uri,
                            validateFunctionAndFirstArgument(
                                modifier,
                                modTokens.name,
                                modTokens.firstArgument,
                                index.getStoryData()?.storyFormat
                                    ?.formatVersion,
                                document,
                            ),
                        ),
                    );
                }
            }
        } else {
            diagnostics.push(
                ...referencesToDiagnostics(
                    index,
                    modRef,
                    DiagnosticCodes.ChapbookUnknownModifier,
                ),
            );
        }
    }

    return diagnostics;
}

/**
 * Generate warnings for uses of script-local declarations in passage code.
 *
 * @param uri URI of the document to check.
 * @param index Project index.
 * @returns The warnings.
 */
function generateScriptLocalDiagnostics(
    uri: string,
    index: ProjectIndex,
): Diagnostic[] {
    // Bare names in expression code (inserts, vars sections) and `[JavaScript]`
    // blocks are use sites; script code in story script files and `script`
    // passages shares the declarations' scope, so never is. A name the
    // project sets as a story variable isn't a use site either, since Chapbook's
    // `window` state proxy makes it visible at runtime.
    const storyVariables = new Set([
        ...chapbookPropertyRoots,
        ...index
            .getProjectReferences([OChapbookSymbolKind.VariableSet])
            .map((ref) => ref.contents),
    ]);
    const isInScriptCode = (location: Location) =>
        index.isScriptFile(location.uri) ||
        !!index.getPassageAt(location.uri, location.range.start)?.isScript;
    return generateScriptLocalDeclarationDiagnostics(uri, index, {
        declarationKind: OChapbookSymbolKind.RootDeclaration,
        globalExportKind: OChapbookSymbolKind.GlobalExport,
        useKinds: [
            OChapbookSymbolKind.Variable,
            OChapbookSymbolKind.ConditionalReference,
        ],
        isUse: (name, location) =>
            !storyVariables.has(name) && !isInScriptCode(location),
        assignTo: ["window"],
    });
}
/**
 * Generate Chapbook-specific diagnostics.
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
    const text = document.getText();

    // Check for passage uses of names that Story JavaScript only declares
    // locally
    const scriptLocal = generateScriptLocalDiagnostics(document.uri, index);
    diagnostics.push(...scriptLocal);
    // Names that the never-set diagnostic skips: a script-local name already
    // has a warning that says what's wrong, and a name that's made global in
    // script code is set, just not as a story variable
    const neverSetExemptNames = new Set([
        ...scriptLocal.map((d) => document.getText(d.range)),
        ...findScriptGlobals(
            index,
            OChapbookSymbolKind.RootDeclaration,
            OChapbookSymbolKind.GlobalExport,
        ),
    ]);
    const neverSetExemptStarts = new Set(
        [OChapbookSymbolKind.Variable, OChapbookSymbolKind.Property]
            .flatMap((kind) => index.getReferences(document.uri, kind) ?? [])
            .filter((ref) =>
                neverSetExemptNames.has(ref.contents.split(".", 1)[0]),
            )
            .flatMap((ref) => ref.locations)
            .map((loc) => document.offsetAt(loc.range.start)),
    );

    // Check for variables and properties that don't have a matching set
    // statement in a vars section
    diagnostics.push(
        ...generateNeverAssignedToDiagnostics(document.uri, index, {
            variableKind: OChapbookSymbolKind.Variable,
            variableSetKind: OChapbookSymbolKind.VariableSet,
            propertyKind: OChapbookSymbolKind.Property,
            propertySetKind: OChapbookSymbolKind.PropertySet,
            objectAssignTargetKind: OChapbookSymbolKind.ObjectAssignTarget,
            builtInVariables: chapbookPropertyRoots,
            builtInProperties: chapbookProperties,
            message:
                "This isn't set in any vars or JavaScript section; make sure it's spelled correctly",
        }).filter(
            // Skip script-local names as they've already been warned about
            (d) => !neverSetExemptStarts.has(document.offsetAt(d.range.start)),
        ),
    );

    // Check for unrecognized custom inserts (if that option is set) and
    // any argument errors in recognized custom inserts
    diagnostics.push(...generateCustomInsertDiagnostics(document, index, text));

    diagnostics.push(
        ...generateCustomModifierDiagnostics(document, index, text),
    );

    return diagnostics;
}
