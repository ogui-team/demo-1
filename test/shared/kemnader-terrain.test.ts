/**
 * Kemnader Stausee terrain — Part A data-only additions.
 *
 * Guards that the Kemnader lake bowl, surrounding hills, shoreline road,
 * Ruhr channel, and dam flat zone are all authored through the single Aurelia
 * height function (no parallel heightfield), and that the lake is swimmable
 * (enterable, not unwalkable ocean).
 */

import { describe, expect, it } from 'vitest'
import {
  AURELIA_LANDFORMS,
  AURELIA_TERRAIN_CONFIG,
  getAureliaSurfaceHeight,
  isAureliaKemnaderLake,
  isAureliaSwimmable,
  KEMNADER_FLAT_ZONES,
  KEMNADER_LANDFORMS,
  KEMNADER_RIVERS,
  KEMNADER_ROADS,
  KEMNADER_WATER_Y,
} from '@shared/contracts'

const LAKE_X = 3000
const LAKE_Z = -1500
const LAKE_OUTER = 1200 + 200 // radius + feather

describe('Kemnader lake is swimmable (enterable, not unwalkable)', () => {
  it('marks the lake centre as swimmable', () => {
    expect(isAureliaSwimmable(LAKE_X, LAKE_Z)).toBe(true)
  })

  it('marks points inside the lake footprint as swimmable', () => {
    expect(isAureliaSwimmable(LAKE_X + 600, LAKE_Z)).toBe(true)
    expect(isAureliaSwimmable(LAKE_X, LAKE_Z + 600)).toBe(true)
    expect(isAureliaSwimmable(LAKE_X - 600, LAKE_Z - 600)).toBe(true)
  })

  it('marks points outside the lake footprint as not swimmable', () => {
    expect(isAureliaSwimmable(LAKE_X + LAKE_OUTER + 10, LAKE_Z)).toBe(false)
    expect(isAureliaSwimmable(LAKE_X - LAKE_OUTER - 10, LAKE_Z)).toBe(false)
    expect(isAureliaSwimmable(0, 0)).toBe(false)
    expect(isAureliaSwimmable(5000, 5000)).toBe(false)
  })

  it('isAureliaKemnaderLake and isAureliaSwimmable agree everywhere', () => {
    for (let x = -4900; x <= 4900; x += 200) {
      for (let z = -4900; z <= 4900; z += 200) {
        expect(isAureliaKemnaderLake(x, z)).toBe(isAureliaSwimmable(x, z))
      }
    }
  })
})

describe('Kemnader lake bed below water surface', () => {
  it('has terrain below the 72 m water surface at the lake centre', () => {
    const height = getAureliaSurfaceHeight(LAKE_X, LAKE_Z)
    expect(height).toBeLessThan(KEMNADER_WATER_Y)
  })

  it('has the dam flat zone levelled at the water surface', () => {
    // Centre of the dam flat zone (radius 20).
    expect(getAureliaSurfaceHeight(1500, -1500)).toBeCloseTo(KEMNADER_WATER_Y, 1)
  })

  it('raises surrounding hills above the water surface', () => {
    expect(getAureliaSurfaceHeight(LAKE_X, -3700)).toBeGreaterThan(KEMNADER_WATER_Y) // north hill
    expect(getAureliaSurfaceHeight(LAKE_X, 700)).toBeGreaterThan(KEMNADER_WATER_Y)   // south hill
    expect(getAureliaSurfaceHeight(4850, LAKE_Z)).toBeGreaterThan(KEMNADER_WATER_Y)  // east hill
  })

  it('carves the lake bed below the terrain just outside the bowl', () => {
    const centre = getAureliaSurfaceHeight(LAKE_X, LAKE_Z)
    // Just outside the lake's outer edge (radius + feather).
    const outside = getAureliaSurfaceHeight(LAKE_X + LAKE_OUTER + 50, LAKE_Z)
    expect(outside).toBeGreaterThan(centre)
  })
})

describe('Kemnader data merged into the single config', () => {
  it('includes the Kemnader lake bed landform', () => {
    expect(AURELIA_LANDFORMS.some((f) => f.id === 'kemnader-lake-bed')).toBe(true)
  })

  it('includes Kemnader surrounding hills', () => {
    expect(AURELIA_LANDFORMS.some((f) => f.id === 'kemnader-hill-north')).toBe(true)
    expect(AURELIA_LANDFORMS.some((f) => f.id === 'kemnader-hill-south')).toBe(true)
    expect(AURELIA_LANDFORMS.some((f) => f.id === 'kemnader-hill-east')).toBe(true)
  })

  it('includes Kemnader shoreline roads', () => {
    expect(KEMNADER_ROADS.length).toBeGreaterThanOrEqual(8)
    const configRoads = AURELIA_TERRAIN_CONFIG.roads
    // Connector from centre to the dam.
    expect(
      configRoads.some((r) => r.a.x === 0 && r.a.z === 18 && r.b.x === 700 && r.b.z === -500),
    ).toBe(true)
    // Shoreline loop segment reaching the dam.
    expect(
      configRoads.some((r) => r.a.x === 1500 && r.a.z === -1500 && r.b.x === 1939 && r.b.z === -439),
    ).toBe(true)
  })

  it('includes the Ruhr-Kemnader river channel', () => {
    expect(KEMNADER_RIVERS.some((r) => r.id === 'ruhr-kemnader')).toBe(true)
    const ruhr = KEMNADER_RIVERS.find((r) => r.id === 'ruhr-kemnader')
    expect(ruhr?.width).toBe(40)
    expect(ruhr?.depth).toBe(2.5)
    // Path is Z-ordered (east to west through the lake).
    expect(ruhr?.path[0].z).toBeLessThan(ruhr!.path[ruhr!.path.length - 1].z)
  })

  it('includes the Kemnader dam flat zone', () => {
    expect(KEMNADER_FLAT_ZONES.some((z) => z.height === KEMNADER_WATER_Y)).toBe(true)
    expect(
      AURELIA_TERRAIN_CONFIG.flatZones.some((z) => z.height === KEMNADER_WATER_Y),
    ).toBe(true)
  })
})

describe('Kemnader worldHalf normalisation still correct', () => {
  it('keeps the terrain config worldHalf at 5000', () => {
    expect(AURELIA_TERRAIN_CONFIG.worldHalf).toBe(5000)
  })
})
