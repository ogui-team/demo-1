/**
 * Patch notes + "new version" modal logic (E15).
 *
 * Pure logic so the modal decision is testable without a DOM. The modal itself
 * is rendered by the UI layer; this module decides *whether* and *what* to show.
 *
 * A player sees the notes once: the first version they have not seen yet. The
 * stored version is `localStorage['lastSeenVersion']`. Notes are displayed when
 * `latestVersion !== lastSeenVersion`, and never re-show after dismissal unless a
 * newer version exists.
 */

export interface PatchNoteEntry {
  readonly version: string;
  readonly date: string;
  readonly title: string;
  readonly bullets: readonly string[];
}

export const PATCH_NOTES: readonly PatchNoteEntry[] = [
  {
    version: '0.3.2',
    date: '2026-12-16',
    title: 'Aurelia Frontier',
    bullets: [
      'Weapon soul kill chronicle and awakened weapon tiers',
      'Aurelia Herald chronicle and escrowed mercenary contracts',
      'Community event DSL with 5 templates, polls and GM panic reset',
      'Glider, factions, guild vault, mythic+ scaling and more',
    ],
  },
];

export const LAST_SEEN_VERSION_KEY = 'lastSeenVersion';

export interface PatchNotesState {
  readonly version: string;
  readonly hasUnseen: boolean;
}

/** The notes that are new since the player last seen version. Empty when none. */
export function unseenPatchNotes(persistedVersion: string | null, latest: string = PATCH_NOTES[0]!.version): readonly PatchNoteEntry[] {
  if (!persistedVersion) return PATCH_NOTES; // first run: show the latest
  if (persistedVersion === latest) return [];
  // Show all entries newer than the persisted one (simple: entries after it).
  const idx = PATCH_NOTES.findIndex((n) => n.version === persistedVersion);
  return idx === -1 ? PATCH_NOTES : PATCH_NOTES.slice(idx + 1);
}

/** The state a UI layer renders: should it open the modal, and with what? */
export function patchNotesState(persistedVersion: string | null, latest: string = PATCH_NOTES[0]!.version): PatchNotesState {
  return { version: latest, hasUnseen: unseenPatchNotes(persistedVersion, latest).length > 0 };
}

/** Record that the player has dismissed/seen up to `latest`. */
export function recordSeenVersion(storage: { get(key: string): string | null; set(key: string, value: string): void }, latest: string = PATCH_NOTES[0]!.version): void {
  storage.set(LAST_SEEN_VERSION_KEY, latest);
}

export function readSeenVersion(storage: { get(key: string): string | null }, latest: string = PATCH_NOTES[0]!.version): string | null {
  const stored = storage.get(LAST_SEEN_VERSION_KEY);
  return stored ?? latest;
}
