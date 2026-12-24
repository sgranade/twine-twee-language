import "mocha";
import { expect } from "chai";
import { TextDocument } from "vscode-languageserver-textdocument";

import {
    allMacros,
    removeCustomMacroDocument,
} from "../passage-text-parsers/sugarcube/macros";

import * as uut from "../macro-config-loader";

const uri = "file:///m.twee-config.json";
const yamlUri = "file:///m.twee-config.yml";
const goodJson = '{"sugarcube-2": {"macros": {"m": {}}}}';

function build() {
    const files = new Map<string, string>();
    /** Messages in the diagnostics last sent for each file. */
    const shown = new Map<string, string[]>();
    const errors: string[] = [];
    /** Custom macros' names each time we're told the macros changed. */
    const reported: string[][] = [];
    const search = { find: async () => [...files.keys()] };
    const loader = new uut.MacroConfigLoader({
        findMacroConfigs: () => search.find(),
        readFile: async (fileUri, langId) => {
            const text = files.get(fileUri);
            if (text === "unreadable") throw new Error("boom");
            return text === undefined
                ? undefined
                : TextDocument.create(fileUri, langId, 1, text);
        },
        sendDiagnostics: (fileUri, diagnostics) =>
            void shown.set(
                fileUri,
                diagnostics.map((d) => String(d.message)),
            ),
        macrosChanged: () =>
            void reported.push(
                ["m", "y"].filter((name) => name in allMacros()),
            ),
        logError: (message) => void errors.push(message),
    });
    return { loader, files, shown, errors, reported, search };
}

describe("Macro Config Loader", () => {
    // Custom macros are global
    afterEach(() => {
        removeCustomMacroDocument(uri);
        removeCustomMacroDocument(yamlUri);
    });

    it("should load macros from JSON and YAML", async () => {
        const { loader, files } = build();
        files.set(uri, goodJson);
        files.set(yamlUri, "sugarcube-2:\n  macros:\n    y: {}\n");

        await loader.update([uri, yamlUri]);

        expect(allMacros()).to.include.keys("m", "y");
    });

    it("should keep a broken config's macros and show its error until it's fixed", async () => {
        const { loader, files, shown } = build();
        files.set(uri, goodJson);
        await loader.update([uri]);

        files.set(uri, "{");
        await loader.update([uri]);
        expect(allMacros()).to.include.keys("m");
        expect(shown.get(uri)).to.have.length(1);
        expect(shown.get(uri)![0]).to.include(
            "Problems with the configuration file",
        );

        files.set(uri, goodJson);
        await loader.update([uri]);
        expect(shown.get(uri)).to.eql([]);
    });

    it("should remove a deleted config's macros and error", async () => {
        const { loader, files, shown } = build();
        files.set(uri, goodJson);
        await loader.update([uri]);
        files.set(uri, "{");
        await loader.update([uri]);

        await loader.update([], [uri]);

        expect(allMacros()).not.to.include.keys("m");
        expect(shown.get(uri)).to.eql([]);
    });

    it("should keep a config's macros if it can't be read", async () => {
        const { loader, files } = build();
        files.set(uri, goodJson);
        await loader.update([uri]);

        files.delete(uri);
        await loader.update([uri]);

        expect(allMacros()).to.include.keys("m");
    });

    it("should load the other configs and report the macros once if one fails to load", async () => {
        const { loader, files, errors, reported } = build();
        files.set(uri, "unreadable");
        files.set(yamlUri, "sugarcube-2:\n  macros:\n    y: {}\n");

        await loader.update([uri, yamlUri]);

        expect(errors).to.eql([`Couldn't load ${uri}: Error: boom`]);
        expect(reported).to.eql([["y"]]);
    });

    describe("Loading Every Config", () => {
        const yaml = "sugarcube-2:\n  macros:\n    y: {}\n";

        it("should drop configs that no longer exist along with their errors", async () => {
            const { loader, files, shown, reported } = build();
            files.set(uri, "{"); // Never parses, so has no macros
            files.set(yamlUri, yaml);
            await loader.loadAll();
            expect(shown.get(uri)).to.have.length(1);
            expect(reported).to.eql([["y"]]);

            files.delete(uri);
            await loader.loadAll();
            expect(shown.get(uri)).to.eql([]);
            expect(loader.getKnownUris()).to.eql([yamlUri]);

            files.delete(yamlUri);
            await loader.loadAll();
            expect(allMacros()).not.to.include.keys("y");
            expect(reported).to.eql([["y"], ["y"], []]);
        });

        it("should drop nothing if the search fails", async () => {
            const { loader, files, errors, reported, search } = build();
            files.set(uri, goodJson);
            await loader.loadAll();

            search.find = async () => {
                throw new Error("boom");
            };
            const loaded = await loader.loadAll();

            expect(loaded).to.be.false;
            expect(allMacros()).to.include.keys("m");
            expect(errors).to.have.length(1);
            expect(reported).to.have.length(1);
        });

        it("should keep a config that's created while the search is running", async () => {
            const { loader, files, search } = build();
            search.find = async () => {
                files.set(uri, goodJson);
                void loader.update([uri]);
                await Promise.resolve();
                return []; // The search missed it
            };

            await loader.loadAll();
            await loader.update([]);

            expect(allMacros()).to.include.keys("m");
        });
    });
});
