import "mocha";
import { expect } from "chai";
import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import type * as vscode from "vscode";

import * as uut from "../sc2-enter-rules";

/** VS Code's enum, by the names that language configurations use. */
const indentAction = {
    None: "none",
    Indent: "indent",
    IndentOutdent: "indentOutdent",
    Outdent: "outdent",
} as unknown as typeof vscode.IndentAction;

describe("SugarCube 2 Enter Rules", () => {
    it("should match the language configuration's when no macros are known", () => {
        const file = path.resolve(
            import.meta.dirname,
            "../../../syntaxes/twee3.sugarcube-2.language-configuration.json",
        );
        // The file has comments and trailing commas, which this allows
        const { config, error } = ts.parseConfigFileTextToJson(
            file,
            fs.readFileSync(file, "utf8"),
        );
        expect(error).to.be.undefined;

        const result = uut.sc2EnterRules([], indentAction);

        expect(result).to.eql(
            config.onEnterRules.map(
                (rule: {
                    beforeText: string;
                    afterText: string;
                    action: { indent: string };
                }) => ({
                    beforeText: new RegExp(rule.beforeText),
                    afterText: new RegExp(rule.afterText),
                    action: { indentAction: rule.action.indent },
                }),
            ),
        );
    });
});
