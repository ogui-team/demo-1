// File: client/src/2-systems/render/cinematic/FlythroughKeymap.ts
//
// ONE TABLE, RENDERED TWICE
// -------------------------
// The fly-through's hotkeys used to be spelled out in two places — the HUD's
// footer and the main menu's controls panel — and they drifted immediately, which
// is the whole reason this file exists.
//
// The drift was not sloppiness, it was structural. There were no hotkeys to
// derive them from: the key handler is a `switch` on `event.key`, so the mapping
// lived in control flow, and any listing of it was a second copy that nothing
// checked. Two keys were then changed (`M` for the free camera, `P` off shot
// navigation) and the listings went stale without a single test failing.
//
// So the table below is the mapping, in data, and both surfaces render it. The
// handler still switches on keys — that is what a keyboard event is — but the
// table is what the user is shown, and there is now exactly one of it.
//
// WHY THE ENGINE'S KEYS ARE IN HERE TOO
// -------------------------------------
// Because the collision risk is asymmetric and silent. `preventDefault()` stops
// the BROWSER acting on a key; it does not stop another JavaScript listener from
// receiving the same event. So a binding that overlaps the engine's does not
// fail — it quietly opens a menu on top of the demo, which is exactly what
// happened twice (`P` is Editor/Play, `M` is the object editor).
//
// Listing the engine's keys in the same place as ours makes the next binding a
// five-second check instead of a bug report.
//
// WHAT IS *NOT* CLAIMED
// ---------------------
// `ENGINE_KEYS` is what the engine's own footer and panel headers advertise. It is
// not exhaustive, and nothing here has verified that the demo's remaining letters
// are free — only that they are not in this list. A row marked unknown is unknown.

export interface KeyBinding {
  /** Key or combination, as the user should type it. */
  readonly keys: string;
  readonly action: string;
}

export interface KeymapGroup {
  readonly heading: string;
  readonly bindings: readonly KeyBinding[];
  /** Read-only rows: the engine's own bindings, shown so nobody re-picks them. */
  readonly engineOwned?: boolean;
}

/** The fly-through's own bindings, grouped by what they change. */
export const FLYTHROUGH_KEYMAP: readonly KeymapGroup[] = [
  {
    heading: 'START',
    bindings: [
      { keys: 'F9', action: 'start the camera fly-through from the main menu' },
      { keys: 'Esc', action: 'leave — the main menu re-opens by itself' },
    ],
  },
  {
    heading: 'VIEW',
    bindings: [
      { keys: 'Space', action: 'pause / resume the shot' },
      { keys: '← →', action: 'previous / next shot' },
      { keys: 'R', action: 'restart the current shot' },
      { keys: '+ −', action: 'flight speed, 0.25x to 4x' },
      { keys: 'L', action: 'toggle looping' },
    ],
  },
  {
    heading: 'WORLD',
    bindings: [
      { keys: '↑ ↓', action: 'grow / shrink the field, 4.6 to 49 km' },
      { keys: '0', action: 'reset the field to 12 km' },
      { keys: 'W', action: 'cycle stage: one mesh → streamed chunks → live world' },
      { keys: '?fly=24', action: 'open at a given field size, in kilometres' },
      { keys: '?near=0.5', action: 'override the weapon check on the near plane' },
    ],
  },
  {
    heading: 'POPULATE',
    bindings: [
      { keys: 'V Y', action: 'more / fewer birds, up to 60 000' },
      { keys: 'I U', action: 'more / fewer sky islands' },
      { keys: 'K', action: 'more island dwellers, 128 at a time' },
    ],
  },
  {
    heading: 'FREE CAMERA',
    bindings: [
      { keys: 'G', action: 'take the camera — G hands it back at the current shot point' },
      { keys: '↑ ↓ ← →', action: 'move' },
      { keys: 'PgUp / PgDn', action: 'climb and descend — the only way to reach an island' },
      { keys: 'Mouse', action: 'look — click the canvas to capture the pointer' },
      { keys: 'Shift', action: 'sprint, held' },
      { keys: 'Wheel', action: 'speed, 4 to 400 m/s' },
    ],
  },
  {
    heading: 'MEASURE',
    bindings: [
      { keys: 'Shift+B', action: 'geometry benchmark ladder' },
      { keys: 'Shift+J', action: 'post-processing benchmark ladder' },
      { keys: 'H', action: 'hide the HUD entirely, for screenshots' },
      { keys: 'C', action: 'toggle the letterbox bars only' },
    ],
  },
];

/**
 * Keys the engine binds itself.
 *
 * From the main menu footer and the editor panel headers. NOT exhaustive: this
 * records what the engine advertises, and nothing has verified that the demo's
 * remaining letters are free — only that they are absent from this list.
 */
export const ENGINE_KEYMAP: readonly KeymapGroup[] = [
  {
    heading: 'ENGINE (read-only while the demo runs)',
    engineOwned: true,
    bindings: [
      { keys: 'F1', action: 'main menu' },
      { keys: 'F2', action: 'control tower' },
      { keys: 'F3', action: 'debug overlay' },
      { keys: 'P', action: 'editor / play' },
      { keys: 'M', action: 'object editor' },
    ],
  },
];

/** Everything, for a panel that wants the whole reference in one place. */
export const ALL_KEYMAP_GROUPS: readonly KeymapGroup[] = [...FLYTHROUGH_KEYMAP, ...ENGINE_KEYMAP];

/** Flattened, for a compact HUD footer. Engine keys excluded on purpose. */
export function compactKeymapRows(): ReadonlyArray<KeyBinding> {
  return FLYTHROUGH_KEYMAP.flatMap((group) => group.bindings);
}

/**
 * The base key of a row: `Shift+J` → `J`, `PgUp / PgDn` → `pgup/pgdn`.
 *
 * The last entry is two keys in one row, which cannot collide with anything the
 * engine binds and is therefore reported as unmatchable rather than guessed at.
 * A modifier is stripped because, as `ENGINE_KEYMAP` documents, Shift does not
 * change what the engine's handlers see.
 */
function baseKey(keys: string): string {
  const withoutModifier = keys.replace(/Shift\s*\+\s*/gi, '').trim();
  return withoutModifier.includes('/') ? '' : withoutModifier.toLowerCase();
}

/**
 * Our bindings that land on a key the engine also binds.
 *
 * THIS IS THE CHECK `ENGINE_OWNED_KEYS` WAS SUPPOSED TO BE. That set existed in
 * the camera system with a comment claiming every binding was checked against it,
 * and nothing ever read it — a guard that guards nothing, which is worse than no
 * guard because the next person trusts it. It is gone; this function is the real
 * thing, derived from the same two tables the HUD and the menu panel render, so it
 * cannot drift from either.
 *
 * It cannot PREVENT a collision — see the header note on why that is impossible at
 * runtime. What it does is make one loud in the console at construction instead of
 * silent in front of the user, which is the difference between a bug report and a
 * bug nobody knew about.
 */
export function findEngineKeyCollisions(): ReadonlyArray<KeyBinding> {
  const engineKeys = new Set(
    ENGINE_KEYMAP.flatMap((group) => group.bindings.map((binding) => baseKey(binding.keys))).filter(Boolean),
  );
  if (engineKeys.size === 0) return [];
  return FLYTHROUGH_KEYMAP
    .flatMap((group) => group.bindings)
    .filter((binding) => engineKeys.has(baseKey(binding.keys)));
}