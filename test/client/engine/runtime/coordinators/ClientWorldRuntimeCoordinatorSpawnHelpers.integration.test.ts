// @vitest-environment node
//
// W17-client-tests � client-side integration tests.
//
// Tests the W14 spawn-helpers integration: registerArenaSpawnPoints wires the
// SpawnSystem to a terrain ground-height function, and registerScriptedSpawnPoints
// wires it to a scripted level system. Both are cross-system integration points
// (spawn + terrain, spawn + level data) that W12/W13/W14 built and W17 covers
// with regression tests.
//
// These tests use a REAL SpawnSystem (not a mock) so they prove the helpers
// correctly register, clear, and tag spawn points end to end.

import { afterEach, describe, expect, it } from 'vitest'
import { SpawnSystem } from '@engine/gameplay/systems/spawning/SpawnSystem'
import {
  registerArenaSpawnPoints,
  registerScriptedSpawnPoints,
} from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorSpawnHelpers'

function makeContext(spawnSystem: SpawnSystem) {
  return {
    spawnSystem,
    scriptedLevelSystem: {
      getLevel: (_id: string) => undefined,
    } as never,
    weaponSystem: { importState: () => {} } as never,
    inventorySystem: { importState: () => {} } as never,
    prefabSystem: { importState: () => {} } as never,
    healthSystem: {} as never,
  }
}

function spawnPointsOf(spawnSystem: SpawnSystem) {
  return spawnSystem.listSpawnPoints()
}

afterEach(() => {
  // No module-level state to leak between these tests.
})

