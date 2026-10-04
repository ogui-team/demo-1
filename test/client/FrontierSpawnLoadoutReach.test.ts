/**
 * The loadout must be able to reach across an open field.
 *
 * THE BUG
 * -------
 * A player spawned into the Aurelia frontier with a 3.0 m melee blade as their
 * only weapon, and reported "the zombies have no hitbox".
 *
 * The hitbox was always there. Two separate things put the blade in their hand:
 *
 * 1. `AureliaFrontierMode.getSpawnLoadout` listed `['shortsword', 'pistol',
 *    'shotgun']`. `buildOfflineInventory` equips the FIRST `weapon_` item it is
 *    handed and `ToolbarSystem` activates that slot — so "first in the list" is
 *    "in your hand at spawn", and the first item was a sword.
 *
 * 2. `applyProfileToSpawnLoadout` made the archetype's start items an OVERRIDE
 *    of that whole list: `weapons.length > 0 ? weapons : baseLoadout.weapons`.
 *    `FRONTIER_ARCHETYPES.vanguard.startItems` is a single `shortsword`, so
 *    picking the default first archetype deleted the pistol and the shotgun and
 *    left the player holding nothing but the sword.
 *
 * And a miss is nearly invisible, which is why this presented as a missing
 * hitbox rather than as a wrong weapon: the shortsword has `muzzleFlash: false`
 * and inherits a 3.6 m, 60 ms beam tracer, and the hitscan miss branch emits no
 * impact VFX at all. A shot that cannot reach anything and a shot that never
 * fired look identical on screen.
 *
 * The fix is two rules, both asserted below:
 *   - a mode's first weapon is a FIREARM, because reach is the thing that was
 *     missing;
 *   - a character profile ADDS to the mode's kit rather than replacing it.
 */

import { describe, expect, it } from 'vitest'
import { applyProfileToSpawnLoadout } from '../../client/src/4-runtime/runtime/coordinators/AureliaCharacterProfileBinding'
import { AURELIA_FRONTIER_MODE_ID, AureliaFrontierMode } from '../../client/src/2-systems/gameplay/modes/AureliaFrontierMode'
import {
  MELEE_REACH_METERS,
  WEAPON_PRESETS,
  resolveWeaponReach,
} from '../../packages/shared-contracts/src/gameplay/weapons'
import { FRONTIER_ARCHETYPES } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierContracts'

/** Anything a player has to be able to fight from across a district. */
const MELEE_REACH = MELEE_REACH_METERS

/**
 * Effective reach, via the same helper the loadout builder and the server's
 * authoritative weapon rule use.
 *
 * NOT `preset.range ?? 0`. That expression is what the server used before, and
 * it reports ZERO for every projectile weapon — the Spirit-Swarm Staff included
 * — because a projectile reaches `speed * lifetime` and has no `range` field at
 * all. Testing reach through that expression would have called the Arcanist's
 * staff a melee weapon and demanded a fix that was not needed.
 */
function reachOf(weaponId: string): number {
  const preset = WEAPON_PRESETS[weaponId as keyof typeof WEAPON_PRESETS]
  return preset ? resolveWeaponReach(preset as never) : 0
}

const mode = new AureliaFrontierMode()

/** Mirrors `buildOfflineInventory`: the first weapon_ item is the one equipped. */
function equippedOnSpawn(loadout: { weapons: string[] }): string {
  const first = loadout.weapons.find((id) => id.startsWith('weapon_'))
  return (first ?? loadout.weapons[0] ?? '').replace(/^weapon_/, '')
}

/**
 * A real allocation.
 *
 * `allocation: {}` made `deriveFrontierStats` return NaN for five of six fields —
 * `undefined * 9` is NaN, and `Number(NaN.toFixed(3))` is NaN. Nothing threw, so
 * an assertion like `expect(merged.maxHealth).not.toBe(base.maxHealth)` passed
 * VACUOUSLY, proving nothing. This is the Vanguard's own default sheet.
 */
const REAL_ALLOCATION = { strength: 20, dexterity: 10, vitality: 22, energy: 8 }

function profile(archetypeId: string) {
  return { archetypeId, allocation: { ...REAL_ALLOCATION } } as never
}

describe('frontier spawn loadout', () => {
  it('spawns the player with something that can reach across a district', () => {
    // THE regression. A 3 m blade cannot answer a zombie at 10 m, and the miss
    // is visually silent, so the player experiences a missing hitbox rather than
    // an unreachable weapon.
    const equipped = equippedOnSpawn(mode.getSpawnLoadout('p1'))

    expect(equipped).not.toBe('')
    expect(
      reachOf(equipped),
      `the equipped weapon "${equipped}" must out-range ${MELEE_REACH}m`,
    ).toBeGreaterThan(MELEE_REACH)
  })

  it('equips a firearm first, not a blade', () => {
    // Stated separately from the range check so a future retune that drops the
    // pistol's range says WHICH assumption broke, instead of failing an
    // inequality that reads like a range problem.
    expect(equippedOnSpawn(mode.getSpawnLoadout('p1'))).toBe('pistol')
  })

  it('still offers the melee answer', () => {
    // The sword stays. Close quarters still exist; what changed is only which
    // weapon is in hand at spawn.
    expect(mode.getSpawnLoadout('p1').weapons).toContain('shortsword')
  })

  it('keeps every weapon resolvable', () => {
    // A loadout id with no preset would equip as nothing at all, which is the
    // same symptom for a different reason.
    for (const rawId of mode.getSpawnLoadout('p1').weapons) {
      const id = rawId.replace(/^weapon_/, '')
      expect(WEAPON_PRESETS[id as keyof typeof WEAPON_PRESETS], `unresolvable loadout id ${rawId}`)
        .toBeDefined()
    }
  })
})

