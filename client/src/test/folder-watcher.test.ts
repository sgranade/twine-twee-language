import "mocha";
import { expect } from "chai";
import type * as vscode from "vscode";
import { URI } from "vscode-uri";

import { FileType } from "../workspace-provider";
import * as uut from "../folder-watcher";

type Listener = (uri: vscode.Uri) => unknown;

/** Build a filtered watcher over a fake disk and record the events it forwards. */
function build(disk: Record<string, FileType>) {
    const listeners: Record<"create" | "delete", Listener[]> = {
        create: [],
        delete: [],
    };
    const listen =
        (event: "create" | "delete"): vscode.Event<vscode.Uri> =>
        (listener, thisArgs) => {
            listeners[event].push((uri) => listener.call(thisArgs, uri));
            return { dispose: () => {} };
        };
    let disposed = false;
    const watcher = uut.watchFoldersAndDeletions(
        {
            ignoreCreateEvents: false,
            ignoreChangeEvents: true,
            ignoreDeleteEvents: false,
            onDidCreate: listen("create"),
            onDidChange: () => ({ dispose: () => {} }),
            onDidDelete: listen("delete"),
            dispose: () => (disposed = true),
        },
        async (uri) => {
            const type = disk[uri.path];
            if (type === undefined) throw new Error("FileNotFound");
            return { type };
        },
    );
    const forwarded: string[] = [];
    watcher.onDidCreate((uri) => forwarded.push(`create:${uri.path}`));
    watcher.onDidDelete((uri) => forwarded.push(`delete:${uri.path}`));
    return {
        watcher,
        forwarded,
        isDisposed: () => disposed,
        fire: (event: "create" | "delete", path: string) =>
            Promise.all(listeners[event].map((l) => l(URI.file(path)))),
    };
}

describe("Folder Watcher", () => {
    it("should forward created folders, including linked ones, but not files", async () => {
        const { fire, forwarded } = build({
            "/a": FileType.Directory,
            "/link": FileType.Directory | FileType.SymbolicLink,
            "/picture.png": FileType.File,
        });

        await fire("create", "/a");
        await fire("create", "/link");
        await fire("create", "/picture.png");

        expect(forwarded).to.eql(["create:/a", "create:/link"]);
    });

    it("should ignore a created path that's gone before it can be checked", async () => {
        const { fire, forwarded } = build({});

        await fire("create", "/gone");

        expect(forwarded).to.eql([]);
    });

    it("should forward every deletion", async () => {
        const { fire, forwarded } = build({});

        await fire("delete", "/a");
        await fire("delete", "/b.tw");

        expect(forwarded).to.eql(["delete:/a", "delete:/b.tw"]);
    });

    it("should dispose of the watcher it filters", () => {
        const { watcher, isDisposed } = build({});

        watcher.dispose();

        expect(isDisposed()).to.be.true;
    });
});
