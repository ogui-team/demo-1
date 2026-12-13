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
 * The mob attack cycle: a mob that tells you it is about to hit you.
 *
 * WHAT WAS MISSING
 * ----------------
 * `PackMobState` declared five states and the runtime only ever assigned
 * three. `idle` and `dead` were unreachable; `attack` did not exist at all.
 * A mob that closed to melee range stopped moving and applied
 * `maxHealth * 0.05` on a flat 0.9 s timer, so "about to hit me" and
 * "standing next to me" were the same picture. The player got a damage
 * number with no tell and no way to react to one.
 *
 * That is the worst possible failure for a melee enemy and it is invisible in
 * code review, because "applies damage on a cooldown" reads as correct. What
 * was missing was not the damage — it was the state that says a hit is
 * coming.
 *
 * THE CYCLE
 * ---------
 *   chase → attack (windup, replicated, no damage yet)
 *         → hit lands
 *         → cooldown (still in `attack`, so the client keeps the recovery pose)
 *         → chase
 *
 * Damage fires on the frame the windup completes, so the tell the client
 * draws and the damage the server applies are the same event rather than two
 * independently-tuned timers.
 *
 * The subtle part, and the reason this file exists beyond "does it hurt":
 * `decideState` runs every tick and would reset a windup mob straight back to
 * `chase`, zeroing `stateSeconds` — so the windup could never complete and
 * the hit could never land. The mob would flicker into the attack pose and
 * back out forever. A test that only checks "damage happens eventually"
 * would have passed while the feature did not work.
 */

import { describe, expect, it } from 'vitest'
import {
  FrontierPackRuntime,
  type FrontierPackRuntimePorts,
  type PackZone,
} from '../../server/src/actor/FrontierPackRuntime'
import {
  PACK_ATTACK_COOLDOWN_SECONDS,
  PACK_ATTACK_WINDUP_SECONDS,
  PackStateBits,
  decodePackState,
  encodePackState,
} from '../../packages/shared-contracts/src/gameplay/frontier-pack'

const TICK = 1 / 60

function makePorts(overrides: Partial<FrontierPackRuntimePorts> = {}) {
  // CM-1 interest witness at (100, 0): keeps the zone awake so it spawns,
  // >= 60 m from every spawn point — beyond detection range, never a target.
  const players: Array<{ id: string; position: { x: number; y: number; z: number }; dead: boolean }> = [
    { id: 'witness', position: { x: 100, y: 0, z: 0 }, dead: false },
  ]
  const damages: Array<{ playerId: string; amount: number; sourceId: string }> = []

  const ports: FrontierPackRuntimePorts = {
    sessionId: 'session-1',
    random: () => 0.5,
    getPlayers: () => players,
    isPositionUsable: () => true,
    getWalkableSurfaceHeightAt: () => 0,
    applyDamageToPlayer: (playerId, amount, sourceId) => {
      damages.push({ playerId, amount, sourceId })
    },
    rollLoot: () => [],
    ...overrides,
  }

  return { ports, players, damages }
}

const ZONE: PackZone = {
  id: 'zone_1',
  center: { x: 0, y: 0, z: 0 },
  radius: 40,
  populationTarget: 1,
  tier: 1,
  spawnerCount: 0,
  spawnRadius: 0,
  roster: [],
}

/** A runtime with one mob and a player standing on top of it. */
function engaged() {
  const { ports, players, damages } = makePorts()
  const runtime = new FrontierPackRuntime(ports)
  runtime.setZones([ZONE])
  runtime.tick(TICK)
  const mob = runtime.listMobs()[0]
  players.push({ id: 'player_1', position: { ...mob.position }, dead: false })
  return { runtime, mob, players, damages }
}

function tickFor(runtime: FrontierPackRuntime, seconds: number): void {
  const steps = Math.round(seconds / TICK)
  for (let i = 0; i < steps; i += 1) runtime.tick(TICK)
}

