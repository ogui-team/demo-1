/**
 * The bridge between the two class systems.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `packages/shared-contracts/src/gameplay/frontier-archetypes.ts` records the
 * history in its own header: there were two class systems that disagreed.
 *
 *   A. `TropicalHorrorArchetypeId` — 'basalt-guardian' | 'bone-weaver' |
 *      'shadow-stalker'. The class the player is PRESENTED with: an
 *      appearance, a HUD theme, a damage flash, a spawn loadout.
 *   B. `FrontierArchetypeId` — 'vanguard' | 'ranger' | 'arcanist' | 'graveborn'. The class
 *      that carries the attribute allocation, the derived stats, and the
 *      STARTING KIT.
 *
 * B survives. But the character sheet still speaks A, and the launch looks the
 * kit up in B. Without a bridge, `FRONTIER_ARCHETYPES['bone-weaver']` is
 * `undefined`, `.startItems` throws, and the player spawns with NO CLASS KIT
 * AT ALL — no staff, no shotgun, no tome.
 *
 * So the bridge is not a convenience. It is the difference between a class and
 * no class.
 *
 * THE MAPPING IS BY ROLE, and that is checkable: each presented class's own
 * description names its role, and the frontier class it maps to has the kit
 * that role implies. These tests assert that correspondence rather than
 * restating the table, so a future edit that swaps two classes fails here.
 */

import { describe, expect, it } from 'vitest';
import {
  FRONTIER_ARCHETYPES,
  FRONTIER_ARCHETYPE_FOR_TROPICAL,
  frontierArchetypeForTropical,
  listTropicalHorrorArchetypes,
  type FrontierArchetypeId,
  type TropicalHorrorArchetypeId,
} from '@shared/contracts';

const ALL_TROPICAL: readonly TropicalHorrorArchetypeId[] = [
  'basalt-guardian',
  'bone-weaver',
  'shadow-stalker',
  'grave-warden',
];

describe('the character class bridge', () => {
  it('maps EVERY presented class, so no class is unreachable', () => {
    for (const id of ALL_TROPICAL) {
      expect(frontierArchetypeForTropical(id)).not.toBeNull();
    }
    // And the table has no entries beyond the presented classes: a mapping
    // table with a row nobody can reach is a second owner of nothing.
    expect(Object.keys(FRONTIER_ARCHETYPE_FOR_TROPICAL).sort()).toEqual([...ALL_TROPICAL].sort());
  });

  it('maps a class the game does not know to NOTHING, not to a default', () => {
    // A class that cannot be named must not silently become some OTHER class.
    // That is the shape of the bug this bridge exists to close: an id that
    // did not resolve became a wrong-but-plausible answer.
    expect(frontierArchetypeForTropical('not-a-class' as TropicalHorrorArchetypeId)).toBeNull();
  });

  it('maps by ROLE: the Ravager is the Vanguard, the Shaman is the Arcanist, the Stalker is the Ranger', () => {
    // The roles are written down in the presented classes' own copy — they are
    // not a guess, and this is the assertion that says so. `listTropicalHorror-
    // Archetypes` is the public accessor for that copy; the map behind it is
    // module-private, and a test that reached into it would be asserting on a
    // shape the package does not promise.
    const presented = new Map(listTropicalHorrorArchetypes().map((entry) => [entry.id, entry]));
    expect(presented.get('basalt-guardian')?.subtitle).toMatch(/vanguard/i);
    expect(presented.get('bone-weaver')?.subtitle).toMatch(/hex-bearer/i);
    expect(presented.get('shadow-stalker')?.subtitle).toMatch(/hunter/i);

    expect(frontierArchetypeForTropical('basalt-guardian')).toBe('vanguard');
    expect(frontierArchetypeForTropical('bone-weaver')).toBe('arcanist');
    expect(frontierArchetypeForTropical('shadow-stalker')).toBe('ranger');
  });

  it('gives the caster the CASTER\'s kit — the staff and the tome of frost nova', () => {
    // The player's report was "I don't spawn in with my proper loadout of
    // spirit-swarm staff, shotgun and frost nova tome". Those three items are
    // the arcanist's, so the shaman must reach the arcanist. If the mapping
    // ever drifts, this fails by NAME rather than by a mystery.
    const arcanist = FRONTIER_ARCHETYPES['arcanist'];
    const itemIds = arcanist.startItems.map((item) => item.itemId);
    expect(itemIds).toContain('spiritSwarmStaff');
    expect(itemIds).toContain('shotgun');
    expect(itemIds).toContain('tome_frost_nova');

    expect(frontierArchetypeForTropical('bone-weaver')).toBe('arcanist');
  });

  it('resolves every mapping to a REAL frontier class, with a kit', () => {
    for (const id of ALL_TROPICAL) {
      const frontier = frontierArchetypeForTropical(id) as FrontierArchetypeId;
      const definition = FRONTIER_ARCHETYPES[frontier];
      expect(definition).toBeDefined();
      // A frontier class with an empty starting kit is a class the player
      // picks and gets nothing from.
      expect(definition.startItems.length).toBeGreaterThan(0);
    }
  });
});

