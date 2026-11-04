/**
 * World map state — discovery state immutability + idempotency.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `WorldMapState` is the serialisable projection of a player's discovered
 * regions, completed acts, walked connections and unlocked gates. It follows
 * the `WaypointDiscoveryState` idiom: helpers mutate in place and return a
 * boolean for "was this new information", id validation against the authored
 * table so a typo never silently creates a new region, and ledger
 * serialisation / rehydration for persistence.
 *
 * These tests pin:
 * - idempotency (discovering the same region twice returns false the second time)
 * - unknown-id rejection (a typo'd region id returns false, never silently adds)
 * - serialisation round-trip (marshal then unmarshal yields an equal state)
 * - that the helpers never replace outer state references (immutability at the
 *   object level)
 * - that discovery/gating reads are pure and idempotent
 *
 * Every assertion guards a real behaviour; each is written so that
 * reintroducing the corresponding defect makes it FAIL.
 */

import { describe, expect, it } from 'vitest'
import {
  createWorldMapState,
  marshalWorldMapState,
  unmarshalWorldMapState,
  isRegionDiscovered,
  isActCompleted,
  isConnectionWalked,
  isGateUnlocked,
  discoverRegion,
  walkConnection,
  completeAct,
  unlockGate,
  getDiscoveredRegions,
  getCompletedActs,
  getWalkedConnections,
  getUnlockedGates,
} from '../../packages/shared-contracts/src/world/world-map-state'
import { WORLD_REGION_TABLE } from '../../packages/shared-contracts/src/world/world-regions'

const PLAYER = 'player_alpha'

describe('createWorldMapState', () => {
  it('creates an empty state with all four maps empty', () => {
    const state = createWorldMapState()
    expect(state.discoveredRegions.size).toBe(0)
    expect(state.completedActs.size).toBe(0)
    expect(state.walkedConnections.size).toBe(0)
    expect(state.unlockedGates.size).toBe(0)
  })

  it('returns a fresh object each call (no shared references)', () => {
    const a = createWorldMapState()
    const b = createWorldMapState()
    expect(a).not.toBe(b)
    expect(a.discoveredRegions).not.toBe(b.discoveredRegions)
  })
})

describe('discoverRegion', () => {
  it('marks a region as discovered and returns true the first time', () => {
    const state = createWorldMapState()
    expect(discoverRegion(state, PLAYER, 'region_sunwell_meadow')).toBe(true)
    expect(isRegionDiscovered(state, PLAYER, 'region_sunwell_meadow')).toBe(true)
  })

  it('returns false when re-discovering the same region (idempotent)', () => {
    const state = createWorldMapState()
    discoverRegion(state, PLAYER, 'region_willowmere_orchard')
    expect(discoverRegion(state, PLAYER, 'region_willowmere_orchard')).toBe(false)
  })

  it('returns false for an unknown region id and does not add it', () => {
    const state = createWorldMapState()
    expect(discoverRegion(state, PLAYER, 'region_typo_that_does_not_exist')).toBe(false)
    expect(isRegionDiscovered(state, PLAYER, 'region_typo_that_does_not_exist')).toBe(false)
    expect(getDiscoveredRegions(state, PLAYER)).toEqual([])
  })

  it('tracks discoveries per player, not globally', () => {
    const state = createWorldMapState()
    discoverRegion(state, PLAYER, 'region_sunwell_meadow')
    expect(isRegionDiscovered(state, 'player_beta', 'region_sunwell_meadow')).toBe(false)
    expect(isRegionDiscovered(state, PLAYER, 'region_sunwell_meadow')).toBe(true)
  })

  it('discovers multiple distinct regions for the same player', () => {
    const state = createWorldMapState()
    discoverRegion(state, PLAYER, 'region_sunwell_meadow')
    discoverRegion(state, PLAYER, 'region_willowmere_orchard')
    discoverRegion(state, PLAYER, 'region_greenford_fields')
    expect([...getDiscoveredRegions(state, PLAYER)].sort()).toEqual([
      'region_greenford_fields',
      'region_sunwell_meadow',
      'region_willowmere_orchard',
    ].sort())
  })
})

