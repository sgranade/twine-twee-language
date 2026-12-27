import type * as vscode from "vscode";

import {
    createSC2CloseContainerMacroPattern,
    createSC2OpenContainerMacroPattern,
    SC2MacroInfo,
} from "@tt3/shared";

/**
 * The rest of an opening macro tag after its name, at the end of the text. Its
 * arguments can have a `>`, and a `>>` in a string. The second set of arguments
 * is for unpaired quotes, like `[[Don't go]]`.
 *
 * Quoted strings match in only one way, so that this fails quickly.
 */
const restOfTagAtEnd =
    /(?:\s(?:(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[^>"'`]|>(?!>))*|(?:[^>]|>(?!>))*))?>>\s*$/
        .source;

/**
 * Make a pattern for text that closes a container that's open at its start,
 * instead of only ones that open in the text.
 *
 * It pairs up one level of tags with the same name. If they're nested deeper,
 * it matches if there's any closing tag after them.
 *
 * @param name Container macro's name.
 * @returns Pattern.
 */
function closesOpenContainer(name: string): RegExp {
    const open = `<<${name}(?![\\w-])`;
    const close = `<<(?:/|end)${name}\\s*>>`;
    const other = `(?!${open}|${close}).`;
    return new RegExp(
        `^(?:${other}|${open}(?:${other})*${close})*(?:${close}|${open}(?:${other})*${open}.*${close})`,
    );
}

/**
 * Make rules for what Enter does around SugarCube 2 macro tags.
 *
 * VS Code uses the first rule that matches. These replace the one in
 * `syntaxes/twee3.sugarcube-2.language-configuration.json`, which applies
 * until the server lists the known macros. That one is the rule this
 * makes when there are no known macros, so keep the two in step.
 *
 * @param macros The known macros.
 * @param indentAction VS Code's `IndentAction`.
 * @returns Rules for the SugarCube 2 language configuration.
 */
export function sc2EnterRules(
    macros: SC2MacroInfo[],
    indentAction: typeof vscode.IndentAction, // passed in so unit tests can run w/o VS Code
): vscode.OnEnterRule[] {
    const containers = macros.filter((info) => info.isContainer);
    const oldCloseTags = containers.map(({ name }) => `end${name}`).join("|");

    const plainMacros = macros
        .filter((info) => !info.isContainer && !info.isChild)
        .map((info) => info.name)
        .join("|");

    // Between two tags, put the body on its own line. This is for any macro that
    // may be a container, since the known ones leave out story macros.
    const betweenTags: vscode.OnEnterRule = {
        beforeText: new RegExp(
            `<<${plainMacros && `(?!(?:${plainMacros})(?![\\w-]))`}[A-Za-z][\\w-]*${restOfTagAtEnd}`,
        ),
        afterText: new RegExp(
            `^\\s*<<(?:/[A-Za-z][\\w-]*${oldCloseTags && `|${oldCloseTags}`})\\s*>>`,
        ),
        action: { indentAction: indentAction.IndentOutdent },
    };

    // Elsewhere in a body that ends on this line, add an ordinary line. Child tags
    // count for every container, since the macro list doesn't say whose they are.
    const children = macros
        .filter((info) => info.isChild)
        .map((info) => info.name);
    const inBodyEndingHere = containers.map(({ name }): vscode.OnEnterRule => ({
        beforeText: new RegExp(
            createSC2OpenContainerMacroPattern([name, ...children].join("|")),
        ),
        afterText: closesOpenContainer(name),
        action: { indentAction: indentAction.None },
    }));

    // Otherwise, indent after an opening or child tag
    const afterTag = macros.flatMap((info): vscode.OnEnterRule[] => {
        const indent: vscode.OnEnterRule = {
            beforeText: new RegExp(
                createSC2OpenContainerMacroPattern(info.name),
            ),
            action: { indentAction: indentAction.Indent },
        };
        const noIndentAfterClose: vscode.OnEnterRule = {
            beforeText: new RegExp(
                createSC2CloseContainerMacroPattern(info.name),
            ),
            action: { indentAction: indentAction.None },
        };
        if (info.isContainer) return [noIndentAfterClose, indent];
        return info.isChild ? [indent] : [];
    });

    return [betweenTags, ...inBodyEndingHere, ...afterTag];
}
