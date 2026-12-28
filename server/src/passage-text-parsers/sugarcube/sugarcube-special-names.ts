/**
 * SugarCube's special passage names, passage tags, widget variables, and
 * `StoryInterface` attributes, with the version each was introduced in and
 * any deprecation.
 */

import { privatePassageTag } from "@tt3/shared";

import { isVersionAtLeast, isVersionBefore } from "../../utilities";

/**
 * A name that's special to SugarCube, like a passage name or tag.
 */
export interface SugarCubeSpecialName {
    name: string;
    since: string;
    deprecated?: string;
    /**
     * Is it a tag that marks a media passage?
     */
    isMedia?: boolean;
    /**
     * Is it a widget's special variable that only a container widget has?
     */
    isContainerOnly?: boolean;
}

/**
 * SugarCube's special passage names.
 */
export const specialPassageNames: readonly SugarCubeSpecialName[] = [
    { name: "PassageDone", since: "2.0.0" },
    { name: "PassageFooter", since: "2.0.0" },
    { name: "PassageHeader", since: "2.0.0" },
    { name: "PassageReady", since: "2.0.0" },
    { name: "Start", since: "2.0.0" },
    { name: "StoryAuthor", since: "2.0.0" },
    { name: "StoryBanner", since: "2.0.0" },
    { name: "StoryCaption", since: "2.0.0" },
    { name: "StoryDisplayTitle", since: "2.31.0" },
    { name: "StoryInit", since: "2.0.0" },
    { name: "StoryInterface", since: "2.18.0" },
    { name: "StoryMenu", since: "2.0.0" },
    { name: "StoryShare", since: "2.0.0", deprecated: "2.37.0" },
    { name: "StorySubtitle", since: "2.0.0" },
    { name: "StoryTitle", since: "2.0.0" },
];

/**
 * SugarCube's special passage tags.
 */
export const specialPassageTags: readonly SugarCubeSpecialName[] = [
    { name: "bookmark", since: "2.0.0", deprecated: "2.37.0" },
    { name: "init", since: "2.36.0" },
    { name: "nobr", since: "2.0.0" },
    { name: "script", since: "2.0.0" },
    { name: "stylesheet", since: "2.0.0" },
    { name: "Twine.audio", since: "2.24.0", isMedia: true },
    { name: "Twine.image", since: "2.0.0", isMedia: true },
    { name: "Twine.video", since: "2.24.0", isMedia: true },
    { name: "Twine.vtt", since: "2.24.0", isMedia: true },
    { name: "widget", since: "2.0.0" },
];

/**
 * The special variables SugarCube sets while a widget runs, with their sigils.
 */
export const widgetSpecialVariables: readonly SugarCubeSpecialName[] = [
    { name: "$args", since: "2.0.0", deprecated: "2.36.0" },
    { name: "_args", since: "2.36.0" },
    { name: "_contents", since: "2.36.0", isContainerOnly: true },
];

/**
 * The attributes of `StoryInterface` elements that name a passage to show in
 * the element.
 */
export const storyInterfaceAttributes: readonly SugarCubeSpecialName[] = [
    { name: "data-init-passage", since: "2.36.0" },
    { name: "data-passage", since: "2.28.0" },
];

// Passages SugarCube never reads as markup, whatever their tags (though ones
// tagged `script` are scripts). It inserts `StoryInterface` as HTML.
const nonMarkupPassageNames: ReadonlySet<string> = new Set([
    "StoryData",
    "StoryInterface",
    "StoryTitle",
]);

// Tags on passages SugarCube never reads as markup, besides `script` and the
// media tags. It skips `Twine.private` and `annotation` passages when it loads
// the story (`story.js`). They aren't in `specialPassageTags` because
// completions would then offer them.
const nonMarkupPassageTags: ReadonlySet<string> = new Set([
    "stylesheet",
    privatePassageTag,
    "annotation",
]);

const passageNamesByName = new Map(specialPassageNames.map((s) => [s.name, s]));
const passageTagsByName = new Map(specialPassageTags.map((s) => [s.name, s]));
const widgetSpecialVariablesByName = new Map(
    widgetSpecialVariables.map((s) => [s.name, s]),
);

