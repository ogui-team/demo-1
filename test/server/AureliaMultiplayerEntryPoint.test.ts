/**
 * The multiplayer entry point for the Aurelia frontier.
 *
 * Every case here is a way the entry point can look like it works and not be
 * multiplayer. None of them throw — a frontier session that boots, connects,
 * arms ten pack zones and has no geometry produces no error anywhere, which is
 * exactly what makes them worth a test.
 */

import { describe, expect, it } from 'vitest'
import {
  AURELIA_MAP_ID,
  AURELIA_PLAYABLE_HALF,
  isAureliaFrontierMap,
} from '../../packages/shared-contracts/src/world/aurelia-zones'
import { getDefaultSpawnPointsForMap } from '../../server/src/sessionContracts'
import { getMapCollisionLayout, hasMapCollisionLayout } from '../../server/src/collision/MapCollisionData'

describe('isAureliaFrontierMap', () => {
  it('recognises every spelling the frontier arrives under', () => {
    // Substring matching is deliberate and documented, because the map reaches
    // the server under more than one id. An exact-match rewrite would make the
    // third spelling fall through to the arena spawn points.
    expect(isAureliaFrontierMap(AURELIA_MAP_ID)).toBe(true)
    expect(isAureliaFrontierMap('aurelia')).toBe(true)
    expect(isAureliaFrontierMap('aurelia_frontier_debug')).toBe(true)
  })

  it('does not claim the arena maps', () => {
    for (const mapId of ['map_default', 'forest_arena', 'horde_arena', 'freeplay_test', 'drift_bomb_debug_map']) {
      expect(isAureliaFrontierMap(mapId)).toBe(false)
    }
  })

  it('tolerates a missing or non-string map id', () => {
    // The lobby relays a client-chosen string. A null there must not throw in
    // the session's own session-gate.
    expect(isAureliaFrontierMap(null)).toBe(false)
    expect(isAureliaFrontierMap(undefined)).toBe(false)
    expect(isAureliaFrontierMap('')).toBe(false)
  })
})

describe('getMapCollisionLayout for the frontier', () => {
  it('serves a real layout instead of an empty unknown-map fallback', () => {
    // THE bug this entry point had: an unknown map id returned
    // `{ boxes: [] }` silently, so a frontier session booted, connected and had
    // no geometry at all.
    const layout = getMapCollisionLayout(AURELIA_MAP_ID, 'lobby_1')

    expect(layout.bounds).not.toBeNull()
    expect(layout.bounds?.halfWidth).toBe(AURELIA_PLAYABLE_HALF)
  })

  it('is deterministic for the same session id', () => {
    // Collision is authority, not presentation. A layout that varied per call
    // would make the same shot resolve differently twice.
    const first = getMapCollisionLayout(AURELIA_MAP_ID, 'lobby_1')
    const second = getMapCollisionLayout(AURELIA_MAP_ID, 'lobby_1')
    expect(first).toEqual(second)
  })

  it('does not claim the frontier has an authored collider set', () => {
    // Deliberate and worth pinning: the frontier's buildings are the CLIENT's
    // to replicate. `hasMapCollisionLayout` must keep saying false so nobody
    // builds a geometry source on the promise that it exists.
    expect(hasMapCollisionLayout(AURELIA_MAP_ID)).toBe(false)
  })

  it('still serves the arena maps unchanged', () => {
    // The frontier branch must not have displaced an existing map.
    const layout = getMapCollisionLayout('map_default', 'lobby_1')
    expect(layout.boxes.length).toBeGreaterThan(0)
  })
})

describe('getDefaultSpawnPointsForMap', () => {
  it('does not put frontier players in the arena circle', () => {
    // The generic default is a radius-16/24 circle centred on the origin, which
    // in Aurelia is the middle of the Crownspire citadel. This is the
    // "spawns inside the castle" bug, reached through a different door.
    const points = getDefaultSpawnPointsForMap(AURELIA_MAP_ID)
    expect(points.length).toBeGreaterThan(0)

    // The starting zone is Sunwell Meadow at (178, 128), and every spawn must
    // be within its 64 m radius — the client registers one anchor there and the
    // world is entered from exactly one place.
    for (const point of points) {
      const dx = point.x - 178
      const dz = point.z - 128
      expect(Math.hypot(dx, dz)).toBeLessThanOrEqual(64)
    }
  })

  it('keeps two players off the same spot', () => {
    // Two players sharing one spawn point means the second arrives inside the
    // first one's melee range before either has moved.
    const points = getDefaultSpawnPointsForMap(AURELIA_MAP_ID)
    expect(points.length).toBeGreaterThanOrEqual(2)

    const [first, second] = points
    const distance = Math.hypot(first.x - second.x, first.z - second.z)
    expect(distance).toBeGreaterThan(1)
  })

  it('places every spawn inside the playable world', () => {
    // A spawn outside the barrier is unreachable and the player falls out of
    // the world on join.
    for (const point of getDefaultSpawnPointsForMap(AURELIA_MAP_ID)) {
      expect(Math.abs(point.x)).toBeLessThanOrEqual(AURELIA_PLAYABLE_HALF)
      expect(Math.abs(point.z)).toBeLessThanOrEqual(AURELIA_PLAYABLE_HALF)
    }
  })

  it('returns a fresh copy so one session cannot mutate another', () => {
    // The lobby hands the array to the room. Two rooms sharing one array means
    // one room's spawn edit is the other room's spawn edit.
    const first = getDefaultSpawnPointsForMap(AURELIA_MAP_ID)
    first[0].x = 99999
    const second = getDefaultSpawnPointsForMap(AURELIA_MAP_ID)
    expect(second[0].x).not.toBe(99999)
  })

  it('leaves the arena maps on their own spawn rings', () => {
    const forest = getDefaultSpawnPointsForMap('forest_arena')
    expect(forest).toHaveLength(8)
    expect(Math.hypot(forest[0].x, forest[0].z)).toBeCloseTo(24, 3)
  })
})
