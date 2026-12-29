import "mocha";
import { expect } from "chai";

import { Story } from "../../build/types";
import * as uut from "../../build/story-loader";

describe("Twee Story File Loader", () => {
    describe("Support for loading file types", () => {
        const exts = [
            "tw",
            "twee",
            "css",
            "js",
            "otf",
            "ttf",
            "woff",
            "woff2",
            "gif",
            "jpeg",
            "jpg",
            "png",
            "svg",
            "tif",
            "tiff",
            "webp",
            "aac",
            "flac",
            "m4a",
            "mp3",
            "oga",
            "ogg",
            "opus",
            "wav",
            "wave",
            "weba",
            "mp4",
            "ogv",
            "webm",
            "vtt",
        ];

        for (const ext of exts) {
            it(`should accept .${ext} files`, () => {
                const filename = `test.${ext}`;

                const result = uut.canAddFileToStory(filename);

                expect(result).to.be.true;
            });
        }
    });

    describe("Individual file loading", () => {
        it("should load a twee file", () => {
            const story: Story = { passages: [] };
            const contents = Buffer.from(":: Passage 1 \nP1 contents");
            const filename = "sample.twee";

            uut.addFileToStory(story, filename, contents);
            const result = story.passages;

            expect(result).to.eql([
                {
                    name: "Passage 1",
                    isScript: false,
                    isStylesheet: false,
                    text: "P1 contents",
                },
            ]);
        });

        it("should load a tw file", () => {
            const story: Story = { passages: [] };
            const contents = Buffer.from(":: Passage 1 \nP1 contents");
            const filename = "sample.tw";

            uut.addFileToStory(story, filename, contents);
            const result = story.passages;

            expect(result).to.eql([
                {
                    name: "Passage 1",
                    isScript: false,
                    isStylesheet: false,
                    text: "P1 contents",
                },
            ]);
        });

        it("should load an otf file", () => {
            const story: Story = { passages: [] };
            const contents = Buffer.from("Not really a font");
            const filename = "sample.otf";

            uut.addFileToStory(story, filename, contents);
            const result = story.passages;

            expect(result).to.eql([
                {
                    name: "sample.otf",
                    isScript: false,
                    isStylesheet: true,
                    text: '@font-face {\n\tfont-family: "sample";\n\tsrc: url("data:font/otf;base64,Tm90IHJlYWxseSBhIGZvbnQ=") format("opentype");\n}',
                    tags: ["stylesheet"],
                },
            ]);
        });

        it("should load a ttf file", () => {
            const story: Story = { passages: [] };
            const contents = Buffer.from("Not really a font");
            const filename = "sample.ttf";

            uut.addFileToStory(story, filename, contents);
            const result = story.passages;

            expect(result).to.eql([
                {
                    name: "sample.ttf",
                    isScript: false,
                    isStylesheet: true,
                    text: '@font-face {\n\tfont-family: "sample";\n\tsrc: url("data:font/ttf;base64,Tm90IHJlYWxseSBhIGZvbnQ=") format("truetype");\n}',
                    tags: ["stylesheet"],
                },
            ]);
        });

        it("should load a woff file", () => {
            const story: Story = { passages: [] };
            const contents = Buffer.from("Not really a font");
            const filename = "sample.woff";

            uut.addFileToStory(story, filename, contents);
            const result = story.passages;

            expect(result).to.eql([
                {
                    name: "sample.woff",
                    isScript: false,
                    isStylesheet: true,
                    text: '@font-face {\n\tfont-family: "sample";\n\tsrc: url("data:font/woff;base64,Tm90IHJlYWxseSBhIGZvbnQ=") format("woff");\n}',
                    tags: ["stylesheet"],
                },
            ]);
        });

        it("should load a woff2 file", () => {
            const story: Story = { passages: [] };
            const contents = Buffer.from("Not really a font");
            const filename = "sample.woff2";

            uut.addFileToStory(story, filename, contents);
            const result = story.passages;

            expect(result).to.eql([
                {
                    name: "sample.woff2",
                    isScript: false,
                    isStylesheet: true,
                    text: '@font-face {\n\tfont-family: "sample";\n\tsrc: url("data:font/woff2;base64,Tm90IHJlYWxseSBhIGZvbnQ=") format("woff2");\n}',
                    tags: ["stylesheet"],
                },
            ]);
        });

        // Base64 for "Not really an image", "Not really audio" and so on
        const image = "Tm90IHJlYWxseSBhbiBpbWFnZQ==";
        const audio = "Tm90IHJlYWxseSBhdWRpbw==";
        const video = "Tm90IHJlYWxseSB2aWRlbw==";
        const track = "Tm90IHJlYWxseSBhIHZpZGVvIHRleHQgdHJhY2s=";
        const mediaFiles: [
            ext: string,
            base64: string,
            mediaType: string,
            tag: string,
        ][] = [
            ["gif", image, "image/gif", "Twine.image"],
            ["jpeg", image, "image/jpeg", "Twine.image"],
            ["jpg", image, "image/jpeg", "Twine.image"],
            ["png", image, "image/png", "Twine.image"],
            ["svg", image, "image/svg+xml", "Twine.image"],
            ["tif", image, "image/tiff", "Twine.image"],
            ["tiff", image, "image/tiff", "Twine.image"],
            ["webp", image, "image/webp", "Twine.image"],
            ["aac", audio, "audio/aac", "Twine.audio"],
            ["flac", audio, "audio/flac", "Twine.audio"],
            ["m4a", audio, "audio/mp4", "Twine.audio"],
            ["mp3", audio, "audio/mpeg", "Twine.audio"],
            ["oga", audio, "audio/ogg", "Twine.audio"],
            ["ogg", audio, "audio/ogg", "Twine.audio"],
            ["opus", audio, "audio/ogg", "Twine.audio"],
            ["wav", audio, "audio/wav", "Twine.audio"],
            ["wave", audio, "audio/wav", "Twine.audio"],
            ["weba", audio, "audio/webm", "Twine.audio"],
            ["mp4", video, "video/mp4", "Twine.video"],
            ["ogv", video, "video/ogg", "Twine.video"],
            ["webm", video, "video/webm", "Twine.video"],
            ["vtt", track, "text/vtt", "Twine.vtt"],
        ];
        for (const [ext, base64, mediaType, tag] of mediaFiles) {
            it(`should load .${ext} files as ${tag} passages`, () => {
                const story: Story = { passages: [] };
                const contents = Buffer.from(base64, "base64");

                uut.addFileToStory(story, `sample.${ext}`, contents);
                const result = story.passages;

                expect(result).to.eql([
                    {
                        name: "sample",
                        isScript: false,
                        isStylesheet: false,
                        text: `data:${mediaType};base64,${base64}`,
                        tags: [tag],
                    },
                ]);
            });
        }
    });

    describe("Post-load story validating", () => {
        it("should update the name to be the empty string if it doesn't exist", () => {
            const story: Story = {
                name: undefined,
                passages: [
                    {
                        name: "Start",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                ],
                storyData: {
                    ifid: "62891577-8D8E-496F-B46C-9FF0194C0EAC",
                },
            };

            uut.validateAndCleanStory(story);

            expect(story.name).to.eql("");
        });

        it("should warn on a duplicate passage", () => {
            const story: Story = {
                name: "My Cool-Ass Story",
                passages: [
                    {
                        name: "Start",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                    {
                        name: "P1",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                    {
                        name: "P2",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                    {
                        name: "P1",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                ],
                storyData: {
                    ifid: "62891577-8D8E-496F-B46C-9FF0194C0EAC",
                },
            };

            const result = uut.validateAndCleanStory(story);

            expect(result).to.eql(
                "Passage P1 was duplicated. Only the last one was kept.",
            );
        });

        it("should warn on multiple duplicate passages", () => {
            const story: Story = {
                name: "My Cool-Ass Story",
                passages: [
                    {
                        name: "Start",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                    {
                        name: "P1",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                    {
                        name: "P2",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                    {
                        name: "P1",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                    {
                        name: "P1",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                    {
                        name: "P2",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                ],
                storyData: {
                    ifid: "62891577-8D8E-496F-B46C-9FF0194C0EAC",
                },
            };

            const result = uut.validateAndCleanStory(story);

            expect(result).to.eql(
                "Passages were duplicated, and only the last one was kept: P1 (2 times), P2",
            );
        });

        it("should remove duplicate passages, keeping only the final version", () => {
            const story: Story = {
                name: "My Cool-Ass Story",
                passages: [
                    {
                        name: "Start",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                    {
                        name: "P1",
                        isScript: false,
                        isStylesheet: false,
                        text: "first",
                    },
                    {
                        name: "P2",
                        isScript: false,
                        isStylesheet: false,
                        text: "second",
                    },
                    {
                        name: "P1",
                        isScript: false,
                        isStylesheet: false,
                        text: "third",
                    },
                    {
                        name: "P1",
                        isScript: false,
                        isStylesheet: false,
                        text: "fourth",
                    },
                    {
                        name: "P2",
                        isScript: false,
                        isStylesheet: false,
                        text: "fifth",
                    },
                ],
                storyData: {
                    ifid: "62891577-8D8E-496F-B46C-9FF0194C0EAC",
                },
            };

            uut.validateAndCleanStory(story);
            const result = story.passages;

            expect(result).to.eql([
                {
                    name: "Start",
                    isScript: false,
                    isStylesheet: false,
                    text: "",
                },
                {
                    name: "P1",
                    isScript: false,
                    isStylesheet: false,
                    text: "fourth",
                },
                {
                    name: "P2",
                    isScript: false,
                    isStylesheet: false,
                    text: "fifth",
                },
            ]);
        });

        it("should throw an error if there is no story data", () => {
            const story: Story = {
                name: undefined,
                passages: [],
            };

            let result: Error | undefined;
            try {
                uut.validateAndCleanStory(story);
            } catch (e) {
                result = e as Error;
            }

            expect(result?.message).to.eql("Story has no story data");
        });

        it("should throw an error if the IFID format is wrong", () => {
            const story: Story = {
                name: undefined,
                passages: [],
                storyData: {
                    ifid: "nope!",
                },
            };

            let result: Error | undefined;
            try {
                uut.validateAndCleanStory(story);
            } catch (e) {
                result = e as Error;
            }

            expect(result?.message).to.eql(
                "Story has a badly-formatted IFID value: nope!",
            );
        });

        it("should set the start passage to Start if it isn't set", () => {
            const story: Story = {
                passages: [
                    {
                        name: "Start",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                ],
                storyData: {
                    ifid: "62891577-8D8E-496F-B46C-9FF0194C0EAC",
                    start: undefined,
                },
            };

            uut.validateAndCleanStory(story);

            expect(story.storyData?.start).to.eql("Start");
        });

        it("should set the start passage to Start if it's empty", () => {
            const story: Story = {
                passages: [
                    {
                        name: "Start",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                ],
                storyData: {
                    ifid: "62891577-8D8E-496F-B46C-9FF0194C0EAC",
                    start: "",
                },
            };

            uut.validateAndCleanStory(story);

            expect(story.storyData?.start).to.eql("Start");
        });

        it("should throw an error if the start passage doesn't exist", () => {
            const story: Story = {
                passages: [
                    {
                        name: "NotStart",
                        isScript: false,
                        isStylesheet: false,
                        text: "",
                    },
                ],
                storyData: {
                    ifid: "62891577-8D8E-496F-B46C-9FF0194C0EAC",
                    start: "Start",
                },
            };

            let result: Error | undefined;
            try {
                uut.validateAndCleanStory(story);
            } catch (e) {
                result = e as Error;
            }

            expect(result?.message).to.eql("Starting passage Start not found");
        });

        // Each row is [header of the starting passage, StoryData's start (if
        // any), why the passage can't be used (or undefined if it can)]
        for (const [header, start, reason] of [
            ["Begin [Twine.private]", "Begin", "it's tagged Twine.private"],
            ["Begin [script]", "Begin", "it's a script"],
            ["Begin [stylesheet]", "Begin", "it's a stylesheet"],
            ["StoryTitle", "StoryTitle", "it's a special passage"],
            ["StoryData", "StoryData", "it's a special passage"],
            [
                "Begin [script Twine.private]",
                "Begin",
                "it's tagged Twine.private",
            ],
            ["Start [Twine.private]", undefined, "it's tagged Twine.private"],
            ["Begin [other]", "Begin", undefined],
        ] as [string, string | undefined, string | undefined][]) {
            it(`should ${reason ? "refuse" : "accept"} ${header} as the start passage if start is ${start}`, () => {
                const storyData = JSON.stringify({
                    ifid: "62891577-8D8E-496F-B46C-9FF0194C0EAC",
                    start,
                });
                const story: Story = { passages: [] };
                const text = header === "StoryData" ? "" : `:: ${header}\n\n`;
                uut.addFileToStory(
                    story,
                    "story.twee",
                    Buffer.from(`${text}:: StoryData\n${storyData}`),
                );

                let result: Error | undefined;
                try {
                    uut.validateAndCleanStory(story);
                } catch (e) {
                    result = e as Error;
                }

                const name = header.split(" ")[0];
                expect(result?.message).to.eql(
                    reason &&
                        `Starting passage ${name} can't be used because ${reason}`,
                );
            });
        }
    });
});
