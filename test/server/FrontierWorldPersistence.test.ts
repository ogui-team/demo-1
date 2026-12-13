// File: test/server/FrontierWorldPersistence.test.ts
//
// A FRONTIER THAT SURVIVES THE PROCESS
// ====================================
// Everything here exists because "the world refills itself when you restart" is the bug this
// project is about, and it is invisible: the server starts cleanly, the players connect, the mobs
// are all there at their anchors with full health, and every individual system reports success.
//
// The two cases this file is built around are the ones a naive implementation gets wrong while
// still passing an obvious test:
//
//   1. DUMPING THE SoA ARRAYS. They are a derived view rewritten every tick; the per-mob Map is
//      the authority. A snapshot of the arrays restores a world that LOOKS alive and is not, so
//      the test asserts the restored mob's health and position — the things a derived-only
//      snapshot gets wrong.
//   2. DROPPING `slotGeneration`. It is the ABA guard and is deliberately not reset by `clear()`.
//      Reset it on restart and every client holding a `g` for slot N matches it against whatever
//      now occupies N — the ghost-hit bug, back through the mechanism meant to remove it.

import { describe, expect, it, vi, beforeEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import {
  FrontierPackRuntime,
  MAX_FRONTIER_PACK_ACTORS,
  type FrontierPackRuntimePorts,
} from '../../server/src/actor/FrontierPackRuntime'
import {
  FRONTIER_WORLD_SCHEMA,
  FRONTIER_WORLD_SCHEMA_VERSION,
  loadWorld,
  resolveWorldFile,
  saveWorld,
} from '../../server/src/world/FrontierWorldPersistence'

const TICK = 1 / 60

const ZONE = {
  id: 'zone_meadow',
  center: { x: 0, y: 0, z: 0 },
  radius: 64,
  populationTarget: 8,
  tier: 1,
  spawnerCount: 2,
  spawnRadius: 6,
  roster: [],
}

/**
 * Ports, copied from `FrontierPackRuntime.test.ts` rather than half-invented.
 *
 * The first version of this file built a two-field ports object and every case failed on
 * `this.ports.isPositionUsable is not a function` — which is the runtime telling us it needs the
 * whole surface. Copying the shape is the point: this file is about the persistence round trip, and
 * a partially-specified runtime is a different bug wearing the same symptom.
 */
function makePorts(): FrontierPackRuntimePorts {
  // CM-1 interest witness at (100, 0): the zone (radius 64 at the origin)
  // stays awake and spawns; 36 m+ from every spawn point, beyond detection.
  const players: Array<{ id: string; position: { x: number; y: number; z: number }; dead: boolean }> = [
    { id: 'witness', position: { x: 100, y: 0, z: 0 }, dead: false },
  ]
  return {
    sessionId: 'session-persist',
    random: () => 0.5,
    getPlayers: () => players,
    isPositionUsable: () => true,
    getWalkableSurfaceHeightAt: () => 0,
    applyDamageToPlayer: () => undefined,
    rollLoot: () => [],
  }
}

function tempWorldFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'frontier-world-'))
  return path.join(dir, 'lobby_1.json')
}

/** A runtime with a zone and its population already spawned. */
function seededRuntime(mobCount = 4): FrontierPackRuntime {
  const runtime = new FrontierPackRuntime(makePorts())
  runtime.setZones([{ ...ZONE, populationTarget: mobCount }])
  runtime.tick(TICK)
  return runtime
}

