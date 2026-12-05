// Runs generateCompletions in a worker thread, so a test can terminate a call
// that never returns.
import { parentPort, workerData } from "node:worker_threads";
import { Position } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";

import { generateCompletions } from "../completions";
import { Index, Passage } from "../project-index";

export interface CompletionsWorkerData {
    uri: string;
    text: string;
    position: Position;
    passages: Passage[];
}

const { uri, text, position, passages } = workerData as CompletionsWorkerData;
const index = new Index();
index.setPassages(uri, passages);
const result = await generateCompletions(
    TextDocument.create(uri, "", 0, text),
    position,
    index,
    true,
);
parentPort?.postMessage(result ?? null);
