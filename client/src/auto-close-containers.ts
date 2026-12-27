import * as vscode from "vscode";

import { Configuration } from "./constants";

/**
 * Ask for the edit that puts a closing tag at a position in a document.
 *
 * @returns An insertion at the position or a deletion just after it, or null if
 * neither is needed.
 */
export type RequestClosingTagEdit = (
    document: vscode.TextDocument,
    position: vscode.Position,
) => Promise<vscode.TextEdit | null>;

/**
 * Get where a text change left the cursor if the author typed a macro tag's last `>`.
 *
 * Pasting a lone `>` looks the same as typing it.
 *
 * @param event Text change.
 * @returns Position just after the `>>`, or undefined if that's not what the change was.
 */
function typedTagEnd({
    document,
    contentChanges,
    reason,
}: vscode.TextDocumentChangeEvent): vscode.Position | undefined {
    // Undo and redo have a reason, and several cursors make several changes.
    // The `>` may have replaced one that VS Code added when it auto-closed `<<`.
    if (
        reason !== undefined ||
        contentChanges.length !== 1 ||
        contentChanges[0].text !== ">"
    )
        return undefined;
    const { start } = contentChanges[0].range;
    if (start.character === 0) return undefined;
    const end = start.translate(0, 1);
    const typed = document.getText(
        new vscode.Range(start.translate(0, -1), end),
    );
    return typed === ">>" ? end : undefined;
}

/**
 * Wait for an editor's cursor to catch up with a text change.
 *
 * VS Code reports a change's text before its cursor, and the server can reply
 * in between.
 *
 * @param editor Editor.
 * @param position Where the change left the cursor.
 */
async function cursorUpdated(
    editor: vscode.TextEditor,
    position: vscode.Position,
): Promise<void> {
    if (editor.selection.active.isEqual(position)) return;
    await new Promise<void>((resolve) => {
        const finish = () => {
            clearTimeout(timer);
            listener.dispose();
            resolve();
        };
        const timer = setTimeout(finish, 200); // In case there's no update
        const listener = vscode.window.onDidChangeTextEditorSelection((e) => {
            if (e.textEditor === editor) finish();
        });
    });
}

/**
 * If a text change was the author finishing a SugarCube container macro's
 * opening tag, insert its closing tag after the cursor if it needs one, or
 * remove an extra `>>` between the cursor and its closing tag.
 *
 * @param event Text change.
 * @param requestClosingTagEdit Function that asks the server for the edit.
 */
export async function closeContainerOnChange(
    event: vscode.TextDocumentChangeEvent,
    requestClosingTagEdit: RequestClosingTagEdit,
): Promise<void> {
    const { document } = event;
    if (document.languageId !== "twee3-sugarcube-2") return;
    const position = typedTagEnd(event);
    if (position === undefined) return;
    const editor = vscode.window.activeTextEditor;
    if (editor?.document !== document || editor.selections.length !== 1) return;
    const isEnabled = vscode.workspace
        .getConfiguration(Configuration.BaseSection)
        .get<boolean>(Configuration.AutoCloseContainerMacros);
    if (!isEnabled) return;

    const { version } = document;
    const [edit] = await Promise.all([
        requestClosingTagEdit(document, position),
        cursorUpdated(editor, position),
    ]);

    if (edit === null) return;

    // The author may have typed or moved the cursor in the meantime
    const isUnchanged =
        document.version === version &&
        editor.selections.length === 1 &&
        editor.selection.isEmpty &&
        editor.selection.active.isEqual(position);
    if (!isUnchanged) return;

    // A deletion has no new text
    if (edit.newText === "") {
        await editor.edit((builder) => builder.delete(edit.range));
        return;
    }

    // A snippet adds the tag and puts the cursor before it in one step, where an
    // edit would leave the cursor after it. It's undone separately from the `>`.
    await editor.insertSnippet(
        new vscode.SnippetString().appendTabstop(0).appendText(edit.newText),
        position,
    );
}
