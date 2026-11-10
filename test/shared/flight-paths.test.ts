/**
 * Flight paths — flight path lookup + travel time calculation.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `FLIGHT_PATHS` is the single source of truth for fast-travel routes between
 * regions: which regions are connected, how long it takes, what it costs, and
 * whether the route is operational. The client's map screen and the server's
 * teleport validation must agree on the same routes. A flight-path table the
 * server cannot read is a table the client can invent routes on — the same
 * authority-inversion shape AGENTS.md §5 forbids.
 *
 * These tests pin:
 * - every authored path's fields are valid (positive travel time, non-negative cost, known region ids)
 * - getFlightPath resolves by id and returns null for unknown ids
 * - getAvailableFlights returns only active paths departing from a region
 * - inactive paths are excluded from available flights
 * - calculateTravelTime returns the path's travelTimeSec, or null for unknown ids
 * - getAllFlightPaths returns the full table
 * - every flight path connects two distinct, authored regions
 *
 * Every assertion guards a real behaviour; each is written so that
 * reintroducing the corresponding defect makes it FAIL.
 */

import { describe, expect, it } from 'vitest'
import {
  FLIGHT_PATHS,
  getFlightPath,
  getAvailableFlights,
  calculateTravelTime,
  getAllFlightPaths,
} from '../../packages/shared-contracts/src/world/flight-paths'
import { WORLD_REGIONS } from '../../packages/shared-contracts/src/world/world-regions'

const REGION_IDS = new Set(WORLD_REGIONS.map((r) => r.id))

describe('FLIGHT_PATHS', () => {
  it('has authored flight paths', () => {
    expect(FLIGHT_PATHS.length).toBeGreaterThan(0)
  })

  it('has unique flight path ids', () => {
    const ids = FLIGHT_PATHS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('every path connects two distinct, authored regions', () => {
    for (const path of FLIGHT_PATHS) {
      expect(path.from).not.toBe(path.to)
      expect(REGION_IDS.has(path.from), `${path.id} from ${path.from}`).toBe(true)
      expect(REGION_IDS.has(path.to), `${path.id} to ${path.to}`).toBe(true)
    }
  })

  it('every path has a positive travel time', () => {
    for (const path of FLIGHT_PATHS) {
      expect(path.travelTimeSec).toBeGreaterThan(0)
      expect(Number.isFinite(path.travelTimeSec)).toBe(true)
    }
  })

  it('every path has a non-negative cost', () => {
    for (const path of FLIGHT_PATHS) {
      expect(path.cost).toBeGreaterThanOrEqual(0)
      expect(Number.isFinite(path.cost)).toBe(true)
    }
  })

  it('every path has a defined oneWay and active flag', () => {
    for (const path of FLIGHT_PATHS) {
      expect(typeof path.oneWay).toBe('boolean')
      expect(typeof path.active).toBe('boolean')
    }
  })
})

describe('getFlightPath', () => {
  it('resolves every authored path by id', () => {
    for (const path of FLIGHT_PATHS) {
      expect(getFlightPath(path.id)).toEqual(path)
    }
  })

  it('returns null for an unknown path id', () => {
    expect(getFlightPath('flight_does_not_exist')).toBeNull()
    expect(getFlightPath('')).toBeNull()
  })
})

describe('getAvailableFlights', () => {
  it('returns only active paths departing from a region', () => {
    const sunwellFlights = getAvailableFlights('region_sunwell_meadow')
    for (const flight of sunwellFlights) {
      expect(flight.from).toBe('region_sunwell_meadow')
      expect(flight.active).toBe(true)
    }
  })

  it('includes the activated sunwell crownspire path', () => {
    // flight_sunwell_crownspire was activated (2026-11-09) so players can fly
    // straight from Sunwell Meadow up to Crownspire Citadel.
    const flight = getFlightPath('flight_sunwell_crownspire')
    expect(flight).not.toBeNull()
    expect(flight!.active).toBe(true)

    const sunwellFlights = getAvailableFlights('region_sunwell_meadow')
    expect(sunwellFlights.map((f) => f.id)).toContain('flight_sunwell_crownspire')
  })

  it('returns an empty array for a region with no departing flights', () => {
    expect(getAvailableFlights('region_does_not_exist')).toEqual([])
    expect(getAvailableFlights('')).toEqual([])
  })

  it('returns every active path exactly once across all regions', () => {
    const allActive = FLIGHT_PATHS.filter((p) => p.active)
    let total = 0
    for (const path of FLIGHT_PATHS) {
      if (!path.active) continue
      total += getAvailableFlights(path.from).filter((f) => f.id === path.id).length
    }
    expect(total).toBe(allActive.length)
  })
})

describe('calculateTravelTime', () => {
  it('returns the path travel time in seconds for every authored path', () => {
    for (const path of FLIGHT_PATHS) {
      expect(calculateTravelTime(path.id)).toBe(path.travelTimeSec)
      expect(typeof calculateTravelTime(path.id)).toBe('number')
    }
  })

  it('returns null for an unknown path id', () => {
    expect(calculateTravelTime('flight_does_not_exist')).toBeNull()
    expect(calculateTravelTime('')).toBeNull()
  })
})

describe('getAllFlightPaths', () => {
  it('returns the full authored table', () => {
    expect(getAllFlightPaths()).toBe(FLIGHT_PATHS)
    expect(getAllFlightPaths()).toHaveLength(FLIGHT_PATHS.length)
  })
})
