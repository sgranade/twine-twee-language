import "mocha";
import { expect } from "chai";
import { Diagnostic } from "vscode-languageserver";

import { DiagnosticCodes } from "@tt3/shared";
import { rethrowException } from "../exceptions";
import { updateProjectIndex } from "../indexer";
import { ParseLevel } from "../parser-types";
import { Index } from "../project-index";

import { buildDocument } from "./builders";
import * as uut from "../script-diagnostics-publisher";

const uri = "file:///s.js";
const broken = "engine.extend('abc', () => {});";
const fixed = "engine.extend('1.0.0', () => {});";

function harness(format = "Chapbook", formatVersion = "2.0.0") {
    const h = {
        index: new Index(),
        held: false,
        published: [] as { uri: string; diagnostics: Diagnostic[] }[],
        publisher: undefined as unknown as uut.ScriptDiagnosticsPublisher,
        indexFile(content: string, fileUri = uri) {
            h.publisher.indexScriptFile(
                buildDocument({
                    uri: fileUri,
                    languageId: "javascript",
                    content,
                }),
                "story-script",
            );
        },
        indexTwee(content: string) {
            updateProjectIndex(
                buildDocument({ uri: "file:///t.tw", content }),
                ParseLevel.Full,
                h.index,
            );
        },
        /** The codes last published for each file as shown in an editor. */
        shownCodes() {
            return Object.fromEntries(
                h.published.map((p) => [
                    p.uri,
                    p.diagnostics.map((d) => d.code),
                ]),
            );
        },
    };
    h.index.setStoryData(
        {
            ifid: "x",
            storyFormat: { format, formatVersion },
        },
        "story-data-uri",
    );
    h.publisher = new uut.ScriptDiagnosticsPublisher({
        index: h.index,
        isHeld: () => h.held,
        sendDiagnostics: (uri, diagnostics) =>
            h.published.push({ uri, diagnostics }),
        reportException: rethrowException,
    });
    return h;
}

