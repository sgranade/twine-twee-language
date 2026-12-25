import { References } from "./project-index";

/**
 * What following a path's shape sources found.
 */
export interface FollowedShape {
    /**
     * The path and every path it shares properties with.
     */
    paths: Set<string>;
    /**
     * True if part of the path's shape can't be known.
     */
    unknown: boolean;
}

/**
 * Shape sources and opaque paths from the project's story variable and
 * property references.
 */
export class ShapeSources {
    private readonly opaquePaths = new Set<string>();
    private readonly sources = new Map<string, Set<string>>();

    /**
     * @param references References whose shape flags to collect (e.g. a
     * story format's variable and property assignments).
     */
    constructor(references: readonly References[]) {
        for (const ref of references) {
            if (ref.opaque) this.opaquePaths.add(ref.contents);
            for (const source of ref.shapeSources ?? []) {
                // A path that copies itself contributes nothing. The parser
                // can miss one spelled two ways (`$a` and `State.variables.a`)
                if (source === ref.contents) continue;
                const sources = this.sources.get(ref.contents) ?? new Set();
                sources.add(source);
                this.sources.set(ref.contents, sources);
            }
        }
    }

    /**
     * Follow a path's shape sources forward.
     *
     * @param path Story variable's name or property's full dotted path.
     * @param unknownRoots Variables whose properties a story format sets
     * where we can't see them, so a source rooted in one is of unknown shape.
     * @returns The paths it shares properties with, and whether its shape
     * is partly unknown.
     */
    follow(
        path: string,
        unknownRoots: ReadonlySet<string> = new Set(),
    ): FollowedShape {
        const paths = new Set<string>();
        let unknown = false;
        // Ancestor paths whose shape sources are being followed
        const following = new Set<string>();

        // `_p.a.b` leads to `$player.a.b` for `_p = $player`, and to `$x.b`
        // for `_p.a = $x`. Sources are followed through their own sources.
        const visit = (current: string): void => {
            paths.add(current);
            for (
                let end = current.lastIndexOf(".");
                end > 0;
                end = current.lastIndexOf(".", end - 1)
            ) {
                const ancestor = current.slice(0, end);
                if (this.opaquePaths.has(ancestor)) unknown = true;
                const sources = this.sources.get(ancestor);
                if (sources === undefined) continue;
                // A source that leads back to an ancestor being followed
                // is a cycle
                if (following.has(ancestor)) {
                    unknown = true;
                    continue;
                }
                following.add(ancestor);
                const rest = current.slice(end);
                for (const source of sources) {
                    if (unknownRoots.has(source.split(".", 1)[0]))
                        unknown = true;
                    else visit(source + rest);
                }
                following.delete(ancestor);
            }
        };

        visit(path);
        return { paths, unknown };
    }
}
