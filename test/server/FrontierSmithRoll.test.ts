/**
 * FrontierSmithRoll — including the drift test that pins the server's copy of
 * the plus bands to the client's.
 *
 * THE DRIFT TEST IS THE POINT OF THIS FILE
 * ----------------------------------------
 * `FRONTIER_PLUS_BANDS` is duplicated between the client
 * (`FrontierAlchemySystem.ts`) and the server (`FrontierSmithRoll.ts`). That
 * duplication is deliberate — an authoritative roll cannot read its odds from
 * a file the client can edit — which means the only thing standing between the
 * two copies is a test that fails when they diverge.
 *
 * A player who is told "15% at +10" and then gets 15% is being told a truth
 * about a *duplicated* table. The moment the server copy is edited without the
 * client copy, that promise is a lie, and nothing in the running game would
 * reveal it. This test is the reveal.
 */

import { describe, expect, it } from 'vitest'
import {
  applyPurificationOutcome,
  applySmithOutcome,
  attemptPurification,
  attemptSmithRoll,
  FRONTIER_CATALYST_BONUS,
  FRONTIER_CORRUPTION_DURABILITY_LOSS,
  FRONTIER_MAX_PLUS,
  FRONTIER_PLUS_BANDS,
  FRONTIER_PLUS_FALLBACK,
  FRONTIER_PURIFICATION_GOLD_BASE,
  FRONTIER_SHARD_COST,
  FRONTIER_TEMPERING_SHARD_COST_TARGET,
  getPlusBand,
  isAtFrontierSmith,
  purificationGoldCost,
  shardCostForTargetLevel,
  type SmithItemState,
} from '../../server/src/gameplay/FrontierSmithRoll'
import {
  FRONTIER_MAX_PLUS as CLIENT_MAX_PLUS,
  FRONTIER_PLUS_BANDS as CLIENT_PLUS_BANDS,
  FRONTIER_PLUS_FALLBACK as CLIENT_FALLBACK,
  FRONTIER_CORRUPTION_DURABILITY_LOSS as CLIENT_CORRUPTION_LOSS,
} from '../../client/src/2-systems/gameplay/systems/frontier/FrontierAlchemySystem'

function makeItem(overrides: Partial<SmithItemState> = {}): SmithItemState {
  return {
    itemId: 'weapon_bow',
    enhancementLevel: 0,
    isCorrupted: false,
    soulbound: false,
    durabilitySlot: 1,
    ...overrides,
  }
}

/** A PRNG that returns a fixed sequence, so every branch is reachable. */
function scriptedRoll(values: number[]): () => number {
  let index = 0
  return () => {
    const value = values[Math.min(index, values.length - 1)]
    index += 1
    return value
  }
}

describe('plus-band parity between server and client', () => {
  it('has the same number of bands', () => {
    expect(FRONTIER_PLUS_BANDS.length).toBe(CLIENT_PLUS_BANDS.length)
  })

  it('has byte-identical bands', () => {
    // Compared field by field rather than with toEqual on the whole array, so
    // a failure names the field that drifted instead of printing two objects
    // and making the reader diff them.
    FRONTIER_PLUS_BANDS.forEach((serverBand, index) => {
      const clientBand = CLIENT_PLUS_BANDS[index]
      expect(clientBand, `band ${index} missing on the client`).toBeDefined()
      expect(serverBand.from).toBe(clientBand.from)
      expect(serverBand.to).toBe(clientBand.to)
      expect(serverBand.label).toBe(clientBand.label)
      expect(serverBand.successChance).toBe(clientBand.successChance)
      expect(serverBand.goldCost).toBe(clientBand.goldCost)
      expect(serverBand.elixirCost).toBe(clientBand.elixirCost)
    })
  })

  it('agrees on the constants that gate the whole feature', () => {
    expect(FRONTIER_MAX_PLUS).toBe(CLIENT_MAX_PLUS)
    expect(FRONTIER_PLUS_FALLBACK).toBe(CLIENT_FALLBACK)
    expect(FRONTIER_CORRUPTION_DURABILITY_LOSS).toBe(CLIENT_CORRUPTION_LOSS)
  })
})

