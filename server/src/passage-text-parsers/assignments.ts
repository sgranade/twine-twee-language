import { Diagnostic, Location } from "vscode-languageserver";

import { DiagnosticCodes } from "@tt3/shared";
import { referencesToDiagnostics } from "../diagnostics";
import { isBuiltinJSProperty } from "../js-parser";
import { ProjectIndex } from "../project-index";
import { ShapeSources } from "../shape-sources";

/**
 * Get every location in the project that assigns to a story variable
 * or property.
 *
 * @param index Project index.
 * @param assignmentKind Story format's symbol kind for an assignment.
 * @param nameOrPath Story variable's name or property's full path.
 * @returns Assignment locations, or undefined if there are none.
 */
export function getAssignmentLocations(
    index: ProjectIndex,
    assignmentKind: number,
    nameOrPath: string,
): Location[] | undefined {
    const locations = index
        .getProjectReferences([assignmentKind])
        .filter((ref) => ref.contents === nameOrPath)
        .flatMap((ref) => ref.locations);
    return locations.length > 0 ? locations : undefined;
}

/**
 * Story format's settings for checking if a variable's never been set.
 */
export interface NeverSetCheck {
    /** Symbol kind for a story variable occurrence. */
    variableKind: number;
    /** Symbol kind for a story variable assignment. */
    variableSetKind: number;
    /** Symbol kind for a story property occurrence. */
    propertyKind: number;
    /** Symbol kind for a story property assignment. */
    propertySetKind: number;
    /** Symbol kind for the shape an `Object.assign` target takes on. */
    objectAssignTargetKind: number;
    /** Variables the story format sets itself. */
    builtInVariables: Iterable<string>;
    /** Properties the story format sets itself. */
    builtInProperties: Iterable<string>;
    /** Built-in variables whose properties are indexed (e.g. SugarCube's `setup`). */
    indexedBuiltInVariables?: Iterable<string>;
    /**
     * Names of the methods the story format adds to JavaScript's built-in
     * types. Only a call to one is exempt from the check.
     */
    builtInMethodNames?: ReadonlySet<string>;
    /** Diagnostic message for a variable or property that's never set. */
    message: string;
}

/**
 * Generate diagnostics for story variables and properties in a document that
 * aren't ever assigned to anywhere in the project.
 *
 * @param uri URI of the document to check.
 * @param index Project index.
 * @param check Story format's settings for the check.
 * @returns List of diagnostic messages.
 */
export function generateNeverAssignedToDiagnostics(
    uri: string,
    index: ProjectIndex,
    check: NeverSetCheck,
): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];

    const varSets = index.getProjectReferences([check.variableSetKind]);
    const propSets = index.getProjectReferences([check.propertySetKind]);
    const varSetNames = new Set([
        ...check.builtInVariables,
        ...varSets.map((ref) => ref.contents),
    ]);
    const propSetNames = new Set([
        ...check.builtInProperties,
        ...propSets.map((ref) => ref.contents),
    ]);
    const shapes = new ShapeSources([
        ...varSets,
        ...propSets,
        ...index.getProjectReferences([check.objectAssignTargetKind]),
    ]);
    const indexed = new Set(check.indexedBuiltInVariables);
    // The story format sets its own variables' properties where we can't
    // see them, unless their properties are indexed
    const unknownRoots = new Set(
        [...check.builtInVariables].filter((v) => !indexed.has(v)),
    );
    // A property counts as set if it or a path it shares properties with
    // is written, or if part of its shape is unknown
    const isSet = (property: string): boolean => {
        const { paths, unknown } = shapes.follow(property, unknownRoots);
        return unknown || [...paths].some((p) => propSetNames.has(p));
    };
    for (const varRef of index.getReferences(uri, check.variableKind) ?? []) {
        if (!varSetNames.has(varRef.contents)) {
            diagnostics.push(
                ...referencesToDiagnostics(
                    index,
                    varRef,
                    DiagnosticCodes.VariableNeverSet,
                    check.message,
                ),
            );
        }
    }
    for (const propRef of index.getReferences(uri, check.propertyKind) ?? []) {
        // Don't report built-in properties and methods, those that hang off of an opaque item,
        // or those that match shape sources
        if (
            !isBuiltinJSProperty(propRef, check.builtInMethodNames) &&
            !isSet(propRef.contents)
        ) {
            diagnostics.push(
                ...referencesToDiagnostics(
                    index,
                    propRef,
                    DiagnosticCodes.VariableNeverSet,
                    check.message,
                ),
            );
        }
    }

    return diagnostics;
}
