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

  it('is NOT one substituted constant — and the slope is WHY the Ys differ', () => {
    const points = getDefaultSpawnPointsForMap('aurelia')

    // The regression in one assertion: a constant `1` is what this replaced.
    expect(points.some((point) => point.y !== 1)).toBe(true)

    // A single substituted constant would be the same bug wearing a different number.
    //
    // The old version of this case also asserted the ring's 16 Ys were IDENTICAL,
    // because the Sunwell meadow pad is flat and a constant read the same as the
    // derivation there. W1.1 moved the start to the Crownspire square, which sits on
    // the feathered slope below the citadel (height ~9.6 at the gate, falling to
    // ~8.3 at the square's south edge) — so the ring's Ys now legitimately DIFFER,
    // and the flat-pad assertion was a proxy that outlived its premise.
    //
    // The property that actually matters is pinned directly instead:
    //
    // 1. The derivation is per-point: each Y comes from the surface under ITS OWN
    //    x/z, exactly — the thing a constant would have broken.
    for (const point of points) {
      expect(point.y).toBeCloseTo(
        getAureliaWalkableSurfaceHeightAt(point.x, point.z) + AURELIA_SPAWN_CLEARANCE,
        6,
      )
    }

    // 2. And every point is genuinely above the sea: the square terrace is ~9 m up,
    //    so a `y: 1` constant would put every spawn eight metres underground.
    for (const point of points) {
      expect(point.y).toBeGreaterThan(9)
    }

    // 3. And the height function is not globally constant. Without this, assertion 1 would
    //    pass just as happily against `getAureliaWalkableSurfaceHeightAt` stubbed to return
    //    one number forever — which is the failure the original case was reaching for.
    const acrossMap = new Set<number>()
    for (let x = -400; x <= 400; x += 37) {
      for (let z = -400; z <= 400; z += 41) {
        acrossMap.add(Number(getAureliaWalkableSurfaceHeightAt(x, z).toFixed(2)))
      }
    }
    expect(acrossMap.size).toBeGreaterThan(1)
  })

  it('seats the square spawns on the terrace, not at sea level', () => {
    // W1.1: the start is the Crownspire square (height ~9.6 on the feathered
    // slope below the citadel). A spawn at `y: 1` there put the player eight
    // metres underground — the concrete version of the bug this suite exists
    // to catch. Sunwell Meadow is still the starting ZONE (the mob roster),
    // but players no longer spawn in it.
    const points = getDefaultSpawnPointsForMap('aurelia')
    const square = points.filter((point) =>
      Math.hypot(point.x - 0, point.z - 58) < 8)

    expect(square.length).toBeGreaterThan(0)
    for (const point of square) {
      expect(point.y).toBeGreaterThan(9)
    }
  })
})