describe('getPlusBand', () => {
  it('maps every level from 1 to 12 to a band', () => {
    for (let level = 1; level <= FRONTIER_MAX_PLUS; level += 1) {
      const band = getPlusBand(level)
      expect(level).toBeGreaterThanOrEqual(band.from)
      expect(level).toBeLessThanOrEqual(band.to)
    }
  })

  it('clamps a level above the maximum to the last band', () => {
    expect(getPlusBand(99)).toBe(FRONTIER_PLUS_BANDS[FRONTIER_PLUS_BANDS.length - 1])
  })
})

describe('attemptSmithRoll refusals', () => {
  const richWallet = { gold: 100_000, elixers: 100, shards: 1000 }

  it('refuses a corrupted item', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ isCorrupted: true }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0]),
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toBe('corrupted')
  })

  it('refuses a soulbound item', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ soulbound: true }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0]),
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toBe('soulbound')
  })

  it('refuses a +12 item', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: FRONTIER_MAX_PLUS }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0]),
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toBe('max-plus')
  })

  it('refuses when the player is not at a smith', () => {
    const outcome = attemptSmithRoll({
      item: makeItem(),
      wallet: richWallet,
      isAtSmith: false,
      roll: scriptedRoll([0]),
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toBe('not-at-smith')
  })

  it('refuses without gold, and does not roll', () => {
    // A refused roll must never consume a chance. The scripted PRNG would
    // return 0 — a guaranteed success — so a success here would mean the
    // affordability check ran after the roll.
    const outcome = attemptSmithRoll({
      item: makeItem(),
      wallet: { gold: 0, elixers: 100, shards: 1000 },
      isAtSmith: true,
      roll: scriptedRoll([0]),
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toBe('insufficient-gold')
  })

  it('refuses without elixiers', () => {
    const outcome = attemptSmithRoll({
      item: makeItem(),
      wallet: { gold: 100_000, elixers: 0, shards: 1000 },
      isAtSmith: true,
      roll: scriptedRoll([0]),
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toBe('insufficient-elixiers')
  })

  it('refuses without tempering shards above the Safe band, and does not roll', () => {
    // The Safe band (+1..+3) is shard-free; the Risk band is not. A +4
    // attempt with an empty shard purse is refused BEFORE the roll, so a
    // refused attempt can never burn a chance the player paid nothing for.
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 3 }),
      wallet: { gold: 100_000, elixers: 100, shards: 0 },
      isAtSmith: true,
      roll: scriptedRoll([0]),
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toBe('insufficient-shards')
  })

  it('refuses a Safe-band attempt with no shards at all: the band is shard-free', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 0 }),
      wallet: { gold: 100_000, elixers: 100, shards: 0 },
      isAtSmith: true,
      roll: scriptedRoll([0]),
    })
    expect(outcome).toMatchObject({ kind: 'success', level: 1, shardsSpent: 0 })
  })
})

describe('attemptSmithRoll outcomes', () => {
  const richWallet = { gold: 100_000, elixers: 100, shards: 1000 }

  it('succeeds in the Safe band and charges the Safe price', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 0 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.0]),
    })
    expect(outcome).toMatchObject({ kind: 'success', level: 1, goldSpent: 150, elixersSpent: 1 })
  })

  it('falls back to +3 on a Risk-band miss, without corrupting', () => {
    // 0.9 is above the Risk band's 0.6 success chance.
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 5 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.9]),
    })
    expect(outcome).toMatchObject({ kind: 'failure', level: FRONTIER_PLUS_FALLBACK })
  })

  it('falls back to +3 on half of a High-stakes miss', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 7 }),
      wallet: richWallet,
      isAtSmith: true,
      // First roll misses the 0.35 success chance; second is below 0.5.
      roll: scriptedRoll([0.9, 0.1]),
    })
    expect(outcome).toMatchObject({ kind: 'failure', level: FRONTIER_PLUS_FALLBACK })
  })

  it('corrupts on the other half of a High-stakes miss', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 7 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.9, 0.9]),
    })
    expect(outcome.kind).toBe('corrupted')
    // The level is preserved on corruption — a branded relic keeps whatever it
    // was, and loses only durability.
    if (outcome.kind === 'corrupted') expect(outcome.level).toBe(7)
  })

  it('corrupts on every Legendary miss', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 11 }),
      wallet: richWallet,
      isAtSmith: true,
      // Legendary success chance is 0.15, so 0.9 misses and there is no second
      // roll: corruption is certain.
      roll: scriptedRoll([0.9]),
    })
    expect(outcome.kind).toBe('corrupted')
  })

  it('charges one shard for a Risk-band attempt and none for a Safe one', () => {
    const risk = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 3 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.0]),
    })
    expect(risk).toMatchObject({ kind: 'success', level: 4, shardsSpent: FRONTIER_SHARD_COST })

    const safe = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 0 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.0]),
    })
    expect(safe).toMatchObject({ kind: 'success', level: 1, shardsSpent: 0 })
  })
})

