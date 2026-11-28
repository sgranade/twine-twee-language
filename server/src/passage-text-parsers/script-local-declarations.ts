import {
    Diagnostic,
    DiagnosticRelatedInformation,
    Location,
} from "vscode-languageserver";

import { DiagnosticCodes } from "@tt3/shared";
import { createDiagnosticFromRange } from "../diagnostics";
import { ProjectIndex } from "../project-index";

/**
 * Generate diagnostics for a document's uses of script-local declarations:
 * bare names in passage code that only a root-level declaration in Story
 * JavaScript binds, which the story format keeps out of the passage's reach.
 *
 * @param uri Document URI.
 * @param index Project index.
 * @param options Symbol kinds and message details.
 * @param options.declarationKind Kind for root-level declarations in script
 * code from both Story JavaScript and included scripts.
 * @param options.globalExportKind Kind for `window`/`globalThis` writes.
 * @param options.useKind Kind for bare names at use sites.
 * @param options.assignTo Objects the message suggests assigning the name to,
 * in order (`["window", "setup"]`).
 * @returns The diagnostics.
 */
export function generateScriptLocalDeclarationDiagnostics(
    uri: string,
    index: ProjectIndex,
    {
        declarationKind,
        globalExportKind,
        useKind,
        assignTo,
    }: {
        declarationKind: number;
        globalExportKind: number;
        useKind: number;
        assignTo: readonly string[];
    },
): Diagnostic[] {
    const bareNameUses = index.getReferences(uri, useKind);
    if (!bareNameUses?.length) return [];

    const isIncludedScript = (u: string) =>
        index.getScriptFileRole(u) === "included-script";
    const globals = new Set(
        [
            ...index.getProjectReferences([declarationKind], isIncludedScript),
            ...index.getProjectReferences([globalExportKind]),
        ].map((ref) => ref.contents),
    );
    const declarations = new Map<string, Location>();
    for (const ref of index.getProjectReferences(
        [declarationKind],
        (u) => !isIncludedScript(u),
    )) {
        if (!declarations.has(ref.contents) && ref.locations.length > 0)
            declarations.set(ref.contents, ref.locations[0]);
    }

    const code = DiagnosticCodes.ScriptDeclarationNotGlobal;
    const diagnostics: Diagnostic[] = [];
    for (const use of bareNameUses) {
        const name = use.contents;
        const declaration = declarations.get(name);
        if (declaration === undefined || globals.has(name)) continue;
        const suggestion = assignTo
            .map((object) => `\`${object}.${name}\``)
            .join(" or ");
        for (const location of use.locations) {
            if (index.diagnosticIsDisabled(uri, code, location.range)) continue;
            const diagnostic = createDiagnosticFromRange(
                code,
                location.range,
                `\`${name}\` is declared in Story JavaScript, so passages can't see it; assign it to ${suggestion} instead`,
            );
            diagnostic.relatedInformation = [
                DiagnosticRelatedInformation.create(
                    declaration,
                    `\`${name}\` is declared here`,
                ),
            ];
            diagnostics.push(diagnostic);
        }
    }
    return diagnostics;
}
