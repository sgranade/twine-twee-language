/**
 * SugarCube templates: names a project adds with `Template.add` and inserts
 * in markup as `?name`.
 */

import { isVersionBefore } from "../../utilities";

/**
 * SugarCube's template name pattern. `Template.add` throws on any other name.
 */
export const templateNamePattern = "[A-Za-z][\\w-]*";
const templateNameRegex = new RegExp(`^(?:${templateNamePattern})$`);

/**
 * Pattern for a bare URL in markup, which SugarCube matches before a
 * template, so `http://x.com/?a` holds none.
 */
export const bareUrlPattern =
    "(?:file|https?|mailto|ftp|javascript|irc|news|data):[^\\s'\"]+";

/**
 * Is a name one SugarCube takes as a template's?
 *
 * @param name Name to check.
 * @returns True if it's a valid template name.
 */
export function isTemplateName(name: string): boolean {
    return templateNameRegex.test(name);
}

/**
 * Does a format version have template markup (`?name`)?
 *
 * @param formatVersion The project's SugarCube version. If it's missing or
 * doesn't parse, it's assumed to have them.
 * @returns True if the version has templates.
 */
export function areTemplatesAvailable(
    formatVersion: string | undefined,
): boolean {
    // Templates arrived in SugarCube 2.29.0.
    return !isVersionBefore(formatVersion, "2.29.0");
}