describe('a world survives a restart', () => {
  it('restores the same mob count', () => {
    const file = tempWorldFile()
    const before = seededRuntime(5)
    expect(before.getMobCount()).toBeGreaterThan(0)
    saveWorld('lobby_1', before.exportMobState(), file)

    // THE RESTART. A brand new runtime over the same bytes, with no shared memory.
    const outcome = loadWorld('lobby_1', file)
    expect(outcome.status).toBe('loaded')
    if (outcome.status !== 'loaded') return

    const after = new FrontierPackRuntime(makePorts())
    after.setZones([{ ...ZONE, populationTarget: after.exportMobState().mobs.length }])
    const restored = after.importMobState(outcome.file.state)

    expect(restored.dropped).toBe(0)
    expect(after.getMobCount()).toBe(before.getMobCount())
  })

  it('restores health and position, which a SoA-derived snapshot gets wrong', () => {
    // THE CASE THAT MATTERS. Persisting the derived arrays would restore a map that is empty and
    // therefore refills from the spawner: every mob at full health, standing at its anchor. That
    // is a world which looks completely normal and has lost an evening of damage.
    const file = tempWorldFile()
    const before = seededRuntime(3)

    // Wound one mob and walk another off its anchor, so a refilled world is distinguishable.
    const victims = [...Array(before.getMobCount()).keys()].map((i) => before.listMobs()[i])
    const target = victims[0]
    expect(target).toBeDefined()
    before.importMobState({
      slotGeneration: new Array(MAX_FRONTIER_PACK_ACTORS).fill(1),
      mobs: victims.map((mob) => (mob.index === target.index
        ? { ...mob, health: 3.5, position: { x: 41.25, y: 0, z: -17.5 } }
        : { ...mob, position: { ...mob.position } })),
    });
    expect(before.getMob(target.index)?.health).toBe(3.5);

    saveWorld('lobby_1', before.exportMobState(), file);
    const outcome = loadWorld('lobby_1', file)
    expect(outcome.status).toBe('loaded')
    if (outcome.status !== 'loaded') return

    const after = new FrontierPackRuntime(makePorts())
    after.setZones([{ ...ZONE, populationTarget: after.exportMobState().mobs.length }])
    after.importMobState(outcome.file.state)

    const healed = after.getMob(target.index)
    expect(healed).toBeDefined()
    expect(healed?.health).toBe(3.5)
    expect(healed?.position.x).toBeCloseTo(41.25, 4)
    expect(healed?.position.z).toBeCloseTo(-17.5, 4)
  })

  it('restores the GENERATIONS, or the ghost-hit bug comes back through the restart', () => {
    // The trap. `slotGeneration` is the ABA guard and `clear()` deliberately does not reset it.
    // A restart that starts every slot at 1 hands a client still holding `g` for slot N a match
    // against whatever now occupies N.
    const file = tempWorldFile()
    const before = seededRuntime(3)
    const state = before.exportMobState()
    // Force a distinctive generation so a reset cannot accidentally match.
    const bumped = state.slotGeneration.map((g, i) => (i === 0 ? 4242 : g))
    saveWorld('lobby_1', { slotGeneration: bumped, mobs: state.mobs }, file)

    const outcome = loadWorld('lobby_1', file)
    expect(outcome.status).toBe('loaded')
    if (outcome.status !== 'loaded') return

    const after = new FrontierPackRuntime(makePorts())
    after.setZones([{ ...ZONE, populationTarget: after.exportMobState().mobs.length }])
    after.importMobState(outcome.file.state)

    // Re-export and compare: the round trip through the file must preserve them exactly.
    const roundTripped = after.exportMobState()
    expect(roundTripped.slotGeneration[0]).toBe(4242)
    expect(roundTripped.slotGeneration).toHaveLength(MAX_FRONTIER_PACK_ACTORS)
  })

  it('keeps generation 0 out, because 0 is the malformed-record sentinel', () => {
    // The constructor starts every slot at 1 precisely so a `g` of 0 is always malformed rather
    // than a legitimate first use. A file claiming 0 is corruption.
    const runtime = new FrontierPackRuntime(makePorts())
    runtime.setZones([ZONE])
    runtime.importMobState({
      slotGeneration: new Array(MAX_FRONTIER_PACK_ACTORS).fill(0),
      mobs: [],
    })
    expect(runtime.exportMobState().slotGeneration.every((g) => g === 1)).toBe(true)
  })

  it('hands out the same next slot index as an uninterrupted run', () => {
    // `wanderPhase` is derived from the slot index, so a different acquisition order gives a
    // restored world a different wander pattern — invisible until two runs are compared.
    const file = tempWorldFile()
    const before = seededRuntime(3)
    const saved = before.exportMobState()
    saveWorld('lobby_1', saved, file)

    const outcome = loadWorld('lobby_1', file)
    if (outcome.status !== 'loaded') throw new Error('expected a loaded world')

    const after = new FrontierPackRuntime(makePorts())
    after.setZones([{ ...ZONE, populationTarget: saved.mobs.length }])
    after.importMobState(outcome.file.state)

    // Raise the target so the spawner actually wants a ninth mob, then let it take one.
    after.setZones([{ ...ZONE, populationTarget: saved.mobs.length + 1 }])
    after.tick(TICK)

    const lowestFree = Array.from({ length: MAX_FRONTIER_PACK_ACTORS }, (_, i) => i)
      .find((index) => !saved.mobs.some((mob) => mob.index === index))
    expect(lowestFree).toBeDefined()
    expect(after.getMobCount()).toBe(saved.mobs.length + 1)
    // Ascending, exactly as `resetSlotAllocator` produces for an uninterrupted run.
    expect(after.getMob(lowestFree!)).toBeDefined()
  })

  it('replaces rather than merges, so nothing survives that was not saved', () => {
    // A merge would leave a mob alive in the live map but absent from the snapshot, and it would
    // never be written to disk — the "written somewhere the server then forgot" failure.
    const runtime = seededRuntime(4)
    const survivors = runtime.exportMobState()

    runtime.importMobState({ slotGeneration: survivors.slotGeneration, mobs: survivors.mobs.slice(0, 1) })
    expect(runtime.getMobCount()).toBe(1)
  })

  it('deep-copies, so a mob that moves after the capture cannot rewrite the saved world', () => {
    // A shallow snapshot shares each mob's `position` object with the live record, so one step
    // between capture and serialization writes the NEW position into the saved state.
    const runtime = seededRuntime(2)
    const state = runtime.exportMobState()
    const captured = state.mobs[0]
    const live = runtime.getMob(captured.index)
    expect(live).toBeDefined()
    live!.position.x = 999

    expect(state.mobs[0].position.x).not.toBe(999)
  })

  it('drops a mob in a zone this build does not define, and reports the count', () => {
    // Zones are NOT persisted — they are authored in the shared contract. A mob whose home no
    // longer exists would have no anchor to return to and a wander radius measured from nothing.
    const file = tempWorldFile()
    const before = seededRuntime(3)
    const state = before.exportMobState()
    const withGhost = [
      ...state.mobs,
      { ...state.mobs[0], index: 200, zoneId: 'zone_deleted_in_this_build' },
    ]
    saveWorld('lobby_1', { slotGeneration: state.slotGeneration, mobs: withGhost }, file)

    const outcome = loadWorld('lobby_1', file)
    if (outcome.status !== 'loaded') throw new Error('expected a loaded world')

    const after = new FrontierPackRuntime(makePorts())
    after.setZones([{ ...ZONE, populationTarget: after.exportMobState().mobs.length }])
    const known = new Set(after.getZones().map((z) => z.id))
    const restored = after.importMobState(outcome.file.state, (mob) => known.has(mob.zoneId))

    expect(restored.dropped).toBe(1)
    expect(restored.restored).toBe(state.mobs.length)
    expect(after.getMob(200)).toBeUndefined()
  })
})