describe('the shard rule', () => {
  it('is free in the Safe band and one shard everywhere above it', () => {
    for (let target = 1; target <= FRONTIER_MAX_PLUS; target += 1) {
      const expected = target <= FRONTIER_TEMPERING_SHARD_COST_TARGET ? 0 : FRONTIER_SHARD_COST
      expect(shardCostForTargetLevel(target)).toBe(expected)
    }
  })
})

describe('the catalyst', () => {
  const richWallet = { gold: 100_000, elixers: 100, shards: 1000 }

  it('turns a miss into a success at the same roll value', () => {
    // High-stakes success chance is 0.35. A 0.4 roll misses it, but lands
    // inside 0.35 + FRONTIER_CATALYST_BONUS = 0.50. Same item, same roll,
    // one catalyst — the only difference in the world.
    const item = makeItem({ enhancementLevel: 7 })
    const without = attemptSmithRoll({
      item, wallet: richWallet, isAtSmith: true, roll: scriptedRoll([0.4, 0.9]),
    })
    const withCatalyst = attemptSmithRoll({
      item, wallet: richWallet, isAtSmith: true, roll: scriptedRoll([0.4, 0.9]),
      useCatalyst: true,
    })
    expect(without.kind).not.toBe('success')
    expect(withCatalyst).toMatchObject({ kind: 'success', level: 8 })
  })

  it('never makes an attempt certain', () => {
    // 0.15 + 0.15 = 0.30, and 0.9 is still a miss — a Legendary attempt
    // with a catalyst is better odds, not a guarantee.
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 11 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.9]),
      useCatalyst: true,
    })
    expect(outcome.kind).not.toBe('success')
  })

  it('caps the bonus at certainty rather than past it', () => {
    // The Safe band is already certain; a catalyst must not push the
    // chance past 1 and must not change the outcome.
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 0 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.999]),
      useCatalyst: true,
    })
    expect(outcome).toMatchObject({ kind: 'success', level: 1 })
    expect(FRONTIER_CATALYST_BONUS).toBeGreaterThan(0)
    expect(FRONTIER_CATALYST_BONUS).toBeLessThanOrEqual(1)
  })
})

describe('the soulstone', () => {
  const richWallet = { gold: 100_000, elixers: 100, shards: 0 }

  it('makes the attempt certain, at a roll the shard could never afford', () => {
    // Legendary band: 0.15 success. A 0.9 roll is a
    // certain corruption without the stone — and a
    // certain success with it. The wallet holds no
    // shards at all: the stone IS the fused shard,
    // so the attempt pays none.
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 11 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.9]),
      useSoulstone: true,
    })
    expect(outcome).toMatchObject({ kind: 'success', level: 12, shardsSpent: 0, soulstoneConsumed: true })
  })

  it('cannot miss, at any band, on any roll', () => {
    for (let level = 0; level < FRONTIER_MAX_PLUS; level += 1) {
      const outcome = attemptSmithRoll({
        item: makeItem({ enhancementLevel: level }),
        wallet: richWallet,
        isAtSmith: true,
        // The worst possible roll: 0.999…, above every
        // band's chance. The stone still lands it.
        roll: scriptedRoll([0.999999, 0.999999]),
        useSoulstone: true,
      })
      expect(outcome.kind).toBe('success')
    }
  })

  it('still refuses what no stone can fix', () => {
    // A corrupted item, a soulbound item and a +12 item
    // are refused before any reagent is considered —
    // certainty is not resurrection.
    const corrupted = attemptSmithRoll({
      item: makeItem({ isCorrupted: true }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0]),
      useSoulstone: true,
    })
    expect(corrupted.kind).toBe('refused')

    const maxed = attemptSmithRoll({
      item: makeItem({ enhancementLevel: FRONTIER_MAX_PLUS }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0]),
      useSoulstone: true,
    })
    expect(maxed.kind).toBe('refused')
  })

  it('does not corrupt on the way to certainty', () => {
    // The corruption branches are unreachable when the
    // chance is 1, so a soulstone climb cannot brand
    // an item even at +12.
    const item = makeItem({ enhancementLevel: 9 })
    const outcome = attemptSmithRoll({
      item,
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.999999, 0.999999]),
      useSoulstone: true,
    })
    expect(outcome.kind).toBe('success')
    expect(applySmithOutcome(item, outcome).isCorrupted).toBe(false)
  })
})

