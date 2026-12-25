import { refuseRename, RenameRefusal } from "./passage-text-parsers/types";

/**
 * Everything the gate needs from the outside world.
 */
export interface FirstIndexGateDeps {
    /** Is a workspace index requested or running? */
    isWorkspaceIndexPending(): boolean;
    /** Re-publish diagnostics for open Twee documents and all script files. */
    refreshDiagnostics(): Promise<void>;
}

/**
 * Holds diagnostics and refuses renames at startup, when the index has only the
 * files that are open.
 *
 * Diagnostics are released once the first workspace index is swapped in or
 * fails, so that authors aren't left with none. Renames are refused until one
 * succeeds, since a rename that misses files does lasting damage.
 */
export class FirstIndexGate {
    private holdingDiagnostics = true;
    private hasIndex = false; // Whether any workspace index has succeeded

    constructor(private readonly deps: FirstIndexGateDeps) {}

    isHoldingDiagnostics(): boolean {
        return this.holdingDiagnostics;
    }

    /**
     * Get the reason to refuse any rename for now, if there is one.
     */
    getRenameRefusal(): RenameRefusal | undefined {
        if (this.hasIndex) return undefined;
        // If diagnostics are held, no index has failed yet
        if (this.holdingDiagnostics || this.deps.isWorkspaceIndexPending()) {
            return refuseRename(
                "Still indexing the project. Try again in a moment.",
            );
        }
        return refuseRename(
            "The project couldn't be indexed so nothing can be renamed. Run the Reindex Project command to try again.",
        );
    }

    /**
     * A workspace index replaced the live index's contents.
     */
    indexReplaced(): void {
        this.hasIndex = true;
        this.releaseDiagnostics();
    }

    /**
     * A workspace index finished, even if it failed.
     */
    indexingComplete(): void {
        this.releaseDiagnostics();
    }

    private releaseDiagnostics(): void {
        if (!this.holdingDiagnostics) return;
        this.holdingDiagnostics = false;
        void this.deps.refreshDiagnostics();
    }
}