describe('walkConnection', () => {
  it('records a walked connection and returns true the first time', () => {
    const state = createWorldMapState()
    expect(walkConnection(state, PLAYER, 'conn_sunwell_to_willowmere')).toBe(true)
    expect(isConnectionWalked(state, PLAYER, 'conn_sunwell_to_willowmere')).toBe(true)
  })

  it('returns false when re-walking the same connection (idempotent)', () => {
    const state = createWorldMapState()
    walkConnection(state, PLAYER, 'conn_willowmere_to_greenford')
    expect(walkConnection(state, PLAYER, 'conn_willowmere_to_greenford')).toBe(false)
  })

  it('returns false for an unknown connection id and does not add it', () => {
    const state = createWorldMapState()
    expect(walkConnection(state, PLAYER, 'conn_typo_that_does_not_exist')).toBe(false)
    expect(isConnectionWalked(state, PLAYER, 'conn_typo_that_does_not_exist')).toBe(false)
    expect(getWalkedConnections(state, PLAYER)).toEqual([])
  })
})

describe('completeAct', () => {
  it('marks an act as completed and returns true the first time', () => {
    const state = createWorldMapState()
    expect(completeAct(state, PLAYER, 'act_prologue')).toBe(true)
    expect(isActCompleted(state, PLAYER, 'act_prologue')).toBe(true)
  })

  it('returns false when re-completing the same act (idempotent)', () => {
    const state = createWorldMapState()
    completeAct(state, PLAYER, 'act_frontier')
    expect(completeAct(state, PLAYER, 'act_frontier')).toBe(false)
  })

  it('returns false for an unknown act id and does not add it', () => {
    const state = createWorldMapState()
    expect(completeAct(state, PLAYER, 'act_typo_that_does_not_exist')).toBe(false)
    expect(isActCompleted(state, PLAYER, 'act_typo_that_does_not_exist')).toBe(false)
    expect(getCompletedActs(state, PLAYER)).toEqual([])
  })
})

describe('unlockGate', () => {
  it('unlocks a gate and returns true the first time', () => {
    const state = createWorldMapState()
    expect(unlockGate(state, PLAYER, 'gate_shortcut_to_crownspire')).toBe(true)
    expect(isGateUnlocked(state, PLAYER, 'gate_shortcut_to_crownspire')).toBe(true)
  })

  it('returns false when re-unlocking the same gate (idempotent)', () => {
    const state = createWorldMapState()
    unlockGate(state, PLAYER, 'gate_some_quest')
    expect(unlockGate(state, PLAYER, 'gate_some_quest')).toBe(false)
  })

  it('accepts any opaque gate id (no table validation)', () => {
    const state = createWorldMapState()
    // gate ids are named by quests and acts, not by this table
    expect(unlockGate(state, PLAYER, 'any-opaque-string-whatsoever')).toBe(true)
    expect(isGateUnlocked(state, PLAYER, 'any-opaque-string-whatsoever')).toBe(true)
  })
})

describe('getters', () => {
  it('returns empty arrays for a player with no state', () => {
    const state = createWorldMapState()
    expect(getDiscoveredRegions(state, PLAYER)).toEqual([])
    expect(getCompletedActs(state, PLAYER)).toEqual([])
    expect(getWalkedConnections(state, PLAYER)).toEqual([])
    expect(getUnlockedGates(state, PLAYER)).toEqual([])
  })
})

