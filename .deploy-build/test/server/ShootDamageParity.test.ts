/**
 * One trigger pull, one damage number — for players AND for mobs.
 *
 * THE BUG
 * -------
 * `player_shoot` has two damage paths:
 *
 *   players → options.applyDamage(hitId, rule.damage, actor.id)
 *   mobs    → options.damageFrontierMob(mobIndex, rule.damage, actor.id)
 *
 * `GameSession.applyDamage` looks the attacker up and multiplies by
 * `damageMultiplier`, then rounds and clamps. `damageFrontierMob` calls the
 * pack runtime directly and so bypassed all of it. A player with a damage buff
 * therefore hit players for more and mobs for less, from the same trigger
 * pull, and the two numbers on the same trigger could not be reconciled.
 *
 * Worse, the hit feedback still reported `damage: rule.damage` — the
 * pre-multiplier value. So a buffed shooter's marker read LOWER than the
 * damage the mob actually lost: the client was told one number and the mob's
 * HP bar did another.
 *
 * These tests pin the two halves that were out of step — the applied damage
 * and the reported damage — because fixing only one would leave the shooter
 * looking at a number that does not match the world.
 */

import { describe, expect, it } from 'vitest'
import {
  executeGameplayCommand,
  type GameplayCommandActor,
} from '../../server/src/gameplay/GameplayCommands'

interface HarnessOptions {
  damageMultiplier?: number
  mobHit?: boolean
}

function makeHarness(options: HarnessOptions = {}) {
  const events: any[] = []
  const mobDamage: Array<{ mobIndex: number; amount: number; sourceId: string }> = []
  const playerDamage: Array<{ targetId: string; amount: number }> = []

  const actor: GameplayCommandActor = {
    id: 'player_1',
    dead: false,
    equipment: ['pistol'],
    mana: 100,
    attackSpeed: 1,
    rotation: { x: 0, y: 0, z: 0 },
    damageMultiplier: options.damageMultiplier ?? 1,
  }

  executeGameplayCommand({
    actor,
    command: 'player_shoot',
    data: {
      weapon: 'pistol',
      origin: { x: 0, y: 1.65, z: 0 },
      direction: { x: 0, y: 0, z: 1 },
      shotId: 'shot_1',
      // Far enough in the past that the fire-rate gate always passes.
      timestamp: Date.now() - 5_000,
    },
    weaponStates: new Map(),
    canUseWeapons: () => true,
    syncPlayerEntity: () => {},
    dispatchGameplayCommand: () => {},
    sanitizeOrigin: () => ({ x: 0, y: 1.65, z: 0 }),
    sanitizeDirection: () => ({ x: 0, y: 0, z: 1 }),
    sanitizeTimestamp: () => Date.now() - 5_000,
    // A player hit, so both paths can be compared in the same shot.
    validateHitscan: () => 'player_2',
    applyDamage: (targetId: string, amount: number) => {
      // Mirror the session's own scaling, so this test compares the pack path
      // against the player path as the session actually implements it.
      playerDamage.push({ targetId, amount: Math.max(0, Math.round(amount * actor.damageMultiplier * 100) / 100) })
    },
    // `mobDistance`, NOT `distance`. The port's return type names it
    // `mobDistance` and the emitted event copies that key straight through, so
    // a `distance` here would ship `mobDistance: undefined` to the client
    // while every test in this file still passed — they never read it back.
    resolveMobHit: options.mobHit === false ? undefined : () => ({
      mobIndex: 7,
      mobGeneration: 3,
      mobDistance: 12,
    }),
    damageFrontierMob: (mobIndex: number, amount: number, sourcePlayerId: string) => {
      mobDamage.push({ mobIndex, amount, sourceId: sourcePlayerId })
    },
    pushGameplayEvent: (event: any) => events.push(event),

    // `player_shoot` never reaches these, but the options interface REQUIRES
    // them, so they are real stubs rather than filler. Three of them have
    // shapes that a plausible guess gets wrong, and the port is read on every
    // `use_ability`: `validateAbilityUse` must return the validation OBJECT,
    // not a boolean (`if (!validation.accepted) break` on a boolean is always
    // falsy, so every ability would silently no-op); `buildAbilityMovementIntent`
    // must return `undefined` and not `null`; `readFiniteNumber` takes ONE
    // argument and returns `undefined` rather than a fallback, because a
    // two-arg version would answer with a default instead of the real value.
    validateAbilityUse: () => ({ accepted: true, cooldownSec: 0, manaCost: 0 }),
    resolveAbilityProjectileTarget: () => null,
    buildAbilityMovementIntent: () => undefined,
    applyAbilityMovementStatuses: () => {},
    readFiniteNumber: (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined),
    clamp01: (value: number) => Math.max(0, Math.min(1, value)),
    allowDebugStatusHooks: false,
  })

  return { events, mobDamage, playerDamage, actor }
}

