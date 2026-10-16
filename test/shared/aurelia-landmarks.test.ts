/**
 * The landmark placement rules — what makes the ten monuments SAFE to
 * walk toward.
 *
 * WHY THESE RULES LIVE IN A TEST AND NOT IN THE TABLE
 * ----------------------------------------------------
 * The server does not reject spawn positions inside static geometry: Aurelia's
 * collision layout declares `blocksMovement: false` (the boxes are sight
 * geometry — see `aurelia-structures.ts`), and `isPositionValid` therefore
 * consults only dynamic colliders. Nothing downstream will ever catch a
 * spawn sample that lands inside the monastery rock or a windmill tower —
 * so nothing may ever be able to SAMPLE one. That guarantee is pure
 * placement arithmetic, and placement arithmetic is exactly the kind of
 * invariant that survives only if something fails when it stops holding.
 *
 * Every case here was designed to fail on the realistic mistakes:
 *
 *   - move the rock 200 m south → it enters the High Kirk zone disc
 *     (the shrine already clears it by only ~6 m of margin)
 *   - plant a mill on the corridor → the road-clearance case trips
 *   - delete the landmark push from the combined colliders → the routing
 *     case trips (and with it, the server's handshake)
 *   - swap two tier heights → the stair-fits-its-terrace case trips, because
 *     the flight is sized to the RING the tiers create
 */

import { describe, expect, it } from 'vitest'
import {
  LANDMARK_SITES,
  type LandmarkSite,
} from '../../packages/shared-contracts/src/world/aurelia-landmarks'
import {
  buildAureliaStructureColliders,
  buildLandmarkBoxes,
} from '../../packages/shared-contracts/src/world/aurelia-structures'
import { AURELIA_ANCHORS } from '../../packages/shared-contracts/src/world/aurelia-anchors'
import { AURELIA_SPAWN_ZONES, AURELIA_PLAYABLE_HALF } from '../../packages/shared-contracts/src/world/aurelia-zones'
import {
  AURELIA_ROADS,
  AURELIA_TERRAIN_CONFIG,
  getAureliaSurfaceHeight,
} from '../../packages/shared-contracts/src/spatial/aurelia-terrain'

const BOXES = buildLandmarkBoxes()

/** Axis-aligned distance from a point to a box's footprint; 0 when inside. */
function footprintDistance(
  box: { position: { x: number; z: number }; halfExtents: { x: number; z: number } },
  x: number,
  z: number,
): number {
  const dx = Math.max(Math.abs(x - box.position.x) - box.halfExtents.x, 0)
  const dz = Math.max(Math.abs(z - box.position.z) - box.halfExtents.z, 0)
  return Math.hypot(dx, dz)
}

/** Shape of a windmill footprint. */
function windmillFootprint(site: Extract<LandmarkSite, { kind: 'windmill' }>): { x: number; z: number; half: number } {
  const { towerWidth } = site.params
  return { x: site.x, z: site.z, half: towerWidth * 0.5 }
}

/** Shape of a mountain-monastery footprint. */
function monasteryFootprint(site: Extract<LandmarkSite, { kind: 'mountain-monastery' }>): { x: number; z: number; half: number } {
  const { baseSpan } = site.params
  return { x: site.x, z: site.z, half: baseSpan * 0.5 }
}

/** Shape of a necropolis footprint. */
function necropolisFootprint(site: Extract<LandmarkSite, { kind: 'necropolis' }>): { x: number; z: number; half: number } {
  const radius = site.params.radius
  return { x: site.x, z: site.z, half: radius }
}

/** Shape of a fortress footprint. */
function fortressFootprint(site: Extract<LandmarkSite, { kind: 'fortress' }>): { x: number; z: number; half: number } {
  const { wallSpan } = site.params
  return { x: site.x, z: site.z, half: wallSpan * 0.5 }
}