describe('marshalWorldMapState / unmarshalWorldMapState', () => {
  it('round-trips a populated state exactly', () => {
    const state = createWorldMapState()
    discoverRegion(state, PLAYER, 'region_sunwell_meadow')
    discoverRegion(state, PLAYER, 'region_willowmere_orchard')
    completeAct(state, PLAYER, 'act_prologue')
    walkConnection(state, PLAYER, 'conn_sunwell_to_willowmere')
    unlockGate(state, PLAYER, 'gate_shortcut_to_crownspire')

    const ledger = marshalWorldMapState(state)
    const rehydrated = unmarshalWorldMapState(ledger)

    expect(isRegionDiscovered(rehydrated, PLAYER, 'region_sunwell_meadow')).toBe(true)
    expect(isRegionDiscovered(rehydrated, PLAYER, 'region_willowmere_orchard')).toBe(true)
    expect(isRegionDiscovered(rehydrated, PLAYER, 'region_greenford_fields')).toBe(false)
    expect(isActCompleted(rehydrated, PLAYER, 'act_prologue')).toBe(true)
    expect(isActCompleted(rehydrated, PLAYER, 'act_frontier')).toBe(false)
    expect(isConnectionWalked(rehydrated, PLAYER, 'conn_sunwell_to_willowmere')).toBe(true)
    expect(isGateUnlocked(rehydrated, PLAYER, 'gate_shortcut_to_crownspire')).toBe(true)
  })

  it('round-trips an empty state', () => {
    const state = createWorldMapState()
    const ledger = marshalWorldMapState(state)
    const rehydrated = unmarshalWorldMapState(ledger)
    expect(getDiscoveredRegions(rehydrated, PLAYER)).toEqual([])
    expect(getCompletedActs(rehydrated, PLAYER)).toEqual([])
    expect(getWalkedConnections(rehydrated, PLAYER)).toEqual([])
    expect(getUnlockedGates(rehydrated, PLAYER)).toEqual([])
  })

  it('marshals to the ledger shape (arrays of [id, [...ids]] tuples)', () => {
    const state = createWorldMapState()
    discoverRegion(state, PLAYER, 'region_sunwell_meadow')
    const ledger = marshalWorldMapState(state)
    expect(Array.isArray(ledger.discoveredRegions)).toBe(true)
    expect(ledger.discoveredRegions.length).toBe(1)
    const [playerId, ids] = ledger.discoveredRegions[0]
    expect(playerId).toBe(PLAYER)
    expect(ids).toContain('region_sunwell_meadow')
  })

  it('unmarshalling does not alias the original state object', () => {
    const state = createWorldMapState()
    const ledger = marshalWorldMapState(state)
    const rehydrated = unmarshalWorldMapState(ledger)
    expect(rehydrated).not.toBe(state)
    expect(rehydrated.discoveredRegions).not.toBe(state.discoveredRegions)
    // Mutating the rehydrated state does not affect the marshalled view
    discoverRegion(rehydrated, PLAYER, 'region_ash_wastes')
    expect(isRegionDiscovered(state, PLAYER, 'region_ash_wastes')).toBe(false)
  })
})

describe('immutability at the state-object level', () => {
  it('never replaces outer state references on mutation', () => {
    const state = createWorldMapState()
    const discoveredRef = state.discoveredRegions
    const completedRef = state.completedActs
    const walkedRef = state.walkedConnections
    const gatesRef = state.unlockedGates

    discoverRegion(state, PLAYER, 'region_sunwell_meadow')
    completeAct(state, PLAYER, 'act_prologue')
    walkConnection(state, PLAYER, 'conn_sunwell_to_willowmere')
    unlockGate(state, PLAYER, 'gate_x')

    expect(state.discoveredRegions).toBe(discoveredRef)
    expect(state.completedActs).toBe(completedRef)
    expect(state.walkedConnections).toBe(walkedRef)
    expect(state.unlockedGates).toBe(gatesRef)
  })
})

describe('id validation against the authored table', () => {
  it('discoverRegion rejects any id not in WORLD_REGION_TABLE.regions', () => {
    const state = createWorldMapState()
    const knownIds = WORLD_REGION_TABLE.regions.map((r) => r.id)
    for (const id of knownIds) {
      expect(discoverRegion(state, PLAYER, id)).toBe(true)
    }
    // A non-existent id returns false
    expect(discoverRegion(state, PLAYER, 'not_a_region')).toBe(false)
  })

  it('walkConnection rejects any id not in WORLD_REGION_TABLE.connections', () => {
    const state = createWorldMapState()
    const knownIds = WORLD_REGION_TABLE.connections.map((c) => c.id)
    for (const id of knownIds) {
      expect(walkConnection(state, PLAYER, id)).toBe(true)
    }
    expect(walkConnection(state, PLAYER, 'not_a_connection')).toBe(false)
  })

  it('completeAct rejects any id not in WORLD_REGION_TABLE.acts', () => {
    const state = createWorldMapState()
    const knownIds = WORLD_REGION_TABLE.acts.map((a) => a.id)
    for (const id of knownIds) {
      expect(completeAct(state, PLAYER, id)).toBe(true)
    }
    expect(completeAct(state, PLAYER, 'not_an_act')).toBe(false)
  })
})
