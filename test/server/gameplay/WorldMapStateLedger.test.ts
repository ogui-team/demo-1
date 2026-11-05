import { describe, expect, it } from 'vitest'

import {
  createWorldMapLedger,
  loadWorldMapLedger,
  saveWorldMapLedger,
  tryDiscoverRegion,
  tryWalkConnection,
  tryCompleteAct,
  tryUnlockGate,
  hasDiscoveredRegion,
  hasCompletedAct,
  hasWalkedConnection,
  hasUnlockedGate,
  getPlayerDiscoveredRegions,
  getPlayerCompletedActs,
  getPlayerWalkedConnections,
  getPlayerUnlockedGates,
  discoverRegionsNear,
} from '../../../server/src/gameplay/WorldMapStateLedger'

describe('WorldMapStateLedger', () => {
  it('starts empty', () => {
    const ledger = createWorldMapLedger()
    expect(getPlayerDiscoveredRegions(ledger, 'p1')).toEqual([])
    expect(getPlayerCompletedActs(ledger, 'p1')).toEqual([])
    expect(getPlayerWalkedConnections(ledger, 'p1')).toEqual([])
    expect(getPlayerUnlockedGates(ledger, 'p1')).toEqual([])
  })

  it('discover region is new then idempotent', () => {
    const ledger = createWorldMapLedger()
    expect(tryDiscoverRegion(ledger, 'p1', 'region_sunwell_meadow')).toBe(true)
    expect(tryDiscoverRegion(ledger, 'p1', 'region_sunwell_meadow')).toBe(false)
    expect(hasDiscoveredRegion(ledger, 'p1', 'region_sunwell_meadow')).toBe(true)
    expect(getPlayerDiscoveredRegions(ledger, 'p1')).toContain('region_sunwell_meadow')
  })

  it('rejects unknown region id', () => {
    const ledger = createWorldMapLedger()
    expect(tryDiscoverRegion(ledger, 'p1', 'nope_not_a_region')).toBe(false)
    expect(hasDiscoveredRegion(ledger, 'p1', 'nope_not_a_region')).toBe(false)
  })

  it('walk connection / complete act / unlock gate', () => {
    const ledger = createWorldMapLedger()
    // use a real connection/act id from the table
    const connId = 'conn_sunwell_to_willowmere'
    const actId = 'act_prologue'
    expect(tryWalkConnection(ledger, 'p1', connId)).toBe(true)
    expect(tryWalkConnection(ledger, 'p1', connId)).toBe(false)
    expect(hasWalkedConnection(ledger, 'p1', connId)).toBe(true)
    expect(tryCompleteAct(ledger, 'p1', actId)).toBe(true)
    expect(tryCompleteAct(ledger, 'p1', actId)).toBe(false)
    expect(hasCompletedAct(ledger, 'p1', actId)).toBe(true)
    expect(tryUnlockGate(ledger, 'p1', 'gate_a')).toBe(true)
    expect(tryUnlockGate(ledger, 'p1', 'gate_a')).toBe(false)
    expect(hasUnlockedGate(ledger, 'p1', 'gate_a')).toBe(true)
  })

  it('rejects unknown connection/act ids', () => {
    const ledger = createWorldMapLedger()
    expect(tryWalkConnection(ledger, 'p1', 'nope')).toBe(false)
    expect(tryCompleteAct(ledger, 'p1', 'nope')).toBe(false)
  })

  it('per-player isolation', () => {
    const ledger = createWorldMapLedger()
    tryDiscoverRegion(ledger, 'p1', 'region_sunwell_meadow')
    expect(hasDiscoveredRegion(ledger, 'p2', 'region_sunwell_meadow')).toBe(false)
  })

  it('marshal/unmarshal round trips', () => {
    const ledger = createWorldMapLedger()
    tryDiscoverRegion(ledger, 'p1', 'region_sunwell_meadow')
    tryUnlockGate(ledger, 'p1', 'gate_a')
    const saved = saveWorldMapLedger(ledger)
    const loaded = loadWorldMapLedger(saved)
    expect(hasDiscoveredRegion(loaded, 'p1', 'region_sunwell_meadow')).toBe(true)
    expect(hasUnlockedGate(loaded, 'p1', 'gate_a')).toBe(true)
  })
})

describe('discoverRegionsNear', () => {
  it('discovers region within discovery radius', () => {
    const ledger = createWorldMapLedger()
    const newly = discoverRegionsNear(ledger, 'p1', 178, 128)
    expect(newly).toContain('region_sunwell_meadow')
    expect(hasDiscoveredRegion(ledger, 'p1', 'region_sunwell_meadow')).toBe(true)
  })

  it('does not discover region far away', () => {
    const ledger = createWorldMapLedger()
    const newly = discoverRegionsNear(ledger, 'p1', 10000, 10000)
    expect(newly).not.toContain('region_sunwell_meadow')
  })

  it('is idempotent', () => {
    const ledger = createWorldMapLedger()
    discoverRegionsNear(ledger, 'p1', 178, 128)
    const second = discoverRegionsNear(ledger, 'p1', 178, 128)
    expect(second).not.toContain('region_sunwell_meadow')
  })
})