/** Shape of a temple footprint. */
function templeFootprint(site: Extract<LandmarkSite, { kind: 'temple' }>): { x: number; z: number; half: number } {
  const { baseSpan, pillarRadius, pillarWidth } = site.params
  return { x: site.x, z: site.z, half: Math.max(baseSpan * 0.5, pillarRadius + pillarWidth * 0.5) }
}

/** The site's ground footprint as a centre + half-span square. */
function siteFootprint(site: LandmarkSite): { x: number; z: number; half: number } {
  switch (site.kind) {
    case 'windmill': return windmillFootprint(site as Extract<LandmarkSite, { kind: 'windmill' }>)
    case 'mountain-monastery': return monasteryFootprint(site as Extract<LandmarkSite, { kind: 'mountain-monastery' }>)
    case 'necropolis': return necropolisFootprint(site as Extract<LandmarkSite, { kind: 'necropolis' }>)
    case 'stone-circle': return { x: site.x, z: site.z, half: site.params.kerbRadius }
    case 'fortress': return fortressFootprint(site as Extract<LandmarkSite, { kind: 'fortress' }>)
    case 'temple': return templeFootprint(site as Extract<LandmarkSite, { kind: 'temple' }>)
    default: throw new Error(`unknown landmark kind: ${site.kind}`)
  }
}

/** Distance from a point to a road SEGMENT's centreline. */
function segmentDistance(
  px: number,
  pz: number,
  a: { x: number; z: number },
  b: { x: number; z: number },
): number {
  const abx = b.x - a.x
  const abz = b.z - a.z
  const lenSq = abx * abx + abz * abz
  const raw = lenSq === 0 ? 0 : ((px - a.x) * abx + (pz - a.z) * abz) / lenSq
  const t = Math.max(0, Math.min(1, raw))
  return Math.hypot(px - (a.x + abx * t), pz - (a.z + abz * t))
}

function boxById(id: string) {
  const found = BOXES.find((entry) => entry.id === id)
  if (!found) throw new Error(`no landmark box '${id}'`)
  return found
}

