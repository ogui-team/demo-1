// @vitest-environment happy-dom
//
// Regression guards for the Phase 7 world-map client wiring and the day/night
// ownership fix.
//
// THREE DEFECTS, ONE SESSION
// ---------------------------
// 1. DEAD GATE HINTS. `AureliaFrontierRuntimeDirector.updateGateHints` read
//    `this.config.worldMapState`, but that field was never assigned anywhere in
//    `client/src` — the server marshalled the whole ledger into the handshake
//    and NO client read it. The method returned on its first line every frame.
//    A correct consumer of a field nobody writes is the same defect as a field
//    nobody reads.
// 2. UNREACHABLE SERVER HANDLERS. `GameSession` wired three `worldmap_*`
//    handlers to their options, but `MultiplayerClient` had no send method and
//    nothing on the client ever sent `worldmap_*`. The handlers were reachable
//    by nothing. A server feature with no wire.
// 3. TWO OWNERS OF DAY/NIGHT THAT DISAGREE. The server-driven sky path read a
//    removed `window.__atmosphericSky` debug handle and never subscribed, while
//    `updateDayNightLighting` stamped a frozen noon (`currentHour = 12`, reset
//    to 12 and never advanced) over sun/fog/ambient every second.
//
// These tests are deliberately a mix of a behavioural test (the handshake read
// is a pure function and is exercised for real) and source-order checks (the
// director constructs a pack bridge and terrain resolver in its constructor, so
// driving `reportWalkedConnection` for real means standing up most of the
// engine). The source checks assert the REGION is non-empty, so a renamed method
// fails loudly rather than passing on an empty slice.

import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { readWorldMapLedger } from '../../../../client/src/3-network/network/MultiplayerClient'
import { unmarshalWorldMapState } from '@shared/contracts'
import type { WorldMapLedger } from '@shared/contracts'