describe('the wardstone', () => {
  const richWallet = { gold: 100_000, elixers: 100, shards: 1000 }

  it('blocks a High-stakes corruption: the attempt fails, the item survives', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 7 }),
      wallet: richWallet,
      isAtSmith: true,
      // First roll misses the 0.35 success chance; the coin flip then
      // lands on corruption (0.9 >= 0.5) — which the stone catches.
      roll: scriptedRoll([0.9, 0.9]),
      useWardstone: true,
    })
    expect(outcome.kind).toBe('corruption-blocked')
    if (outcome.kind === 'corruption-blocked') {
      expect(outcome.level).toBe(7)
      expect(outcome.wardstoneConsumed).toBe(true)
    }
  })

  it('blocks a Legendary corruption, where a miss is certain to corrupt', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 11 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.9]),
      useWardstone: true,
    })
    expect(outcome.kind).toBe('corruption-blocked')
  })

  it('is NOT consumed when the attempt succeeds', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 7 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.0]),
      useWardstone: true,
    })
    expect(outcome.kind).toBe('success')
    // A success carries no wardstoneConsumed field at all: the stone
    // is still in the player's pocket.
    expect('wardstoneConsumed' in outcome).toBe(false)
  })

  it('is NOT consumed when the miss falls back instead of corrupting', () => {
    // The coin flip landed on the fallback (0.1 < 0.5). There was no
    // corruption to block, so the attempt is an ordinary failure.
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 7 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.9, 0.1]),
      useWardstone: true,
    })
    expect(outcome).toMatchObject({ kind: 'failure', level: FRONTIER_PLUS_FALLBACK })
    expect('wardstoneConsumed' in outcome).toBe(false)
  })

  it('is inert in the Risk band, where no corruption exists to block', () => {
    const outcome = attemptSmithRoll({
      item: makeItem({ enhancementLevel: 5 }),
      wallet: richWallet,
      isAtSmith: true,
      roll: scriptedRoll([0.9]),
      useWardstone: true,
    })
    expect(outcome).toMatchObject({ kind: 'failure', level: FRONTIER_PLUS_FALLBACK })
    expect('wardstoneConsumed' in outcome).toBe(false)
  })

  it('leaves the item untouched, by identity', () => {
    const item = makeItem({ enhancementLevel: 7 })
    const outcome = attemptSmithRoll({
      item, wallet: richWallet, isAtSmith: true,
      roll: scriptedRoll([0.9, 0.9]), useWardstone: true,
    })
    expect(applySmithOutcome(item, outcome)).toBe(item)
  })
})

