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
  applySmithOutcome,
  attemptSmithRoll,
  FRONTIER_CORRUPTION_DURABILITY_LOSS,
  FRONTIER_MAX_PLUS,
  FRONTIER_PLUS_BANDS,
  FRONTIER_PLUS_FALLBACK,
  getPlusBand,
  isAtFrontierSmith,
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
  const richWallet = { gold: 100_000, elixers: 100 }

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
      wallet: { gold: 0, elixers: 100 },
      isAtSmith: true,
      roll: scriptedRoll([0]),
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toBe('insufficient-gold')
  })

  it('refuses without elixiers', () => {
    const outcome = attemptSmithRoll({
      item: makeItem(),
      wallet: { gold: 100_000, elixers: 0 },
      isAtSmith: true,
      roll: scriptedRoll([0]),
    })
    expect(outcome.kind).toBe('refused')
    if (outcome.kind === 'refused') expect(outcome.reason).toBe('insufficient-elixiers')
  })
})

describe('attemptSmithRoll outcomes', () => {
  const richWallet = { gold: 100_000, elixers: 100 }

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
})

describe('applySmithOutcome', () => {
  it('returns the item unchanged for a refusal', () => {
    const item = makeItem()
    const outcome = attemptSmithRoll({
      item,
      wallet: { gold: 0, elixers: 0 },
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
      message: 'corrupted',
    })
    expect(next.durabilitySlot).toBe(0)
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
