/**
 * Every weapon this game ships is a weapon a player can hold, draw and see.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The roster is 42 presets. Each one needs four things to be real, and they
 * live in four different files that agree on nothing: a silhouette class (or it
 * is drawn as a pistol), a row in each item catalog (or a drop is refused), a
 * resolver entry (or the toolbar cannot equip it), and a feel profile (or it
 * borrows a pistol's recoil). Nothing in the tree asserted that a new weapon
 * got all four, and the way each one fails is silent:
 *
 *   - a missing `case` in the silhouette classifier hits its `default` arm,
 *     which is SIDEARM. Eight swords were handguns.
 *   - a missing catalog row makes the server refuse the item and the client
 *     draw a schematic.
 *   - a missing resolver entry returns null, which is a normal answer.
 *
 * This is the doctrine's black-hole classifier and its "unknown key is a
 * normal return value" twin, applied to a roster: a preset that is authored but
 * unreachable is indistinguishable from a feature nobody asked for.
 *
 * WHAT IS ASSERTED, per preset:
 *   1. the grid id resolves to the preset (both catalogs and the toolbar);
 *   2. a server catalog row exists for it, under its own id or a documented
 *      legacy one;
 *   3. a client catalog row exists, likewise;
 *   4. it is NOT drawn as a sidearm unless it actually is one.
 *
 * `debug_fireball` is excluded throughout and named: it is a developer test
 * projectile the physgun and the spell tools cast, not content, and it must
 * never become purchasable by being "complete".
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WEAPON_PRESETS, resolveCombatWeaponKey } from '@shared/contracts';
import {
  resolveWeaponSilhouetteClass,
  WeaponSilhouetteClass,
} from '../../client/src/2-systems/gameplay/game/WeaponViewModelFactory';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

const serverCatalog = read('../../server/src/data/itemCatalog.ts');
const clientCatalog = read('../../client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts');

/** Presets that are not content: a dev projectile, excluded by name on purpose. */
const NOT_CONTENT = new Set(['debug_fireball']);

/**
 * Weapons whose class genuinely IS SIDEARM. Everything else drawing a pistol is
 * the bug, so this list is the assertion, not an escape hatch — a weapon added
 * to it is a weapon someone decided is a sidearm.
 */
const GENUINE_SIDEARMS = new Set(['pistol', 'flareGun', 'revolver', 'machinePistol', 'duelingPistol']);

/**
 * Client catalog ids that are not the preset key verbatim.
 *
 * `rifle` is the one case: the client row is the legacy `weapon_rifle_ar`,
 * which the shared alias table maps to `rifle`. That is the documented
 * mechanism rather than a gap, and it is listed here so the test measures the
 * reachability rather than the spelling.
 */
const CLIENT_ID_OVERRIDES: Readonly<Record<string, string>> = {
  rifle: 'weapon_rifle_ar',
};

const presets = Object.keys(WEAPON_PRESETS);
const contentPresets = presets.filter((key) => !NOT_CONTENT.has(key));

describe('the weapon roster is reachable', () => {
  it('has a roster to check', () => {
    // The guard that keeps the rest meaningful: an empty roster would pass
    // every assertion below by never running.
    expect(presets.length).toBeGreaterThanOrEqual(40);
  });

  it('resolves every preset from its grid id', () => {
    const unresolved = presets.filter((key) => {
      const resolved = resolveCombatWeaponKey(`weapon_${key}`);
      return resolved === null || WEAPON_PRESETS[resolved] === undefined;
    });

    // Per key, not a count: "12 weapons cannot be equipped" is not actionable
    // and `weapon_warScythe` is.
    expect(unresolved.map((key) => `weapon_${key}`)).toEqual([]);
  });

  it('has a server catalog row for every content weapon', () => {
    const missing = contentPresets.filter(
      (key) => !serverCatalog.includes(`id: 'weapon_${key}'`),
    );
    expect(missing.map((key) => `weapon_${key}`)).toEqual([]);
  });

  it('has a client catalog row for every content weapon', () => {
    const missing = contentPresets.filter((key) => {
      const id = CLIENT_ID_OVERRIDES[key] ?? `weapon_${key}`;
      return !clientCatalog.includes(`id: '${id}'`);
    });
    expect(missing.map((key) => `weapon_${CLIENT_ID_OVERRIDES[key] ?? key}`)).toEqual([]);
  });

  it('draws no weapon as a pistol unless it is one', () => {
    // THE ONE THAT MATTERS. The silhouette classifier's `default` arm is
    // SIDEARM, so a missing `case` draws a handgun and says nothing: eight
    // swords, two axes, a halberd, a scythe, a mace, a crossbow and a fire
    // staff were all holding pistols before the classes were added. The check
    // asks which family the weapon resolved to, which is the question the
    // fallback exists to answer silently.
    const drawnAsPistols = presets
      .filter((key) => !GENUINE_SIDEARMS.has(key))
      // Not content, so not this test's business: the dev orb is whatever the
      // physgun's fallback draws, and nobody holds it.
      .filter((key) => !NOT_CONTENT.has(key))
      .filter((key) => resolveWeaponSilhouetteClass(key) === WeaponSilhouetteClass.SIDEARM);

    expect(drawnAsPistols).toEqual([]);
  });

  it('gives the sidearms the sidearm class on purpose', () => {
    // The other half, so the list above cannot become "everything is a pistol"
    // by deleting entries: the four weapons that ARE sidearms must be one.
    for (const key of GENUINE_SIDEARMS) {
      expect(resolveWeaponSilhouetteClass(key), key).toBe(WeaponSilhouetteClass.SIDEARM);
    }
  });

  it('never makes the dev projectile purchasable', () => {
    // `debug_fireball` is excluded from the catalog checks above. This is the
    // assertion that the exclusion is deliberate rather than a hole: it must
    // not acquire a catalog row by accident, or the developer's test orb
    // becomes an item the economy can roll.
    expect(serverCatalog).not.toContain(`id: 'weapon_debug_fireball'`);
    expect(clientCatalog).not.toContain(`id: 'weapon_debug_fireball'`);
  });

  it('ships no duplicate catalog id', () => {
    // The failure mode of hand-maintaining 45 rows: `weapon_rifle` was added
    // twice while filling the gaps, and `CATALOG_MAP` is built with a
    // last-wins fold, so a duplicate silently discards a row rather than
    // failing. Duplicate ids are a second source of truth for one item.
    const ids = [...serverCatalog.matchAll(/id: '(weapon_[a-zA-Z_]+)'/g)].map((match) => match[1]);
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
    expect(duplicates).toEqual([]);
  });
});