/**
 * Look up a special passage name.
 *
 * @param name Passage name.
 * @returns The special passage, or undefined if the name isn't special.
 */
export function findSpecialPassage(
    name: string | undefined,
): SugarCubeSpecialName | undefined {
    return name === undefined ? undefined : passageNamesByName.get(name);
}

/**
 * Look up a special passage tag.
 *
 * @param name Tag name.
 * @returns The special tag, or undefined if the tag isn't special.
 */
export function findSpecialTag(name: string): SugarCubeSpecialName | undefined {
    return passageTagsByName.get(name);
}

/**
 * Does a passage have a tag that keeps SugarCube from reading its text as
 * markup?
 *
 * @param tags Passage tags. The `script` tag is ignored.
 * @returns True if one of the tags means that the passage's text isn't markup.
 */
export function hasNonMarkupTag(tags: readonly string[]): boolean {
    return tags.some(
        (tag) => nonMarkupPassageTags.has(tag) || findSpecialTag(tag)?.isMedia,
    );
}

/**
 * Does SugarCube read a passage's text as something other than markup, or not
 * read it at all?
 *
 * This is the same in every SugarCube version. It doesn't check for `script`,
 * so callers handle script passages first, except private ones.
 *
 * @param name Passage name, if known.
 * @param tags Passage tags. The `script` tag is ignored.
 * @returns True if the passage's text isn't markup.
 */
export function isNonMarkupPassage(
    name: string | undefined,
    tags: readonly string[],
): boolean {
    return (
        (name !== undefined && nonMarkupPassageNames.has(name)) ||
        hasNonMarkupTag(tags)
    );
}

/**
 * Is a passage the `StoryInterface` whose text SugarCube inserts as HTML?
 *
 * It isn't if a tag keeps SugarCube from reading it, like `annotation`.
 *
 * @param name Passage name, if known.
 * @param tags Passage tags. The `script` tag is ignored, as in
 * `isNonMarkupPassage`.
 * @returns True if the passage's text is the story's interface.
 */
export function isStoryInterface(
    name: string | undefined,
    tags: readonly string[],
): boolean {
    return name === "StoryInterface" && !hasNonMarkupTag(tags);
}

/**
 * Look up a widget special variable.
 *
 * @param name Variable name (including its sigil).
 * @returns The widget special variable, or undefined if the name isn't one.
 */
export function findWidgetSpecialVariable(
    name: string,
): SugarCubeSpecialName | undefined {
    return widgetSpecialVariablesByName.get(name);
}

/**
 * Is a special name supported in a SugarCube version?
 *
 * An unknown version supports every name.
 *
 * @param specialName Special name.
 * @param formatVersion SugarCube version, if known.
 * @returns True if the name was introduced at or before the version.
 */
export function isSupported(
    specialName: SugarCubeSpecialName,
    formatVersion: string | undefined,
): boolean {
    return !isVersionBefore(formatVersion, specialName.since);
}

/**
 * Is a special name deprecated in a SugarCube version?
 *
 * @param specialName Special name.
 * @param formatVersion SugarCube version, if known.
 * @returns True if the name was deprecated at or before the version.
 */
export function isDeprecated(
    specialName: SugarCubeSpecialName,
    formatVersion: string | undefined,
): boolean {
    return (
        specialName.deprecated !== undefined &&
        isVersionAtLeast(formatVersion, specialName.deprecated)
    );
}

/**
 * Get the special names to offer as completions in a SugarCube version
 * (available and not deprecated).
 *
 * @param specialNames Special names to choose from.
 * @param formatVersion SugarCube version, if known.
 * @returns The names to offer.
 */
export function completableNames(
    specialNames: readonly SugarCubeSpecialName[],
    formatVersion: string | undefined,
): string[] {
    return specialNames
        .filter(
            (s) =>
                isSupported(s, formatVersion) &&
                !isDeprecated(s, formatVersion),
        )
        .map((s) => s.name);
}
