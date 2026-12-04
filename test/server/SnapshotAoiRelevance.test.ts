import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { broadcastWorldDelta, createInitialSnapshotDiagnostics } from '../../server/src/snapshot/SnapshotBroadcast'
import { AoiBroadcaster } from '../../server/src/snapshot/AoiBroadcaster'

/**
 * THE AOI GRID HAS TO BE CONSULTED, NOT MERELY PRESENT.
 *
 * The `AoiBroadcaster` was constructed by `GameSession` and its grid was
 * rebuilt EVERY TICK — and then thrown away, because `getRelevantEntities`
 * had zero call sites. The broadcast went on scanning every entity for
 * every player, so the cost was O(players x entities) per tick with a full
 * spatial index sitting right there, built and discarded.
 *
 * "The grid exists" is not the property. The property is that the per-player
 * scan is BOUNDED by the neighbourhood, so these cases assert the number of
 * entities the scan actually visited.
 */
const RELEVANCE_RADIUS = 72

interface TestEntity {
  id: string
  type: string
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
}

function makeWorld(entityCount: number): TestEntity[] {
  const entities: TestEntity[] = [
    // One prop right next to the player, so the "still included" case has
    // something to say.
    { id: 'near-prop', type: 'prop', position: { x: 5, y: 0, z: 5 }, rotation: { x: 0, y: 0, z: 0 } },
  ]
  for (let index = 0; index < entityCount; index += 1) {
    // Spread over a four-kilometre square, so the vast majority of them are
    // nowhere near either player.
    entities.push({
      id: `far-prop-${index}`,
      type: 'prop',
      position: {
        x: 200 + (index % 40) * 100,
        y: 0,
        z: 200 + Math.floor(index / 40) * 100,
      },
      rotation: { x: 0, y: 0, z: 0 },
    })
  }
  return entities
}

function makePlayers() {
  return [
    { id: 'player-1', position: { x: 0, y: 0, z: 0 } },
    { id: 'player-2', position: { x: 0, y: 0, z: 0 } },
  ]
}

function runBroadcast(options: {
  entities: TestEntity[]
  aoi?: AoiBroadcaster
}): { diagnostics: ReturnType<typeof createInitialSnapshotDiagnostics>; payloads: any[] } {
  const payloads: any[] = []
  const diagnostics = broadcastWorldDelta({
    tick: 1,
    timestamp: 1000,
    round: null,
    events: [],
    players: makePlayers(),
    entities: options.entities as never,
    snapshots: new Map(),
    snapshotDiagnostics: createInitialSnapshotDiagnostics(),
    relevanceRadius: RELEVANCE_RADIUS,
    aoi: options.aoi,
    canSendToPlayer: () => true,
    sendToPlayer: (_player, payload) => {
      payloads.push(typeof payload === 'string' ? JSON.parse(payload) : payload)
    },
    lastProcessedInputSeqForPlayer: () => 0,
    lastProcessedInputTickForPlayer: () => 0,
    cloneStatusMovementModifier: (modifier) => modifier,
    statusMovementModifiersEqual: () => true,
  })
  return { diagnostics, payloads }
}

describe('the AOI grid in the broadcast query path', () => {
  beforeEach(() => {
    // JSON payloads: these cases assert WHICH entities were scanned and
    // shipped, and the binary codec's own completeness rules are a separate
    // subject with their own tests.
    process.env.SNAPSHOT_BINARY = '0'
    process.env.SNAPSHOT_ENTITY_DELTA = '0'
  })

  afterEach(() => {
    delete process.env.SNAPSHOT_BINARY
    delete process.env.SNAPSHOT_ENTITY_DELTA
  })

  it('consults the grid and stops scanning the whole world for every player', () => {
    const entities = makeWorld(400)
    const aoi = new AoiBroadcaster({ cellSize: 100, relevanceRadius: RELEVANCE_RADIUS })
    aoi.buildGrid(entities as never)
    const query = vi.spyOn(aoi, 'collectCandidateEntityIds')

    const { diagnostics } = runBroadcast({ entities, aoi })

    // THE GRID WAS CONSULTED — not merely constructed.
    expect(query).toHaveBeenCalled()
    expect(aoi.getDiagnostics().totalQueries).toBeGreaterThan(0)
    expect(diagnostics.aoiEnabled).toBe(true)

    // THE SCAN IS BOUNDED. Before the fix this was the whole world, per
    // player: 400 entities x 2 players every tick.
    expect(diagnostics.lastEntitiesScanned).toBeLessThan(entities.length / 10)
    expect(diagnostics.lastTotalEntitiesScanned).toBeLessThan(entities.length)
  })

  it('still ships the entity inside the relevance radius', () => {
    const entities = makeWorld(400)
    const aoi = new AoiBroadcaster({ cellSize: 100, relevanceRadius: RELEVANCE_RADIUS })
    aoi.buildGrid(entities as never)

    const { payloads } = runBroadcast({ entities, aoi })

    expect(payloads).toHaveLength(2)
    for (const payload of payloads) {
      const ids = payload.entities.map((entity: { id: string }) => entity.id)
      expect(ids).toContain('near-prop')
      // The far props are not relevant and are not shipped.
      expect(ids).not.toContain('far-prop-0')
    }
  })

  it('falls back to the full scan when the caller has no index', () => {
    // The fallback is the behaviour that predates the index. It is asserted
    // so the AOI case cannot pass by accident: a broadcast that ignored the
    // index entirely would look identical to one that used it, except for
    // these numbers.
    const entities = makeWorld(400)
    const { diagnostics } = runBroadcast({ entities })

    expect(diagnostics.aoiEnabled).toBe(false)
    expect(diagnostics.lastEntitiesScanned).toBe(entities.length)
    expect(diagnostics.lastTotalEntitiesScanned).toBe(entities.length * 2)
  })

  it('keeps a remote player in the payload even when it is outside the radius', () => {
    // A remote player is included by the VISIBILITY GATE, not by distance,
    // so the AOI neighbourhood must not be allowed to delete one.
    const entities: TestEntity[] = [
      { id: 'near-prop', type: 'prop', position: { x: 5, y: 0, z: 5 }, rotation: { x: 0, y: 0, z: 0 } },
      { id: 'remote-player', type: 'player', position: { x: 900, y: 0, z: 900 }, rotation: { x: 0, y: 0, z: 0 } },
    ]
    const aoi = new AoiBroadcaster({ cellSize: 100, relevanceRadius: RELEVANCE_RADIUS })
    aoi.buildGrid(entities as never)

    const { payloads } = runBroadcast({ entities, aoi })

    for (const payload of payloads) {
      const ids = payload.entities.map((entity: { id: string }) => entity.id)
      expect(ids).toContain('remote-player')
    }
  })
})