describe('character profile loadout merge', () => {
  it('ADDS the archetype weapon instead of replacing the mode kit', () => {
    // THE second half of the bug. The Vanguard's start items are a single
    // shortsword, and replacing the mode list with that list left the player
    // with a sword and nothing else — which is how the default first archetype
    // produced the worst version of the problem.
    const merged = applyProfileToSpawnLoadout(mode.getSpawnLoadout('p1'), profile('vanguard'))

    expect(merged.weapons).toContain('pistol')
    expect(merged.weapons).toContain('shotgun')
    expect(merged.weapons).toContain('shortsword')
  })

  it('spawns every archetype holding something with reach', () => {
    // Every archetype, not just the Vanguard, and this is where the FIRST
    // version of the merge failed: it put the archetype's weapons ahead of the
    // mode's, so the Vanguard still opened holding the 3.0 m blade. Fixing
    // "the kit was deleted" without also fixing "the kit cannot fight" would
    // have left the reported bug completely intact.
    for (const [archetypeId] of Object.entries(FRONTIER_ARCHETYPES)) {
      const merged = applyProfileToSpawnLoadout(mode.getSpawnLoadout('p1'), profile(archetypeId))
      const equipped = equippedOnSpawn(merged)

      expect(
        reachOf(equipped),
        `${archetypeId}: equipped "${equipped}" cannot out-reach ${MELEE_REACH}m`,
      ).toBeGreaterThan(MELEE_REACH)
    }
  })

  it('still gives the archetype its own weapon, just not as the only one held', () => {
    // The merge must not have degenerated into "ignore the sheet, give the mode
    // kit" — that would satisfy the reach assertion while deleting the reason
    // a character sheet exists.
    const merged = applyProfileToSpawnLoadout(mode.getSpawnLoadout('p1'), profile('vanguard'))
    expect(merged.weapons).toContain('shortsword')
    expect(merged.weapons.length).toBeGreaterThan(1)
  })

  it('never hands the player an empty hand', () => {
    for (const [archetypeId] of Object.entries(FRONTIER_ARCHETYPES)) {
      const merged = applyProfileToSpawnLoadout(mode.getSpawnLoadout('p1'), profile(archetypeId))
      expect(merged.weapons.length, `${archetypeId} spawned unarmed`).toBeGreaterThan(0)
    }
  })

  it('does not duplicate a weapon that both the archetype and the mode list', () => {
    // The normal case, not an edge case: `shortsword` is the Vanguard's
    // signature AND the mode's close-quarters answer. Without dedupe the player
    // holds two identical blades.
    const merged = applyProfileToSpawnLoadout(mode.getSpawnLoadout('p1'), profile('vanguard'))
    const swords = merged.weapons.filter((id) => id.replace(/^weapon_/, '') === 'shortsword')
    expect(swords).toHaveLength(1)
  })

  it('leaves the mode loadout untouched when there is no profile', () => {
    const base = mode.getSpawnLoadout('p1')
    expect(applyProfileToSpawnLoadout(base, null)).toBe(base)
  })

  it('still lets the archetype override the stats', () => {
    // The header's rule is correct for stats, and the loadout merge must not
    // have turned the whole function into a union: a Vanguard that inherited
    // the mode's 160 health would not be a Vanguard.
    const base = mode.getSpawnLoadout('p1')
    const merged = applyProfileToSpawnLoadout(base, profile('vanguard'))

    // A real number, not NaN — `expect(NaN).not.toBe(160)` passes vacuously,
    // which is why this asserts a finite value explicitly first.
    expect(Number.isFinite(merged.maxHealth), 'maxHealth must be a real number').toBe(true)
    expect(merged.maxHealth).toBeGreaterThan(0)
    expect(merged.maxHealth).not.toBe(base.maxHealth)
    expect(merged.playerClass).toBe(FRONTIER_ARCHETYPES.vanguard.label)
  })
})

describe('weapon reach resolution', () => {
  it('gives a projectile weapon its travel reach, not zero', () => {
    // THE data bug found alongside the loadout bug. `getAuthoritativeWeaponRule`
    // did `range: definition.range ?? 0`, and a projectile preset has no `range`
    // field at all — so the Spirit-Swarm Staff reported an authoritative range
    // of ZERO, making a spellcaster's staff a melee weapon to any server-side
    // range test.
    const staff = WEAPON_PRESETS.spiritSwarmStaff as never as {
      projectile?: { speed: number; lifetime: number }
    }
    expect(staff.projectile).toBeDefined()

    expect(reachOf('spiritSwarmStaff')).toBeCloseTo(
      staff.projectile!.speed * staff.projectile!.lifetime,
      5,
    )
    expect(reachOf('spiritSwarmStaff')).toBeGreaterThan(MELEE_REACH)
  })

  it('still reports a melee weapon as melee', () => {
    expect(reachOf('shortsword')).toBeCloseTo(MELEE_REACH, 5)
    expect(reachOf('shortsword')).not.toBeGreaterThan(MELEE_REACH)
  })

  it('reads an explicit range when the preset has one', () => {
    // The projectile branch must not shadow a real `range` field.
    expect(reachOf('pistol')).toBeGreaterThan(MELEE_REACH)
  })
})

describe('frontier mode identity', () => {
  it('is the frontier mode the loadout above belongs to', () => {
    // Guards against this file testing a loadout that nothing ships with.
    expect(mode.name).toBe(AURELIA_FRONTIER_MODE_ID)
  })
})