const ROOT = path.resolve(__dirname, '../../../..')
const DIRECTOR_PATH = path.resolve(ROOT, 'client/src/4-runtime/ui/AureliaFrontierRuntimeDirector.ts')
const BOOTSTRAP_PATH = path.resolve(ROOT, 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts')
const MP_CLIENT_PATH = path.resolve(ROOT, 'client/src/3-network/network/MultiplayerClient.ts')

function sourceRegion(filePath: string, startMarker: string, nextMarker: string, minLen = 200): string {
  const source = fs.readFileSync(filePath, 'utf-8')
  const start = source.indexOf(startMarker)
  expect(start, `${startMarker} not found in ${path.basename(filePath)}`).toBeGreaterThan(-1)
  const next = source.indexOf(nextMarker, start + 1)
  const region = source.slice(start, next === -1 ? source.length : next)
  expect(region.length, `region for ${startMarker} is empty — extraction matched nothing`).toBeGreaterThan(minLen)
  return region
}

describe('readWorldMapLedger — the handshake read', () => {
  it('returns undefined when the handshake carries no worldMapState block', () => {
    expect(readWorldMapLedger(undefined)).toBeUndefined()
    expect(readWorldMapLedger({})).toBeUndefined()
    expect(readWorldMapLedger({ simulation: { tickRateHz: 20 } })).toBeUndefined()
  })

  it('returns undefined when the block is the wrong shape', () => {
    expect(readWorldMapLedger({ worldMapState: null })).toBeUndefined()
    expect(readWorldMapLedger({ worldMapState: 42 })).toBeUndefined()
    expect(readWorldMapLedger({ worldMapState: 'nope' })).toBeUndefined()
    expect(readWorldMapLedger({ worldMapState: [] })).toBeUndefined()
  })

  it('unmarshals a well-formed ledger', () => {
    const ledger: WorldMapLedger = {
      discoveredRegions: [['player_1', ['region_sunwell_meadow', 'region_willowmere_orchard']]],
      completedActs: [['player_1', ['act_lowlands']]],
      walkedConnections: [['player_1', ['conn_sunwell_to_willowmere']]],
      unlockedGates: [['player_1', ['conn_sunwell_to_crownspire_shortcut']]],
    }
    const read = readWorldMapLedger({ worldMapState: ledger })
    expect(read).toEqual(ledger)
    // And it round-trips through the shared unmarshaller the bootstrap uses.
    const state = unmarshalWorldMapState(read!)
    expect(state.walkedConnections.get('player_1')?.has('conn_sunwell_to_willowmere')).toBe(true)
  })

  it('drops malformed entries without throwing', () => {
    // Each entry is `[playerId, ids[]]`; anything else is skipped, so a corrupt
    // wire cannot become a phantom player's progress or a thrown exception.
    const read = readWorldMapLedger({
      worldMapState: {
        discoveredRegions: [
          ['player_1', ['region_sunwell_meadow']],
          ['player_2'], // missing ids
          [42, ['region_x']], // non-string playerId
          ['player_3', 'not-an-array'], // ids not an array
          'garbage',
        ],
        completedActs: 'nope',
      },
    })
    expect(read?.discoveredRegions).toEqual([['player_1', ['region_sunwell_meadow']]])
    expect(read?.completedActs).toEqual([])
  })
})

describe('AureliaFrontierRuntimeDirector — world map + day/night wiring', () => {
  it('updateGateHints reads a getter, not a frozen value field', () => {
    const region = sourceRegion(DIRECTOR_PATH, 'private updateGateHints(', '\n  private ')
    expect(region).toContain('getWorldMapState')
    expect(region).not.toContain('this.config.worldMapState')
  })

  it('reportWalkedConnection is called on region change in updateZoneAudio', () => {
    const region = sourceRegion(DIRECTOR_PATH, 'private updateZoneAudio(', '\n  private ')
    expect(region).toContain('reportWalkedConnection')
    // It must be called with the previous and new region, and the new region
    // must be assigned to currentZoneId (so the next call sees the change).
    expect(region).toMatch(/previousZoneId/)
    expect(region).toMatch(/this\.currentZoneId = zoneId/)
  })

  it('reportWalkedConnection only sends for a connected region pair', () => {
    const region = sourceRegion(DIRECTOR_PATH, 'private reportWalkedConnection(', '\n  private ')
    expect(region).toContain('WORLD_CONNECTIONS')
    expect(region).toContain('sendWorldMapWalkConnection')
    // The one-way guard and the both-endpoints check are the whole point: a walk
    // is credited only when the authored table links the two regions.
    expect(region).toContain('oneWay')
    expect(region).toContain('c.from')
    expect(region).toContain('c.to')
    // Already-reported connections are tracked and skipped (the server
    // deduplicates, but re-sending on every re-crossing is avoidable chatter).
    expect(region).toContain('reportedConnections')
    expect(region).toContain('reportedConnections.has')
  })

  it('no longer writes a frozen noon over sun/fog/ambient', () => {
    // The method and its frozen fields are gone; if they come back, the sun
    // sticks at noon forever regardless of the server clock.
    const source = fs.readFileSync(DIRECTOR_PATH, 'utf-8')
    expect(source).not.toContain('updateDayNightLighting')
    expect(source).not.toContain('currentHour')
    expect(source).not.toContain('setEngineFogColor')
    expect(source).not.toContain('setEngineSunIntensity')
  })

  it('the director structural multiplayerClient port declares the walk send', () => {
    const region = sourceRegion(DIRECTOR_PATH, 'multiplayerClient?: {', '\n  } | null;', 100)
    expect(region).toContain('sendWorldMapWalkConnection')
  })
})

describe('bootstrapClientRuntime — day/night + world map wiring', () => {
  it('subscribes environment_sync to the live sky control, not a window debug handle', () => {
    const source = fs.readFileSync(BOOTSTRAP_PATH, 'utf-8')
    // The old wiring read `window.__atmosphericSky` (a removed debug handle).
    // The new wiring subscribes to the live control. Assert the live path
    // exists; the handle may still appear in a comment explaining the fix.
    expect(source).toContain("mpClient.on('environment_sync'")
    expect(source).toContain('getAtmosphericSkyControl().setTimeOfDay')
    // And the subscription must not be gated on a window global lookup.
    expect(source).not.toContain('const sky = (window as any).__atmosphericSky')
  })

  it('caches world map state from the handshake and feeds it to the director', () => {
    const source = fs.readFileSync(BOOTSTRAP_PATH, 'utf-8')
    expect(source).toContain("mpClient.on('server_handshake'")
    expect(source).toContain('unmarshalWorldMapState')
    expect(source).toContain('getWorldMapState: () => worldMapState')
  })
})

describe('MultiplayerClient — the missing send path', () => {
  it('declares the three worldmap send methods', () => {
    const source = fs.readFileSync(MP_CLIENT_PATH, 'utf-8')
    expect(source).toContain('sendWorldMapWalkConnection(')
    expect(source).toContain('sendWorldMapCompleteAct(')
    expect(source).toContain('sendWorldMapUnlockGate(')
    // Each must send the lowercase command the server's union declares.
    expect(source).toContain("command: 'worldmap_walk_connection'")
    expect(source).toContain("command: 'worldmap_complete_act'")
    expect(source).toContain("command: 'worldmap_unlock_gate'")
  })
})

describe('AureliaWorldMapOverlay — the map draws the world that exists', () => {
  const OVERLAY_PATH = path.resolve(ROOT, 'client/src/4-runtime/ui/AureliaWorldMapOverlay.ts')

  it('draws the AUTHORED connections, not an invented zone-neighbour web', () => {
    const source = fs.readFileSync(OVERLAY_PATH, 'utf-8')
    // The old code drew a line between every pair of zones within 500 m — links
    // the server will never validate, and none of the ones it will. The authored
    // table is the one owner of "which regions are linked".
    expect(source).toContain('WORLD_CONNECTIONS')
    expect(source).not.toContain('500 * 500')
    // Walked connections are drawn from the player's own progress, not guessed.
    expect(source).toContain('isConnectionWalked')
    expect(source).toContain('isRegionDiscovered')
    // The authored `locked` flag becomes a gate icon at the midpoint.
    expect(source).toContain('isGateUnlocked')
    expect(source).toContain('conn.locked')
  })

  it('takes world map progress and the player id as getters', () => {
    const source = fs.readFileSync(OVERLAY_PATH, 'utf-8')
    // Getters, because the handshake arrives after the overlay is constructed —
    // a plain value field would freeze at "nothing discovered".
    expect(source).toContain('getWorldMapState?: () => WorldMapState | null')
    expect(source).toContain('getLocalPlayerId?: () => string | null')
  })
})