describe('applySmithOutcome', () => {
  it('returns the item unchanged for a refusal', () => {
    const item = makeItem()
    const outcome = attemptSmithRoll({
      item,
      wallet: { gold: 0, elixers: 0, shards: 0 },
      isAtSmith: true,
      roll: scriptedRoll([0]),
    })
    // Identity, not just equality: the caller may hold the same reference in a
    // save buffer.
    expect(applySmithOutcome(item, outcome)).toBe(item)
  })

  it('raises the level on success, returning a new object', () => {
    const item = makeItem()
    const next = applySmithOutcome(item, {
      kind: 'success',
      level: 4,
      goldSpent: 600,
      elixersSpent: 2,
      shardsSpent: 1,
    })
    expect(next.enhancementLevel).toBe(4)
    expect(item.enhancementLevel).toBe(0)
  })

  it('marks corrupted and spends durability', () => {
    const item = makeItem({ enhancementLevel: 8, durabilitySlot: 1 })
    const next = applySmithOutcome(item, {
      kind: 'corrupted',
      level: 8,
      goldSpent: 1400,
      elixersSpent: 3,
      shardsSpent: 1,
      message: 'corrupted',
    })
    expect(next.isCorrupted).toBe(true)
    expect(next.enhancementLevel).toBe(8)
    expect(next.durabilitySlot).toBeCloseTo(1 - FRONTIER_CORRUPTION_DURABILITY_LOSS, 5)
  })

  it('never takes durability below zero', () => {
    const item = makeItem({ durabilitySlot: 0.1 })
    const next = applySmithOutcome(item, {
      kind: 'corrupted',
      level: 0,
      goldSpent: 150,
      elixersSpent: 1,
      shardsSpent: 0,
      message: 'corrupted',
    })
    expect(next.durabilitySlot).toBe(0)
  })
})

describe('purification', () => {
  const richPurse = 1_000_000

  it('refuses a clean item', () => {
    const outcome = attemptPurification({
      item: makeItem(),
      gold: richPurse,
      hasSeal: true,
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toBe('not-corrupted')
  })

  it('refuses a corrupted item without a seal', () => {
    const outcome = attemptPurification({
      item: makeItem({ isCorrupted: true, enhancementLevel: 5 }),
      gold: richPurse,
      hasSeal: false,
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toBe('no-seal')
  })

  it('refuses when the gold is short, and names the price', () => {
    const outcome = attemptPurification({
      item: makeItem({ isCorrupted: true, enhancementLevel: 8 }),
      gold: 100,
      hasSeal: true,
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') {
      expect(outcome.reason).toBe('insufficient-gold')
      expect(outcome.message).toContain(String(purificationGoldCost(8)))
    }
  })

  it('scales the price with the plus level', () => {
    // +0 costs the base, +11 costs twelve times it: the
    // cleanse of a near-complete relic is the expensive one.
    expect(purificationGoldCost(0)).toBe(FRONTIER_PURIFICATION_GOLD_BASE)
    expect(purificationGoldCost(11)).toBe(FRONTIER_PURIFICATION_GOLD_BASE * 12)
  })

  it('purifies at the scaled price and keeps the level', () => {
    const outcome = attemptPurification({
      item: makeItem({ isCorrupted: true, enhancementLevel: 8 }),
      gold: richPurse,
      hasSeal: true,
    })
    expect(outcome.kind).toBe('purified')
    if (outcome.kind === 'purified') {
      expect(outcome.goldSpent).toBe(purificationGoldCost(8))
    }

    const item = makeItem({ isCorrupted: true, enhancementLevel: 8, durabilitySlot: 0.5 })
    const next = applyPurificationOutcome(item, outcome)
    expect(next.isCorrupted).toBe(false)
    expect(next.enhancementLevel).toBe(8)
    // Purification does not refund the durability corruption took.
    expect(next.durabilitySlot).toBe(0.5)
    // And the input is untouched: the caller may hold it in a save buffer.
    expect(item.isCorrupted).toBe(true)
  })

  it('returns the item unchanged, by identity, for a refusal', () => {
    const item = makeItem({ isCorrupted: true })
    const outcome = attemptPurification({ item, gold: 0, hasSeal: false })
    expect(applyPurificationOutcome(item, outcome)).toBe(item)
  })
})

describe('isAtFrontierSmith', () => {
  it('accepts a position on a smith anchor', () => {
    expect(isAtFrontierSmith({ x: 0, y: 0, z: 96 })).toBe(true)
  })

  it('rejects a position far from every anchor', () => {
    expect(isAtFrontierSmith({ x: 500, y: 0, z: 500 })).toBe(false)
  })
})
