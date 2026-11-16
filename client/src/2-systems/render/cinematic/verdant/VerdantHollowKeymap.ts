// File: client/src/2-systems/render/cinematic/verdant/VerdantHollowKeymap.ts
//
// ONE TABLE, RENDERED TWICE
// -------------------------
// The same arrangement as `FlythroughKeymap`: the bindings are data, the HUD
// renders them, and the collision check reads them. A key written in a `switch`
// and again in a footer is a key that drifts the first time somebody rebinds it.
//
// THE ENGINE'S KEYS ARE IMPORTED, NOT REWRITTEN
// ---------------------------------------------
// `ENGINE_KEYMAP` already lists what the engine binds itself. Copying those five
// rows into this file would create a second owner of the same fact, and the
// second owner is exactly what the fly-through's header warns about. So this
// module imports the list and adds only its own rows.

import {
  ENGINE_KEYMAP,
  type KeyBinding,
  type KeymapGroup,
} from '../FlythroughKeymap';

/** The hollow's bindings, grouped by what they change. */
export const VERDANT_KEYMAP: ReadonlyArray<KeymapGroup> = [
  {
    heading: 'START',
    bindings: [
      { keys: 'F10', action: 'start the hollow from the main menu' },
      { keys: 'Esc', action: 'leave — the main menu re-opens by itself' },
    ],
  },
  {
    heading: 'WALK',
    bindings: [
      { keys: 'WASD', action: 'walk · mouse look · Shift run' },
      { keys: 'C', action: 'first / third person' },
      { keys: 'Space', action: 'pause / resume' },
      { keys: '+ −', action: 'walk speed' },
    ],
  },
  {
    heading: 'FREE CAMERA',
    bindings: [
      { keys: 'V', action: 'toggle free camera (pointer lock)' },
      { keys: 'WASD', action: 'move · Q/E down/up · Shift boost' },
    ],
  },
  {
    heading: 'POPULATION',
    bindings: [
      { keys: '[  ]', action: 'step down / up the population ladder' },
      { keys: '0', action: 'reset to old growth' },
      { keys: '?verdant=trees,leaves,ferns', action: 'open at a given population' },
    ],
  },
  {
    heading: 'MEASURE',
    bindings: [
      { keys: 'B', action: 'benchmark ladder — GPU time per rung' },
      { keys: 'H', action: 'hide the HUD entirely, for screenshots' },
    ],
  },
];

/** Everything, for a panel that wants the whole reference in one place. */
export const ALL_VERDANT_KEYMAP_GROUPS: ReadonlyArray<KeymapGroup> = [
  ...VERDANT_KEYMAP,
  ...ENGINE_KEYMAP,
];

/** Flattened, for the compact HUD footer. Engine keys excluded on purpose. */
export function compactVerdantKeymapRows(): ReadonlyArray<KeyBinding> {
  return VERDANT_KEYMAP.flatMap((group) => group.bindings);
}

/** The base key of a binding, with a modifier stripped. */
function baseKey(keys: string): string {
  const withoutModifier = keys.replace(/Shift\s*\+\s*/gi, '').trim();
  return withoutModifier.includes('/') ? '' : withoutModifier.toLowerCase();
}

/**
 * The hollow's bindings that land on a key the engine also binds.
 *
 * A collision cannot be prevented at runtime (`preventDefault` does not stop
 * another listener), so it is made loud at construction instead — a console line
 * is the difference between a bug report and a bug nobody knew about.
 */
export function findVerdantKeyCollisions(): ReadonlyArray<KeyBinding> {
  const engineKeys = new Set(
    ENGINE_KEYMAP.flatMap((group) => group.bindings.map((binding) => baseKey(binding.keys))).filter(Boolean),
  );
  if (engineKeys.size === 0) return [];
  return VERDANT_KEYMAP
    .flatMap((group) => group.bindings)
    .filter((binding) => engineKeys.has(baseKey(binding.keys)));
}