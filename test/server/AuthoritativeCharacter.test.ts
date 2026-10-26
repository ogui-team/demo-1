// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * The server must own the character sheet, and a respawn must not lose it.
 *
 * WHAT THIS GUARDS
 * ----------------
 * Two failure modes, both of which produce a player who is quietly playing a
 * DIFFERENT character than the one they built.
 *
 * 1. THE CHEAT VECTOR. The server accepts attribute POINT TOTALS and derives
 *    every stat itself, from `@shared/contracts`. It never accepts a health or
 *    damage number. A client can therefore spend its points differently, but it
 *    cannot inflate a single derived value — because it never sends one.
 *
 *    This is the load-bearing property, and it is what makes the invalid-input
 *    fallback safe: falling back hands out the archetype's own DEFAULT sheet,
 *    never a client-supplied value. It would be a cheat vector if the payload
 *    carried health.
 *
 * 2. THE RESPAWN FALLBACK. `resetPlayerRuntimeState` re-applies the character's
 *    state on every respawn. If it dropped the sheet, a player who had spent
 *    15 points would respawn as the default Vanguard — mid-match, with no error
 *    anywhere and a health pool that silently changed size.
 *
 *    The path was CORRECT BY ACCIDENT: `applyPlayerArchetypeState` falls back
 *    to `player.frontierArchetypeId` when its argument is `undefined`, and the
 *    respawn caller passed only three arguments. That is a dependency a reader
 *    cannot see, and it lives one refactor away from breaking silently. It is
 *    now forwarded by name.
 *
 * `PlayerState` needs a large surface to construct, so these tests drive the
 * pure helpers in `@shared/contracts` — which is where the authority decision
 * actually lives — and assert the respawn property through the same arithmetic
 * `resetPlayerRuntimeState` relies on.
 */

import { describe, expect, it } from 'vitest'
import {
  FRONTIER_ARCHETYPES,
  deriveFrontierStats,
  getRemainingAttributePoints,
  resolveAuthoritativeCharacter,
  sanitizeFrontierAllocation,
  sanitizeFrontierArchetypeId,
} from '../../packages/shared-contracts/src/gameplay/frontier-archetypes'

const VANGUARD_BASE = FRONTIER_ARCHETYPES.vanguard.baseAllocation

describe('server-authoritative character derivation', () => {
  it('derives stats from the spent points, not from anything the client sent', () => {
    const resolved = resolveAuthoritativeCharacter({
      archetypeId: 'vanguard',
      allocation: VANGUARD_BASE,
    })
    expect(resolved).not.toBeNull()
    expect(resolved!.stats.maxHealth).toBe(
      deriveFrontierStats(FRONTIER_ARCHETYPES.vanguard, VANGUARD_BASE).maxHealth,
    )
  })

  it('rewards a different point split with different stats', () => {
    // If this were constant, "the server derives it" would be indistinguishable
    // from "the server accepts whatever it is given".
    const tanky = resolveAuthoritativeCharacter({
      archetypeId: 'vanguard',
      allocation: { strength: 20, dexterity: 10, vitality: 37, energy: 8 },
    })!
    const frail = resolveAuthoritativeCharacter({
      archetypeId: 'vanguard',
      allocation: { strength: 20, dexterity: 10, vitality: 7, energy: 8 },
    })!

    expect(tanky.stats.maxHealth).toBeGreaterThan(frail.stats.maxHealth)
    expect(tanky.stats.armor).toBe(frail.stats.armor)
  })

  it('gives the three archetypes genuinely different capabilities', () => {
    // The whole point of a class table. A shared bug that made all three
    // identical would be invisible to any single-archetype check.
    const health = (id: 'vanguard' | 'ranger' | 'arcanist') =>
      resolveAuthoritativeCharacter({ archetypeId: id, allocation: FRONTIER_ARCHETYPES[id].baseAllocation })!.stats

    expect(health('vanguard').maxHealth).toBeGreaterThan(health('ranger').maxHealth)
    expect(health('ranger').maxHealth).toBeGreaterThan(health('arcanist').maxHealth)
    expect(health('arcanist').maxMana).toBeGreaterThan(health('vanguard').maxMana)
  })

  it('refuses a malformed sheet rather than deriving nonsense from it', () => {
    // `null`, not a default: the caller decides. What must NOT happen is a
    // `NaN` leaking into a health pool — NaN survives `< 0`, `> 0` and `== 0`,
    // so a NaN-health player is neither dead nor alive.
    for (const bad of [
      null,
      undefined,
      'vanguard',
      {},
      { strength: 'lots', dexterity: 10, vitality: 22, energy: 8 },
      { strength: Number.NaN, dexterity: 10, vitality: 22, energy: 8 },
      { strength: Number.POSITIVE_INFINITY, dexterity: 10, vitality: 22, energy: 8 },
      { strength: -5, dexterity: 10, vitality: 22, energy: 8 },
    ]) {
      expect(resolveAuthoritativeCharacter({ archetypeId: 'vanguard', allocation: bad }), String(bad))
        .toBeNull()
    }
  })

  it('rejects a class it does not know instead of substituting one', () => {
    // A silent default here is how the two class systems drifted apart: each
    // side quietly substituted its own archetype for the other's.
    expect(resolveAuthoritativeCharacter({ archetypeId: 'basalt-guardian', allocation: VANGUARD_BASE }))
      .toBeNull()
    expect(sanitizeFrontierArchetypeId('basalt-guardian')).toBeNull()
    expect(sanitizeFrontierArchetypeId('wizard')).toBeNull()
  })

  it('accepts a display name, so a client sending a label is understood', () => {
    // Only when unambiguous — a label is a convenience, an id is the contract.
    expect(sanitizeFrontierArchetypeId('Vanguard')).toBe('vanguard')
    expect(sanitizeFrontierArchetypeId('ARCANIST')).toBe('arcanist')
  })

  it('rejects a forged sheet that spends more points than the budget allows', () => {
    // THE cheat vector, and it invalidated the security claim written above
    // `resolveAuthoritativeCharacter`. A sheet is localStorage, so editing it is
    // one devtools line. The per-field checks — finite, non-negative — all
    // passed for `strength: 999`, and because the SERVER derives from the same
    // number it agreed to a 12 000 HP Vanguard.
    //
    // Two sides agreeing on a forged input is not authority. It is a shared bug
    // with extra steps.
    const forged = resolveAuthoritativeCharacter({
      archetypeId: 'vanguard',
      allocation: { strength: 999, dexterity: 10, vitality: 22, energy: 8 },
    })

    expect(forged).toBeNull()
  })

  it('still accepts a sheet that legally spends every free point', () => {
    // The fix must reject forgeries without rejecting a player who maxed the
    // budget. `baseAllocation` already spends 60 for the Vanguard, so 60 + the
    // 15 free points is the legal ceiling.
    const legal = resolveAuthoritativeCharacter({
      archetypeId: 'vanguard',
      allocation: { strength: 20, dexterity: 10, vitality: 37, energy: 8 },
    })

    expect(legal).not.toBeNull()
    expect(legal!.allocation.vitality).toBe(37)
  })

  it('never lets a non-finite allocation through', () => {
    expect(sanitizeFrontierAllocation({ strength: Number.NaN, dexterity: 0, vitality: 0, energy: 0 }))
      .toBeNull()
    expect(sanitizeFrontierAllocation({ strength: 1, dexterity: 1, vitality: 1, energy: 1 }))
      .not.toBeNull()
  })
})

