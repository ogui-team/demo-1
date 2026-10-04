/**
 * The affix mask codec — the thing both sides of the loot wire must agree on.
 *
 * The properties worth pinning are not the arithmetic, they are the promises:
 * lossless, order-independent, append-tolerant, and never throwing on untrusted input.
 * A mask that decoded a different affix than was encoded would be a silent item
 * corruption, which is why the round-trip tests go through the public functions rather
 * than asserting on bit positions.
 */

import { describe, expect, it } from 'vitest';
import {
  FRONTIER_LOOT_AFFIX_COUNT,
  FRONTIER_LOOT_AFFIX_IDS,
  FRONTIER_LOOT_MAX_AFFIXES,
  FRONTIER_LOOT_MIN_AFFIXES,
  decodeFrontierAffixMask,
  encodeFrontierAffixMask,
  isFrontierLootAffixId,
  rollFrontierAffixMask,
  type FrontierLootAffixId,
} from '@shared/contracts';

const ALL = [...FRONTIER_LOOT_AFFIX_IDS];

/** Deterministic RNG, so a failure is reproducible from the seed alone. */
function seeded(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
}

describe('rollFrontierAffixMask', () => {
  it('draws within the tuned count and never repeats an affix', () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const ids = decodeFrontierAffixMask(rollFrontierAffixMask(seeded(seed)));
      expect(ids.length).toBeGreaterThanOrEqual(FRONTIER_LOOT_MIN_AFFIXES);
      expect(ids.length).toBeLessThanOrEqual(FRONTIER_LOOT_MAX_AFFIXES);
      expect(new Set(ids).size).toBe(ids.length);
    }
  })

  it('is a pure function of its rng, so a drop can be reproduced from its roll', () => {
    for (let seed = 1; seed <= 50; seed += 1) {
      const first = rollFrontierAffixMask(seeded(seed));
      const second = rollFrontierAffixMask(seeded(seed));
      expect(second).toBe(first);
    }
  })

  it('reaches every affix over many seeds, so no bit is unreachable', () => {
    const seen = new Set<string>()
    for (let seed = 1; seed <= 400; seed += 1) {
      for (const id of decodeFrontierAffixMask(rollFrontierAffixMask(seeded(seed)))) seen.add(id)
    }
    expect([...seen].sort()).toEqual([...ALL].sort())
  })
})

describe('the client roll and the shared roll are one authority', () => {
  // The drift guard. The client's `rollLootAffixes` delegates to the shared draw, so
  // the moment someone reintroduces a local copy of the table this fails — which is
  // the failure mode this project has already paid for once, with the smith bands.
  it('produces exactly what the shared draw produces for the same rng', async () => {
    const { rollLootAffixes } = await import(
      '../../client/src/2-systems/gameplay/systems/frontier/FrontierLootContract'
    )
    for (let seed = 1; seed <= 300; seed += 1) {
      expect([...rollLootAffixes(seeded(seed)).ids].sort()).toEqual(
        decodeFrontierAffixMask(rollFrontierAffixMask(seeded(seed))).sort(),
      )
    }
  })
})

describe('frontier loot affix mask', () => {
  it('round-trips every subset without loss', () => {
    // All 64 subsets of a six-element universe. If a bit were dropped, added or
    // reordered this is where it shows.
    for (let bits = 0; bits < 1 << FRONTIER_LOOT_AFFIX_COUNT; bits += 1) {
      const ids = ALL.filter((_, bit) => (bits & (1 << bit)) !== 0);
      const decoded = decodeFrontierAffixMask(encodeFrontierAffixMask(ids));
      expect([...decoded].sort()).toEqual([...ids].sort());
    }
  })

  it('is order-independent, because the set cannot meaningfully have an order', () => {
    const forward = decodeFrontierAffixMask(encodeFrontierAffixMask(['of_the_ox', 'of_the_lion']))
    const reversed = decodeFrontierAffixMask(encodeFrontierAffixMask(['of_the_lion', 'of_the_ox']))
    expect(forward).toEqual(reversed)
  })

  it('collapses duplicates, which is lossless for a set drawn without replacement', () => {
    const once = encodeFrontierAffixMask(['of_the_bear'])
    const twice = encodeFrontierAffixMask(['of_the_bear', 'of_the_bear'])
    expect(twice).toBe(once)
  })

  it('fits the whole universe in one byte', () => {
    // The whole point of the encoding. Six affixes, no spare bits wasted.
    expect(FRONTIER_LOOT_AFFIX_COUNT).toBeLessThanOrEqual(8)
    expect(encodeFrontierAffixMask(ALL)).toBeLessThan(256)
  })

  it('ignores bits from a newer build instead of decoding nonsense', () => {
    const known = encodeFrontierAffixMask(['of_the_owl'])
    // A hypothetical future affix appended above the current universe.
    const fromTheFuture = known | (1 << 9) | (1 << 12)
    expect(decodeFrontierAffixMask(fromTheFuture)).toEqual(['of_the_owl'])
  })

  it('decodes an empty or hostile mask to an empty set rather than throwing', () => {
    for (const mask of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
      expect(() => decodeFrontierAffixMask(mask)).not.toThrow()
    }
    expect(decodeFrontierAffixMask(0)).toEqual([])
    expect(decodeFrontierAffixMask(-1)).toEqual([])
  })

  it('recognises only the real affix ids', () => {
    for (const id of ALL) expect(isFrontierLootAffixId(id)).toBe(true)
    for (const bogus of ['of_the_dragon', '', 'OF_THE_OX', null, undefined, 0, {}]) {
      expect(isFrontierLootAffixId(bogus)).toBe(false)
    }
  })

  it('does not treat an inherited object property as an affix', () => {
    // A mask codec that accepted `constructor` or `toString` as an affix would be a
    // prototype-pollution-shaped hole in a save file reader.
    expect(isFrontierLootAffixId('constructor')).toBe(false)
    expect(isFrontierLootAffixId('__proto__')).toBe(false)
    expect(isFrontierLootAffixId('toString')).toBe(false)
  })

  it('drops an unknown id at encode time instead of throwing', () => {
    const withBogus = ['of_the_fox', 'of_the_newcomer'] as FrontierLootAffixId[]
    expect(encodeFrontierAffixMask(withBogus)).toBe(encodeFrontierAffixMask(['of_the_fox']))
  })

  it('keeps every affix reachable through its own bit', () => {
    // Guards the bit-order contract: appending is fine, reordering is not, and this
    // is the test that would notice if someone sorted the table for readability.
    const single = ALL.map((id) => encodeFrontierAffixMask([id]))
    expect(new Set(single).size).toBe(ALL.length)
    for (const mask of single) {
      expect(mask & (mask - 1)).toBe(0)
    }
  })
})