describe('registerArenaSpawnPoints � spawn + terrain integration', () => {
  it('clears existing points before registering a fresh circle', () => {
    const spawnSystem = new SpawnSystem(
      { getEntities: () => [] },
      { create: () => ({ addComponent: () => {} }) } as never,
    )
    spawnSystem.registerSpawnPoint({
      id: 'stale',
      position: { x: 999, y: 999, z: 999 },
      weight: 1,
      radius: 1,
      tags: ['stale'],
    })
    expect(spawnPointsOf(spawnSystem)).toHaveLength(1)

    const ctx = makeContext(spawnSystem)
    registerArenaSpawnPoints(ctx, 'test')

    const pts = spawnPointsOf(spawnSystem)
    expect(pts.some((p) => p.id === 'stale')).toBe(false)
    expect(pts.length).toBeGreaterThan(0)
  })

  it('test arena: 6 points in a ring at radius 7, plus a centre point', () => {
    const spawnSystem = new SpawnSystem(
      { getEntities: () => [] },
      { create: () => ({ addComponent: () => {} }) } as never,
    )
    const ctx = makeContext(spawnSystem)
    registerArenaSpawnPoints(ctx, 'test')

    const pts = spawnPointsOf(spawnSystem)
    const ring = pts.filter((p) => p.id.startsWith('test_spawn_'))
    const centre = pts.find((p) => p.id === 'test_center')

    expect(ring).toHaveLength(6)
    expect(centre).toBeDefined()
    expect(centre!.tags).toContain('player')
    expect(centre!.tags).toContain('prefab')
    expect(centre!.weight).toBeCloseTo(0.4, 6)
    expect(centre!.radius).toBeCloseTo(1.4, 6)
    expect(centre!.position).toEqual({ x: 0, y: 1, z: 0 })

    for (const p of ring) {
      expect(p.tags).toEqual(['player'])
      expect(p.weight).toBeCloseTo(1, 6)
      expect(p.radius).toBeCloseTo(1.6, 6)
      // On a flat floor (no groundHeightAt), y is clearance = 1.
      expect(p.position.y).toBeCloseTo(1, 6)
      const dist = Math.hypot(p.position.x, p.position.z)
      expect(dist).toBeCloseTo(7, 6)
    }
  })

  it('default arena: 8 points at radius 16', () => {
    const spawnSystem = new SpawnSystem(
      { getEntities: () => [] },
      { create: () => ({ addComponent: () => {} }) } as never,
    )
    const ctx = makeContext(spawnSystem)
    registerArenaSpawnPoints(ctx, 'default')

    const ring = spawnPointsOf(spawnSystem).filter((p) => p.id.startsWith('default_spawn_'))
    expect(ring).toHaveLength(8)
    for (const p of ring) {
      const dist = Math.hypot(p.position.x, p.position.z)
      expect(dist).toBeCloseTo(16, 6)
    }
  })

  it('forest arena: 8 points at radius 24, using the ground height sampler', () => {
    const spawnSystem = new SpawnSystem(
      { getEntities: () => [] },
      { create: () => ({ addComponent: () => {} }) } as never,
    )
    const calls: Array<{ x: number; z: number }> = []
    const groundHeightAt = (x: number, z: number) => {
      calls.push({ x, z })
      return Math.sin(x * 0.1) * 2 + 3 // rolling terrain between 1 and 5
    }
    const ctx = makeContext(spawnSystem)
    registerArenaSpawnPoints(ctx, 'forest', groundHeightAt)

    const ring = spawnPointsOf(spawnSystem).filter((p) => p.id.startsWith('forest_spawn_'))
    expect(ring).toHaveLength(8)
    expect(calls).toHaveLength(9)
    for (const p of ring) {
      const dist = Math.hypot(p.position.x, p.position.z)
      expect(dist).toBeCloseTo(24, 6)
      // y = groundHeightAt(x, z) + clearance(1)
      const expectedY = Math.sin(p.position.x * 0.1) * 2 + 3 + 1
      expect(p.position.y).toBeCloseTo(expectedY, 6)
    }
    // Centre point also uses the sampler.
    const centre = spawnPointsOf(spawnSystem).find((p) => p.id === 'forest_center')!
    expect(centre.position.y).toBeCloseTo(0 + 3 + 1, 6) // groundHeightAt(0,0) = 3, +1 clearance
    expect(calls.some((c) => c.x === 0 && c.z === 0)).toBe(true)
  })

  it('registered points are discoverable by tag through findSpawnPosition', () => {
    const spawnSystem = new SpawnSystem(
      { getEntities: () => [] },
      { create: () => ({ addComponent: () => {} }) } as never,
    )
    const ctx = makeContext(spawnSystem)
    registerArenaSpawnPoints(ctx, 'test')

    const found = spawnSystem.findSpawnPosition({ tag: 'player' })
    expect(found).toBeDefined()

    // The answer has to come from the REGISTRY, and this is a precise claim
    // rather than a "not the origin" guess: neither fallback path can produce
    // these coordinates. The spiral around the base starts 1.5 m out
    // (`clearance` + `attempt * 1.35`, attempt 0), and the origin fallback is
    // lifted by `SPAWN_FALLBACK_Y_LIFT` (2 m) — so `(0, 1, 0)` is reachable
    // ONLY as the arena's registered centre point, which sits on the origin by
    // design (see the `test_center` case above).
    //
    // The previous assertion forbade exactly `(0, 1, 0)`, i.e. it failed
    // whenever `weightedPick`'s roll chose the centre — a correct answer
    // reported as a regression, and it tripped at random in a full-suite run.
    const registered = spawnPointsOf(spawnSystem).filter((p) => p.tags.includes('player'))
    expect(registered.length).toBeGreaterThan(1)
    expect(
      registered.some(
        (p) => p.position.x === found.x && p.position.y === found.y && p.position.z === found.z,
      ),
      `findSpawnPosition returned ${JSON.stringify(found)}, which is not one of the ${registered.length} registered 'player' points`,
    ).toBe(true)
  })
})

