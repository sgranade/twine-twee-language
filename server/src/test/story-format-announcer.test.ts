import "mocha";
import { expect } from "chai";
import * as sinon from "sinon";

import { StoryFormat } from "@tt3/shared";
import {
    StoryFormatAnnouncer,
    storyFormatEditDebounceMs,
} from "../story-format-announcer";

let fakeClock: sinon.SinonFakeTimers;

function harness() {
    const h = {
        current: undefined as StoryFormat | undefined,
        announced: [] as StoryFormat[],
        reindexes: 0,
        announcer: undefined as unknown as StoryFormatAnnouncer,
        edit(format: StoryFormat | undefined) {
            h.current = format;
            h.announcer.formatMayHaveChanged();
        },
    };
    h.announcer = new StoryFormatAnnouncer({
        getStoryFormat: () => h.current,
        getStoryDataUri: () => undefined,
        announce: (format) => h.announced.push(format),
        reindexWorkspace: () => h.reindexes++,
    });
    return h;
}

describe("Story Format Announcer", () => {
    beforeEach(() => {
        fakeClock = sinon.useFakeTimers();
    });

    afterEach(() => {
        fakeClock.restore();
    });

    it("should announce once and reindex once for the final format after a burst of edits", () => {
        const h = harness();

        h.edit({ format: "SugarCube", formatVersion: "2.3" });
        fakeClock.tick(storyFormatEditDebounceMs - 1);
        h.edit({ format: "SugarCube", formatVersion: "2.36" });
        fakeClock.tick(storyFormatEditDebounceMs - 1);
        h.edit({ format: "SugarCube", formatVersion: "2.36.1" });
        fakeClock.tick(storyFormatEditDebounceMs);

        expect(h.announced).to.eql([
            { format: "SugarCube", formatVersion: "2.36.1" },
        ]);
        expect(h.reindexes).to.equal(1);
    });

    it("should do nothing when an edit burst ends on the format that was already announced", () => {
        const h = harness();
        h.edit({ format: "SugarCube", formatVersion: "2.36.1" });
        fakeClock.tick(storyFormatEditDebounceMs);
        h.announced = [];
        h.reindexes = 0;

        h.edit({ format: "SugarCube", formatVersion: "2.36" });
        fakeClock.tick(storyFormatEditDebounceMs - 1);
        h.edit({ format: "SugarCube", formatVersion: "2.36.1" });
        fakeClock.tick(storyFormatEditDebounceMs);

        expect(h.announced).to.be.empty;
        expect(h.reindexes).to.equal(0);
    });

    it("should not re-announce when an edit only changes the format name's case", () => {
        const h = harness();
        h.edit({ format: "Sugarcube", formatVersion: "2.36.1" });
        fakeClock.tick(storyFormatEditDebounceMs);
        h.announced = [];
        h.reindexes = 0;

        h.edit({ format: "SugarCube", formatVersion: "2.36.1" });
        fakeClock.tick(storyFormatEditDebounceMs);

        expect(h.announced).to.be.empty;
        expect(h.reindexes).to.equal(0);
    });

    it("should announce a format found during a workspace index at once", () => {
        const h = harness();

        h.announcer.announceNow({ format: "Chapbook", formatVersion: "2.2.0" });

        expect(h.announced).to.eql([
            { format: "Chapbook", formatVersion: "2.2.0" },
        ]);
        expect(h.reindexes).to.equal(0);
    });

    it("should not re-announce after an edit burst ends on a format a workspace index announced", () => {
        const h = harness();
        h.edit({ format: "Chapbook", formatVersion: "2.2.0" });
        h.announcer.announceNow({ format: "Chapbook", formatVersion: "2.2.0" });
        h.announced = [];

        fakeClock.tick(storyFormatEditDebounceMs);

        expect(h.announced).to.be.empty;
        expect(h.reindexes).to.equal(0);
    });

    describe("Missing Formats", () => {
        const sugarCube = { format: "SugarCube", formatVersion: "2.36.1" };
        const chapbook = { format: "Chapbook", formatVersion: "2.2.0" };
        /** A harness that's already announced SugarCube. */
        const announced = () => {
            const h = harness();
            h.current = sugarCube;
            h.announcer.announceNow(sugarCube);
            h.announced = [];
            return h;
        };

        it("should reindex once without announcing when the same format returns after the debounce", () => {
            const h = announced();

            h.edit(undefined);
            fakeClock.tick(storyFormatEditDebounceMs);
            h.edit(sugarCube);
            fakeClock.runAll();

            expect(h.announced).to.be.empty;
            expect(h.reindexes).to.equal(1);
        });

        it("should do nothing when the same format returns within the debounce", () => {
            const h = announced();

            h.edit(undefined);
            fakeClock.tick(storyFormatEditDebounceMs - 1);
            h.edit(sugarCube);
            fakeClock.runAll();

            expect(h.announced).to.be.empty;
            expect(h.reindexes).to.equal(0);
        });

        it("should measure from when the format first went missing", () => {
            const h = announced();

            h.edit(undefined);
            fakeClock.tick(storyFormatEditDebounceMs - 1);
            h.edit(undefined);
            fakeClock.tick(1);
            h.edit(sugarCube);
            fakeClock.runAll();

            expect(h.reindexes).to.equal(1);
        });

        it("should reindex once when the returning format is typed with pauses shorter than the debounce", () => {
            const h = announced();

            h.edit(undefined);
            fakeClock.tick(storyFormatEditDebounceMs);
            h.edit({ format: "S", formatVersion: "2.36.1" });
            fakeClock.tick(storyFormatEditDebounceMs - 1);
            h.edit(undefined);
            fakeClock.tick(storyFormatEditDebounceMs - 1);
            h.edit(sugarCube);
            fakeClock.runAll();

            expect(h.announced).to.be.empty;
            expect(h.reindexes).to.equal(1);
        });

        it("should announce once and reindex once when a different format returns", () => {
            const h = announced();

            h.edit(undefined);
            fakeClock.tick(storyFormatEditDebounceMs);
            h.edit(chapbook);
            fakeClock.runAll();

            expect(h.announced).to.eql([chapbook]);
            expect(h.reindexes).to.equal(1);
        });

        it("should not reindex again when a workspace index finds the format before the debounce ends", () => {
            const h = announced();

            h.edit(undefined);
            fakeClock.tick(storyFormatEditDebounceMs);
            h.edit(sugarCube);
            h.announcer.formatUnchangedByIndex();
            fakeClock.runAll();
            // Nor does a later edit that doesn't change the format
            h.edit(sugarCube);
            fakeClock.runAll();

            expect(h.reindexes).to.equal(0);
        });
    });
});
