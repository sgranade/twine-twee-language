import { WrittenIn } from "./project-index";

/**
 * The forms of a Twine link by where the passage's name is.
 */
export type LinkWrittenIn = Extract<WrittenIn["writtenIn"], `link-${string}`>;

// A link in each form
const linkBuilders: Record<LinkWrittenIn, (name: string) => string> = {
    "link-target-only": (name: string) => `[[${name}]]`,
    "link-after-bar": (name: string) => `[[text|${name}]]`,
    "link-after-arrow": (name: string) => `[[text->${name}]]`,
    "link-before-arrow": (name: string) => `[[${name}<-text]]`,
};

/**
 * Get a link's form.
 *
 * @param divider The link's divider (`|`, `->` or `<-`), if it has one.
 */
export function linkFormOf(divider: string | undefined): LinkWrittenIn {
    switch (divider) {
        case "|":
            return "link-after-bar";
        case "->":
            return "link-after-arrow";
        case "<-":
            return "link-before-arrow";
        default:
            return "link-target-only";
    }
}

/**
 * Write a link to a passage, even if the link can't take the passage's name.
 *
 * @param name The passage's name.
 * @param writtenIn How a reference to the passage is written.
 * @returns A link of the same form, or undefined if the reference isn't in a link.
 */
export function buildLink(
    name: string,
    writtenIn: WrittenIn["writtenIn"],
): string | undefined {
    return writtenIn !== undefined && writtenIn in linkBuilders
        ? linkBuilders[writtenIn as LinkWrittenIn](name)
        : undefined;
}
