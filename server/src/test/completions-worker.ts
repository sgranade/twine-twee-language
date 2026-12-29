// Runs generateCompletions in a worker thread for each request it's sent, so a
// test can terminate a call that never returns.
import { parentPort } from "node:worker_threads";
import { Position } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { generateCompletions } from "../completions";
import { Index, Passage } from "../project-index";

export interface CompletionsRequest {
    uri: string;
    text: string;
    position: Position;
    passages: Passage[];
}

parentPort?.on(
    "message",
    async ({ uri, text, position, passages }: CompletionsRequest) => {
        const index = new Index();
        index.setPassages(uri, passages);
        const result = await generateCompletions(
            TextDocument.create(uri, "", 0, text),
            position,
            index,
            true,
        );
        parentPort?.postMessage(result ?? null);
    },
);
