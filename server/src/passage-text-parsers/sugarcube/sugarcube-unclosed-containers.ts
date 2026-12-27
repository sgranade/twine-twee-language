import { ProjectIndex } from "../../project-index";
import { MacroInfo } from "./macros";
import {
    macroContainment,
    storyMacroDefinitions,
} from "./sugarcube-macro-containment";
import { MacroWalk } from "./sugarcube-macro-walk";
import { findPassage } from "./sugarcube-utils";

/**
 * Add the project's container story macros to the known macros so that a
 * `MacroWalk` tracks them.
 *
 * @param index Project index.
 * @param macros Known macros.
 * @returns The known macros and the container story macros.
 */
function withStoryContainers(
    index: ProjectIndex,
    macros: Readonly<Record<string, MacroInfo>>,
): Readonly<Record<string, MacroInfo>> {
    // No prototype, as with `allMacros()`
    const all = Object.assign(
        Object.create(null) as Record<string, MacroInfo>,
        macros,
    );
    for (const { contents: name } of storyMacroDefinitions(index)) {
        if (
            !all[name]?.container &&
            macroContainment(name, index, macros) === "container"
        )
            all[name] = { ...all[name], name, container: true };
    }
    return all;
}

/**
 * Find which containers would be unclosed if they opened at a place in a
 * passage so that they need a closing tag there.
 *
 * Tags pair up as SugarCube pairs them, which includes tags in unparsed text
 * inside a container's body. A container is unclosed if it or an open
 * container of the same name around it has no closing tag.
 *
 * It's also unclosed if its closing tag is in unparsed text, where the author
 * won't have meant it, as long as adding one leaves no closing tag of its name
 * over after it.
 *
 * @param text Document text.
 * @param start Document offset of the `<<` of the container's opening tag.
 * The tag isn't read, so it can be incomplete.
 * @param end Document offset of the end of the opening tag.
 * @param index Project index.
 * @param macros Known macros (`SugarCubeParserAPI.allMacros()`).
 * @returns A function that says whether a container with a name would be
 * unclosed. The name must be a container's.
 */
export function unclosedContainersAt(
    text: string,
    start: number,
    end: number,
    index: ProjectIndex,
    macros: Readonly<Record<string, MacroInfo>>,
): (name: string) => boolean {
    const passage = findPassage(text, start);
    const before = text.slice(passage.start, start);
    const after = text.slice(end, passage.end);
    const knownMacros = withStoryContainers(index, macros);

    return (name) => {
        // Skip walking the passage, which is slow, if nothing could close it
        if (!after.includes(`/${name}`) && !after.includes(`end${name}`))
            return true;

        const openingTag = `<<${name}>>`;
        const closingTag = `<</${name}>>`;

        let closedAt: number | undefined; // Closing tag's index in `after`
        const walk = new MacroWalk(knownMacros);
        const bodyAt = before.length + openingTag.length;
        for (const walked of walk.macros(before + openingTag + after)) {
            const opening = walk.update(walked);
            if (!walked.isOpen && opening?.at === before.length)
                closedAt = walked.match.index - bodyAt;
        }
        if (
            closedAt === undefined ||
            walk.liveOpenMacros.some(
                (m) => m.name === name && m.at < before.length,
            )
        )
            return true;

        // Its closing tag is in unparsed text if that's where the tag is once
        // the container has another
        const closedWalk = new MacroWalk(knownMacros);
        const afterAt = bodyAt + closingTag.length;
        for (const walked of closedWalk.macros(
            before + openingTag + closingTag + after,
        )) {
            const isLeftOver =
                closedWalk.update(walked) === undefined &&
                walked.name === name &&
                !walked.isOpen &&
                !walked.inScriptBody &&
                walked.match.index >= afterAt;
            if (isLeftOver) return false;
        }
        const tagAt = afterAt + closedAt;
        return closedWalk.unparsedSpans.some(
            (span) => span.at <= tagAt && tagAt < span.at + span.text.length,
        );
    };
}
