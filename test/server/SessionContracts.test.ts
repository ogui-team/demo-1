import {
  AURELIA_SPAWN_CLEARANCE,
  getAureliaWalkableSurfaceHeightAt,
} from '@shared/contracts'
import { getDefaultSpawnPointsForMap } from '../../server/src/sessionContracts'

describe('Server SessionContracts', () => {
  it('returns default and arena spawn points correctly', () => {
    const defaultPoints = getDefaultSpawnPointsForMap('unknown_map')
    expect(defaultPoints).toHaveLength(8)
    expect(defaultPoints[0]).toEqual({ x: 0, y: 1, z: 0 })

    const forestPoints = getDefaultSpawnPointsForMap('forest_arena')
    expect(forestPoints).toHaveLength(8)
    expect(forestPoints).not.toEqual(defaultPoints)

    const arenaPoints = getDefaultSpawnPointsForMap('map_default')
    expect(arenaPoints).toHaveLength(8)
    expect(arenaPoints).not.toEqual(forestPoints)
  })
})

/**
 * Aurelia spawns are SEATED ON THE TERRAIN.
 *
 * WHY THIS IS A SEPARATE SUITE
 * ---------------------------
 * The `y: 1` these points used to carry was not wrong on flat ground, which is
 * why it survived: Aurelia's meadow pad happens to be authored at height 2.9, so
 * every Aurelia spawn dropped the player up to 2 m UNDER the surface, and the only
 * thing that ever corrected it was `findNearestWalkablePosition` on the client —
 * a spiral search that exists *because* the server could not ask where the ground
 * was.
 *
 * So the assertion that matters is not "the Y is 3.9". It is that every point is
 * derived from the SAME height function the terrain mesh is generated from. A
 * single hardcoded number that happened to match would pass a value check and
 * still be the bug.
 */
describe('Aurelia spawn points are seated on the terrain', () => {
  /** Every spelling the map reaches this function under. */
  const AURELIA_MAP_IDS = ['aurelia', 'aurelia_frontier'] as const

  for (const mapId of AURELIA_MAP_IDS) {
    it(`derives every Y from the walkable surface on '${mapId}'`, () => {
      const points = getDefaultSpawnPointsForMap(mapId)
      expect(points.length).toBeGreaterThan(0)

      for (const point of points) {
        const surface = getAureliaWalkableSurfaceHeightAt(point.x, point.z)
        expect(point.y).toBeCloseTo(surface + AURELIA_SPAWN_CLEARANCE, 6)
      }
    })

    it(`never places a spawn below the ground it stands on (${mapId})`, () => {
      for (const point of getDefaultSpawnPointsForMap(mapId)) {
        expect(point.y).toBeGreaterThan(getAureliaWalkableSurfaceHeightAt(point.x, point.z))
      }
    })
  }

  it('is NOT the old hardcoded height, and not one constant either', () => {
    const points = getDefaultSpawnPointsForMap('aurelia')

    // The regression in one assertion: a constant `1` is what this replaced.
    expect(points.some((point) => point.y !== 1)).toBe(true)

    // And a single substituted constant would be the same bug wearing a different
    // number. The 16 points sit on a 3 m ring, so the surface has to vary with the
    // terrain — if every Y were identical, the height function is being called with
    // a constant argument rather than with the point.
    const distinct = new Set(points.map((point) => point.y.toFixed(4)))
    expect(distinct.size).toBeGreaterThan(1)
  })

  it('seats the Sunwell meadow spawns at the meadow pad, not at sea level', () => {
    // Sunwell is authored as a flat zone at height 2.9. A spawn at `y: 1` there
    // put the player nearly two metres underground, which is the concrete version
    // of the bug this suite exists to catch.
    const points = getDefaultSpawnPointsForMap('aurelia')
    const meadow = points.filter((point) => Math.hypot(point.x - 178, point.z - 128) < 8)

    expect(meadow.length).toBeGreaterThan(0)
    for (const point of meadow) {
      expect(point.y).toBeGreaterThan(3)
    }
  })
})