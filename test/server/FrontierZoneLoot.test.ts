/**
 * The zone bonus roll — the district economy, rolled.
 *
 * WHAT THIS PINS, AND WHY IT IS SERVER-SIDE
 * --------------------------------------------
 * `rollZoneBonusLoot` is the per-zone contribution to a
 * kill: the family trickle drop and the zone bonus pool,
 * on top of the mob's own drop table. It is rolled by the
 * authority that simulates the mob, from the same injected
 * PRNG the rest of the pack uses — a client-side roll
 * would be a roll a modified client can re-roll by
 * walking away from a corpse, which is the failure
 * `frontier-loot.ts`'s header documents at length.
 *
 * The critical assertion is the CATALOG one: every id a
 * zone can bonus-drop resolves in the server catalog.
 * That is the fourteen-id failure (`itemCatalog.ts`
 * documents it) wearing a district's name — a charm that
 * rolls, credits and cannot be picked up.
 */

import { describe, expect, it } from 'vitest';
import {
  AURELIA_SPAWN_ZONES,
  zoneLootAxesFor,
  type EnemyVariantId,
  type FrontierZoneLootAxes,
} from '@shared/contracts';
import { rollZoneBonusLoot } from '../../server/src/actor/FrontierLootTable';
import { CATALOG_MAP } from '../../server/src/data/itemCatalog';

/**
 * Deterministic RNG, warmed like `FrontierLootTable.test.ts`
 * warms its own: xorshift's first output correlates with
 * small seeds, and an unwarmed generator below a table's
 * `bonusDropChance` reads as a broken drop rate.
 */
function seeded(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  for (let i = 0; i < 8; i += 1) next();
  return next;
}

const FAMILIES: readonly EnemyVariantId[] = ['decay-husk', 'canopy-stalker', 'rot-mask'];

describe('rollZoneBonusLoot', () => {
  it('is reproducible from its roll, so a drop can be rebuilt', () => {
    const axes = zoneLootAxesFor(AURELIA_SPAWN_ZONES[0]);
    const first = rollZoneBonusLoot(axes, 'decay-husk', seeded(42));
    const second = rollZoneBonusLoot(axes, 'decay-husk', seeded(42));
    expect(second).toEqual(first);
  });

  it('only pays the family trickle to the family that earned it', () => {
    const axes = zoneLootAxesFor(AURELIA_SPAWN_ZONES[0]);
    const familyItem = axes.familyDrops.find((drop) => drop.family === 'canopy-stalker');
    expect(familyItem).toBeDefined();

    // Force every family roll to succeed: a roll() that always
    // returns 0 is below every chance. Then sweep the families:
    // only canopy-stalker may ever yield its trickle item.
    const alwaysZero = () => 0;
    for (const family of FAMILIES) {
      const drops = rollZoneBonusLoot(axes, family, alwaysZero);
      const trickle = drops.filter((drop) => drop.itemId === familyItem!.itemId);
      if (family === 'canopy-stalker') {
        expect(trickle.length).toBe(1);
      } else {
        expect(trickle.length).toBe(0);
      }
    }
  });

  it('never yields an id the zone did not declare', () => {
    // The black-hole guard: a bonus drop that names an id
    // outside the axes is an unrollable-at-best, uncreditable-
    // at-worst drop, and nothing downstream would ever notice.
    const allowed = new Set<string>();
    for (const zone of AURELIA_SPAWN_ZONES) {
      const axes = zoneLootAxesFor(zone);
      for (const entry of axes.bonusPool) allowed.add(entry.itemId);
      for (const drop of axes.familyDrops) allowed.add(drop.itemId);
    }

    for (let seed = 1; seed <= 200; seed += 1) {
      for (const zone of AURELIA_SPAWN_ZONES) {
        const axes = zoneLootAxesFor(zone);
        for (const family of FAMILIES) {
          for (const drop of rollZoneBonusLoot(axes, family, seeded(seed))) {
            expect(allowed.has(drop.itemId)).toBe(true);
          }
        }
      }
    }
  });

  it('only ever drops ids the server catalog can credit', () => {
    // THE fourteen-id GUARD, for the zone economy. Every id
    // any zone can produce through the bonus roll must exist
    // in CATALOG_MAP, or the pickup path refuses it with a
    // reason the player never sees.
    for (const zone of AURELIA_SPAWN_ZONES) {
      const axes = zoneLootAxesFor(zone);
      const ids = [
        ...axes.bonusPool.map((entry) => entry.itemId),
        ...axes.familyDrops.map((drop) => drop.itemId),
        ...(axes.signatureItemId ? [axes.signatureItemId] : []),
      ];
      for (const id of ids) {
        expect(CATALOG_MAP.has(id)).toBe(true);
      }
    }
  });

  it('reaches every pool entry over many seeds, so no weight is dead', () => {
    for (const zone of AURELIA_SPAWN_ZONES) {
      const axes = zoneLootAxesFor(zone);
      const seen = new Set<string>();
      // bonusDropChance is 0.1-0.2, so a quarter of a million
      // rolls sees every entry of every pool with room to spare.
      for (let seed = 1; seed <= 250_000; seed += 1) {
        for (const drop of rollZoneBonusLoot(axes, 'decay-husk', seeded(seed))) {
          seen.add(drop.itemId);
        }
      }
      for (const entry of axes.bonusPool) {
        expect(seen.has(entry.itemId)).toBe(true);
      }
    }
  });

  it('answers for an unsigned zone and an unknown family without throwing', () => {
    const unsigned = AURELIA_SPAWN_ZONES.find((zone) => zone.id === 'greenford-fields');
    expect(unsigned).toBeDefined();
    const axes: FrontierZoneLootAxes = zoneLootAxesFor(unsigned!);
    expect(axes.signatureItemId).toBeNull();

    // An unknown family is a no-op trickle, not a crash: the
    // mob's family always comes from the roster, but a roll
    // function must not throw on data it did not author.
    expect(() => rollZoneBonusLoot(axes, 'not-a-family' as EnemyVariantId, seeded(1))).not.toThrow();
  });
});
