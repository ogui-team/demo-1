// @vitest-environment happy-dom
//
// Happy-dom marker copied from FrontierPackPatrol.test.ts: this file imports
// the same runtime through the same module graph, so it needs the same
// environment for the same empirical reason (the import chain reaches DOM).

/**
 * CM-1 server interest gate: mobs beyond `PACK_AI_INTEREST_RADIUS_METRES`
 * from every player are dormant — the server does not simulate them.
 *
 * Before this gate the snapshot broadcast was already filtered per player
 * (120 m AOI), but the simulation ticked the whole 10 km population every
 * tick: ~340 mobs deciding, integrating and separating for nobody. These
 * tests pin the gate itself, at the production radius and at an explicit
 * port override, so removing the gate (or moving the radius) fails here
 * rather than surfacing as a frame-rate report.
 */

import { describe, expect, it } from 'vitest'
import {
  FrontierPackRuntime,
  type FrontierPackRuntimePorts,
  type PackZone,
} from '../../server/src/actor/FrontierPackRuntime'

const TICK = 1 / 60

const ZONE: PackZone = {
  id: 'zone_interest',
  center: { x: 0, y: 0, z: 0 },
  radius: 40,
  populationTarget: 6,
  tier: 1,
  spawnerCount: 0,
  spawnRadius: 0,
  roster: [],
}

function makeRandom(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

interface Harness {
  runtime: FrontierPackRuntime
  setPlayer(x: number, z: number): void
  setRadius(metres: number): void
}

function makeRuntime(aiInterestRadiusMetres?: number): Harness {
  const player = { id: 'p1', position: { x: 10000, y: 0, z: 10000 }, dead: false }
  const ports: FrontierPackRuntimePorts = {
    sessionId: 'session-interest',
    random: makeRandom(777),
    getPlayers: () => [player],
    isPositionUsable: () => true,
    getWalkableSurfaceHeightAt: () => 0,
    applyDamageToPlayer: () => {},
    rollLoot: () => [],
    ...(aiInterestRadiusMetres !== undefined ? { aiInterestRadiusMetres } : {}),
  }
  const runtime = new FrontierPackRuntime(ports)
  runtime.setZones([ZONE])
  return {
    runtime,
    setPlayer(x: number, z: number) {
      player.position.x = x
      player.position.z = z
    },
    setRadius(metres: number) {
      ports.aiInterestRadiusMetres = metres
    },
  }
}

function positionsOf(runtime: FrontierPackRuntime): string {
  return runtime
    .listMobs()
    .map((m) => `${m.index}:${m.position.x.toFixed(4)},${m.position.z.toFixed(4)}`)
    .join('|')
}

describe('CM-1: frontier pack AI interest gate', () => {
  it('never spawns a zone no player is near', () => {
    // Player 10 km away: the zone is dormant, so reconcile must not fill it.
    // A gate that only skipped movement (but still spawned) would leave a
    // full population standing around — this asserts the population itself
    // is the gated thing.
    const { runtime } = makeRuntime()
    for (let i = 0; i < 600; i += 1) runtime.tick(TICK)
    expect(runtime.getMobCount(), 'a dormant zone spawned mobs').toBe(0)
    const diagnostics = runtime.getDiagnostics()
    expect(diagnostics.activeZones).toBe(0)
  })

  it('freezes a live population in place when the last player leaves, and resumes on return', () => {
    const { runtime, setPlayer } = makeRuntime()
    // 100 m out: interest-active, beyond aggro, herd wanders.
    setPlayer(100, 0)
    for (let i = 0; i < 1200; i += 1) runtime.tick(TICK)
    expect(runtime.getMobCount()).toBe(ZONE.populationTarget)
    const awakePositions = positionsOf(runtime)

    // Player leaves: every mob must freeze EXACTLY (no drift, no separation
    // nudge, no herd advance). Exact string equality is the claim — a gate
    // that merely slowed far mobs would still move them.
    setPlayer(5000, 5000)
    for (let i = 0; i < 600; i += 1) runtime.tick(TICK)
    expect(positionsOf(runtime), 'dormant mobs moved').toBe(awakePositions)
    const dormant = runtime.getDiagnostics()
    expect(dormant.dormantMobs).toBe(runtime.getMobCount())
    expect(dormant.activeZones).toBe(0)

    // Player returns: simulation resumes from the frozen positions (no
    // catch-up leap, no respawn) and mobs move again within a few ticks.
    setPlayer(100, 0)
    for (let i = 0; i < 120; i += 1) runtime.tick(TICK)
    expect(positionsOf(runtime), 'mobs did not resume after re-entry').not.toBe(awakePositions)
    expect(runtime.getMobCount()).toBe(ZONE.populationTarget)
  })

  it('gates per-mob at an explicit radius: far mobs frozen while near mobs move', () => {
    // Constructive setup, not probabilistic: spawn the population under a
    // wide radius, stand the player ON one mob, then shrink the radius to
    // 10 m. That mob is inside by construction; the farthest mob is the
    // frozen witness. (Asserting "some mob happened to spawn within 10 m
    // of the centre" would be a coin flip against the spawn disc.)
    const { runtime, setPlayer, setRadius } = makeRuntime(150)
    setPlayer(0, 0)
    runtime.tick(TICK)
    expect(runtime.getMobCount()).toBe(ZONE.populationTarget)

    const spawned = runtime.listMobs()
    const near = spawned.reduce((best, m) =>
      Math.hypot(m.position.x, m.position.z) < Math.hypot(best.position.x, best.position.z) ? m : best,
    )
    // 8 m east of the mob: inside the 10 m interest radius and inside
    // detection, but OUTSIDE melee stop range — a mob standing exactly on
    // the player correctly does not move (it is already at its stop point,
    // attacking), so "near mob moved" needs the gap.
    setPlayer(near.position.x + 8, near.position.z)
    setRadius(10)

    const far = spawned.reduce((best, m) =>
      Math.hypot(m.position.x - near.position.x, m.position.z - near.position.z) >
      Math.hypot(best.position.x - near.position.x, best.position.z - near.position.z)
        ? m
        : best,
    )
    expect(
      Math.hypot(far.position.x - near.position.x, far.position.z - near.position.z),
      'every mob spawned within 10 m of the witness — pick another seed',
    ).toBeGreaterThan(10)

    const farBefore = `${far!.position.x},${far!.position.z}`
    const nearBefore = `${near!.position.x},${near!.position.z}`
    for (let i = 0; i < 600; i += 1) runtime.tick(TICK)
    expect(`${far!.position.x},${far!.position.z}`, 'far mob simulated').toBe(farBefore)
    expect(`${near!.position.x},${near!.position.z}`, 'near mob never moved').not.toBe(nearBefore)
    expect(runtime.getDiagnostics().aiInterestRadiusMetres).toBe(10)
  })
})