describe("Script Diagnostics Publisher", () => {
    it("should publish a .js file's diagnostics", () => {
        const h = harness();

        h.indexFile(broken);
        const result = h.published;

        expect(result).to.have.length(1);
        expect(result[0].uri).to.equal(uri);
        expect(result[0].diagnostics).to.have.length(1);
        expect(result[0].diagnostics[0].code).to.equal(
            DiagnosticCodes.ChapbookNonNumericEngineExtensionVersion,
        );
    });

    it("should publish an empty list once a .js file's diagnostics are fixed", () => {
        const h = harness();
        h.indexFile(broken);
        h.published = [];

        h.indexFile(fixed);
        const result = h.published;

        expect(result).to.eql([{ uri, diagnostics: [] }]);
    });

    it("should clear a .js file's diagnostics once when it stops being a script file", () => {
        const h = harness();
        h.indexFile(broken);
        h.published = [];
        h.index.removeDocument(uri);

        h.publisher.clearRemovedScriptDiagnostics();
        h.publisher.clearRemovedScriptDiagnostics();
        const result = h.published;

        expect(result).to.eql([{ uri, diagnostics: [] }]);
    });

    it("should not clear diagnostics for a file that's still a script file", () => {
        const h = harness();
        h.indexFile(broken);
        h.published = [];

        h.publisher.clearRemovedScriptDiagnostics();
        const result = h.published;

        expect(result).to.be.empty;
    });

    it("should publish nothing for a .js file that never had diagnostics", () => {
        const h = harness();

        h.indexFile(fixed);
        const result = h.published;

        expect(result).to.be.empty;
    });

    it("should publish nothing while held, but still index the file", () => {
        const h = harness();
        h.held = true;

        h.indexFile(broken);
        h.publisher.publishAll();
        const whileHeld = [...h.published];
        h.held = false;
        h.publisher.publishAll();
        const afterwards = h.shownCodes();

        expect(whileHeld).to.be.empty;
        expect(afterwards).to.eql({
            [uri]: [DiagnosticCodes.ChapbookNonNumericEngineExtensionVersion],
        });
    });

    describe("SugarCube story macro definitions", () => {
        const otherUri = "file:///other.js";
        const duplicate = DiagnosticCodes.SugarCubeNoMultipleMacroDefinitions;
        const addM = 'Macro.add("m", {});';
        const widgetM = ':: W [widget]\n<<widget "m">><</widget>>\n';
        const sugarCubeHarness = () => harness("SugarCube", "2.37.3");

        it("should report a macro defined in two .js files in both", () => {
            const h = sugarCubeHarness();
            h.indexFile(addM);
            h.indexFile(addM, otherUri);

            h.publisher.publishAll();
            const result = h.shownCodes();

            expect(result).to.eql({
                [uri]: [duplicate],
                [otherUri]: [duplicate],
            });
        });

        it("should report a macro named after a built-in one", () => {
            const h = sugarCubeHarness();

            h.indexFile('Macro.add("print", {});');
            const result = h.shownCodes();

            expect(result).to.eql({
                [uri]: [DiagnosticCodes.SugarCubeNoMacroNamedAfterBuiltIn],
            });
        });

        it("should report and clear a clash as a widget comes and goes", () => {
            const h = sugarCubeHarness();
            h.indexFile(addM);

            h.indexTwee(widgetM);
            h.publisher.publishAll();
            const withWidget = h.shownCodes();
            h.indexTwee(":: W [widget]\n");
            h.publisher.publishAll();
            const withoutWidget = h.shownCodes();

            expect(withWidget).to.eql({ [uri]: [duplicate] });
            expect(withoutWidget).to.eql({ [uri]: [] });
        });

        it("should report and clear an alias's missing target as a widget comes and goes", () => {
            const h = sugarCubeHarness();
            h.indexTwee(":: W [widget]\n");
            h.indexFile('Macro.add("b", "m");');
            const missing = h.shownCodes();

            h.indexTwee(widgetM);
            h.publisher.publishAll();
            const withWidget = h.shownCodes();
            h.indexTwee(":: W [widget]\n");
            h.publisher.publishAll();
            const withoutWidget = h.shownCodes();

            const unknown = { [uri]: [DiagnosticCodes.SugarCubeUnknownMacro] };
            expect(missing).to.eql(unknown);
            expect(withWidget).to.eql({ [uri]: [] });
            expect(withoutWidget).to.eql(unknown);
        });

        it("should keep definition errors in every publish while editing", () => {
            const h = sugarCubeHarness();
            h.indexTwee(widgetM);
            h.indexFile(addM);

            h.indexFile(`\n${addM}`);
            const result = h.published.map((p) =>
                p.diagnostics.map((d) => [d.code, d.range.start.line]),
            );

            expect(result).to.eql([[[duplicate, 0]], [[duplicate, 1]]]);
        });

        it("should publish parse errors and definition errors together", () => {
            const h = sugarCubeHarness();
            h.indexTwee(widgetM);

            h.indexFile(`${addM}\nStory.title;`);
            const result = h.shownCodes();

            expect(result).to.eql({
                [uri]: [DiagnosticCodes.Deprecated, duplicate],
            });
        });

        it("should not re-send unchanged diagnostics", () => {
            const h = sugarCubeHarness();
            h.indexTwee(widgetM);
            h.indexFile(addM);
            h.indexFile("", otherUri);
            h.published = [];

            h.publisher.publishAll();
            h.indexFile(addM);
            const result = h.published;

            expect(result).to.be.empty;
        });

        it("should not report variables that are never set", () => {
            const h = sugarCubeHarness();

            h.indexFile("console.log(State.variables.neverSet);");
            h.publisher.publishAll();
            const result = h.published;

            expect(result).to.be.empty;
        });
    });
});
