/**
 * Zone population must be stable, and must not churn mob objects.
 *
 * A NOTE ON WHAT THIS GUARDS
 * --------------------------
 * While fixing the lured-mob despawn leak I first wrote `mobsStrayedFrom`
 * with the radius test inverted — `if (far) continue` — which returns the
 * mobs that are still INSIDE their zone and skips the ones that left. The
 * reconcile loop then removed exactly the healthy ones and respawned
 * replacements, every tick.
 *
 * That failure is close to invisible, which is why it gets its own file:
 *
 *  - `getMobCount()` stays correct, because a replacement mob is spawned in
 *    the same tick. Every population assertion in the suite kept passing.
 *  - The zone's mobs are *objects*, so the replacement is a fresh one. Any
 *    test holding a reference sees it frozen at its spawn state — `state`
 *    never leaves `'wander'`, and `stateSeconds` never exceeds one `dt`, so
 *    the entire attack cycle silently stops running.
 *
 * So "the population is right" and "the population is stable" are different
 * properties, and only the second one catches this.
 */

import { describe, expect, it } from 'vitest'
import {
  FrontierPackRuntime,
  type FrontierPackRuntimePorts,
  type PackZone,
} from '../../server/src/actor/FrontierPackRuntime'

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
  populationTarget: 6,
  tier: 1,
  spawnerCount: 0,
  spawnRadius: 0,
  roster: [],
}

describe('pack population stability', () => {
  it('keeps the same mob objects across ticks', () => {
    // THE regression. Object identity, not count: a replacement mob satisfies
    // every count-based assertion while this one fails.
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(TICK)

    const before = runtime.listMobs()
    expect(before).toHaveLength(ZONE.populationTarget)

    for (let tick = 0; tick < 120; tick += 1) runtime.tick(TICK)
    const after = runtime.listMobs()

    // Same slots, same generations, same object instances.
    expect(after.map((m) => m.index).sort((a, b) => a - b))
      .toEqual(before.map((m) => m.index).sort((a, b) => a - b))
    for (const mob of before) {
      const still = after.find((candidate) => candidate.index === mob.index)
      expect(still, `slot ${mob.index} was replaced`).toBe(mob)
    }
  })

  it('holds the population steady over a long run with a player present', () => {
    // The chase path moves mobs every tick, so this is where a distance-based
    // population test is most likely to start evicting healthy mobs.
    const { ports, players } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(TICK)

    const mob = runtime.listMobs()[0]
    players.push({ id: 'player_1', position: { ...mob.position }, dead: false })

    for (let tick = 0; tick < 600; tick += 1) {
      runtime.tick(TICK)
      expect(runtime.getMobCount(), `population collapsed at tick ${tick}`)
        .toBe(ZONE.populationTarget)
    }
  })

  it('keeps a mob inside its own zone rather than reaping it', () => {
    // A mob standing at the zone centre is the opposite of a stray. If the
    // stray test is inverted this is the mob that gets deleted.
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(TICK)

    const mob = runtime.listMobs()[0]
    mob.position = { ...ZONE.center }
    mob.spawnPosition = { ...ZONE.center }

    runtime.tick(TICK)
    expect(runtime.listMobs()).toContain(mob)
  })

  it('reclaims a mob that was lured out of its zone', () => {
    // The other half, and the reason the stray test exists at all. A mob pulled
    // far past the radius is no longer serving its zone, so the zone refills
    // and the total must not drift above the authored budget.
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(TICK)

    const mob = runtime.listMobs()[0]
    // Teleport it far outside the zone, as a kited pack would end up.
    mob.position = { x: ZONE.radius * 10, y: 0, z: 0 }
    mob.targetPlayerId = null

    runtime.tick(TICK)
    expect(runtime.getMobCount()).toBe(ZONE.populationTarget)
  })
})
