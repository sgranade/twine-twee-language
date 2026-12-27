import { Position, TextEdit } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { getStoryFormatParser } from "./passage-text-parsers";
import { ProjectIndex } from "./project-index";

/**
 * Get the edit that puts a closing tag right after its opening tag, which the
 * author has just finished typing.
 *
 * @param document Document the author's typing in.
 * @param position Position just after the typed text.
 * @param index Twine project index.
 * @returns Insertion at the position or deletion just after it, or undefined if
 * neither is needed.
 */
export function getClosingTagEdit(
    document: TextDocument,
    position: Position,
    index: ProjectIndex,
): TextEdit | undefined {
    const storyFormat = index.getStoryData()?.storyFormat;
    if (storyFormat === undefined) return undefined;
    return getStoryFormatParser(storyFormat)?.closingTagEdit?.(
        document,
        position,
        index,
    );
}
