import {
    CodeAction,
    CodeActionKind,
    Diagnostic,
    Position,
    TextEdit,
} from "vscode-languageserver";

import { DisableDiagnosticTag, isTwineDiagnostic } from "@tt3/shared";
import { diagnosticFixes } from "./diagnostics";
import { Passage, ProjectIndex } from "./project-index";
import { Label } from "./types";

/**
 * Generate a position at the end of a label.
 */
function positionAfterLabel(label: Label): Position {
    return Position.create(
        label.location.range.end.line,
        label.location.range.end.character,
    );
}

/**
 * Generate diagnostic-disabling actions for a passage
 * .
 * @param uri Document URI.
 * @param passage Passage that contains the diagnostics.
 * @param diagnostics Diagnostics from that passage.
 * @returns Code actions.
 */
function generateCodeActions(
    uri: string,
    passage: Passage,
    diagnostics: Diagnostic[],
): CodeAction[] {
    const actions: CodeAction[] = [];

    // We generate diagnostic-disabling actions
    let tagAction: "create" | "fill-empty" | "add-both" | "add-one" | "update";
    let insertPos: Position;

    if (passage.emptyTagListPosition !== undefined) {
        tagAction = "fill-empty";
        insertPos = passage.emptyTagListPosition;
    } else if (passage.tags === undefined) {
        tagAction = "create";
        insertPos = positionAfterLabel(passage.name);
    } else {
        const ndx = (passage.tags ?? []).findIndex(
            (t) => t.contents === DisableDiagnosticTag,
        );
        if (ndx === -1) {
            tagAction = "add-both";
            insertPos = positionAfterLabel(
                passage.tags[passage.tags.length - 1],
            );
        } else if (ndx === passage.tags.length - 1) {
            tagAction = "add-one";
            insertPos = positionAfterLabel(passage.tags[ndx]);
        } else {
            tagAction = "update";
            insertPos = positionAfterLabel(passage.tags[ndx + 1]);
        }
    }

    for (const d of diagnostics.filter(isTwineDiagnostic)) {
        let editText: string;
        if (tagAction === "create") {
            editText = ` [${DisableDiagnosticTag} ${d.code}]`;
        } else if (tagAction === "fill-empty") {
            editText = `${DisableDiagnosticTag} ${d.code}`;
        } else if (tagAction === "add-both") {
            editText = ` ${DisableDiagnosticTag} ${d.code}`;
        } else if (tagAction === "add-one") {
            editText = ` ${d.code}`;
        } else {
            editText = `,${d.code}`;
        }

        const action = CodeAction.create(
            `Disable \`${d.code}\` for this passage`,
            {
                changes: { [uri]: [TextEdit.insert(insertPos, editText)] },
            },
            CodeActionKind.QuickFix,
        );
        // Only prefer the disabling action if there's no prefered quick fix
        // which repairs the problem
        action.isPreferred = diagnosticFixes(d).preferredFix === undefined;
        actions.push(action);
    }

    return actions;
}

/**
 * Generate actions that apply fixes from diagnostics.
 * @param uri Document URI.
 * @param diagnostics Diagnostics.
 * @returns Code actions.
 */
function generateFixActions(
    uri: string,
    diagnostics: Diagnostic[],
): CodeAction[] {
    const actions: CodeAction[] = [];
    for (const d of diagnostics) {
        if (!isTwineDiagnostic(d)) continue;
        const { preferredFix, otherFixes } = diagnosticFixes(d);
        const fixes = [
            ...(preferredFix ? [preferredFix] : []),
            ...(otherFixes ?? []),
        ];
        for (const fix of fixes) {
            const action = CodeAction.create(
                fix.title,
                { changes: { [uri]: [fix.edit] } },
                CodeActionKind.QuickFix,
            );
            action.diagnostics = [d];
            action.isPreferred = fix === preferredFix;
            actions.push(action);
        }
    }
    return actions;
}

/**
 * Generate code actions for diagnostics at a position in a document.
 *
 * @param uri Document URI.
 * @param position Position the actions were requested at.
 * @param diagnostics Diagnostics at that position.
 * @param projectIndex Project index.
 * @returns Code actions.
 */
export function getCodeActionsAt(
    uri: string,
    position: Position,
    diagnostics: Diagnostic[],
    projectIndex: ProjectIndex,
): CodeAction[] {
    const actions = generateFixActions(uri, diagnostics);
    const passage = projectIndex.getPassageAt(uri, position);
    if (passage !== undefined) {
        actions.push(...generateCodeActions(uri, passage, diagnostics));
    }
    return actions;
}