describe('pack mob attack cycle', () => {
  it('enters the attack state instead of hitting from a standstill', () => {
    // The core regression. A mob in melee range must ANNOUNCE its swing.
    const { runtime, mob } = engaged()
    runtime.tick(TICK)
    expect(mob.state).toBe('chase')

    // Cooldown has to elapse before the first swing may start.
    tickFor(runtime, PACK_ATTACK_COOLDOWN_SECONDS + 0.05)
    expect(mob.state).toBe('attack')
  })

  it('applies no damage during the windup', () => {
    // The whole point of a tell: the player has a window in which they are
    // not being hit yet. If damage landed here, the windup would be a lie.
    const { runtime, damages } = engaged()
    tickFor(runtime, PACK_ATTACK_COOLDOWN_SECONDS + 0.05)
    expect(damages).toHaveLength(0)
  })

  it('lands the hit exactly when the windup completes', () => {
    const { runtime, damages } = engaged()
    // Through cooldown plus most of the windup — still no hit.
    tickFor(runtime, PACK_ATTACK_COOLDOWN_SECONDS + PACK_ATTACK_WINDUP_SECONDS * 0.5)
    expect(damages).toHaveLength(0)

    // Past the windup. The hit is due.
    tickFor(runtime, PACK_ATTACK_WINDUP_SECONDS * 0.75)
    expect(damages.length).toBeGreaterThan(0)
  })

  it('survives the tick that follows the windup', () => {
    // THE regression that a "damage eventually happens" test would miss.
    //
    // `decideState` runs before `resolveMelee` every tick. A windup mob whose
    // state gets reset to `chase` has its `stateSeconds` zeroed, so the windup
    // restarts from zero every frame and can never complete. The mob flickers
    // into the attack pose and back out, and NO damage ever lands.
    //
    // Ticking a long way past the windup is the only way to observe this: a
    // test that stops one tick after the state change sees a plausible
    // intermediate frame and calls it fine.
    const { runtime, damages } = engaged()

    // Ten full windup+cooldown cycles. If the state were being reset, the
    // damage count would be zero.
    tickFor(runtime, (PACK_ATTACK_WINDUP_SECONDS + PACK_ATTACK_COOLDOWN_SECONDS) * 10)

    expect(damages.length).toBeGreaterThan(0)
  })

  it('stays planted during the windup instead of wandering off', () => {
    // `integrate`'s `default` branch caught `attack` and sent the mob onto its
    // wander orbit DURING its own swing. The tell would fire while the mob
    // visibly walked away, and the range check would then abandon the swing.
    const { runtime, mob } = engaged()
    tickFor(runtime, PACK_ATTACK_COOLDOWN_SECONDS + 0.05)
    expect(mob.state).toBe('attack')

    const x = mob.position.x
    const z = mob.position.z
    tickFor(runtime, PACK_ATTACK_WINDUP_SECONDS * 0.5)

    expect(mob.position.x).toBeCloseTo(x, 5)
    expect(mob.position.z).toBeCloseTo(z, 5)
  })

  it('keeps attacking rather than attacking exactly once', () => {
    // One hit per swing is a mob that hits you once and then stands there
    // doing nothing, which is a different and equally broken game.
    const { runtime, damages } = engaged()
    tickFor(runtime, (PACK_ATTACK_WINDUP_SECONDS + PACK_ATTACK_COOLDOWN_SECONDS) * 5)

    expect(damages.length).toBeGreaterThan(2)
    // Still bounded: not one per tick.
    expect(damages.length).toBeLessThan(20)
  })

  it('abandons the swing when the target leaves melee range', () => {
    // A committed mob must not hit a player who walked away during the
    // telegraph, and must rejoin the chase rather than stay stuck in a windup
    // that can never complete.
    const { runtime, mob, players, damages } = engaged()
    tickFor(runtime, PACK_ATTACK_COOLDOWN_SECONDS + 0.05)
    expect(mob.state).toBe('attack')

    // 10 m, not 30. Melee range is 2.2 m and the swing is abandoned past
    // `meleeRange * 1.2`; aggro is held to `detectionRange * 1.2`, which for
    // `pack_common_low` is 16 * 1.2 = 19.2 m. 30 m is therefore past aggro as
    // well, so it never reached the abandon branch in `resolveMelee` at all —
    // it measured `decideState` dropping a target the mob cannot see, and left
    // the branch this test exists for unexercised. (The server runtime has no
    // leash; the 30 m one belongs to the client's `FrontierPackSystem`.)
    // By id, not index: players[0] is the CM-1 interest witness.
    players.find((p) => p.id === 'player_1')!.position = { x: mob.position.x + 10, y: 0, z: mob.position.z }
    runtime.tick(TICK)
    expect(mob.state).toBe('chase')
    expect(damages).toHaveLength(0)
  })
})

describe('pack state encoding', () => {
  it('round-trips every state, including attack', () => {
    // The encoder lived in three hand-rolled copies while a comment in one of
    // them claimed it lived in shared-contracts so the client and server could
    // not drift. They were byte-identical, and adding a state meant editing all
    // three. This is the pair that makes that impossible now.
    const states = ['idle', 'wander', 'chase', 'attack', 'return', 'dead'] as const
    for (const state of states) {
      expect(decodePackState(encodePackState(state)), `round trip failed for ${state}`).toBe(state)
    }
  })

  it('gives attack its own bit, clear of the dirty flag', () => {
    // The bitmask was chosen precisely so a new state is a new bit rather than
    // a widened enum. If `Attack` collided with `Dirty` the client could not
    // tell a health change from a windup.
    expect(PackStateBits.Attack & PackStateBits.Dirty).toBe(0)
    expect(PackStateBits.Attack & PackStateBits.Chase).toBe(0)
  })

  it('does not disturb the historical bit values', () => {
    // An old client reading a new server must still decode the five states it
    // knows. `Attack` was therefore allocated ABOVE `Dirty`, not below it.
    expect(PackStateBits.Idle).toBe(1)
    expect(PackStateBits.Wander).toBe(2)
    expect(PackStateBits.Chase).toBe(4)
    expect(PackStateBits.Return).toBe(8)
    expect(PackStateBits.Dead).toBe(16)
    expect(PackStateBits.Dirty).toBe(32)
  })

  it('decodes a winding-up mob as attack, not as chase', () => {
    // A mob that is still chasing its victim but has committed to a swing. The
    // client needs the commit, because that is what starts the windup
    // animation; a client that decoded this as `chase` would show no tell.
    expect(decodePackState(PackStateBits.Attack)).toBe('attack')
    // And dead still beats attack, so a mob killed mid-swing is a corpse.
    expect(decodePackState(PackStateBits.Attack | PackStateBits.Dead)).toBe('dead')
  })
})
