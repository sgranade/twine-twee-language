import {
    Diagnostic,
    DiagnosticSeverity,
    DiagnosticTag,
    Location,
    Range,
    TextEdit,
} from "vscode-languageserver";
import type { TextDocument } from "vscode-languageserver-textdocument";

import {
    DiagnosticCode,
    DiagnosticCodes,
    DisableDiagnosticTag,
    isDiagnosticCode,
    TwineDiagnosticSource,
} from "@tt3/shared";
import type { ProjectIndex, References } from "./project-index";
import {
    Label,
    DiagnosticFix,
    DiagnosticFixes,
    TwineDiagnostic,
} from "./types";

/**
 * Fix data in a diagnostic.
 */
export interface DiagnosticDataFix {
    title: string;
    edit: TextEdit;
}

/**
 * What a diagnostic has in its `data` field.
 */
export type DiagnosticData = DiagnosticFixes<DiagnosticDataFix>;

/**
 * Metadata for diagnostic.
 */
interface DiagnosticMetadata {
    /**
     * Diagnostic message.
     */
    message: string;
    /**
     * Diagnostic severity. If omitted, `DiagnosticSeverity.Error` is used.
     */
    severity?: DiagnosticSeverity;
    /**
     * Diagnostic tags, such as `DiagnosticTag.Deprecated`. If omitted, the
     * diagnostic has none.
     */
    tags?: DiagnosticTag[];
}

