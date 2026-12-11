/**
 * SugarCube audio IDs: the tracks, groups and playlists a project defines
 * with the audio macros or `SimpleAudio`, and refers to by ID.
 */

import { ScriptOccurrenceRole } from "../../js-parser";
import { OSugarCubeSymbolKind } from "./types";

/**
 * Kind of audio ID.
 */
export type AudioIdKind = "track" | "group" | "playlist";

/**
 * Kind of audio ID an audio selector holds.
 */
export type SelectorIdKind = Exclude<AudioIdKind, "playlist">;

/**
 * An audio ID in a selector w/its offset in the selector.
 */
export interface SelectorId {
    id: string;
    kind: SelectorIdKind;
    at: number;
}

/**
 * Symbol kind of each kind of audio ID.
 */
export const audioIdSymbolKinds: Readonly<Record<AudioIdKind, number>> = {
    track: OSugarCubeSymbolKind.AudioTrack,
    group: OSugarCubeSymbolKind.AudioGroup,
    playlist: OSugarCubeSymbolKind.Playlist,
};

/**
 * Get the kind of audio ID a symbol kind is.
 *
 * @param symbolKind Symbol kind.
 * @returns The kind of audio ID, or undefined if the symbol isn't one.
 */
export function audioIdKindOf(symbolKind: number): AudioIdKind | undefined {
    return (Object.keys(audioIdSymbolKinds) as AudioIdKind[]).find(
        (kind) => audioIdSymbolKinds[kind] === symbolKind,
    );
}

/**
 * Description of each kind of audio ID, and of its ID rules.
 */
export const audioIdDescriptions: Readonly<
    Record<AudioIdKind, { name: string; rules: string }>
> = {
    track: {
        name: "audio track",
        rules: "a track ID has no colons or whitespace",
    },
    group: {
        name: "audio group",
        rules: "a group ID starts with `:`, has no other colons or whitespace, and isn't one SugarCube reserves",
    },
    playlist: {
        name: "playlist",
        rules: "a playlist ID has no colons or whitespace",
    },
};

/**
 * Script occurrence role of an audio ID that script code defines for each
 * kind of audio ID.
 */
export const audioIdDefinitionRoles: Readonly<
    Record<AudioIdKind, ScriptOccurrenceRole>
> = {
    track: "audio-track-definition",
    group: "audio-group-definition",
    playlist: "playlist-definition",
};

/**
 * Script occurrence role of an audio ID in a selector for each kind of ID a
 * selector holds.
 */
export const audioSelectorRoles: Readonly<
    Record<SelectorIdKind, ScriptOccurrenceRole>
> = {
    track: "audio-track-reference",
    group: "audio-group-reference",
};

/**
 * The symbol each audio script occurrence role stands for & whether the
 * occurrence defines it.
 */
export const audioRoleSymbols: Partial<
    Record<ScriptOccurrenceRole, { kind: number; defines: boolean }>
> = Object.fromEntries([
    ...(Object.keys(audioIdDefinitionRoles) as AudioIdKind[]).map((kind) => [
        audioIdDefinitionRoles[kind],
        { kind: audioIdSymbolKinds[kind], defines: true },
    ]),
    ...(Object.keys(audioSelectorRoles) as SelectorIdKind[]).map((kind) => [
        audioSelectorRoles[kind],
        { kind: audioIdSymbolKinds[kind], defines: false },
    ]),
]);

/**
 * What a macro argument holds: an audio ID it defines or refers to, or an
 * audio selector whose IDs it refers to.
 */
export type AudioArgument =
    { kind: AudioIdKind; defines: boolean } | { kind: "selector" };

// What each audio macro's first argument holds. SugarCube's audio macros
// take an ID or selector only as their first argument: the later ones are
// sources, actions or options.
const audioFirstArguments: Readonly<Record<string, AudioArgument>> = {
    cacheaudio: { kind: "track", defines: true },
    createaudiogroup: { kind: "group", defines: true },
    createplaylist: { kind: "playlist", defines: true },
    track: { kind: "track", defines: false },
    playlist: { kind: "playlist", defines: false },
    removeplaylist: { kind: "playlist", defines: false },
    removeaudiogroup: { kind: "group", defines: false },
    audio: { kind: "selector" },
};

/**
 * Get what a macro's first argument holds if it's an audio ID or selector.
 *
 * @param macroName Macro's name.
 * @returns What the argument holds, or undefined if it's not audio.
 */
export function audioFirstArgument(
    macroName: string,
): AudioArgument | undefined {
    return Object.hasOwn(audioFirstArguments, macroName)
        ? audioFirstArguments[macroName]
        : undefined;
}

/**
 * Does a macro argument define the audio ID it holds?
 *
 * @param argument What the argument holds.
 * @returns True if it defines an ID.
 */
export function definesAudioId(argument: AudioArgument): boolean {
    return argument.kind !== "selector" && argument.defines;
}

/**
 * Trim an ID in the same way SugarCube does before using it.
 *
 * @param text Text of the ID.
 * @returns The trimmed ID and its offset in the text.
 */
export function trimAudioId(text: string): { id: string; at: number } {
    return { id: text.trim(), at: text.length - text.trimStart().length };
}

/**
 * Group IDs SugarCube reserves. A selector can name them, but nothing
 * defines them.
 */
export const reservedAudioGroups: readonly string[] = [
    ":all",
    ":looped",
    ":muted",
    ":paused",
    ":playing",
    ":stopped",
    ":not",
];

/**
 * Is an ID one SugarCube takes for a kind of audio ID?
 *
 * @param kind Kind of audio ID.
 * @param id ID to check.
 * @returns True if SugarCube would take the ID.
 */
export function isAudioId(kind: AudioIdKind, id: string): boolean {
    // A track or playlist ID has no colons or whitespace. A group ID starts
    // with `:`, has no other colon or whitespace, and isn't reserved. An
    // empty ID is refused since no selector can name it.
    if (kind !== "group") return /^[^:\s]+$/.test(id);
    return /^:[^:\s]+$/.test(id) && !reservedAudioGroups.includes(id);
}

/**
 * Find the IDs an audio selector names: whitespace-separated track and group
 * IDs, where group IDs can be written together (`:ui:sfx`), and the IDs
 * inside `:not(…)`. Reserved groups aren't included.
 *
 * @param selector The selector.
 * @returns Each ID w/its kind and offset in the selector.
 */
export function audioSelectorIds(selector: string): SelectorId[] {
    const ids: SelectorId[] = [];
    // This is SugarCube's own selector tokenizer
    for (const m of selector.matchAll(/:?[^\s:()]+/g)) {
        if (reservedAudioGroups.includes(m[0])) continue;
        ids.push({
            id: m[0],
            kind: m[0].startsWith(":") ? "group" : "track",
            at: m.index,
        });
    }
    return ids;
}