describe('the file is never destroyed by a refusal', () => {
  it('refuses a newer schema and leaves the file byte-identical', () => {
    // THE ROLLBACK CASE, and the reason a refusal must not tidy up after itself. An older build
    // cannot read a newer file; if it proceeds it starts an empty world, and the first snapshot it
    // writes destroys the only copy of the real one.
    const file = tempWorldFile()
    const runtime = seededRuntime(2)
    saveWorld('lobby_1', runtime.exportMobState(), file)

    const future = JSON.parse(fs.readFileSync(file, 'utf-8'))
    future.version = FRONTIER_WORLD_SCHEMA_VERSION + 1
    fs.writeFileSync(file, JSON.stringify(future, null, 2), 'utf-8')
    const before = fs.readFileSync(file, 'utf-8')

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let outcome
    try {
      outcome = loadWorld('lobby_1', file)
    } finally {
      error.mockRestore()
    }

    expect(outcome.status).toBe('refused')
    expect(fs.readFileSync(file, 'utf-8')).toBe(before)
  })

  it('refuses an unknown schema rather than guessing', () => {
    const file = tempWorldFile()
    fs.writeFileSync(file, JSON.stringify({ schema: 'something.else', version: 1, state: { mobs: [] } }), 'utf-8')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(loadWorld('lobby_1', file).status).toBe('refused')
    } finally {
      error.mockRestore()
    }
  })

  it('reports corrupt JSON, leaves the file, and does not claim the world is absent', () => {
    // "Absent" and "corrupt" look identical to a caller that only checks for null, and the
    // difference is the difference between a new frontier and a lost one.
    const file = tempWorldFile()
    fs.writeFileSync(file, '[{"schema": "aurelia.frontier.world"', 'utf-8')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const outcome = loadWorld('lobby_1', file)
      expect(outcome.status).toBe('corrupt')
      expect(fs.existsSync(file)).toBe(true)
    } finally {
      error.mockRestore()
    }
  })

  it('keeps the readable mobs when only some are unreadable', () => {
    // A few bad records cost a few mobs. Refusing the whole world over them would cost all of
    // them, and the count is logged so the loss is visible either way.
    const file = tempWorldFile()
    const runtime = seededRuntime(3)
    const state = runtime.exportMobState()
    saveWorld('lobby_1', {
      slotGeneration: state.slotGeneration,
      mobs: [...state.mobs, { index: 'not a number' } as never],
    }, file)

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let outcome
    try {
      outcome = loadWorld('lobby_1', file)
    } finally {
      error.mockRestore()
    }

    expect(outcome.status).toBe('loaded')
    if (outcome.status !== 'loaded') return
    expect(outcome.file.state.mobs).toHaveLength(state.mobs.length)
  })

  it('treats a missing file as a first boot, not an error', () => {
    const file = tempWorldFile()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(loadWorld('lobby_1', file).status).toBe('absent')
      expect(error).not.toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })

  it('rejects an Infinity coordinate, which JSON happily produces from 1e999', () => {
    // `JSON.parse('{"x": 1e999}')` is `Infinity`. It would propagate into `findSpawnPosition` and
    // then into every snapshot the client receives — a mob at an undefined place, forever, with
    // no error anywhere.
    const file = tempWorldFile()
    const runtime = seededRuntime(1)
    const state = runtime.exportMobState()
    fs.writeFileSync(file, JSON.stringify({
      schema: FRONTIER_WORLD_SCHEMA,
      version: FRONTIER_WORLD_SCHEMA_VERSION,
      savedAtMs: 1,
      roomId: 'lobby_1',
      state: {
        slotGeneration: state.slotGeneration,
        mobs: [{ ...state.mobs[0], position: { x: 1e999, y: 0, z: 0 } }],
      },
    }), 'utf-8')

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const outcome = loadWorld('lobby_1', file)
      expect(outcome.status).toBe('loaded')
      if (outcome.status !== 'loaded') return
      expect(outcome.file.state.mobs).toHaveLength(0)
    } finally {
      error.mockRestore()
    }
  })
})

describe('the room id cannot escape its own directory', () => {
  it('throws on an id this server did not issue', () => {
    // Room ids are server-minted (`lobby_7`), so a violation can only be a bug — which is exactly
    // when you want a throw rather than a quiet write outside the world directory.
    expect(() => resolveWorldFile('../../etc/passwd')).toThrow(/this server issued/)
    expect(() => resolveWorldFile('lobby_1/../../x')).toThrow()
  })

  it('puts worlds under the server data directory, never under dist/', () => {
    // The `dist/` guard is the reason every inventory survived a build; a world store that built
    // its own path would be that same regression with a new filename.
    const resolved = resolveWorldFile('lobby_1')
    expect(resolved.split(path.sep)).not.toContain('dist')
    expect(resolved).toContain('worlds')
  })
})
