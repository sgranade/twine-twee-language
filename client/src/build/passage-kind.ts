import { privatePassageTag } from "@tt3/shared";

import { Passage } from "./types";

/**
 * How a passage is used in the built story.
 *
 * - `private`: left out, as it's tagged `Twine.private`
 * - `script`: part of the story's JavaScript
 * - `stylesheet`: part of the story's CSS
 * - `special`: `StoryTitle` or `StoryData`, which are left out, as they only
 *   hold information about the story
 * - `content`: one of the story's passages
 */
export type PassageKind =
    "private" | "script" | "stylesheet" | "special" | "content";

/**
 * Get how a passage is used in the built story.
 *
 * @param passage The passage.
 * @returns The passage's kind. If more than one applies, it's the first in
 * the order that {@link PassageKind} lists them.
 */
export function passageKind(passage: Passage): PassageKind {
    if (passage.tags?.includes(privatePassageTag)) return "private";
    if (passage.isScript) return "script";
    if (passage.isStylesheet) return "stylesheet";
    if (passage.name === "StoryTitle" || passage.name === "StoryData")
        return "special";
    return "content";
}
