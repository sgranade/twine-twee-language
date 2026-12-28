import { tokTypes } from "acorn";
import {
    CompletionList,
    CompletionItemKind,
    InsertTextFormat,
    Position,
    Range,
    TextEdit,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import {
    CompletionCandidate,
    GeneratedCompletions,
    buildCompletionList,
    generateIndexedPathCompletions,
    IndexedPath,
    passageNameCompletions,
} from "../../completion-list";
import { EmbeddedDocument } from "../../embedded-languages";
import { LexedToken, tokenize } from "../../js-tokenize";
import { ProjectIndex } from "../../project-index";
import { escapeStringText, isVersionAtLeast, rangeOf } from "../../utilities";
import { ArgumentUse, MacroInfo, MacroParent } from "./macros";
import {
    AudioArgument,
    AudioIdKind,
    audioFirstArgument,
    audioIdSymbolKinds,
    definesAudioId,
    reservedAudioGroups,
} from "./sugarcube-audio";
import {
    apiKinds,
    completableApis,
    deprecatedApis,
    rootMemberApis,
    storyDataObjects,
    SugarCubeApiKind,
    sugarCubeExports,
    sugarCubeGlobal,
} from "./sugarcube-api";
import {
    classifyCompletionContext,
    CompletionContext,
    CompletionSite,
    MacroClose,
    OpenContainer,
    Path,
    scriptFileSiteAt,
} from "./sugarcube-completion-context";
import { getSugarCubeDefinitions } from "./sugarcube-parser";
import {
    accessedObjectBefore,
    isSigil,
    sigilForRootName,
} from "./sugarcube-script-symbols";
import {
    completableNames,
    widgetSpecialVariables,
} from "./sugarcube-special-names";
import {
    OSugarCubeSymbolKind,
    SugarCubeParserAPI,
    SugarCubeSymbolKind,
} from "./types";
import { MacroParse } from "./sc2/sc2-lexer-parser";
import { desugar } from "./sc2/sc2-twinescript";
import { Arg, ArgType, argumentTokenToT3LTArg } from "./sc2/t3lt-parameters";
import * as SC2Patterns from "./sc2/sc2-patterns";
import { macroContainment } from "./sugarcube-macro-containment";
import {
    innermostUnclosedContainer,
    unclosedContainersAt,
} from "./sugarcube-unclosed-containers";
import { isChildTag } from "./sugarcube-story-macros";

// Right now we can't tell if we're in a macro (TwineScript) or passage
// text (barewords), so this uses the looser twineScriptVariable. We need
// to take advantage of parsing information to improve completions overall.
const sigiledVarOrStoryDataObjectRegex = new RegExp(
    `^(?:(?:${SC2Patterns.twineScriptVariable})|${storyDataObjects.join("|")})`,
);

// Path that correspond to the SugarCube global object.
const sugarCubeGlobalPrefixRegex = new RegExp(
    `^(?:window\\.)?${sugarCubeGlobal}\\.`,
);

// A path's state root that matches story or temporary vars w/o a
// sigil, i.e. `State.variables.`, `State.active.variables.`, `variables().`,
// `State.temporary.`, or `temporary().`. Keep these in step with the
// roots that `rootSigil` in `sugarcube-script-symbols.ts` recognizes.
const stateRootRegex =
    /^(?:State\.(?:active\.(?=variables\.))?(?<member>variables|temporary)|(?<call>variables|temporary)\(\))\./;

/**
 * Get the widget special variables SugarCube sets at a position.
 *
 * @param widget Kind of the innermost widget around the position, if any.
 * @param formatVersion Project's SugarCube version, if known.
 * @returns The variables' names, including their sigils.
 */
function widgetSpecialVariableNames(
    widget: CompletionContext["widget"],
    formatVersion: string | undefined,
): string[] {
    if (widget === undefined) return [];
    return completableNames(
        widgetSpecialVariables.filter(
            (v) => !v.isContainerOnly || widget === "container",
        ),
        formatVersion,
    );
}

/**
 * Make completions that replace the text between two document offsets.
 *
 * @param document Document in which to generate the completions.
 * @param start Offset where the text the completions replace starts.
 * @param end Offset where that text ends.
 * @param candidates The completion candidates.
 * @returns Completions, or null if there are no candidates.
 */
function rangedCompletions(
    document: TextDocument,
    start: number,
    end: number,
    candidates: CompletionCandidate[],
): GeneratedCompletions | null {
    if (candidates.length === 0) return null;
    return { candidates, editRange: rangeOf(start, end, document) };
}

/**
 * Make a completion candidate for each of the project's definitions of a
 * kind of symbol.
 *
 * @param symbolKind Kind of symbol.
 * @param itemKind Completion kind to give the candidates.
 * @param index Project index.
 * @returns The candidates, labeled with the definitions' names.
 */
function definitionCandidates(
    symbolKind: SugarCubeSymbolKind,
    itemKind: CompletionItemKind,
    index: ProjectIndex,
): CompletionCandidate[] {
    return getSugarCubeDefinitions(symbolKind, index).map((def) => ({
        label: def.contents,
        kind: itemKind,
    }));
}

type SiteOf<K extends CompletionSite["kind"]> = Extract<
    CompletionSite,
    { kind: K }
>;
type ArgumentSite = SiteOf<"argument">;
type TwineScriptSite = SiteOf<"twinescript">;
type Widget = CompletionContext["widget"];

/**
 * Generate completions for variables and properties.
 *
 * @param document Document in which to generate the completions.
 * @param path Path that ends at the completion position.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @returns Completions, or null if the path isn't a variable or property.
 */
function generateVariableAndPropertyCompletions(
    document: TextDocument,
    path: Path,
    widget: Widget,
    index: ProjectIndex,
): GeneratedCompletions | null {
    const { text } = path;

    // The path as captured by the index (e.g. `$x` for `State.variables.x`)
    const prefix = sugarCubeGlobalPrefixRegex.exec(text)?.[0] ?? "";
    let indexedPath = text.slice(prefix.length);
    const rootMatch = stateRootRegex.exec(indexedPath);
    const isRooted = rootMatch !== null;
    if (isRooted) {
        const { member, call } = rootMatch.groups!;
        // `variables()` and `temporary()` aren't SugarCube exports
        if (prefix !== "" && call !== undefined) return null;
        indexedPath =
            sigilForRootName(member ?? call)! +
            indexedPath.slice(rootMatch[0].length);
    } else if (
        prefix !== "" &&
        !sugarCubeExports.has(indexedPath.split(".")[0])
    ) {
        return null;
    }

    const segments = indexedPath.split(".");
    // A path that doesn't come through a state root has to start w/a
    // sigiled variable or a story data object
    if (!isRooted && !sigiledVarOrStoryDataObjectRegex.test(segments[0]))
        return null;
    // Leave a bare story data object to API completions
    if (segments.length === 1 && !isSigil(indexedPath[0])) return null;

    // An empty list still tells the caller the path is a variable's
    return generateStoryPathCompletions(
        document,
        { ...path, text: indexedPath },
        widget,
        index,
        { labelsOmitSigil: isRooted },
    );
}

/**
 * Generate completions for a variable or property's path as the index records
 * it.
 *
 * @param document Document in which to generate the completions.
 * @param path Indexed path that ends at the completion position.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @param options Path options.
 * @param options.labelsOmitSigil True if variables' labels leave out their
 * sigil, as when a state root stands in for it.
 * @returns Completions, whose list may be empty.
 */
function generateStoryPathCompletions(
    document: TextDocument,
    path: IndexedPath,
    widget: Widget,
    index: ProjectIndex,
    { labelsOmitSigil }: { labelsOmitSigil: boolean },
): GeneratedCompletions {
    return generateIndexedPathCompletions(document, path, index, {
        variableKinds: [
            OSugarCubeSymbolKind.VariableSet,
            OSugarCubeSymbolKind.Variable,
        ],
        propertyKinds: [
            OSugarCubeSymbolKind.PropertySet,
            OSugarCubeSymbolKind.Property,
        ],
        objectAssignTargetKind: OSugarCubeSymbolKind.ObjectAssignTarget,
        // No passage sets a widget's special variable, so the index
        // never has them
        extraVariables: widgetSpecialVariableNames(
            widget,
            index.getStoryData()?.storyFormat?.formatVersion,
        ),
        labelsOmitSigil,
    });
}

/**
 * Is a macro tag a container's opening tag?
 *
 * @param macro Macro tag.
 * @param index Project index.
 * @param macros Known macros (`SugarCubeParserAPI.allMacros()`).
 * @returns True if it opens a container, false otherwise.
 */
function opensContainer(
    { name, isClosing }: SiteOf<"after-macro">["macro"],
    index: ProjectIndex,
    macros: Readonly<Record<string, MacroInfo>>,
): boolean {
    return !isClosing && macroContainment(name, index, macros) === "container";
}

/**
 * Get the closing tag that a macro needs right after its opening tag.
 *
 * @param document Document with the macro.
 * @param site After-macro site just past the opening tag.
 * @param position The site's position.
 * @param index Project index.
 * @param macros Known macros (`SugarCubeParserAPI.allMacros()`).
 * @returns The closing tag, or undefined if the macro doesn't open a container
 * or the container is already closed.
 */
function neededClosingTag(
    document: TextDocument,
    { macro }: SiteOf<"after-macro">,
    position: Position,
    index: ProjectIndex,
    macros: Readonly<Record<string, MacroInfo>>,
): string | undefined {
    if (!opensContainer(macro, index, macros)) return undefined;
    const isUnclosed = unclosedContainersAt(
        document.getText(),
        macro.start,
        document.offsetAt(position),
        index,
        macros,
    );
    return isUnclosed(macro.name) ? `<</${macro.name}>>` : undefined;
}

/**
 * Generate completions to close a SugarCube container <<macro>>.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's after-macro site.
 * @param position Completion position.
 * @param index Project index.
 * @param api SugarCube parser API.
 * @returns Completions, or null if the macro doesn't open a container or the
 * container is already closed.
 */
function generateMacroContainerCloseCompletions(
    document: TextDocument,
    site: SiteOf<"after-macro">,
    position: Position,
    index: ProjectIndex,
    api: SugarCubeParserAPI,
): GeneratedCompletions | null {
    const label = neededClosingTag(
        document,
        site,
        position,
        index,
        api.allMacros(),
    );
    if (label === undefined) return null;
    return { candidates: [{ label, kind: CompletionItemKind.Function }] };
}

// Passages whose text SugarCube never reads as markup, whatever their tags
const nonMarkupPassageNames: ReadonlySet<string> = new Set([
    "StoryData",
    "StoryInterface",
    "StoryTitle",
]);

/**
 * Get the edit that puts a container macro's closing tag right after its
 * opening tag, which the author has just finished typing.
 *
 * It inserts the closing tag if the container needs one. If the closing tag is
 * there but has an extra `>>` before it, as when the author types the `>>` that
 * a completion already added, the edit deletes that instead. The extra is a lone
 * `>` if VS Code typed over the other.
 *
 * There's none if other text comes right after the opening tag, as the author
 * is probably wrapping that text.
 *
 * @param document Document the author's typing in.
 * @param position Position just after the typed text.
 * @param index Project index.
 * @param api SugarCube parser API.
 * @returns Insertion at the position or deletion just after it, or undefined if
 * neither is needed.
 */
export function closingTagEdit(
    document: TextDocument,
    position: Position,
    index: ProjectIndex,
    api: SugarCubeParserAPI,
): TextEdit | undefined {
    const offset = document.offsetAt(position);
    const after = document.getText().slice(offset);
    const extra = /^>>?(?=<<)/.exec(after)?.[0];
    if (extra === undefined && !/^(?:\s|<<|$)/.test(after)) return undefined;
    const passage = index.getPassageAt(document.uri, position);
    if (
        passage?.isStylesheet ||
        nonMarkupPassageNames.has(passage?.name.contents ?? "")
    )
        return undefined;

    const macros = api.allMacros();
    const { site } = classifyCompletionContext(
        document,
        position,
        macros,
        index.getStoryData()?.storyFormat?.formatVersion,
    );
    if (site.kind !== "after-macro") return undefined;

    if (extra !== undefined) {
        const { name } = site.macro;
        const isClosedNext =
            opensContainer(site.macro, index, macros) &&
            [`<</${name}>>`, `<<end${name}>>`].some((tag) =>
                after.startsWith(tag, extra.length),
            );
        return isClosedNext
            ? TextEdit.del(rangeOf(offset, offset + extra.length, document))
            : undefined;
    }
    const closingTag = neededClosingTag(
        document,
        site,
        position,
        index,
        macros,
    );
    return closingTag === undefined
        ? undefined
        : TextEdit.insert(position, closingTag);
}

/**
 * Get the text that completes a closing macro after its `<</`.
 *
 * @param name Name of the macro to close.
 * @param close The closing macro's `>>`, if it has one on the name's line.
 * @returns The name, plus a `>>` unless it's already there.
 */
function closingNameText(name: string, close: MacroClose | undefined): string {
    return close?.followsName ? name : `${name}>>`;
}

/**
 * Generate completions for a closing macro's name after `<</`.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's closing macro name site.
 * @param position Completion position.
 * @returns Completions, or null if there are none.
 */
function generateMacroCloseNameCompletions(
    document: TextDocument,
    site: SiteOf<"macro-close-name">,
    position: Position,
): GeneratedCompletions | null {
    const partialName = document
        .getText()
        .slice(site.nameStart, document.offsetAt(position));
    const range = rangeOf(site.nameStart, site.nameEnd, document);
    const names = site.closable
        .map((c) => c.name)
        .filter((name) => name.startsWith(partialName));
    if (names.length === 0) return null;
    return {
        // The list builder drops later duplicate names
        candidates: names.map((name) => ({
            label: name,
            kind: CompletionItemKind.Function,
            textEdit: TextEdit.replace(
                range,
                closingNameText(name, site.close),
            ),
        })),
        keepOrder: true,
    };
}

/**
 * Should macro name completions offer a macro?
 *
 * @param info Macro information.
 * @param formatVersion Project's SugarCube version.
 * @returns True if the macro is available and not deprecated in
 * `formatVersion`, false otherwise.
 */
function isMacroOffered(
    info: MacroInfo,
    formatVersion: string | undefined,
): boolean {
    return (
        MacroInfo.availability(info, formatVersion) === "available" &&
        !MacroInfo.isDeprecated(info, formatVersion)
    );
}

/**
 * Can a macro be used where some container macros are open?
 *
 * As in the parser, a child macro can be used inside any open parent, not
 * only the innermost container.
 *
 * @param info Macro information.
 * @param openContainers Open container macros.
 * @returns True if the macro isn't a child macro or one of its parents is
 * open.
 */
function isMacroUsableIn(
    info: MacroInfo,
    openContainers: readonly OpenContainer[],
): boolean {
    if (info.parents === undefined) return true;
    const parentNames = MacroParent.namesOf(info.parents);
    return openContainers.some((c) => parentNames.includes(c.name));
}

// What a container macro's snippet has between its name and `>>`. Optional
// arguments get no space, so that tabbing past them doesn't leave one.
const argumentStops: Record<ArgumentUse, string> = {
    expected: " ${1}",
    optional: "${1}",
    none: "",
};

/**
 * Generate completions for a SugarCube <<macro>>.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's macro name site.
 * @param openContainers Container macros open around the macro.
 * @param index Project index.
 * @param api SugarCube parser API.
 * @returns Completions list, or null if there are none.
 */
function generateMacroNameCompletions(
    document: TextDocument,
    site: SiteOf<"macro-name">,
    openContainers: readonly OpenContainer[],
    index: ProjectIndex,
    api: SugarCubeParserAPI,
): GeneratedCompletions | null {
    const { nameStart, nameEnd, close } = site;

    const partialMacroName = document.getText().slice(nameStart, nameEnd);

    // A container macro's snippet replaces its name, plus its `>>` if that
    // follows. A macro that already has arguments before its `>>` gets no
    // snippet.
    const snippetRange =
        close === undefined || close.followsName
            ? rangeOf(nameStart, close?.end ?? nameEnd, document)
            : undefined;

    const macros = api.allMacros();
    const isContainer = (name: string) =>
        macroContainment(name, index, macros) === "container";
    const isUnclosed = unclosedContainersAt(
        document.getText(),
        nameStart - "<<".length,
        close?.end ?? nameEnd,
        index,
        macros,
    );
    // A container macro gets a snippet that closes it if it's unclosed or if
    // its argument use is `"none"`. For any other use, the snippet's first tab
    // stop is in the arguments, before the final one in the body.
    //
    // One that can take arguments and is already closed gets only its name plus
    // a space where `argumentStops` has one. That leaves alone any `>>` that VS
    // Code auto-closed, so that VS Code still types over it.
    const macroCandidate = (
        name: string,
        argumentUse: ArgumentUse,
    ): CompletionCandidate => {
        const candidate: CompletionCandidate = {
            label: name,
            kind: CompletionItemKind.Function,
        };
        if (snippetRange === undefined || !isContainer(name)) return candidate;

        const needsClosing = isUnclosed(name);
        if (needsClosing || argumentUse === "none") {
            const closingTag = needsClosing ? `<</${name}>>` : "";
            candidate.insertTextFormat = InsertTextFormat.Snippet;
            candidate.textEdit = TextEdit.replace(
                snippetRange,
                `${name}${argumentStops[argumentUse]}>>\${0}${closingTag}`,
            );
        } else if (argumentUse === "expected") {
            candidate.textEditText = `${name} `;
        }
        return candidate;
    };

    // Right after the `<<`, the innermost container's closing tag comes first
    // if it needs one. `openContainers` can't say which container that is, as
    // it leaves out container story macros.
    const unclosedName =
        partialMacroName === ""
            ? innermostUnclosedContainer(
                  document.getText(),
                  nameStart - "<<".length,
                  index,
                  macros,
              )
            : undefined;
    const closingCandidates: CompletionCandidate[] =
        unclosedName === undefined
            ? []
            : [
                  {
                      label: `/${unclosedName}`,
                      kind: CompletionItemKind.Function,
                      sortTier: "closing-tag",
                      textEditText: `/${closingNameText(unclosedName, close)}`,
                  },
              ];

    const formatVersion = index.getStoryData()?.storyFormat?.formatVersion;
    // The list builder drops duplicates in case of overlaps between known
    // macros (via T3LT definition files) and macro definitions (from
    // <<widget>> macros)
    return rangedCompletions(document, nameStart, nameEnd, [
        ...closingCandidates,
        // Known macros the project's SugarCube version offers
        ...Object.values(macros)
            .filter(
                (info) =>
                    info.name.startsWith(partialMacroName) &&
                    isMacroOffered(info, formatVersion) &&
                    isMacroUsableIn(info, openContainers),
            )
            .map((info) =>
                macroCandidate(info.name, MacroInfo.usualArgumentUse(info)),
            ),
        // Story macros, whose arguments aren't known. Child tags are left
        // out, as they're only valid inside their macro.
        ...getSugarCubeDefinitions(OSugarCubeSymbolKind.StoryMacro, index)
            .filter(
                (def) =>
                    !isChildTag(def) &&
                    def.contents.startsWith(partialMacroName),
            )
            .map((def) => macroCandidate(def.contents, "optional")),
    ]);
}

/**
 * Generate completions for a template's name after `?` in markup.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's template name site, whose name a completion
 * replaces.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateTemplateNameCompletions(
    document: TextDocument,
    site: SiteOf<"template-name">,
    index: ProjectIndex,
): GeneratedCompletions | null {
    return rangedCompletions(
        document,
        site.nameStart,
        site.nameEnd,
        definitionCandidates(
            OSugarCubeSymbolKind.Template,
            CompletionItemKind.Constant,
            index,
        ),
    );
}

// Completion kind for each kind of SugarCube API
const apiCompletionKinds: Record<
    SugarCubeApiKind,
    CompletionItemKind | undefined
> = {
    object: CompletionItemKind.Module,
    method: CompletionItemKind.Method,
    function: CompletionItemKind.Function,
    property: CompletionItemKind.Property,
    config: CompletionItemKind.Property,
    "story-data-object": CompletionItemKind.Variable,
    "task-object": CompletionItemKind.Variable,
};

/**
 * Is an API or member offered as a completion at a format version? It isn't
 * if it's newer than the version or deprecated as of it. Without a version,
 * everything is offered.
 *
 * @param formatVersion Project's SugarCube version, if known.
 * @param since Version the API or member arrived in.
 * @param deprecated Its deprecation, if it's deprecated.
 * @returns True if it's offered.
 */
function isOfferedAt(
    formatVersion: string | undefined,
    since: string,
    deprecated: { since: string } | undefined,
): boolean {
    return (
        (formatVersion === undefined ||
            isVersionAtLeast(formatVersion, since)) &&
        (deprecated === undefined ||
            !isVersionAtLeast(formatVersion, deprecated.since))
    );
}

/**
 * Generate completions for SugarCube APIs, functions, and built-in objects.
 *
 * @param document Document in which to generate the completions.
 * @param path Path from the start of the possible API call/object to the
 * point where completions are to be generated.
 * @param index Project index.
 * @param inScript True if the path is in script code.
 * @returns Completions list.
 */
function generateApiCompletions(
    document: TextDocument,
    path: Path,
    index: ProjectIndex,
    inScript: boolean,
): GeneratedCompletions | null {
    const completions: string[] = [];

    // After `SugarCube.` or `window.SugarCube.`, complete the rest of the
    // path w/whatever SugarCube exports on its global object
    const prefix = sugarCubeGlobalPrefixRegex.exec(path.text)?.[0] ?? "";
    const pathText = path.text.slice(prefix.length);
    const isExportedOrUnprefixed = (apiPath: string) =>
        prefix === "" || sugarCubeExports.has(apiPath.split(".")[0]);

    // Get a list of available APIs that start with text.
    const formatVersion = index.getStoryData()?.storyFormat?.formatVersion;
    for (const [apiPath, { since, scriptOnly }] of completableApis) {
        if (scriptOnly && !inScript) continue;
        // Cutting a script-only path back to its first segment leaves a host
        // object (`JSON`), which SugarCube doesn't provide, so offer only
        // the whole path
        const isCutBackHostObject =
            scriptOnly && apiPath.indexOf(".", pathText.length) !== -1;
        if (
            apiPath.startsWith(pathText) &&
            !isCutBackHostObject &&
            isExportedOrUnprefixed(apiPath) &&
            isOfferedAt(formatVersion, since, deprecatedApis.get(apiPath))
        ) {
            // Only complete to the next period after the starting text
            const ndx = apiPath.indexOf(".", pathText.length);
            if (ndx === -1) completions.push(apiPath);
            else completions.push(apiPath.slice(0, ndx));
        }
    }
    // Add in the global that SugarCube exports its APIs on
    if (prefix === "" && sugarCubeGlobal.startsWith(pathText))
        completions.push(sugarCubeGlobal);

    return rangedCompletions(
        document,
        path.start,
        path.identifierEnd,
        completions.map((c) => {
            // A label cut back to a namespace takes the namespace's kind.
            // The SugarCube global is an object.
            const apiKind: SugarCubeApiKind | undefined =
                c === sugarCubeGlobal ? "object" : apiKinds.get(c);
            return {
                label: prefix + c,
                kind:
                    apiKind === undefined
                        ? undefined
                        : apiCompletionKinds[apiKind],
            };
        }),
    );
}

/**
 * Generate completions after a member access's `.` in JavaScript script code
 * whose object only parsing the script can identify: a MacroContext or Passage
 * object or one of their members (`this.` in a macro handler,
 * `Story.get("A").`), or an alias that reaches story variables, setup
 * properties or settings (`v.` after `const v = State.variables`).
 *
 * @param document Document in which to generate the completions.
 * @param site The position's JavaScript script site.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @returns Completions, null if no member matches, or undefined if the
 * path's object isn't one of those.
 */
function generateTracedMemberCompletions(
    document: TextDocument,
    site: SiteOf<"script">,
    widget: Widget,
    index: ProjectIndex,
): GeneratedCompletions | null | undefined {
    const { path, code } = site;
    const dotInPath = path.text.lastIndexOf(".");
    if (dotInPath === -1) return undefined;
    const dot = path.start + dotInPath;
    const object = accessedObjectBefore(
        document.getText().slice(code.start, code.end),
        dot - code.start,
        { isWholeFile: site.isWholeFile },
    );
    if (object === undefined) return undefined;
    const typed = path.text.slice(dotInPath + 1);
    if (object.kind === "story-alias")
        return generateStoryPathCompletions(
            document,
            { ...path, text: object.memberPrefix + typed },
            widget,
            index,
            { labelsOmitSigil: true },
        );

    // As w/API completions, only members whose names start with what's typed
    // after the dot are offered, and members newer than the project's format
    // version or deprecated as of it are left out. Without a format version,
    // every member is offered. A completion replaces the name after the dot.
    const objectPath = object.path;
    const formatVersion = index.getStoryData()?.storyFormat?.formatVersion;
    // Complete the member names that start with what's typed after the dot
    const prefix = `${objectPath}.${typed}`;
    const candidates: CompletionCandidate[] = [];
    for (const [memberPath, { kind, since, deprecated }] of rootMemberApis) {
        const name = memberPath.slice(objectPath.length + 1);
        if (
            memberPath.startsWith(prefix) &&
            !name.includes(".") &&
            isOfferedAt(formatVersion, since, deprecated)
        )
            candidates.push({ label: name, kind: apiCompletionKinds[kind] });
    }
    return rangedCompletions(document, dot + 1, path.identifierEnd, candidates);
}

/**
 * Generate completions for a path: variables and properties, plus APIs if
 * the path doesn't start w/a sigil and isn't a variable or property.
 *
 * @param document Document in which to generate the completions.
 * @param path Path that ends at the completion position.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @param apis Which APIs the path can complete to: none, in text that isn't
 * TwineScript such as markup or a string, where only a path that starts
 * with a sigil completes; those for macro arguments; or those for script
 * code, which adds the APIs only scripts use.
 * @returns Completions, or null if there are none.
 */
function generatePathCompletions(
    document: TextDocument,
    path: Path,
    widget: Widget,
    index: ProjectIndex,
    apis: "none" | "macro" | "script",
): GeneratedCompletions | null {
    const startsWithSigil = isSigil(path.text[0]);
    if (apis === "none" && !startsWithSigil) return null;
    const variables = generateVariableAndPropertyCompletions(
        document,
        path,
        widget,
        index,
    );
    // An empty variable list still blocks APIs
    if (variables !== null || startsWithSigil) return variables;
    return generateApiCompletions(document, path, index, apis === "script");
}

/**
 * Get which APIs a path in TwineScript can complete to.
 *
 * @param site The position's argument or TwineScript site.
 * @returns The APIs for `generatePathCompletions`.
 */
function twineScriptPathApis(
    site: ArgumentSite | TwineScriptSite,
): "macro" | "none" {
    return site.in === "expression" ? "macro" : "none";
}

/**
 * Convert the arguments before the one a position is in to T3LT arguments.
 *
 * @param document Document containing the macro.
 * @param site The position's argument site.
 * @returns The T3LT arguments.
 */
function earlierT3LTArgs(document: TextDocument, site: ArgumentSite): Arg[] {
    const args: Arg[] = [];
    for (const token of site.earlierArguments) {
        const arg = argumentTokenToT3LTArg(token, document);
        if (arg !== undefined) args.push(arg);
    }
    return args;
}

/**
 * Get the parameter type of the macro argument a position is in, from the
 * macro's parameter variant that best matches the arguments before it.
 *
 * @param document Document containing the macro.
 * @param site The position's argument site.
 * @returns The parameter type's name, such as "passage" or "text", or
 * undefined if the macro's parameters aren't known.
 */
function argumentParameterType(
    document: TextDocument,
    site: ArgumentSite,
): string | undefined {
    const parameters = site.macro.info?.parsedArguments;
    if (parameters === undefined) return undefined;
    const args = earlierT3LTArgs(document, site);
    // A string stands in for the argument being typed
    const position = document.positionAt(site.path.start);
    args.push({
        type: ArgType.String,
        text: "",
        range: Range.create(position, position),
    });
    return parameters.validate(args).info.argFormatTypes[args.length - 1];
}

// Words SugarCube reads as something other than a passage name
const nonPassageBarewords = new Set([
    "null",
    "undefined",
    "true",
    "false",
    "NaN",
    "Infinity",
]);

/**
 * Convert a passage name to a macro argument that SugarCube reads as that
 * name.
 *
 * @param name Passage name.
 * @returns The argument text.
 */
function passageNameArgument(name: string): string {
    // Return the name as a bareword if it's a plain word, or else a string.
    return /^[A-Za-z][\w-]*$/.test(name) && !nonPassageBarewords.has(name)
        ? name
        : `"${escapeStringText(name, '"')}"`;
}

/**
 * Could the argument at a position be a bareword, such as a passage name or
 * audio ID?
 *
 * @param site The position's argument site.
 * @returns True if the argument could be a bareword.
 */
function couldBeBareword(site: ArgumentSite): boolean {
    const token = site.currentArgument;
    if (site.in !== "expression") return false;
    // It could be if it's a new argument...
    if (token === undefined) return true;
    // ...or a bareword that isn't a variable or other path.
    return (
        token.type === MacroParse.Item.Bareword &&
        !isSigil(token.text[0]) &&
        !token.text.includes(".")
    );
}

/**
 * The value of a macro argument that's a quoted string or could be a
 * bareword.
 */
interface ArgumentValueSpan {
    /**
     * Document offset of the value's start: after a string's opening quote.
     */
    start: number;
    /**
     * Document offset of the value's end (the site's `valueEnd`).
     */
    end: number;
    /**
     * The string's quote, or undefined for a bareword.
     */
    quote: '"' | "'" | undefined;
}

/**
 * Get the value of the macro argument a position is in if it's a quoted
 * string or could be a bareword.
 *
 * @param site The position's argument site.
 * @returns The value, or undefined if the argument is something else.
 */
function argumentValueSpan(site: ArgumentSite): ArgumentValueSpan | undefined {
    const token = site.currentArgument;
    const quote = token?.text[0];
    if (token !== undefined && (quote === '"' || quote === "'"))
        return { start: token.at + 1, end: site.valueEnd, quote };
    if (!couldBeBareword(site)) return undefined;
    return {
        start: token?.at ?? site.path.end,
        end: site.valueEnd,
        quote: undefined,
    };
}

/**
 * Generate passage name completions for a macro argument that takes a
 * passage.
 *
 * @param document Document in which to generate the completions.
 * @param value The argument's value.
 * @param index Project index.
 * @returns Completions.
 */
function generatePassageArgumentCompletions(
    document: TextDocument,
    { start, end, quote }: ArgumentValueSpan,
    index: ProjectIndex,
): GeneratedCompletions {
    return passageNameCompletions(
        rangeOf(start, end, document),
        index,
        quote === undefined
            ? passageNameArgument
            : (name) => escapeStringText(name, quote),
    );
}

// HTML entity for each quote an attribute value can be in
const quoteEntities = { '"': "&quot;", "'": "&#39;" } as const;

/**
 * Generate passage name completions for a passage reference in markup. In
 * an attribute value, a name's quotes that match the value's are written as
 * HTML entities.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's passage-reference site.
 * @param index Project index.
 * @returns Completions.
 */
function generatePassageReferenceCompletions(
    document: TextDocument,
    site: SiteOf<"passage-reference">,
    index: ProjectIndex,
): GeneratedCompletions {
    const quote = site.attributeQuote;
    return passageNameCompletions(
        rangeOf(site.start, site.end, document),
        index,
        (name) =>
            quote === undefined
                ? name
                : name.replaceAll(quote, quoteEntities[quote]),
    );
}

/**
 * Get the literals a macro's parameters accept at an argument's position.
 *
 * @param document Document containing the macro.
 * @param site The position's argument site.
 * @returns The literals that start with the argument's text.
 */
function macroKeywordsAt(document: TextDocument, site: ArgumentSite): string[] {
    const parameters = site.macro.info?.parsedArguments;
    if (parameters === undefined || site.in === "comment") return [];
    // Only a word being typed (as a bareword or a string's text) completes
    const prefix = site.path.text;
    const tokenText = site.currentArgument?.text ?? "";
    const argumentText = site.in === "string" ? tokenText.slice(1) : tokenText;
    if (argumentText !== prefix) return [];
    return [
        ...parameters.literalsAfter(earlierT3LTArgs(document, site)),
    ].filter((literal) => literal.startsWith(prefix));
}

// TwineScript operators that go between operands
const binaryTwineScriptOperators = [
    "to",
    "eq",
    "neq",
    "is",
    "isnot",
    "gt",
    "gte",
    "lt",
    "lte",
    "and",
    "or",
];
// TwineScript operators that go before an operand
const unaryTwineScriptOperators = ["not", "def", "ndef"];

/**
 * Does an operand go after a token?
 *
 * @param tokens Tokens up to and including the token.
 * @param i Index of the token.
 * @param isFor True if the tokens are a `<<for>>` macro's arguments.
 * @returns True if an operand goes next.
 */
function operandGoesAfter(
    tokens: readonly LexedToken[],
    i: number,
    isFor: boolean,
): boolean {
    const token = tokens[i];
    // Acorn reads `<<for>>`'s `range` as a name
    if (isFor && token.type === tokTypes.name && token.value === "range")
        return true;
    // `++` and `--` are prefix unless an operand comes before them
    if (token.type === tokTypes.incDec)
        return i === 0 || operandGoesAfter(tokens, i - 1, isFor);
    return token.type.beforeExpr;
}

/**
 * Get the TwineScript operators that can go at a position in a macro's
 * TwineScript arguments or in markup TwineScript (binary ones after a
 * complete operand and unary ones where an operand goes, except at the
 * start of a setter's assignment).
 *
 * @param document Document containing the TwineScript.
 * @param site The position's argument or TwineScript site.
 * @returns The operators that start with the word being typed.
 */
function operatorsAt(
    document: TextDocument,
    site: ArgumentSite | TwineScriptSite,
): string[] {
    const { path, twineScriptKind } = site;
    if (
        twineScriptKind === undefined ||
        site.in !== "expression" ||
        !/^[A-Za-z]*$/.test(path.text)
    )
        return [];
    const [start, isFor] =
        site.kind === "argument"
            ? [site.argumentsStart, site.macro.name === "for"]
            : [site.start, false];
    // As JavaScript so that e.g. TwineScript's `to` is `=`
    const before = desugar(
        document.getText().slice(start, path.start),
    ).desugared;
    const { tokens, complete } = tokenize(before);
    // A lexing fault, such as an unterminated string, hides what comes next
    if (!complete) return [];

    let depth = 0;
    for (const token of tokens) {
        if (
            token.type === tokTypes.parenL ||
            token.type === tokTypes.bracketL ||
            token.type === tokTypes.braceL ||
            token.type === tokTypes.dollarBraceL
        )
            depth++;
        else if (
            token.type === tokTypes.parenR ||
            token.type === tokTypes.bracketR ||
            token.type === tokTypes.braceR
        )
            depth = Math.max(0, depth - 1);
    }
    const last = tokens.at(-1);
    // A setter's assignments start it, and follow a `,` or
    // `;` outside brackets. `not` and the like make no sense there.
    const startsAssignment =
        twineScriptKind === "setter" &&
        (last === undefined ||
            (depth === 0 &&
                (last.type === tokTypes.comma || last.type === tokTypes.semi)));
    let operators: string[];
    if (startsAssignment) return [];
    else if (
        last === undefined ||
        operandGoesAfter(tokens, tokens.length - 1, isFor)
    )
        operators = unaryTwineScriptOperators;
    // Whitespace or a comment separates a binary operator from its operand
    else if (last.end < before.length) operators = binaryTwineScriptOperators;
    else return [];
    return operators.filter((op) => op.startsWith(path.text));
}

/**
 * Join keyword completions to other completions.
 *
 * @param document Document in which to generate the completions.
 * @param path Path the keywords replace.
 * @param keywords The keywords.
 * @param others The other completions.
 * @returns The combined completions, or null if there are none.
 */
function withKeywordsFirst(
    document: TextDocument,
    path: Path,
    keywords: string[],
    others: GeneratedCompletions | null,
): GeneratedCompletions | null {
    if (keywords.length === 0) return others;
    const editRange = rangeOf(path.start, path.end, document);
    // The keywords replace their own range if the list's is different
    const sameRange =
        others === null ||
        (others.editRange !== undefined &&
            document.offsetAt(others.editRange.start) === path.start &&
            document.offsetAt(others.editRange.end) === path.end);
    const keywordCandidates = keywords.map((keyword) => {
        const candidate: CompletionCandidate = {
            label: keyword,
            kind: CompletionItemKind.Keyword,
            sortTier: "keyword",
        };
        if (!sameRange)
            candidate.textEdit = TextEdit.replace(editRange, keyword);
        return candidate;
    });
    if (others === null) return { candidates: keywordCandidates, editRange };
    return {
        candidates: [...keywordCandidates, ...others.candidates],
        editRange: others.editRange,
    };
}

// An audio ID up to the position and the rest of it after the position
const audioIdBeforeRegex = /:?[^\s:()]*$/;
const audioIdAfterRegex = /^[^\s:()"'<>]*/;

/**
 * Generate audio ID completions for a macro argument that takes an audio
 * ID or selector in a quoted string or a bareword.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's argument site.
 * @param value The argument's value.
 * @param audio What audio IDs the argument takes.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateAudioArgumentCompletions(
    document: TextDocument,
    site: ArgumentSite,
    value: ArgumentValueSpan,
    audio: AudioArgument,
    index: ProjectIndex,
): GeneratedCompletions | null {
    // The IDs replace the whole ID at the position. SugarCube reads a
    // bareword ID as a string, not TwineScript, so it only gets the IDs.
    const text = document.getText();
    const cursor = site.path.end;
    const before = audioIdBeforeRegex.exec(text.slice(value.start, cursor))![0];
    const after = audioIdAfterRegex.exec(text.slice(cursor, value.end))![0];
    const ids = (kind: AudioIdKind): CompletionCandidate[] =>
        definitionCandidates(
            audioIdSymbolKinds[kind],
            CompletionItemKind.Constant,
            index,
        );
    return rangedCompletions(
        document,
        cursor - before.length,
        cursor + after.length,
        audio.kind === "selector"
            ? [
                  ...ids("track"),
                  ...ids("group"),
                  ...reservedAudioGroups
                      .filter((id) => id !== ":not")
                      .map((id) => ({
                          label: id,
                          kind: CompletionItemKind.Constant,
                      })),
                  { label: ":not(", kind: CompletionItemKind.Keyword },
              ]
            : ids(audio.kind),
    );
}

/**
 * Generate completions for a macro argument's value.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's argument site.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateArgumentValueCompletions(
    document: TextDocument,
    site: ArgumentSite,
    widget: Widget,
    index: ProjectIndex,
): GeneratedCompletions | null {
    const value = argumentValueSpan(site);
    if (value !== undefined) {
        const audio =
            site.argumentIndex === 0
                ? audioFirstArgument(site.macro.name)
                : undefined;
        if (audio !== undefined && !definesAudioId(audio))
            return generateAudioArgumentCompletions(
                document,
                site,
                value,
                audio,
                index,
            );
        if (argumentParameterType(document, site) === "passage")
            return generatePassageArgumentCompletions(document, value, index);
    }
    return generatePathCompletions(
        document,
        site.path,
        widget,
        index,
        twineScriptPathApis(site),
    );
}

/**
 * Generate completions for a macro argument.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's argument site.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateArgumentCompletions(
    document: TextDocument,
    site: ArgumentSite,
    widget: Widget,
    index: ProjectIndex,
): GeneratedCompletions | null {
    return withKeywordsFirst(
        document,
        site.path,
        [...macroKeywordsAt(document, site), ...operatorsAt(document, site)],
        generateArgumentValueCompletions(document, site, widget, index),
    );
}

/**
 * Generate completions for TwineScript in markup such as a link's setter.
 *
 * @param document Document in which to generate the completions.
 * @param site The position's TwineScript site.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateMarkupTwineScriptCompletions(
    document: TextDocument,
    site: TwineScriptSite,
    widget: Widget,
    index: ProjectIndex,
): GeneratedCompletions | null {
    return withKeywordsFirst(
        document,
        site.path,
        operatorsAt(document, site),
        generatePathCompletions(
            document,
            site.path,
            widget,
            index,
            twineScriptPathApis(site),
        ),
    );
}

/**
 * Generate completions in script code (a script passage, a `<<script>>`
 * macro's body, or a script file).
 *
 * @param document Document in which to generate the completions.
 * @param site The position's script site.
 * @param widget Kind of the innermost widget around the position, if any.
 * @param index Project index.
 * @returns Completions, or null if there are none.
 */
function generateScriptCompletions(
    document: TextDocument,
    site: SiteOf<"script">,
    widget: Widget,
    index: ProjectIndex,
): GeneratedCompletions | null {
    if (site.language === "javascript") {
        const tracedMembers = generateTracedMemberCompletions(
            document,
            site,
            widget,
            index,
        );
        if (tracedMembers !== undefined) return tracedMembers;
        // Plain JavaScript has no sigiled variables, though an alias's name
        // can start with `$` or `_`
        if (isSigil(site.path.text[0])) return null;
    }
    return generatePathCompletions(
        document,
        site.path,
        widget,
        index,
        "script",
    );
}

/**
 * Generate SugarCube completions in a script file.
 *
 * @param document Script file in which to generate the completions.
 * @param position Completion position.
 * @param index Project index.
 * @returns Completions list, or null if there are no completions.
 */
export function generateScriptFileCompletions(
    document: TextDocument,
    position: Position,
    index: ProjectIndex,
): CompletionList | null {
    const generated = generateScriptCompletions(
        document,
        scriptFileSiteAt(document, position),
        undefined,
        index,
    );
    return generated === null ? null : buildCompletionList(generated);
}

/**
 * Generate SugarCube completions.
 *
 * @param document Document in which to generate the completions.
 * @param position Completion position.
 * @param _deferredEmbeddedDocuments Embedded documents (unused for now).
 * @param index Project index.
 * @param api SugarCube parser API.
 * @returns Completions list, or null if there are no completions.
 */
export function generateCompletions(
    document: TextDocument,
    position: Position,
    _deferredEmbeddedDocuments: EmbeddedDocument[],
    index: ProjectIndex,
    api: SugarCubeParserAPI,
): CompletionList | null {
    const { site, openContainers, widget } = classifyCompletionContext(
        document,
        position,
        api.allMacros(),
        index.getStoryData()?.storyFormat?.formatVersion,
    );

    let generated: GeneratedCompletions | null = null;
    switch (site.kind) {
        case "markup":
            generated = generatePathCompletions(
                document,
                site.path,
                widget,
                index,
                "none",
            );
            break;
        case "macro-name":
            generated = generateMacroNameCompletions(
                document,
                site,
                openContainers,
                index,
                api,
            );
            break;
        case "template-name":
            generated = generateTemplateNameCompletions(document, site, index);
            break;
        case "macro-close-name":
            generated = generateMacroCloseNameCompletions(
                document,
                site,
                position,
            );
            break;
        case "passage-reference":
            generated = generatePassageReferenceCompletions(
                document,
                site,
                index,
            );
            break;
        case "after-macro":
            generated = generateMacroContainerCloseCompletions(
                document,
                site,
                position,
                index,
                api,
            );
            break;
        case "argument":
            generated = generateArgumentCompletions(
                document,
                site,
                widget,
                index,
            );
            break;
        case "twinescript":
            generated = generateMarkupTwineScriptCompletions(
                document,
                site,
                widget,
                index,
            );
            break;
        case "script":
            generated = generateScriptCompletions(
                document,
                site,
                widget,
                index,
            );
            break;
        case "header":
        case "svg-block":
            break;
    }

    return generated === null ? null : buildCompletionList(generated);
}
