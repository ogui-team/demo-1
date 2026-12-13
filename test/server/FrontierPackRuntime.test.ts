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
 * FrontierPackRuntime — the population, without a session.
 *
 * Everything here runs against plain-number fakes. That is the reason the pack
 * runtime was written as a port rather than a move: this file exists, and it
 * would be impossible if the server imported the client's systems.
 */

import { describe, expect, it, vi } from 'vitest'
import {
  FrontierPackRuntime,
  MAX_FRONTIER_PACK_ACTORS,
  PACK_ARCHETYPES_BY_ID,
  type FrontierPackRuntimePorts,
  type FrontierMobDeath,
  type PackZone,
} from '../../server/src/actor/FrontierPackRuntime'
import {
  PACK_ATTACK_COOLDOWN_SECONDS,
  PACK_ATTACK_WINDUP_SECONDS,
} from '../../packages/shared-contracts/src/gameplay/frontier-pack'

const TICK = 1 / 60

function makePorts(overrides: Partial<FrontierPackRuntimePorts> = {}) {
  // CM-1 interest witness at (100, 0): keeps the zone awake (interest radius
  // 150 m + zone radius) so it spawns, but sits >= 60 m from every spawn
  // point in the 40 m disc — beyond the 28 m maximum detection range, so it
  // can never aggro or steal a target from the player a test stages.
  const players: Array<{ id: string; position: { x: number; y: number; z: number }; dead: boolean }> = [
    { id: 'witness', position: { x: 100, y: 0, z: 0 }, dead: false },
  ]
  const damages: Array<{ playerId: string; amount: number; sourceId: string }> = []

  const ports: FrontierPackRuntimePorts = {
    sessionId: 'session-1',
    random: () => 0.5,
    getPlayers: () => players,
    // Open world by default; individual tests narrow this.
    isPositionUsable: () => true,
    // A flat world at y = 0; the terrain-seating tests raise the ground.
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
  populationTarget: 8,
  tier: 1,
  spawnerCount: 0,
  // Zero spawners means "sample the whole disc", which is what these tests
  // want: they assert population and state, not placement density. The
  // spawner-cluster path is covered in FrontierZoneArming.test.ts.
  spawnRadius: 0,
  // No roster: these tests assert population and state, and the band fallback
  // keeps that true. Roster→archetype rolling is pinned in the archetype
  // describe block below and in the shared variant-matrix test.
  roster: [],
}

describe('FrontierPackRuntime population', () => {
  it('does nothing without zones', () => {
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.tick(1 / 60)
    expect(runtime.getMobCount()).toBe(0)
  })

  it('fills a zone to its population target', () => {
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(1 / 60)

    expect(runtime.getMobCount()).toBe(ZONE.populationTarget)
  })

  it('holds the population steady across many ticks', () => {
    // The whole point of a *target* rather than a command: a pack that spawns
    // once and then drifts, or a pack that grows without bound, both look fine
    // on tick one.
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    for (let tick = 0; tick < 300; tick += 1) runtime.tick(1 / 60)

    expect(runtime.getMobCount()).toBe(ZONE.populationTarget)
  })

  it('despawns when the target drops, and refills when it rises', () => {
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(1 / 60)
    expect(runtime.getMobCount()).toBe(8)

    runtime.setZones([{ ...ZONE, populationTarget: 3 }])
    runtime.tick(1 / 60)
    expect(runtime.getMobCount()).toBe(3)

    runtime.setZones([{ ...ZONE, populationTarget: 6 }])
    runtime.tick(1 / 60)
    expect(runtime.getMobCount()).toBe(6)
  })

  it('never exceeds the actor cap', () => {
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    // A target far above the cap must be clamped, not honoured.
    runtime.setZones([{ ...ZONE, populationTarget: 10_000 }])
    runtime.tick(1 / 60)

    expect(runtime.getMobCount()).toBeLessThanOrEqual(MAX_FRONTIER_PACK_ACTORS)
  })

  it('skips a spawn rather than placing a mob in blocked ground', () => {
    // The exact class of bug the player's own spawn logic hit three times: a
    // spawn inside geometry that then cannot move out of it.
    const { ports } = makePorts({ isPositionUsable: () => false })
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(1 / 60)

    // Under target, but not a mob in a wall.
    expect(runtime.getMobCount()).toBe(0)
  })
})

describe('FrontierPackRuntime terrain seating', () => {
  /**
   * The reported bug: "the enemies aren't invisible, they are just under the
   * map". The zone table's `center` is a plane at y = 0 while Aurelia's meadow
   * pad is authored at 2.9 m, so every spawned mob was buried ~3 m down —
   * alive and chasable, but under the terrain. Only its health bar drew on
   * screen, because those sprites are `depthTest: false`.
   *
   * Collision validation is center-based, but the runtime stores/re-seats mob
   * positions on the walkable surface.
   */
  it('validates spawn placement at center height and stores the mob seated on the walkable surface', () => {
    // Captured through `isPositionUsable`, which sees the candidate BEFORE
    // the first tick's re-seat runs — the spawn path in isolation, so the
    // per-tick snap cannot mask a regression here.
    const proposedYs: number[] = []
    const { ports } = makePorts({
      getWalkableSurfaceHeightAt: () => 2.9,
      isPositionUsable: (position) => {
        proposedYs.push(position.y)
        return true
      },
    })
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(TICK)

    expect(proposedYs.length).toBeGreaterThan(0)
    expect(proposedYs[0]).toBeGreaterThan(2.9)

    const mob = runtime.listMobs()[0]
    expect(mob).toBeDefined()
    expect(mob!.position.y).toBe(2.9)
  })

  it('re-seats a walking mob on the terrain under its current x/z', () => {
    // Sloped ground: 10 cm of height per metre of x. `integrate` moves x and
    // z only, so without the per-tick re-seat a mob that walks keeps its
    // spawn height and ends up floating over — or buried under — the hill.
    const groundAt = (x: number) => x * 0.1
    const { ports } = makePorts({ getWalkableSurfaceHeightAt: (x) => groundAt(x) })
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(TICK)

    const mob = runtime.listMobs()[0]
    expect(mob).toBeDefined()
    const spawnX = mob.position.x
    for (let tick = 0; tick < 120; tick += 1) runtime.tick(TICK)

    // Fixture guard: the mob must have actually WALKED, or the assertion
    // below would pass against a stationary mob even with the snap deleted.
    expect(Math.abs(mob.position.x - spawnX)).toBeGreaterThan(0.5)
    expect(mob.position.y).toBe(groundAt(mob.position.x))
  })

  it('lifts a mob whose current y no longer matches the surface', () => {
    // The restore path: `importMobState` keeps a saved position verbatim, and
    // saves written before the fix carry y = 0. Nothing about the mob's x/z
    // changes when the world under it is raised — the tick has to notice.
    let surface = 0
    const { ports } = makePorts({ getWalkableSurfaceHeightAt: () => surface })
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(TICK)
    expect(runtime.listMobs()[0].position.y).toBe(0)

    surface = 2.9
    runtime.tick(TICK)
    expect(runtime.listMobs()[0].position.y).toBe(2.9)
  })
})

describe('FrontierPackRuntime combat', () => {
  it('chases a player inside detection range', () => {
    const { ports, players } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(1 / 60)

    const mob = runtime.listMobs()[0]
    // Put the player right next to the mob.
    players.push({ id: 'player_1', position: { ...mob.position }, dead: false })
    runtime.tick(1 / 60)

    expect(mob.state).toBe('chase')
    expect(mob.targetPlayerId).toBe('player_1')
  })

  it('ignores a dead player', () => {
    const { ports, players } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(1 / 60)

    const mob = runtime.listMobs()[0]
    players.push({ id: 'player_1', position: { ...mob.position }, dead: true })
    runtime.tick(1 / 60)

    expect(mob.state).not.toBe('chase')
  })

  it('walks back to spawn after losing the player', () => {
    const { ports, players } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(1 / 60)
    const mob = runtime.listMobs()[0]

    players.push({ id: 'player_1', position: { ...mob.position }, dead: false })
    runtime.tick(1 / 60)
    expect(mob.state).toBe('chase')

    // The player leaves. Only player_1 is removed: the CM-1 witness stays
    // (interest-active but far beyond detection), so the mob loses its
    // target and walks back — clearing EVERYONE would freeze it in 'chase'
    // under the interest gate, which is a different behaviour than the one
    // this test names.
    players.splice(players.findIndex((p) => p.id === 'player_1'), 1)
    runtime.tick(1 / 60)
    expect(mob.state).toBe('return')
  })

  it('damages a player in melee range, on a cooldown rather than every tick', () => {
    const { ports, players, damages } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    // One mob, not the file's shared eight. `random: () => 0.5` makes uniform
    // disc sampling put every spawn on the SAME point, so a player standing on
    // one mob is standing on all eight and they all land a hit on the same
    // frame — the counter below counts hits, not "a mob", and eight simultaneous
    // hits is a different assertion from the one this test is named for.
    runtime.setZones([{ ...ZONE, populationTarget: 1 }])
    runtime.tick(TICK)
    const mob = runtime.listMobs()[0]
    players.push({ id: 'player_1', position: { ...mob.position }, dead: false })

    // One tick: enters chase, no hit yet.
    runtime.tick(TICK)
    expect(damages).toHaveLength(0)

    // Past the windup AND the cooldown gate. The cycle is now two phases —
    // a 0.45 s telegraph before the hit lands, then a 0.9 s cooldown — where
    // it used to be a single flat 0.9 s timer with no tell at all. The FIRST
    // hit therefore needs 0.9 + 0.45 s, not 0.9 s: `stateSeconds` is zeroed
    // when the mob acquires its target, so a one-second window ends while the
    // mob is still winding up. A tenth of a second of slack covers the
    // float accumulation in `stateSeconds`.
    const firstHitDue = PACK_ATTACK_COOLDOWN_SECONDS + PACK_ATTACK_WINDUP_SECONDS + 0.1
    for (let tick = 0; tick < Math.ceil(firstHitDue / TICK); tick += 1) runtime.tick(TICK)
    expect(damages.length).toBeGreaterThan(0)
    // Still bounded, and by more than the number of ticks run: a
    // damage-per-tick implementation would have produced ~86 here.
    expect(damages.length).toBeLessThan(5)
  })
})

describe('FrontierPackRuntime damage and loot', () => {
  it('removes a mob that dies and returns its drops', () => {
    const { ports } = makePorts({
      rollLoot: (_archetype, position) => [
        { itemId: 'gold_small', quantity: 5, position: { ...position }, worldObjectId: 'drop_1' },
      ],
    })
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(1 / 60)
    const mob = runtime.listMobs()[0]

    const outcome = runtime.damageMob(mob.index, 10_000, 'player_1')

    expect(runtime.getMob(mob.index)).toBeUndefined()
    // The death is the assertion this test previously could not make: the old
    // `FrontierLootDrop[]` return was `[]` for both "survived" and "died dry",
    // so nothing here could have distinguished a kill from a scratch.
    expect(outcome.died).toBe(true)
    expect((outcome as FrontierMobDeath).killedByPlayerId).toBe('player_1')
    expect((outcome as FrontierMobDeath).drops).toHaveLength(1)
    expect((outcome as FrontierMobDeath).drops[0].itemId).toBe('gold_small')
  })

  it('reports a death that dropped nothing', () => {
    // The case the old return type made inexpressible. Every table in
    // `LOOT_TABLES` has a `nothingChance`, so a kill that rolls empty is the
    // COMMON outcome, not an edge case — and a kill counter built on the array
    // shape would have counted only the generous kills.
    const { ports } = makePorts({ rollLoot: () => [] })
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(1 / 60)
    const mob = runtime.listMobs()[0]

    const outcome = runtime.damageMob(mob.index, 10_000, 'player_1')

    expect(outcome.died).toBe(true)
    expect((outcome as FrontierMobDeath).drops).toHaveLength(0)
    expect((outcome as FrontierMobDeath).archetypeId).toBe(mob.archetypeId)
    expect(runtime.getMob(mob.index)).toBeUndefined()
  })

  it('drops at the death position, not at the world origin', () => {
    // The bug this guards: reading the position after the mob was removed from
    // the map yields (0,0,0), and every drop in the world piles up at spawn.
    //
    // Asserted against the mob's own death position, NOT against the zone
    // centre. Spawning is uniform disc sampling (r = R * sqrt(u), documented in
    // `findSpawnPosition`), so a mob sits up to `zone.radius` from the centre
    // and "near the centre" was asserting the spawn rule rather than the drop
    // rule — with `random: () => 0.5` it put the mob 3.5 m out and a drop at
    // (0,0,0) would still have been "near enough" to pass a loose check.
    const { ports, players } = makePorts({
      rollLoot: (_archetype, position) => [
        { itemId: 'gold_small', quantity: 1, position: { ...position }, worldObjectId: 'drop_1' },
      ],
    })
    // This test's zone sits at (300, -200), outside the makePorts witness's
    // interest reach — move the witness onto the zone so it spawns at all.
    players[0].position = { x: 300, y: 0, z: -200 }
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([{ ...ZONE, center: { x: 300, y: 0, z: -200 }, radius: 5 }])
    runtime.tick(1 / 60)
    const mob = runtime.listMobs()[0]
    const deathPosition = { ...mob.position }

    const outcome = runtime.damageMob(mob.index, 10_000, 'player_1')

    expect(outcome.died).toBe(true)
    if (!outcome.died) throw new Error('expected a death')
    expect(outcome.drops[0].position.x).toBeCloseTo(deathPosition.x, 5)
    expect(outcome.drops[0].position.z).toBeCloseTo(deathPosition.z, 5)
    // And named outright, because that is the failure this test exists for.
    expect(Math.hypot(outcome.drops[0].position.x, outcome.drops[0].position.z)).toBeGreaterThan(1)
  })

  it('keeps a mob alive below lethal damage and reports no death', () => {
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(1 / 60)
    const mob = runtime.listMobs()[0]

    const outcome = runtime.damageMob(mob.index, 1, 'player_1')

    // The survivor is now identified by the discriminant rather than by an empty
    // array, which is the whole reason the return type changed: `died: false` is
    // an answer, and `toHaveLength(0)` was never one.
    expect(outcome.died).toBe(false)
    expect(runtime.getMob(mob.index)).toBeDefined()
  })

  it('emits a unique id per drop', () => {
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    // A colliding drop id is how one player picks up another's corpse.
    const ids = new Set([runtime.nextDropWorldObjectId(), runtime.nextDropWorldObjectId(), runtime.nextDropWorldObjectId()])
    expect(ids.size).toBe(3)
  })
})

describe('FrontierPackRuntime separation', () => {
  it('keeps mobs out of each other', () => {
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([{ ...ZONE, populationTarget: 6, radius: 3 }])
    runtime.tick(1 / 60)

    // A tight radius with six mobs means they start overlapping. Separation
    // should push them apart; if it did nothing, every pair would be at the
    // same point and the pack would render as one mob.
    const mobs = runtime.listMobs()
    let coincident = 0
    for (let i = 0; i < mobs.length; i += 1) {
      for (let j = i + 1; j < mobs.length; j += 1) {
        const dx = mobs[i].position.x - mobs[j].position.x
        const dz = mobs[i].position.z - mobs[j].position.z
        if (Math.hypot(dx, dz) < 0.01) coincident += 1
      }
    }
    expect(coincident).toBe(0)
  })
})

describe('FrontierPackRuntime archetypes', () => {
  it('assigns every mob a known archetype', () => {
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([{ ...ZONE, tier: 6 }])
    runtime.tick(1 / 60)

    for (const mob of runtime.listMobs()) {
      expect(PACK_ARCHETYPES_BY_ID.has(mob.archetypeId)).toBe(true)
    }
  })

  it('never spawns an elite in a low-tier zone', () => {
    // A level-1 zone that rolls a 900-HP elite is unplayable, and it is the
    // kind of balance bug that only shows up in a live session.
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([{ ...ZONE, tier: 1, populationTarget: 40 }])
    for (let tick = 0; tick < 30; tick += 1) {
      runtime.tick(1 / 60)
      for (const mob of runtime.listMobs()) {
        expect(mob.archetypeId).not.toBe('pack_elite')
      }
    }
  })

  it('reports occupancy against the cap', () => {
    // The measurement the sprint plan asked for instead of an assumption about
    // whether the SoA claim transfers to a reimplementation.
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([ZONE])
    runtime.tick(1 / 60)

    const diagnostics = runtime.getDiagnostics()
    expect(diagnostics.mobCount).toBe(8)
    expect(diagnostics.maxActors).toBe(MAX_FRONTIER_PACK_ACTORS)
    expect(diagnostics.occupancyRatio).toBeCloseTo(8 / MAX_FRONTIER_PACK_ACTORS, 5)
  })
})

describe('FrontierPackRuntime slot recycling', () => {
  /**
   * The bug this whole file guards.
   *
   * The index used to be a monotonic counter that was never returned to a free
   * list, so `spawnMob` returned null forever once 256 mobs had EVER been
   * spawned in a session and `clear()` did not reset it. A frontier session
   * outlives 256 spawns easily, so its population would thin out and stop
   * coming back — silently, with every diagnostic still reporting healthy.
   */
  it('keeps spawning long past a full pool of cumulative spawns', () => {
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([{ ...ZONE, populationTarget: 4 }])

    let spawnedTotal = 0
    // Despawn the whole population every other tick, so each cycle frees 4
    // slots and consumes 4 more. The cycle count is derived from the cap rather
    // than written as a literal: the assertion is "well past ONE FULL POOL of
    // cumulative spawns", and a literal loop bound silently stops clearing that
    // bar the moment the cap is raised (400 spawns cleared 256, and stopped
    // clearing 512).
    const cycles = Math.ceil(MAX_FRONTIER_PACK_ACTORS / 4) + 10
    for (let tick = 0; tick < cycles * 2; tick += 1) {
      runtime.tick(1 / 60)
      // Sampled on EVERY tick, not only on odd ones. The refill of an emptied
      // zone happens on the even ticks, so a read confined to the odd ticks
      // could never observe a single spawn and `spawnedTotal` stayed 0 for any
      // implementation at all — the assertion below was unfalsifiable.
      spawnedTotal += runtime.getDiagnostics().lastTickSpawned as number
      if (tick % 2 === 1) {
        runtime.setZones([])
        runtime.tick(1 / 60)
        spawnedTotal += runtime.getDiagnostics().lastTickSpawned as number
        runtime.setZones([{ ...ZONE, populationTarget: 4 }])
      }
    }

    expect(spawnedTotal).toBeGreaterThan(MAX_FRONTIER_PACK_ACTORS)
    runtime.tick(1 / 60)
    expect(runtime.getMobCount()).toBe(4)
  })

  it('keeps mobCount and freeSlotCount accounting for the whole pool', () => {
    // The invariant that makes the above meaningful: slots are neither leaked
    // nor double-handed-out.
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([{ ...ZONE, populationTarget: 4 }])

    for (let tick = 0; tick < 400; tick += 1) {
      runtime.setZones(tick % 3 === 0 ? [] : [{ ...ZONE, populationTarget: 4 }])
      runtime.tick(1 / 60)
      const diagnostics = runtime.getDiagnostics()
      expect(
        (diagnostics.mobCount as number) + (diagnostics.freeSlotCount as number),
      ).toBe(MAX_FRONTIER_PACK_ACTORS)
    }
  })

  it('bumps a slot generation when it is reused, so stale references are detectable', () => {
    // The property that makes recycling safe. A snapshot still in flight for a
    // dead mob carries the old generation, and the client drops it rather than
    // applying it to whatever mob now holds the slot.
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([{ ...ZONE, populationTarget: 1 }])

    runtime.tick(1 / 60)
    const first = runtime.listMobs()[0]
    expect(first.generation).toBeGreaterThan(0)

    // Empty the zone so the slot is released, then refill it.
    runtime.setZones([])
    runtime.tick(1 / 60)
    expect(runtime.getMobCount()).toBe(0)

    runtime.setZones([{ ...ZONE, populationTarget: 1 }])
    runtime.tick(1 / 60)
    const second = runtime.listMobs()[0]

    expect(second.index).toBe(first.index)
    expect(second.generation).not.toBe(first.generation)
  })

  it('never hands out a generation of zero', () => {
    // Zero is reserved on the wire so a malformed record is detectable rather
    // than ambiguous with a real first use of a slot.
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([{ ...ZONE, populationTarget: 6 }])

    for (let tick = 0; tick < 120; tick += 1) {
      runtime.setZones(tick % 2 === 0 ? [{ ...ZONE, populationTarget: 6 }] : [])
      runtime.tick(1 / 60)
      for (const mob of runtime.listMobs()) {
        expect(mob.generation).toBeGreaterThan(0)
        expect(mob.generation).toBeLessThanOrEqual(0xffff)
      }
    }
    expect(runtime.getDiagnostics().slotGenerationsExhausted).toBe(false)
  })

  it('does not reset generations on clear, so a round boundary is still a boundary', () => {
    // Resetting here would re-open the ABA window a client is still inside: it
    // could be holding a mob from before the clear whose generation would now
    // match the post-clear mob in the same slot.
    const { ports } = makePorts()
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([{ ...ZONE, populationTarget: 1 }])
    runtime.tick(1 / 60)
    const before = runtime.listMobs()[0]

    runtime.clear()
    runtime.setZones([{ ...ZONE, populationTarget: 1 }])
    runtime.tick(1 / 60)
    const after = runtime.listMobs()[0]

    expect(after.index).toBe(before.index)
    expect(after.generation).toBeGreaterThan(before.generation)
  })
})

describe('FrontierPackRuntime determinism', () => {
  it('produces the same population from the same seed', () => {
    // Two runtimes, same seed, same sequence of ticks: identical positions.
    // This is what makes the determinism hash meaningful, and it is the
    // property the client's seeded-PRNG rule exists to protect.
    const build = () => {
      let state = 0x12345678
      const random = () => {
        state = (state + 0x6d2b79f5) >>> 0
        let t = state
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
      }
      const { ports } = makePorts({ random })
      const runtime = new FrontierPackRuntime(ports)
      runtime.setZones([ZONE])
      for (let tick = 0; tick < 60; tick += 1) runtime.tick(1 / 60)
      return runtime.listMobs().map((mob) => [mob.position.x, mob.position.z] as const)
    }

    expect(build()).toEqual(build())
  })
})

describe('FrontierPackRuntime roster archetypes', () => {
  // The bug these guard: the server picked `pack_common_low/mid/high` from the
  // TIER alone and never read `zone.roster`, so every district on the 10 km
  // map spawned the same three bodies — "im Multiplayer sehe ich gar keine
  // decayed husks" was this exact gap, reported from the field. All cases run
  // the real `setZones` → `reconcilePopulation` → `rollArchetype` path, so a
  // regression that stops reading the roster fails every one of them.

  function spawnedArchetypeIds(ports: FrontierPackRuntimePorts, zone: PackZone): string[] {
    const runtime = new FrontierPackRuntime(ports)
    runtime.setZones([zone])
    runtime.tick(TICK)
    return runtime.listMobs().map((mob) => mob.archetypeId)
  }

  it('spawns the roster’s variant body, not the bare band body', () => {
    const { ports } = makePorts()
    const ids = spawnedArchetypeIds(ports, {
      ...ZONE,
      roster: [{ variantId: 'rot-mask', weight: 1 }],
    })
    expect(ids.length).toBeGreaterThan(0)
    // Tier 1 picks the `low` band; a rot-mask roster means every body in the
    // district is the matrix's low mask, not `pack_common_low`.
    for (const id of ids) expect(id).toBe('pack_mask_low')
  })

  it('falls back to the band body when the roster is empty', () => {
    // The other half of the contract: empty is a MEANINGFUL value ("no
    // authored flavour"), not a bug to hide. Tier 1, empty roster, band low.
    const { ports } = makePorts()
    const ids = spawnedArchetypeIds(ports, { ...ZONE, roster: [] })
    expect(ids.length).toBeGreaterThan(0)
    for (const id of ids) expect(id).toBe('pack_common_low')
  })

  it('skips zero-weight entries instead of letting them win', () => {
    // A disabled roster entry is how a designer parks a variant without
    // deleting the line. If weight 0 still entered the roll's total, or worse
    // could be returned, the park would leak.
    const { ports } = makePorts()
    const ids = spawnedArchetypeIds(ports, {
      ...ZONE,
      roster: [
        { variantId: 'decay-husk', weight: 0 },
        { variantId: 'canopy-stalker', weight: 1 },
      ],
    })
    for (const id of ids) expect(id).toBe('pack_stalker_low')
  })

  it('weights the variants by their roster weights, over many spawns', () => {
    // One spawn proves "the roster is read"; only a distribution over many
    // spawns proves the WEIGHTS are read. Seeded, so the counts are fixed
    // rather than flaky: a broken roll that ignored weights (always first
    // entry, always last, uniform) produces zero masks, zero husks, or a
    // roughly even split — all of which this fails on.
    let state = 0xc0ffee
    const random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return state / 0x100000000
    }
    const { ports } = makePorts({ random })
    const ids = spawnedArchetypeIds(ports, {
      ...ZONE,
      populationTarget: 200,
      roster: [
        { variantId: 'decay-husk', weight: 3 },
        { variantId: 'rot-mask', weight: 1 },
      ],
    })

    const husks = ids.filter((id) => id === 'pack_husk_low').length
    const masks = ids.filter((id) => id === 'pack_mask_low').length
    const unexpected = ids.filter((id) => id !== 'pack_husk_low' && id !== 'pack_mask_low')

    expect(unexpected, 'a spawn ignored the roster entirely').toEqual([])
    expect(ids.length).toBe(200)
    expect(husks, 'the 3:1 favourite never won a roll').toBeGreaterThan(0)
    expect(masks, 'the 1: underdog never won a roll').toBeGreaterThan(0)
    // 3:1 over 200 seeded rolls lands near 150:50. The bound is deliberately
    // wide — it exists to catch an IGNORED weight, not to pin the dice.
    expect(husks).toBeGreaterThan(masks)
  })

  it('leaves the elite roll variant-less: a boss chance is difficulty, not flavour', () => {
    // The elite path fires BEFORE the band and variant rolls, on purpose. A
    // zone that rolls an elite gets `pack_elite` whatever its roster says —
    // otherwise "25% elites at tier 12" would also mean "25% chance the
    // district's authored population silently changes species".
    const { ports } = makePorts({ random: () => 0.1 })
    const ids = spawnedArchetypeIds(ports, {
      ...ZONE,
      tier: 12,
      populationTarget: 12,
      roster: [{ variantId: 'rot-mask', weight: 1 }],
    })
    for (const id of ids) expect(id).toBe('pack_elite')
  })
})
