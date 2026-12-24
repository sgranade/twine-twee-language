import { StoryFormat, storyFormatsDiffer } from "@tt3/shared";

/** How long to wait after the last story format edit before reacting to it. */
export const storyFormatEditDebounceMs = 300;

/**
 * Everything the announcer needs from the outside world.
 */
export interface StoryFormatAnnouncerDeps {
    /** The project's current story format. */
    getStoryFormat(): StoryFormat | undefined;
    /** The document that has StoryData now, if any. */
    getStoryDataUri(): string | undefined;
    /** React to a changed story format. */
    announce(format: StoryFormat): void;
    /** Request a full workspace reindex. */
    reindexWorkspace(): void;
}

/**
 * Announces story format changes and reindexes the workspace when an edit
 * changes the format or brings back a missing one.
 */
export class StoryFormatAnnouncer {
    private lastAnnounced: StoryFormat | undefined;
    private editTimer: ReturnType<typeof setTimeout> | undefined;
    /** When the format went missing, in ms since epoch, if it's missing now. */
    private missingSince: number | undefined;
    /** Whether to reindex the workspace once there's a format, even if it's unchanged. */
    private reindexOnReturn = false;

    constructor(private readonly deps: StoryFormatAnnouncerDeps) {}

    /**
     * A document was parsed, which may have changed the format.
     *
     * @param uri The document's URI.
     * @param previous The format before parsing.
     * @param reindexOnChange If true, a changed format is announced and the workspace reindexed after a debounce. If false, as in a workspace index, a changed format is only announced, and at once. The workspace is still reindexed if there was no format before, since files parsed earlier in that index were parsed without one.
     */
    documentParsed(
        uri: string,
        previous: StoryFormat | undefined,
        reindexOnChange: boolean,
    ): void {
        const format = this.deps.getStoryFormat();
        if (format === undefined && uri !== this.deps.getStoryDataUri()) {
            // This document needs reparsing however soon the format returns.
            // StoryData's own document doesn't, since restoring the format
            // there reparses it.
            this.reindexOnReturn = true;
        }
        if (!storyFormatsDiffer(format, previous)) return;
        if (format === undefined || reindexOnChange) {
            this.formatMayHaveChanged();
        } else if (previous === undefined) {
            this.missingSince = undefined;
            this.reindexOnReturn = true;
            this.flushEdits();
        } else {
            this.announceNow(format);
        }
    }

    /**
     * The format may have been edited, gone missing or returned.
     *
     * A changed format is announced after a debounce. The workspace is
     * reindexed if the format changed, was missing for at least the debounce, or
     * was missing when another document was parsed.
     */
    formatMayHaveChanged(): void {
        if (this.deps.getStoryFormat() === undefined) {
            this.missingSince ??= Date.now();
            return;
        }
        if (
            this.missingSince !== undefined &&
            Date.now() - this.missingSince >= storyFormatEditDebounceMs
        ) {
            this.reindexOnReturn = true;
        }
        this.missingSince = undefined;
        clearTimeout(this.editTimer);
        this.editTimer = setTimeout(
            () => this.flushEdits(),
            storyFormatEditDebounceMs,
        );
    }

    private flushEdits(): void {
        clearTimeout(this.editTimer);
        this.editTimer = undefined;
        const format = this.deps.getStoryFormat();
        if (format === undefined) return;
        const { reindexOnReturn } = this;
        this.reindexOnReturn = false;
        if (storyFormatsDiffer(format, this.lastAnnounced)) {
            this.announceNow(format);
        } else if (!reindexOnReturn) {
            return;
        }
        this.deps.reindexWorkspace();
    }

    /**
     * A workspace index found no format, and so parses every file without one.
     * They need reindexing however soon the format returns.
     */
    formatMissingFromIndex(): void {
        this.missingSince ??= Date.now();
        this.reindexOnReturn = true;
    }

    /**
     * A workspace index found the same format the project already had, and is
     * about to parse every file with it.
     */
    formatUnchangedByIndex(): void {
        this.forgetMissing();
    }

    /**
     * Announce a story format immediately, and forget that it was missing.
     *
     * Announced whether or not the format changes.
     */
    announceNow(format: StoryFormat): void {
        this.forgetMissing();
        this.lastAnnounced = format;
        this.deps.announce(format);
    }

    private forgetMissing(): void {
        this.missingSince = undefined;
        this.reindexOnReturn = false;
    }
}