const DiagnosticMetadata: Record<DiagnosticCode, DiagnosticMetadata> = {
    [DiagnosticCodes.IncorrectJavaScript]: {
        message: "Incorrect JavaScript",
    },
    [DiagnosticCodes.IncorrectPassageMetadataFormat]: {
        message: "Metadata isn't formatted correctly; are you missing a '}'?",
    },
    [DiagnosticCodes.IncorrectPassageTagFormat]: {
        message: "Tags aren't formatted correctly; are you missing a ']'?",
    },
    [DiagnosticCodes.MissingCloseParen]: {
        message: "Missing a close parenthesis",
    },
    [DiagnosticCodes.MissingPassage]: {
        message: "Cannot find this passage",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.MultiplePassageDefinitions]: {
        message: "This passage was defined elsewhere",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.PassageHeaderTextAfterMetadata]: {
        message: "Passage headers can't have text after metadata",
    },
    [DiagnosticCodes.PassageHeaderTextAfterTags]: {
        message: "Passage headers can't have text after tags",
    },
    [DiagnosticCodes.PassageNameWithClosingCharacter]: {
        message:
            "Passage names can't include } or ] without a \\ in front of it",
    },
    [DiagnosticCodes.PassageTagsAfterMetadata]: {
        message: "Tags need to come before metadata",
    },
    [DiagnosticCodes.ReplacesStoryData]: {
        message: "This replaces existing StoryData; is that intentional?",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ReplacesStoryTitle]: {
        message: "This replaces an existing StoryTitle; is that intentional?",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ScriptDeclarationNotGlobal]: {
        message:
            "This is declared in Story JavaScript, so passages can't see it; assign it to `window` or the story format's own global object instead",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.UnrecognizedDiagnosticCode]: {
        message: "Unrecognized diagnostic code",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.VariableNeverSet]: {
        message:
            "This isn't set in any JavaScript section; make sure it's spelled correctly",
        severity: DiagnosticSeverity.Warning,
    },
    // Chapbook
    [DiagnosticCodes.ChapbookBadArgument]: {
        message: "Bad argument to a custom insert/modifier",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookFunctionMissingFirstArgument]: {
        message: "Requires a first argument",
    },
    [DiagnosticCodes.ChapbookFunctionNotAvailable]: {
        message: "This isn't available in this version of Chapbook",
    },
    [DiagnosticCodes.ChapbookFunctionWillIgnoreFirstArgument]: {
        message: "Will ignore this first argument",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookIgnoredText]: {
        message: "This will be ignored",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookIncorrectCompletions]: {
        message: "Completions must be a string or an array of strings",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookNonNumericEngineExtensionVersion]: {
        message: "The extension's version must be a number like '2.0.0'",
    },
    [DiagnosticCodes.ChapbookInsertIgnoredProperty]: {
        message: "Insert will ignore this property",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookInsertMissingProperties]: {
        message: "Missing expected properties",
    },
    [DiagnosticCodes.ChapbookMatchIsNotRegex]: {
        message: "Must be a regular expression",
    },
    [DiagnosticCodes.ChapbookMissingColon]: {
        message: "Missing colon; this line will be ignored",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookNoArrayDeferencingMidExpression]: {
        message:
            "Array dereferencing can only be at the end (that is, myVar[2] is okay but myVar[2].color isn't)",
    },
    [DiagnosticCodes.ChapbookNoSpacesAfterModifiers]: {
        message: "Modifiers can't have spaces after them",
    },
    [DiagnosticCodes.ChapbookNoSpacesBeforeModifiers]: {
        message: "Modifiers can't have spaces before them",
    },
    [DiagnosticCodes.ChapbookNoSpacesInCustomInsertMatch]: {
        message: "Custom inserts must have a space in their match",
    },
    [DiagnosticCodes.ChapbookNoSpacesInInsertProperty]: {
        message: "Properties can't have spaces",
    },
    [DiagnosticCodes.ChapbookNoSpacesInVariableNames]: {
        message: "Variable names can't have spaces",
    },
    [DiagnosticCodes.ChapbookNotPassageStringOrVariable]: {
        message:
            "Must be a string or variable containing a passage name or a variable",
    },
    [DiagnosticCodes.ChapbookPropertyIsNotString]: {
        message: "Must be a string",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookRevealLinkIgnorePassageProperty]: {
        message: 'The "passage" property will be ignored',
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookRevealLinkMissingProperty]: {
        message: 'Either the "passage" or "text" property must be defined',
    },
    [DiagnosticCodes.ChapbookStoryFormatVersionMismatch]: {
        message: "Story format version doesn't match what's needed",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookUnknownEngineTemplateFunction]: {
        message: "Unrecognized engine template function",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookUnknownInsert]: {
        message: "Unrecognized insert",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookUnknownModifier]: {
        message: "Unrecognized modifier",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.ChapbookVariableShadowedByBrowser]: {
        message:
            "This variable's name is a browser global or Chapbook built-in, so JavaScript can't see it",
        severity: DiagnosticSeverity.Warning,
    },
    // SugarCube
    [DiagnosticCodes.SugarCubeApiNotAvailable]: {
        message: "This isn't available until a later version of SugarCube",
    },
    [DiagnosticCodes.SugarCubeDeprecatedApi]: {
        message: "This is deprecated in this version of SugarCube",
        severity: DiagnosticSeverity.Warning,
        tags: [DiagnosticTag.Deprecated],
    },
    [DiagnosticCodes.SugarCubeDeprecatedApiRemoved]: {
        message: "This can't be read in this version of SugarCube",
    },
    [DiagnosticCodes.SugarCubeDeprecatedSpecialPassage]: {
        message:
            "This special passage is deprecated in this version of SugarCube",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeDeprecatedTag]: {
        message: "This tag is deprecated in this version of SugarCube",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeEitherDataPassageOrHref]: {
        message: `Both "data-passage" and "href" attributes aren't allowed`,
    },
    [DiagnosticCodes.SugarCubeElseIfAfterElse]: {
        message: "<<elseif>> can't come after an <<else>>",
    },
    [DiagnosticCodes.SugarCubeEndmacroDeprecated]: {
        message: "<<endmacro>> is deprecated; use <</macro>> instead",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeExpectedArguments]: {
        message: "Expected arguments",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeExpectedNoArguments]: {
        message: "Expected no arguments",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeHiddenMacro]: {
        message: "SugarCube won't run this macro",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeIncorrectRangeSyntax]: {
        message: "Range format syntax is `[[index,] value] range collection`",
    },
    [DiagnosticCodes.SugarCubeIncorrectTwineLink]: {
        message: "Incorrect Twine link format",
    },
    [DiagnosticCodes.SugarCubeInvalidMacroArguments]: {
        message: "Invalid macro arguments",
    },
    [DiagnosticCodes.SugarCubeLinkSetterIgnoresMacros]: {
        message: "Macros aren't evaluated inside link setters",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeMacroArgumentParsingError]: {
        message: "Unknown macro argument parsing error",
    },
    [DiagnosticCodes.SugarCubeMacroFileError]: {
        message: "The T3LT macro configuration file has errors",
    },
    [DiagnosticCodes.SugarCubeMacroArgumentWarning]: {
        message: "Potentially invalid macro arguments",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeMacroHasNoClosingMacro]: {
        message:
            "This macro isn't a container and so doesn't have a closing macro",
    },
    [DiagnosticCodes.SugarCubeMacroNotAvailable]: {
        message:
            "This macro isn't available until a later version of SugarCube",
    },
    [DiagnosticCodes.SugarCubeMacroRemoved]: {
        message:
            "This macro was removed and isn't availabe in this version of SugarCube",
    },
    [DiagnosticCodes.SugarCubeMissingCloseMacro]: {
        message: "Matching close macro not found",
    },
    [DiagnosticCodes.SugarCubeMissingOpenMacro]: {
        message: "Matching open macro not found",
    },
    [DiagnosticCodes.SugarCubeMissingParentMacro]: {
        message: "This macro must be inside a specific parent macro",
    },
    [DiagnosticCodes.SugarCubeMissingWidgetTag]: {
        message: `This passage contains <<widget>> macros, so needs a "widget" passage tag`,
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeNoEvaluationDirective]: {
        message: `"data-setter" can't have an evaluation directive`,
    },
    [DiagnosticCodes.SugarCubeNoForInOf]: {
        message:
            "`for...in` and `for...of` syntax aren't supported; try `for...range`",
    },
    [DiagnosticCodes.SugarCubeNoMultipleMediaPassageTags]: {
        message: "Multiple media passage tags aren't allowed",
    },
    [DiagnosticCodes.SugarCubeNoMultipleWidgetDefinitions]: {
        message: "Widgets can't be defined more than once",
    },
    [DiagnosticCodes.SugarCubeNoWidgetWithBuiltInMacroName]: {
        message: "Widgets can't have the same name as a built-in macro",
    },
    [DiagnosticCodes.SugarCubeNotExported]: {
        message: "This doesn't exist on the `SugarCube` object",
    },
    [DiagnosticCodes.SugarCubeTooManyChildMacros]: {
        message: "Parent macro can't have this many of this child macro",
    },
    [DiagnosticCodes.SugarCubeUnsupporedMediaPassageTags]: {
        message: "Unsupported in this version of SugarCube",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeUnsupporedSpecialPassage]: {
        message:
            "This special passage isn't supported in this version of SugarCube",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeUnexpectedWidgetVariable]: {
        message:
            "This variable name typically only exists inside <<widget>> macros; consider renaming it",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeUnknownMacro]: {
        message: "Unrecognized macro",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeUnquotedReceiver]: {
        message: "Receivers take a variable's name as a quoted string",
        severity: DiagnosticSeverity.Warning,
    },
    [DiagnosticCodes.SugarCubeVariableNeverSet]: {
        message:
            "This isn't set in any <<set>> macro, setter link, or JavaScript section; make sure it's spelled correctly",
        severity: DiagnosticSeverity.Warning,
    },
};