function pistolBaseDamage(): number {
  // The server's own weapon table, not a hard-coded number: this test is about
  // the RELATIONSHIP between the two paths, and hard-coding the base would
  // make it a test of the table instead.
  const { events } = makeHarness({ damageMultiplier: 1 })
  return events[0].mobHit.damage
}

describe('shoot damage parity between players and mobs', () => {
  it('scales mob damage by the shooter multiplier', () => {
    const { mobDamage } = makeHarness({ damageMultiplier: 2 })
    const base = pistolBaseDamage()

    expect(mobDamage).toHaveLength(1)
    expect(mobDamage[0].amount).toBeCloseTo(base * 2, 2)
  })

  it('scales the player path identically', () => {
    // The property that matters: ONE multiplier, applied the same way on both
    // paths, so the two numbers on a single trigger pull agree.
    const { mobDamage, playerDamage } = makeHarness({ damageMultiplier: 2 })

    expect(playerDamage).toHaveLength(1)
    expect(mobDamage[0].amount).toBe(playerDamage[0].amount)
  })

  it('leaves an unbuffed shot unchanged', () => {
    // Multiplier 1 must be the identity — a fix that accidentally doubled
    // everything would otherwise only show up in the buffed cases above.
    const { mobDamage, events } = makeHarness({ damageMultiplier: 1 })
    const base = pistolBaseDamage()

    expect(mobDamage[0].amount).toBeCloseTo(base, 2)
    expect(events[0].mobHit.damage).toBe(mobDamage[0].amount)
  })

  it('reports the damage it actually applied, not the raw weapon value', () => {
    // THE feedback bug. The marker showed `rule.damage` while the mob lost the
    // scaled figure, so a buffed shooter's number was simply wrong.
    const { events, mobDamage } = makeHarness({ damageMultiplier: 2 })

    const reported = events.find((e) => e.type === 'player_shoot')?.mobHit?.damage
    expect(reported).toBeDefined()
    expect(reported).toBe(mobDamage[0].amount)
  })

  it('rounds to two decimals like the player path', () => {
    // A fractional multiplier must not produce a 6-decimal mob figure while the
    // player path reports 2 — that is a visible divergence in the kill feed.
    //
    // The multiplier deliberately does NOT divide evenly, so the rounding is
    // actually exercised rather than merely satisfied: pistol base damage is
    // 25, so `25 * 1.006 = 25.15` and the correct answer on BOTH paths is
    // 25.15. A round multiplier would have produced a clean 25.00 either way,
    // and this test would have passed against the unfixed code too — which is
    // what a rounding test that only counts decimal places always does.
    //
    // 1.006, not 1.005. The decimal answer to `25 * 1.005` is 25.125, and
    // rounding that half-up would give 25.13 — but 1.005 is not representable in
    // binary, so the product lands at 25.124999999999996 and both paths
    // legitimately round DOWN to 25.12. Asserting 25.13 here was decimal
    // arithmetic run through a binary pipe; it tested the representation of a
    // literal, not the agreement between the two paths. 1.006 is equally
    // inexact as a literal but its product rounds to the same two-decimal value
    // either way, so the assertion is about rounding rather than about floats.
    const { mobDamage, playerDamage } = makeHarness({ damageMultiplier: 1.006 })

    expect(mobDamage[0].amount).toBe(25.15)
    expect(mobDamage[0].amount).toBe(playerDamage[0].amount)
  })

  it('never applies negative damage from a negative multiplier', () => {
    // `applyDamage` clamps at zero, so the mob path must clamp identically
    // rather than healing the mob.
    const { mobDamage } = makeHarness({ damageMultiplier: -1 })

    expect(mobDamage[0].amount).toBe(0)
  })
})
