/**
 * World regions — act / region / connection table validation.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `WORLD_REGION_TABLE` is the single source of truth for the world's acts,
 * regions and connections. The server must validate "is this player in this
 * region" and "may they walk that connection" — both are authority decisions.
 * A region table the server cannot read is a table the client gets to decide,
 * which is the authority inversion AGENTS.md §5 forbids.
 *
 * These tests pin the table's invariants so a drifted edit (a region whose
 * actId no longer matches any act, a connection whose `from`/`to` names a
 * region that does not exist, duplicate ids, a second unlocked shortcut) is
 * caught at test time rather than when someone plays.
 *
 * Every assertion below guards a real behaviour; each is written so that
 * reintroducing the corresponding defect makes it FAIL.
 */

import { describe, expect, it } from 'vitest'
import {
  WORLD_ACTS,
  WORLD_REGIONS,
  WORLD_CONNECTIONS,
  WORLD_REGION_TABLE,
  getAct,
  getRegion,
  getRegionsInAct,
  getConnection,
  getConnectionsForRegion,
  isRegionId,
  isActId,
} from '../../packages/shared-contracts/src/world/world-regions'

/** The playable world half-extent, shared with aurelia-zones.ts. */
const PLAYABLE_HALF = 4900

describe('WORLD_ACTS', () => {
  it('has exactly four acts in play order', () => {
    expect(WORLD_ACTS).toHaveLength(4)
    expect(WORLD_ACTS.map((a) => a.order)).toEqual([0, 1, 2, 3])
  })

  it('has unique act ids', () => {
    const ids = WORLD_ACTS.map((a) => a.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('names the acts prologue, frontier, deep, epilogue', () => {
    expect(WORLD_ACTS.map((a) => a.id)).toEqual([
      'act_prologue',
      'act_frontier',
      'act_deep',
      'act_epilogue',
    ])
  })

  it('marks every act as placeholder', () => {
    for (const act of WORLD_ACTS) {
      expect(act.placeholder).toBe(true)
    }
  })

  it('resolves every act by id, and null for unknown ids', () => {
    for (const act of WORLD_ACTS) {
      expect(getAct(act.id)).toEqual(act)
    }
    expect(getAct('act_does_not_exist')).toBeNull()
    expect(getAct('')).toBeNull()
  })

  it('isActId recognises exactly the authored act ids', () => {
    for (const act of WORLD_ACTS) {
      expect(isActId(act.id)).toBe(true)
    }
    expect(isActId('act_does_not_exist')).toBe(false)
    expect(isActId('')).toBe(false)
  })
})

describe('WORLD_REGIONS', () => {
  it('has exactly eight regions, two per act', () => {
    expect(WORLD_REGIONS).toHaveLength(8)
    for (const act of WORLD_ACTS) {
      expect(getRegionsInAct(act.id)).toHaveLength(2)
    }
  })

  it('has unique region ids', () => {
    const ids = WORLD_REGIONS.map((r) => r.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('every region references an existing act', () => {
    for (const region of WORLD_REGIONS) {
      expect(getAct(region.actId)).not.toBeNull()
    }
  })

  it('every region centre sits inside the playable half-extent', () => {
    for (const region of WORLD_REGIONS) {
      expect(Math.abs(region.x), `${region.id} x`).toBeLessThanOrEqual(PLAYABLE_HALF)
      expect(Math.abs(region.z), `${region.id} z`).toBeLessThanOrEqual(PLAYABLE_HALF)
    }
  })

  it('no two region discs overlap at their discovery radius', () => {
    for (let i = 0; i < WORLD_REGIONS.length; i += 1) {
      for (let j = i + 1; j < WORLD_REGIONS.length; j += 1) {
        const a = WORLD_REGIONS[i]
        const b = WORLD_REGIONS[j]
        const dx = a.x - b.x
        const dz = a.z - b.z
        const dist = Math.hypot(dx, dz)
        // If two discs of radius `radius` around each centre touch at the
        // discovery edge, the nearest approach is radius + radius. We require
        // centre separation greater than both discovery radii summed, so a
        // player discovering one region cannot accidentally discover another.
        expect(dist).toBeGreaterThan(a.discoveryRadius + b.discoveryRadius)
      }
    }
  })

  it('levelFloor ramps outward from the meadow', () => {
    const meadow = getRegion('region_sunwell_meadow')!
    expect(meadow.levelFloor).toBe(1)
    // The deep regions are strictly harder than the frontier, which is harder
    // than the prologue. This pins the authored difficulty ramp.
    const prologueRegions = getRegionsInAct('act_prologue')
    const frontierRegions = getRegionsInAct('act_frontier')
    const deepRegions = getRegionsInAct('act_deep')
    const epilogueRegions = getRegionsInAct('act_epilogue')
    const prologueMax = Math.max(...prologueRegions.map((r) => r.levelFloor))
    const frontierMin = Math.min(...frontierRegions.map((r) => r.levelFloor))
    const deepMin = Math.min(...deepRegions.map((r) => r.levelFloor))
    const epilogueMin = Math.min(...epilogueRegions.map((r) => r.levelFloor))
    expect(frontierMin).toBeGreaterThan(prologueMax)
    expect(deepMin).toBeGreaterThan(frontierMin)
    expect(epilogueMin).toBeGreaterThan(deepMin)
  })

  it('exactly one region is known from the start', () => {
    const known = WORLD_REGIONS.filter((r) => r.knownFromStart)
    expect(known).toHaveLength(1)
    expect(known[0].id).toBe('region_sunwell_meadow')
  })

  it('resolves every region by id, and null for unknown ids', () => {
    for (const region of WORLD_REGIONS) {
      expect(getRegion(region.id)).toEqual(region)
    }
    expect(getRegion('region_does_not_exist')).toBeNull()
    expect(getRegion('')).toBeNull()
  })

  it('isRegionId recognises exactly the authored region ids', () => {
    for (const region of WORLD_REGIONS) {
      expect(isRegionId(region.id)).toBe(true)
    }
    expect(isRegionId('region_does_not_exist')).toBe(false)
    expect(isRegionId('')).toBe(false)
  })
})

describe('WORLD_CONNECTIONS', () => {
  it('has exactly eight connections', () => {
    expect(WORLD_CONNECTIONS).toHaveLength(8)
  })

  it('has unique connection ids', () => {
    const ids = WORLD_CONNECTIONS.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('every connection references existing regions on both ends', () => {
    for (const conn of WORLD_CONNECTIONS) {
      expect(getRegion(conn.from)).not.toBeNull()
      expect(getRegion(conn.to)).not.toBeNull()
      expect(conn.from).not.toBe(conn.to)
    }
  })

  it('every connection has positive travel time', () => {
    for (const conn of WORLD_CONNECTIONS) {
      expect(conn.travelTimeSec).toBeGreaterThan(0)
      expect(Number.isFinite(conn.travelTimeSec)).toBe(true)
    }
  })

  it('exactly one connection is locked at start (the meadow-to-citadel shortcut)', () => {
    const locked = WORLD_CONNECTIONS.filter((c) => c.locked)
    expect(locked).toHaveLength(1)
    expect(locked[0].id).toBe('conn_sunwell_to_crownspire_shortcut')
    expect(locked[0].from).toBe('region_sunwell_meadow')
    expect(locked[0].to).toBe('region_crownspire_approach')
  })

  it('every other connection is unlocked and bidirectional', () => {
    for (const conn of WORLD_CONNECTIONS) {
      if (conn.id === 'conn_sunwell_to_crownspire_shortcut') continue
      expect(conn.locked).toBe(false)
      expect(conn.oneWay).toBe(false)
    }
  })

  it('resolves every connection by id, and null for unknown ids', () => {
    for (const conn of WORLD_CONNECTIONS) {
      expect(getConnection(conn.id)).toEqual(conn)
    }
    expect(getConnection('conn_does_not_exist')).toBeNull()
    expect(getConnection('')).toBeNull()
  })
})

describe('getConnectionsForRegion', () => {
  it('returns the connections that touch a region on either end', () => {
    const meadowConns = getConnectionsForRegion('region_sunwell_meadow')
    expect(meadowConns.map((c) => c.id).sort()).toEqual([
      'conn_sunwell_to_willowmere',
      'conn_sunwell_to_crownspire_shortcut',
    ].sort())

    // The last region in the chain has only one connection.
    const kirkConns = getConnectionsForRegion('region_high_kirk')
    expect(kirkConns).toHaveLength(1)
    expect(kirkConns[0].id).toBe('conn_grey_to_high_kirk')
  })

  it('returns an empty array for an unknown region', () => {
    expect(getConnectionsForRegion('region_does_not_exist')).toEqual([])
  })
})

describe('WORLD_REGION_TABLE', () => {
  it('aggregates acts, regions and connections from the same table', () => {
    expect(WORLD_REGION_TABLE.acts).toBe(WORLD_ACTS)
    expect(WORLD_REGION_TABLE.regions).toBe(WORLD_REGIONS)
    expect(WORLD_REGION_TABLE.connections).toBe(WORLD_CONNECTIONS)
  })
})
