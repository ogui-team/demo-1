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

  it('is NOT one substituted constant — and the pad being flat is WHY the Ys match', () => {
    const points = getDefaultSpawnPointsForMap('aurelia')

    // The regression in one assertion: a constant `1` is what this replaced.
    expect(points.some((point) => point.y !== 1)).toBe(true)

    // A single substituted constant would be the same bug wearing a different number, and
    // this case used to try to catch that by asserting the 16 Ys DIFFER from one another.
    //
    // That inference was wrong, and the spawn ring is what broke it. The points sit on a
    // 3 m circle inside a pad the height function reports as FLAT, so every one of them
    // correctly lands on the same Y. "All sixteen identical" was a true statement about
    // the pad, not evidence about the code — and a test that reads it the other way round
    // will eventually be 'fixed' by widening the ring or nudging a constant, both of which
    // make the game worse.
    //
    // So the same property is asserted two ways that are actually true instead.
    //
    // 1. The derivation is per-point: each Y comes from the surface under ITS OWN x/z.
    //    That is the thing the constant would have broken, and it is pinned exactly rather
    //    than by proxy.
    for (const point of points) {
      expect(point.y).toBeCloseTo(
        getAureliaWalkableSurfaceHeightAt(point.x, point.z) + AURELIA_SPAWN_CLEARANCE,
        6,
      )
    }

    // 2. And the surface really is constant across this ring, so sixteen matching Ys is the
    //    correct answer rather than a constant leaking through.
    const ringSurface = new Set(
      points.map((point) => getAureliaWalkableSurfaceHeightAt(point.x, point.z).toFixed(4)),
    )
    expect(ringSurface.size).toBe(1)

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