/**
 * Get a list of diagnostics from passage tags that should be disabled.
 *
 * Diagnostics are disabled using `[tt3-disable diagnostic1,diagnostic2...]`
 *
 * @param tags List of passage tag labels.
 * @returns Diagnostic codes that should be disabled, and ones that weren't recognized.
 */
export function disabledDiagnosticsFromPassageTagLabels(
    tags: Label[],
): [Set<DiagnosticCode>, Label[]] {
    const disabledCodes = new Set<DiagnosticCode>();
    const unrecognizedCodes: Label[] = [];
    const ndx = tags.findIndex((x) => x.contents === DisableDiagnosticTag);
    if (ndx !== -1 && tags[ndx + 1] !== undefined) {
        const codeTag = tags[ndx + 1];
        const codeTagStartLine = codeTag.location.range.start.line;
        const codeTagStartCharacter = codeTag.location.range.start.character;
        for (const disabledCode of codeTag.contents.split(",")) {
            if (isDiagnosticCode(disabledCode)) {
                disabledCodes.add(disabledCode);
            } else {
                const offset = codeTag.contents.indexOf(disabledCode);
                unrecognizedCodes.push({
                    contents: disabledCode,
                    location: Location.create(
                        codeTag.location.uri,
                        Range.create(
                            codeTagStartLine,
                            codeTagStartCharacter + offset,
                            codeTagStartLine,
                            codeTagStartCharacter +
                                offset +
                                disabledCode.length,
                        ),
                    ),
                });
            }
        }
    }
    return [disabledCodes, unrecognizedCodes];
}

