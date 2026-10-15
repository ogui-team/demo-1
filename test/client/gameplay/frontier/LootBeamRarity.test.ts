import { describe, it, expect } from 'vitest'
import {
  BEAM_AFFIXED_1,
  BEAM_AFFIXED_2,
  BEAM_GOLD,
  BEAM_ITEM,
  FrontierGroundDropSystem,
  beamColorForPending,
  type FrontierGroundDropPorts,
} from '@engine/2-systems/gameplay/systems/frontier/FrontierGroundDropSystem'
import {
  FRONTIER_LOOT_MAX_AFFIXES,
  FRONTIER_LOOT_MIN_AFFIXES,
} from '@engine/2-systems/gameplay/systems/frontier/FrontierLootContract'

/**
 * LOOT BEAM TIERING — the beam the player reads from 300 m.
 *
 * The brief asked for the beam coupled to the rarity tier. The loot contract
 * has no rarity tier: it rolls 1..2 attribute affixes per drop, and that
 * count is the only "how good is this" signal the system owns. These tests
 * pin that the beam reads that count rather than a rarity field invented for
 * the occasion, that the tiers cover the contract's whole range, and that
 * the beam actually lands in the world at the colour the mapping says —
 * because a colour that never reaches the spawn is a control that reads as
 * implemented and does nothing.
 */

describe('beamColorForPending', () => {
  it('gives a gold drop the gold colour whatever else it rolled', () => {
    // The two-half split can carry gold AND an affixed item; the coin bag is
    // what the player sees first, and its colour is the bag's own.
    expect(beamColorForPending({ gold: 40, affixIds: ['of_the_ox'] })).toBe(BEAM_GOLD)
    expect(beamColorForPending({ gold: 1, affixIds: [] })).toBe(BEAM_GOLD)
  })

  it('tiers an item drop by the affix count the contract actually rolls', () => {
    expect(beamColorForPending({ gold: 0, affixIds: [] })).toBe(BEAM_ITEM)
    expect(beamColorForPending({ gold: 0, affixIds: ['of_the_ox'] })).toBe(BEAM_AFFIXED_1)
    expect(beamColorForPending({ gold: 0, affixIds: ['of_the_ox', 'of_the_lion'] })).toBe(BEAM_AFFIXED_2)
  })

  it('covers the contract\'s affix range exactly — the tiers cannot drift from the roll', () => {
    // The mapping tiers 0/1/2. If the contract ever rolled three affixes the
    // top tier would have to cover it, and that is what "clamp to the top"
    // means — but the RANGE itself is a contract fact, asserted here so a
    // contract change fails loudly instead of silently re-tiering the beams.
    const range = FRONTIER_LOOT_MAX_AFFIXES - FRONTIER_LOOT_MIN_AFFIXES + 1;
    expect(range).toBe(2)
    const tiers = new Set<number>([
      beamColorForPending({ gold: 0, affixIds: [] }),
      beamColorForPending({ gold: 0, affixIds: ['of_the_ox'] }),
      beamColorForPending({ gold: 0, affixIds: ['of_the_ox', 'of_the_bear'] }),
    ])
    // Three distinct colours for the range the contract can produce.
    expect(tiers.size).toBe(range + 1)
  })

  it('clamps a corrupt over-max count to the top tier rather than inventing one', () => {
    // A count of 3 is corrupt data, not a new rarity. The safe read is the
    // rarest colour; a black-hole default to the PLAIN colour would hide
    // the best drop in the game behind the most common beam.
    expect(beamColorForPending({ gold: 0, affixIds: ['a', 'b', 'c', 'd'] })).toBe(BEAM_AFFIXED_2)
  })

  it('reads unreadable gold as no gold rather than as a positive amount', () => {
    // NaN gold must not become a gold beam: one corrupt field would repaint
    // every item drop in the round.
    expect(beamColorForPending({ gold: Number.NaN, affixIds: [] })).toBe(BEAM_ITEM)
    expect(beamColorForPending({ gold: -5, affixIds: [] })).toBe(BEAM_ITEM)
    expect(beamColorForPending({ affixIds: ['of_the_ox'] })).toBe(BEAM_AFFIXED_1)
  })
})

describe('the beam colour reaches the world', () => {
  /** A harness that records the BEAM def's own colour, not just its position. */
  function makeSystem(): { system: FrontierGroundDropSystem; beamColors: number[] } {
    const beamColors: number[] = [];
    const ports = {
      spawnObject: (def: { name?: string; components?: Array<{ color?: number }> }) => {
        if (def.name === 'LootBeam') {
          beamColors.push(def.components?.[0]?.color ?? -1);
        }
        return `obj-${beamColors.length}`;
      },
      destroyObject: () => undefined,
      getPlayerPosition: () => null,
      grantGold: () => 0,
      addItem: () => 0,
      applyAffixes: () => true,
    } as unknown as FrontierGroundDropPorts;
    return { system: new FrontierGroundDropSystem(ports), beamColors };
  }

  /** Runs long enough for the drop to settle and the beam to spawn. */
  function settle(system: FrontierGroundDropSystem): void {
    for (let step = 0; step < 240; step += 1) system.update(1 / 60);
  }

  it('spawns the affixed beam at the affixed colour', () => {
    const { system, beamColors } = makeSystem();
    system.spawnFrom(
      { pending: { gold: 0, itemId: 'war_scythe', affixIds: ['of_the_ox', 'of_the_lion'], isElixir: false, consumableId: null } } as never,
      { x: 0, y: 0, z: 0 },
    );
    settle(system);

    expect(beamColors).toHaveLength(1);
    expect(beamColors[0]).toBe(BEAM_AFFIXED_2);
  })

  it('spawns an unaffixed item at the plain colour', () => {
    const { system, beamColors } = makeSystem();
    system.spawnFrom(
      { pending: { gold: 0, itemId: 'war_scythe', affixIds: [], isElixir: false, consumableId: null } } as never,
      { x: 0, y: 0, z: 0 },
    );
    settle(system);

    expect(beamColors).toEqual([BEAM_ITEM]);
  })

  it('spawns a gold drop at the gold colour', () => {
    const { system, beamColors } = makeSystem();
    system.spawnFrom(
      { pending: { gold: 40, itemId: null, affixIds: [], isElixir: false, consumableId: null } } as never,
      { x: 0, y: 0, z: 0 },
    );
    settle(system);

    expect(beamColors).toEqual([BEAM_GOLD]);
  })
})
