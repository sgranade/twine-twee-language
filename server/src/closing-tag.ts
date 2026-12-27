import { Position } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { getStoryFormatParser } from "./passage-text-parsers";
import { ProjectIndex } from "./project-index";

/**
 * Get the closing tag to insert after an opening tag that the author has just
 * finished typing.
 *
 * @param document Document the author's typing in.
 * @param position Position just after the typed text.
 * @param index Twine project index.
 * @returns Closing tag to insert at the position, or undefined if none is needed.
 */
export function getClosingTagToInsert(
    document: TextDocument,
    position: Position,
    index: ProjectIndex,
): string | undefined {
    const storyFormat = index.getStoryData()?.storyFormat;
    if (storyFormat === undefined) return undefined;
    return getStoryFormatParser(storyFormat)?.closingTagToInsert?.(
        document,
        position,
        index,
    );
}