/**
 * Create a diagnostic message.
 *
 * Pass start and end locations as 0-based indexes into the document's text.
 *
 * @param code Code for the diagnostic.
 * @param start Start location in the text of the diagnostic message.
 * @param end End location in the text of the diagnostic message.
 * @param textDocument Document to which the diagnostic applies.
 * @param message Diagnostic message to override the default message associated with the code.
 * @param fixesFor Quick fixes for the diagnostic, if any.
 */
export function createDiagnostic(
    code: DiagnosticCode,
    start: number,
    end: number,
    textDocument: TextDocument,
    message?: string,
    fixes?: DiagnosticFixes,
): TwineDiagnostic {
    const diagnostic = createDiagnosticFromRange(
        code,
        {
            start: textDocument.positionAt(start),
            end: textDocument.positionAt(end),
        },
        message,
    );
    const toEdit = (fix: DiagnosticFix): DiagnosticDataFix => ({
        title: fix.title,
        edit: TextEdit.replace(
            Range.create(
                textDocument.positionAt(fix.start),
                textDocument.positionAt(fix.end),
            ),
            fix.newText,
        ),
    });
    const data: DiagnosticData = {};
    if (fixes?.preferredFix) data.preferredFix = toEdit(fixes.preferredFix);
    if (fixes?.otherFixes?.length) {
        data.otherFixes = fixes.otherFixes.map(toEdit);
    }
    if (data.preferredFix || data.otherFixes) diagnostic.data = data;
    return diagnostic;
}

/**
 * Create a diagnostic message for a range.
 *
 * @param code Code for the diagnostic.
 * @param range Range to which the diagnostic applies.
 * @param message Diagnostic message to override the default message associated with the code.
 */
export function createDiagnosticFromRange(
    code: DiagnosticCode,
    range: Range,
    message?: string,
): TwineDiagnostic {
    const diagnostic: TwineDiagnostic = {
        code: code,
        severity: DiagnosticMetadata[code].severity ?? DiagnosticSeverity.Error,
        range: range,
        message: message ?? DiagnosticMetadata[code].message,
        source: TwineDiagnosticSource,
    };
    const tags = DiagnosticMetadata[code].tags;
    if (tags) diagnostic.tags = [...tags];

    return diagnostic;
}

/**
 * Whether a value is a diagnostic's fix.
 */
function isDiagnosticDataFix(value: unknown): value is DiagnosticDataFix {
    const fix = value as Partial<DiagnosticDataFix> | undefined;
    return typeof fix?.title === "string" && TextEdit.is(fix.edit);
}

/**
 * Get the fixes offered by a diagnostic.
 *
 * @param diagnostic Diagnostic.
 * @returns The diagnostic's valid fixes.
 */
export function diagnosticFixes(diagnostic: Diagnostic): DiagnosticData {
    const data = diagnostic.data as Partial<DiagnosticData> | undefined;
    const fixes: DiagnosticData = {};
    if (isDiagnosticDataFix(data?.preferredFix)) {
        fixes.preferredFix = data.preferredFix;
    }
    const otherFixes = Array.isArray(data?.otherFixes)
        ? data.otherFixes.filter(isDiagnosticDataFix)
        : [];
    if (otherFixes.length) fixes.otherFixes = otherFixes;
    return fixes;
}

/**
 * Create diagnostics from references.
 *
 * @param index Project index.
 * @param refs References.
 * @param code Diagnostic code to apply.
 * @param message Optional diagnostic message.
 * @returns Diagnostics.
 */
export function referencesToDiagnostics(
    index: ProjectIndex,
    refs: References,
    code: DiagnosticCode,
    message?: string,
): Diagnostic[] {
    return refs.locations
        .filter((loc) => !index.diagnosticIsDisabled(loc.uri, code, loc.range))
        .map((loc) => createDiagnosticFromRange(code, loc.range, message));
}

/**
 * Generate a diagnostic for a given piece of text.
 *
 * Pass the text's location as a 0-based index into the document's text.
 *
 * @param code Diagnostic code.
 * @param text Text to generate the diagnostic message about.
 * @param at Location in the document of the text.
 * @param textDocument Document to which the diagnostic applies.
 * @param message Diagnostic message to override the default message associated with the code.
 */
export function createDiagnosticFor(
    code: DiagnosticCode,
    text: string,
    at: number,
    textDocument: TextDocument,
    message?: string,
): TwineDiagnostic {
    return createDiagnostic(code, at, at + text.length, textDocument, message);
}
