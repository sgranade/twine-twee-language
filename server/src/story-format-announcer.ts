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
 *
 * Twee files parsed while the format is missing lose their variables and
 * macros, so they need reindexing even if the same format returns.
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
     * A document in the index was parsed, which may have changed the format.
     *
     * A changed format is announced and the workspace reindexed after a
     * debounce.
     *
     * @param uri The document's URI.
     * @param previous The format before parsing.
     */
    documentParsed(uri: string, previous: StoryFormat | undefined): void {
        const format = this.deps.getStoryFormat();
        if (format === undefined && uri !== this.deps.getStoryDataUri()) {
            // This document needs reparsing however soon the format returns.
            // StoryData's own document doesn't, since restoring the format
            // there reparses it.
            this.reindexOnReturn = true;
        }
        if (storyFormatsDiffer(format, previous)) this.formatMayHaveChanged();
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
     * A workspace index replaced the index's contents.
     *
     * A changed format is announced at once. If it isn't the one that closed
     * files were parsed with, the workspace is reindexed too, and both wait for
     * any edit in progress.
     *
     * @param parsedWith The format that closed files were parsed with.
     */
    indexReplaced(parsedWith: StoryFormat | undefined): void {
        const format = this.deps.getStoryFormat();
        if (format === undefined) {
            this.formatMissingFromIndex();
        } else if (storyFormatsDiffer(format, parsedWith)) {
            this.missingSince = undefined;
            this.reindexOnReturn = true;
            // If there's an edit in progress, its debounce does this instead
            if (this.editTimer === undefined) this.flushEdits();
        } else if (storyFormatsDiffer(format, this.lastAnnounced)) {
            this.announceNow(format);
        } else {
            this.forgetMissing();
        }
    }

    /**
     * A workspace index ended with no format, so files may have been parsed
     * without one. They need reindexing however soon the format returns.
     */
    formatMissingFromIndex(): void {
        this.missingSince ??= Date.now();
        this.reindexOnReturn = true;
    }

    /**
     * Announce a story format immediately, and forget that it was missing.
     */
    private announceNow(format: StoryFormat): void {
        this.forgetMissing();
        this.lastAnnounced = format;
        this.deps.announce(format);
    }

    private forgetMissing(): void {
        this.missingSince = undefined;
        this.reindexOnReturn = false;
    }
}