describe('landmark placement rules', () => {
  it('stands every landmark on dry, in-bounds ground', () => {
    const sea = AURELIA_TERRAIN_CONFIG.seaLevel
    for (const site of LANDMARK_SITES) {
      const ground = getAureliaSurfaceHeight(site.x, site.z)
      expect(ground, `${site.id} ground below the waterline`).toBeGreaterThan(sea + 0.5)
      const { half } = siteFootprint(site)
      expect(Math.abs(site.x) + half, `${site.id} x reach`).toBeLessThan(AURELIA_PLAYABLE_HALF)
      expect(Math.abs(site.z) + half, `${site.id} z reach`).toBeLessThan(AURELIA_PLAYABLE_HALF)
    }
  })

  it('keeps every landmark box out of every spawn zone disc', () => {
    // The soft-lock guard. The server's spawn validation cannot make this
    // check (`blocksMovement: false`), so the CONTENT has to: a box inside a
    // disc is a spawn sample nobody will ever reject, and a player or mob
    // resolving there is stuck in stone with the session's only exit being a
    // quit. Margin 8 m — the shrine currently clears the High Kirk disc by
    // ~6 m of that margin, so a zone radius or a shrine offset edit that
    // erases it fails HERE rather than in a live session.
    const failures: string[] = []
    for (const entry of BOXES) {
      for (const zone of AURELIA_SPAWN_ZONES) {
        const dist = footprintDistance(entry, zone.x, zone.z)
        if (dist <= zone.radius + 8) {
          failures.push(
            `${entry.id} is ${dist.toFixed(1)} m from zone ${zone.id} (radius ${zone.radius} + 8)`,
          )
        }
      }
    }
    expect(failures).toEqual([])
  })

  it('keeps every landmark box off every anchor', () => {
    // Anchors are where players spawn, respawn and read the compass. The
    // High Kirk anchor is the reason the monastery sits where it does —
    // 315 m of rock face to its north, zero of it inside this margin.
    const failures: string[] = []
    for (const entry of BOXES) {
      for (const anchor of AURELIA_ANCHORS) {
        const dist = footprintDistance(entry, anchor.x, anchor.z)
        if (dist <= 10) failures.push(`${entry.id} vs anchor ${anchor.id}: ${dist.toFixed(1)} m`)
      }
    }
    expect(failures).toEqual([])
  })

  it('keeps every windmill clear of the road corridors', () => {
    // The road is the only guaranteed walkable path through a corridor, so a
    // mill planted on one is a soft-lock wearing a windmill. 6 m of clearance
    // on top of half the road width: wide enough to walk past, tight enough
    // that a mill still reads as standing beside the road it serves.
    for (const site of LANDMARK_SITES) {
      if (site.kind !== 'windmill') continue
      const { half } = siteFootprint(site)
      for (const road of AURELIA_ROADS) {
        const dist = segmentDistance(site.x, site.z, road.a, road.b)
        expect(
          dist,
          `${site.id} is ${dist.toFixed(1)} m from a road of width ${road.width}`,
        ).toBeGreaterThan(road.width * 0.5 + 6 + half)
      }
    }
  })

  it('ties the monastery to a road endpoint', () => {
    // The counterpart to the clearance rule: the monastery DELIBERATELY sits
    // on the road — the pilgrim approach ends at its south face. Without
    // this case the clearance rule above could be "solved" by deleting the
    // approach, leaving the landmark unreachable and unclaimed.
    const monastery = LANDMARK_SITES.find((site) => site.kind === 'mountain-monastery')
    expect(monastery, 'the mountain monastery left the table').toBeTruthy()
    if (!monastery) return
    const { x, z, half } = siteFootprint(monastery)
    let nearest = Number.POSITIVE_INFINITY
    for (const road of AURELIA_ROADS) {
      for (const end of [road.a, road.b]) {
        nearest = Math.min(nearest, footprintDistance({ position: { x, z }, halfExtents: { x: half, z: half } }, end.x, end.z))
      }
    }
    expect(nearest, `nearest road end is ${nearest.toFixed(1)} m away`).toBeLessThan(60)
  })

  it('routes every landmark into the combined structure colliders', () => {
    // The wiring case. `buildAureliaStructureColliders` is what the server
    // raycasts against and what the handshake fingerprints; a landmark that
    // builds boxes nobody appends is rendered by the client and invisible to
    // the server — the exact asymmetry `aurelia-structures.ts` exists to
    // prevent. Deleting the one `out.push(...buildLandmarkBoxes())` line
    // fails every entry of this loop.
    const combined = buildAureliaStructureColliders()
    for (const site of LANDMARK_SITES) {
      const own = BOXES.filter((entry) => entry.id.startsWith(`${site.id}_`))
      expect(own.length, `${site.id} produced no boxes`).toBeGreaterThan(0)
      for (const entry of own) {
        expect(
          combined.some((candidate) => candidate.id === entry.id),
          `${entry.id} missing from the combined colliders`,
        ).toBe(true)
      }
    }
  })

  it('gives landmark boxes unique, well-formed geometry', () => {
    const ids = BOXES.map((entry) => entry.id)
    expect(new Set(ids).size, 'duplicate landmark box id').toBe(ids.length)
    for (const entry of BOXES) {
      for (const axis of ['x', 'y', 'z'] as const) {
        expect(Number.isFinite(entry.position[axis]), `${entry.id}.${axis} finite`).toBe(true)
        expect(entry.halfExtents[axis], `${entry.id}.${axis} positive`).toBeGreaterThan(0)
      }
    }
  })

  it('stacks the monastery tiers upward with shrinking spans', () => {
    const monastery = LANDMARK_SITES.find((site) => site.kind === 'mountain-monastery')
    if (!monastery || monastery.kind !== 'mountain-monastery') {
      throw new Error('the mountain monastery left the table')
    }
    const widths = [1, 2, 3, 4].map((tier) => boxById(`${monastery.id}_tier${tier}`).halfExtents.x)
    for (let tier = 1; tier < widths.length; tier += 1) {
      expect(widths[tier], `tier${tier + 1} wider than tier${tier}`).toBeLessThan(widths[tier - 1])
    }
    const tier1 = boxById(`${monastery.id}_tier1`)
    const tier4 = boxById(`${monastery.id}_tier4`)
    const top = tier4.position.y + tier4.halfExtents.y
    const bottom = tier1.position.y - tier1.halfExtents.y
    // Colossal or the art bible is not met: at least 60 m of stacked rock
    // over a 22 m keep. (The authored heights total 92 m; the assertion
    // deliberately pins the INTENT, not the digits, so a tuned height stays
    // legal without this test needing a rewrite.)
    expect(top - bottom, 'the rock is not tall enough to be a landmark').toBeGreaterThan(60)
  })

  it('fits each stair flight to the terrace its tiers create', () => {
    // The arithmetic case: flights are sized run = ringDepth / steps and
    // base = the ring's tier top, which is only correct while the tier spans
    // taper linearly. This asserts the RESULT of that arithmetic for all
    // three flights — each one rests exactly on the terrace it stands on,
    // starts at that terrace's outer edge, and its top step touches the face
    // of the tier it climbs toward. Swap two tier heights, break the taper,
    // or put the base one level too low (the flight buries itself in the
    // rock — an earlier draft did exactly that) and this fails in millimetres.
    const monastery = LANDMARK_SITES.find((site) => site.kind === 'mountain-monastery')
    if (!monastery || monastery.kind !== 'mountain-monastery') {
      throw new Error('the mountain monastery left the table')
    }

    // Derived from the BUILT boxes, not the params: the tiers are stacked
    // (tier n's top IS tier n+1's bottom, up to float noise), so `.top`
    // below doubles as the stacking assertion.
    const tierSides = [1, 2, 3, 4].map((tier) => {
      const box = boxById(`${monastery.id}_tier${tier}`)
      const next = tier < 4 ? boxById(`${monastery.id}_tier${tier + 1}`) : null
      return {
        bottom: box.position.y - box.halfExtents.y,
        top: next ? next.position.y - next.halfExtents.y : box.position.y + box.halfExtents.y,
        south: box.position.z + box.halfExtents.z,
      }
    })

    const flights = BOXES.filter((entry) => /_stair\d+_s\d+$/.test(entry.id))
    expect(flights.length, 'expected three flights').toBe(34) // 12 + 12 + 10 risers

    for (let tier = 0; tier < 3; tier += 1) {
      const flight = BOXES.filter((entry) => entry.id.startsWith(`${monastery.id}_stair${tier + 1}_`))
      expect(flight.length, `flight ${tier + 1} is empty`).toBeGreaterThan(0)

      const bottoms = flight.map((entry) => entry.position.y - entry.halfExtents.y)
      const tops = flight.map((entry) => entry.position.y + entry.halfExtents.y)
      const southEdges = flight.map((entry) => entry.position.z + entry.halfExtents.z)
      const northEdges = flight.map((entry) => entry.position.z - entry.halfExtents.z)

      // Stands exactly on the ring's tier top ...
      expect(Math.min(...bottoms), `flight ${tier + 1} base vs terrace`)
        .toBeCloseTo(tierSides[tier].top, 6)
      // ... reaches exactly the top of the tier it climbs toward ...
      expect(Math.max(...tops), `flight ${tier + 1} top vs next tier`)
        .toBeCloseTo(tierSides[tier + 1].top, 6)
      // ... starts at the ring's OUTER edge ...
      expect(Math.max(...southEdges), `flight ${tier + 1} overhangs outward`)
        .toBeCloseTo(tierSides[tier].south, 6)
      // ... and its top step butts against the face it climbs, never past it.
      expect(Math.min(...northEdges), `flight ${tier + 1} gap to face`)
        .toBeCloseTo(tierSides[tier + 1].south, 6)
    }
  })

  it('builds landmark boxes deterministically', () => {
    expect(buildLandmarkBoxes()).toEqual(BOXES)
  })
})