describe('registerScriptedSpawnPoints � spawn + level data integration', () => {
  it('registers spawn points from a scripted level and returns the player spawn', () => {
    const spawnSystem = new SpawnSystem(
      { getEntities: () => [] },
      { create: () => ({ addComponent: () => {} }) } as never,
    )
    const level = {
      id: 'lobby_1',
      spawnPoints: [
        { x: 10, y: 2, z: 20 },
        { x: -10, y: 2, z: -20 },
      ],
      playerSpawn: { x: 10, y: 2, z: 20 },
    }
    const scriptedLevelSystem = {
      getLevel: (_id: string) => level,
    } as never
    const ctx = makeContext(spawnSystem)
    ctx.scriptedLevelSystem = scriptedLevelSystem

    const returned = registerScriptedSpawnPoints(ctx, 'lobby_1')

    const pts = spawnPointsOf(spawnSystem)
    expect(pts).toHaveLength(2)
    expect(pts[0]).toMatchObject({
      id: 'lobby_1_spawn_0',
      position: { x: 10, y: 2, z: 20 },
      weight: 1,
      radius: 1.8,
      tags: ['player'],
    })
    expect(pts[1]).toMatchObject({
      id: 'lobby_1_spawn_1',
      position: { x: -10, y: 2, z: -20 },
      weight: 1,
      radius: 1.8,
      tags: ['player'],
    })
    expect(returned).toEqual({ x: 10, y: 2, z: 20 })
  })

  it('falls back to level.playerSpawn when no spawnPoints array', () => {
    const spawnSystem = new SpawnSystem(
      { getEntities: () => [] },
      { create: () => ({ addComponent: () => {} }) } as never,
    )
    const level = {
      id: 'arena_1',
      playerSpawn: { x: 5, y: 1.6, z: 5 },
    }
    const scriptedLevelSystem = {
      getLevel: (_id: string) => level,
    } as never
    const ctx = makeContext(spawnSystem)
    ctx.scriptedLevelSystem = scriptedLevelSystem

    const returned = registerScriptedSpawnPoints(ctx, 'arena_1')

    const pts = spawnPointsOf(spawnSystem)
    expect(pts).toHaveLength(1)
    expect(pts[0].position).toEqual({ x: 5, y: 1.6, z: 5 })
    expect(returned).toEqual({ x: 5, y: 1.6, z: 5 })
  })

  it('falls back to the default origin when the level is missing', () => {
    const spawnSystem = new SpawnSystem(
      { getEntities: () => [] },
      { create: () => ({ addComponent: () => {} }) } as never,
    )
    const scriptedLevelSystem = {
      getLevel: () => undefined,
    } as never
    const ctx = makeContext(spawnSystem)
    ctx.scriptedLevelSystem = scriptedLevelSystem

    const returned = registerScriptedSpawnPoints(ctx, 'missing_level')

    const pts = spawnPointsOf(spawnSystem)
    expect(pts).toHaveLength(1)
    expect(pts[0].position).toEqual({ x: 0, y: 1.6, z: 0 })
    expect(returned).toEqual({ x: 0, y: 1.6, z: 0 })
  })

  it('clears existing points before registering scripted ones', () => {
    const spawnSystem = new SpawnSystem(
      { getEntities: () => [] },
      { create: () => ({ addComponent: () => {} }) } as never,
    )
    spawnSystem.registerSpawnPoint({
      id: 'stale',
      position: { x: 1, y: 1, z: 1 },
      weight: 1,
      radius: 1,
      tags: ['stale'],
    })
    const scriptedLevelSystem = {
      getLevel: () => ({ playerSpawn: { x: 0, y: 1.6, z: 0 } }),
    } as never
    const ctx = makeContext(spawnSystem)
    ctx.scriptedLevelSystem = scriptedLevelSystem

    registerScriptedSpawnPoints(ctx, 'any_level')

    const pts = spawnPointsOf(spawnSystem)
    expect(pts.some((p) => p.id === 'stale')).toBe(false)
    expect(pts).toHaveLength(1)
  })
})