describe('respawn keeps the character sheet', () => {
  it('re-derives the SAME character on a second pass', () => {
    // What `resetPlayerRuntimeState` does: take the player's stored sheet,
    // re-derive. If this is not idempotent, a respawn silently changes the
    // character — and since health is a pool, the change is invisible until the
    // player takes a hit at the new size.
    const spent = { strength: 20, dexterity: 10, vitality: 37, energy: 8 }
    const first = resolveAuthoritativeCharacter({ archetypeId: 'vanguard', allocation: spent })!
    const second = resolveAuthoritativeCharacter({ archetypeId: 'vanguard', allocation: spent })!

    expect(second.stats.maxHealth).toBe(first.stats.maxHealth)
    expect(second.stats.damageMultiplier).toBe(first.stats.damageMultiplier)
  })

  it('differs from the default sheet, so losing the sheet is detectable', () => {
    // The precondition for the previous test to mean anything: a spent sheet
    // and the archetype default must produce DIFFERENT health. If they were
    // equal, dropping the sheet on respawn would be unobservable — and
    // therefore undetectable.
    const spent = resolveAuthoritativeCharacter({
      archetypeId: 'vanguard',
      allocation: { strength: 20, dexterity: 10, vitality: 37, energy: 8 },
    })!
    const fallback = resolveAuthoritativeCharacter({
      archetypeId: 'vanguard',
      allocation: FRONTIER_ARCHETYPES.vanguard.baseAllocation,
    })!

    expect(spent.stats.maxHealth).toBeGreaterThan(fallback.stats.maxHealth)
  })

  it('accounts for the free points, so a valid sheet is recognised as spent', () => {
    // A player who spent nothing has `getRemainingAttributePoints === 15`. One
    // who spent all of it has 0. Both are legal; neither may be rejected.
    expect(getRemainingAttributePoints(FRONTIER_ARCHETYPES.vanguard.baseAllocation)).toBe(0)
    expect(getRemainingAttributePoints({ strength: 0, dexterity: 0, vitality: 0, energy: 0 })).toBe(15)
    // Clamped, so a corrupt save cannot produce a negative budget.
    expect(getRemainingAttributePoints({ strength: 99, dexterity: 99, vitality: 99, energy: 99 })).toBe(0)
  })
})

