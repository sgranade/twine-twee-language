import { Definition, Position } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { getStoryFormatParser } from "./passage-text-parsers";
import { ProjectIndex } from "./project-index";

export function getDefinitionAt(
    document: TextDocument,
    position: Position,
    index: ProjectIndex,
): Definition | undefined {
    // First: check the index
    const definitions = index.getDefinitionsBySymbolAt(document.uri, position);
    if (definitions.length === 1) return definitions[0];
    if (definitions.length > 1) return definitions;

    // Second: check the story format
    return getStoryFormatParser(
        index.getStoryData()?.storyFormat,
    )?.getDefinitionAt(document, position, index);
}
