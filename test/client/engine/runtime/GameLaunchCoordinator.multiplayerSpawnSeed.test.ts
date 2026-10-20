// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * WHERE A MULTIPLAYER LAUNCH PLACES THE PLAYER.
 *
 * Live measurement on the shared frontier, current tree, before this change:
 *
 *   [GameLaunch] freeplay: using default spawn position (ground-corrected):
 *     {x: 178, y: 3.9, z: 128}
 *   [GameLaunch] freeplay: spawn point is inside a blocked region
 *     (x=178.0, z=128.0); relocated to (180.0, 3.9, 128.0)
 *   [INPUT_REPLAY] Correction Applied {correctionDistance: 1.500000000000003,
 *     planar: 1.5, vertical: 9.5e-8, clientY: 3.9}
 *
 * …that last line repeating to the same 15 significant figures for every
 * snapshot of the whole world-build window, with `[PERF_WARNING] Physics Desync
 * Detected` firing on its streak alongside it. The server had the player at
 * (181.000, 3.9, 128) the entire time — the join began 3 m off, the client's
 * own walkability resolver moved it 2 m, and 1.5 m of that disagreement was
 * never closed while the player stood still.
 *
 * The rule this file pins: a spawn the CLIENT derives for a player the SERVER
 * already placed is a second source of truth for a fact that has an owner, and
 * the disagreement is the desync. The server's answer is adopted when there is
 * one; the local resolver is the fallback for when there genuinely is not.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { GameLaunchCoordinator, MAX_AUTHORITATIVE_SPAWN_RADIUS } from '../../../../client/src/4-runtime/runtime/GameLaunchCoordinator'
import { AURELIA_STARTING_SPAWN } from '@shared/contracts'
import { AURELIA_SPAWN_CLEARANCE, getAureliaTerrainHeight } from '../../../../client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain'

/** The server's ring anchor on Aurelia — the measured live value. */
const SERVER_ANCHOR = { x: 181, y: 3.9, z: 128 }

function makeConfig(overrides: Record<string, unknown> = {}) {
  const calls: Array<{ name: string; args: unknown[] }> = []
  const record = (name: string, ...args: unknown[]) => {
    calls.push({ name, args })
  }

  const config = {
    getAvailableScriptedLevels: () => [],
    getCurrentPlayerId: () => 'player-1',
    getActiveRuntimePlayerId: () => 'player-1',
    getLocalFreeplayPlayerId: () => 'local_freeplay_player',
    getCurrentGameMode: () => 'round',
    isMultiplayerConnected: () => true,
    setActiveMapCollisionLayout: (...a: unknown[]) => record('setActiveMapCollisionLayout', ...a),
    setPendingMatchResetMode: (...a: unknown[]) => record('setPendingMatchResetMode', ...a),
    setRuntimeMetricsSession: (...a: unknown[]) => record('setRuntimeMetricsSession', ...a),
    ensureGameplayUiActive: () => record('ensureGameplayUiActive'),
    configureFeatures: () => {},
    enableMultiplayerFeature: () => record('enableMultiplayerFeature'),
    stopMusic: () => {},
    isInGame: () => true,
    disconnectMultiplayerSession: () => record('disconnectMultiplayerSession'),
    transitionState: (...a: unknown[]) => record('transitionState', ...a),
    hardResetRuntimeState: (...a: unknown[]) => record('hardResetRuntimeState', ...a),
    resetGameplayWorld: () => {},
    clearPlayerModels: () => {},
    clearWorldObjects: () => {},
    buildScriptedLevel: () => null,
    buildFlatTestMap: () => null,
    buildMatchLevel: () => null,
    buildAureliaFrontierAsync: () => Promise.resolve(null),
    setActiveLevelGroup: () => record('setActiveLevelGroup'),
    registerStaticLevelGeometryForCulling: () => {},
    registerScriptedSpawnPoints: () => ({ x: 0, y: 1, z: 0 }),
    buildHordeArena: () => null,
    registerArenaSpawnPoints: () => record('registerArenaSpawnPoints'),
    findFreeplaySpawnPosition: () => ({ x: 0, y: 1, z: 0 }),
    activateGameMode: (mode: string) => record('activateGameMode', mode),
    setLocalPlayerDead: () => {},
    setRuntimePlayerId: () => {},
    setRuntimePlayerIdInState: () => {},
    ensurePlayerRuntimeState: () => {},
    initOfflineInventoryGrid: () => Promise.resolve(),
    bindNetworkSyncLocalPlayer: (...a: unknown[]) => record('bindNetworkSyncLocalPlayer', ...a),
    getSpawnLoadoutWeapons: () => [],
    // Both optional and deliberately NOT stubbed by default: the point of the
    // authoritative case is that the server's answer is used VERBATIM, so a
    // harness that offers them must be able to prove they were not consulted.
    findNearestWalkablePosition: (p: { x: number; y: number; z: number }) => {
      record('findNearestWalkablePosition', p)
      return p
    },
    isSpawnPointWalkable: () => true,
    syncLocalPlayerToAuthoritativeSpawn: (...a: unknown[]) => record('syncLocalPlayerToAuthoritativeSpawn', ...a),
    getCachedLobbyState: () => null,
    getCachedRoundState: () => null,
    getNextRoundNumber: () => 1,
    startRound: (...a: unknown[]) => record('startRound', ...a),
    prepareRoundInitialization: (...a: unknown[]) => record('prepareRoundInitialization', ...a),
    onSceneLoadComplete: () => {},
    showNotification: (...a: unknown[]) => record('showNotification', ...a),
    openCharacterSelect: () => Promise.resolve({ archetypeId: 'vanguard' }),
    getRuntimeMetricsIdentifier: (id: string) => id,
    getCollisionLayoutId: (map: string) => map,
    markLaunchStep: (step: string) => record('markLaunchStep', step),
    // Absent by default — "no session", which is the offline host path.
    getAuthoritativeLocalPlayerTransform: undefined as unknown as undefined,
    ...overrides,
  }

  return { config, calls }
}

const makeCoordinator = (config: Record<string, unknown>) =>
  new GameLaunchCoordinator(config as never)

const FRONTIER = { map: 'aurelia_frontier', mode: 'aurelia_frontier', sessionId: 'lobby_1' }

/** What the launch actually placed the player at. */
const placedPosition = (calls: Array<{ name: string; args: unknown[] }>) => {
  const placement = calls.find((call) => call.name === 'syncLocalPlayerToAuthoritativeSpawn')
  return placement?.args[0] as { x: number; y: number; z: number }
}

const STAGED_BUILD_DELAY_MS = 5
const SETTLE_MACROTASK_MS = STAGED_BUILD_DELAY_MS * 4

/**
 * Let a staged async build settle.
 *
 * Copied in full from `GameLaunchCoordinator.multiplayer.test.ts` rather than
 * imported, because the note that matters lives with it: draining microtasks
 * never advances the frontier builder's own 5 ms timer, so a shorter wait sees
 * an unfinished build and every assertion downstream of the placement reads as
 * a call that never happened.
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
  await new Promise<void>((resolve) => { setTimeout(resolve, SETTLE_MACROTASK_MS) })
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

const authoritative = (position: { x: number; y: number; z: number }, tick = 29_400) => () => ({
  position,
  tick,
})

describe('the multiplayer launch seeds on the server\'s answer', () => {
  let calls: Array<{ name: string; args: unknown[] }>
  let config: Record<string, unknown>

  beforeEach(() => {
    ;({ calls } = makeConfig())
  })

  it('places the player on the authoritative transform, not on a derived spawn', async () => {
    // THE bug, end to end: the launch derived a spawn for a player the server
    // had already placed, and the two disagreed by 1.5 m forever.
    const result = makeConfig({
      getAuthoritativeLocalPlayerTransform: authoritative(SERVER_ANCHOR),
    })
    const coordinator = makeCoordinator(result.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(placedPosition(result.calls)).toEqual(SERVER_ANCHOR)
    expect(result.calls.some((call) => call.name === 'markLaunchStep' && call.args[0] === 'multiplayer:spawnSeed:server')).toBe(true)
  })

  it('does not run the walkability guard or the ground probe over the server\'s answer', async () => {
    // Adopting an answer and then editing it locally is not adopting it — the
    // 1.5 m in the report came from exactly this resolver (`relocated to
    // (180.0, 3.9, 128.0)`), and the server never asked for it.
    const result = makeConfig({
      getAuthoritativeLocalPlayerTransform: authoritative(SERVER_ANCHOR),
    })
    const coordinator = makeCoordinator(result.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(result.calls.some((call) => call.name === 'findNearestWalkablePosition')).toBe(false)
    // …and the position is byte-for-byte the server's, clearance included.
    expect(placedPosition(result.calls)).toEqual(SERVER_ANCHOR)
  })

  it('uses the derived spawn when no snapshot has carried the player yet', async () => {
    // The host's first join: the socket is up, no snapshot has arrived, and the
    // only placement available is the local one. It must still run, and it must
    // still be the authored meadow rather than the origin.
    const result = makeConfig()
    const coordinator = makeCoordinator(result.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    const position = placedPosition(result.calls)
    expect(position.x).toBe(AURELIA_STARTING_SPAWN.x)
    expect(position.z).toBe(AURELIA_STARTING_SPAWN.z)
    expect(result.calls.some((call) => call.name === 'markLaunchStep' && call.args[0] === 'multiplayer:spawnSeed:clientDefault')).toBe(true)
  })

  it('bails out before any placement when the session is not connected', async () => {
    // A launched-but-dropped session never reaches a spawn decision at all:
    // `runMultiplayerMatchLaunch` returns early. The assertion is on that early
    // exit AND on the source never being consulted, because "not connected"
    // means the last known server position is stale by definition — seeding
    // from it would place the player where the server no longer thinks they are.
    const consulted: string[] = []
    const result = makeConfig({
      isMultiplayerConnected: () => false,
      getAuthoritativeLocalPlayerTransform: () => {
        consulted.push('yes')
        return { position: SERVER_ANCHOR, tick: 1 }
      },
    })
    const coordinator = makeCoordinator(result.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    expect(consulted).toEqual([])
    expect(result.calls.some((call) => call.name === 'syncLocalPlayerToAuthoritativeSpawn')).toBe(false)
    // No world, no level, no round either — the whole launch is skipped.
    expect(result.calls.some((call) => call.name === 'hardResetRuntimeState')).toBe(false)
  })

  it('ignores an authoritative position outside the playable extent', async () => {
    // Trusted is not unchecked: a corrupt or pre-hydration placeholder would
    // place the player at the void, outside every collision volume, with no
    // way back. The sanity bound is the difference between adopting an answer
    // and being hijacked by a bad one.
    const result = makeConfig({
      getAuthoritativeLocalPlayerTransform: authoritative({ x: 1e9, y: 1e9, z: 1e9 }),
    })
    const coordinator = makeCoordinator(result.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    const position = placedPosition(result.calls)
    expect(Number.isFinite(position.x)).toBe(true)
    // Asserted against the exported bound, not a re-typed 10_000: a literal here
    // passes no matter where the real bound moves to, so the case could never
    // observe the drift it exists to catch.
    expect(Math.hypot(position.x, position.y, position.z)).toBeLessThan(MAX_AUTHORITATIVE_SPAWN_RADIUS)
    expect(result.calls.some((call) => call.name === 'markLaunchStep' && call.args[0] === 'multiplayer:spawnSeed:clientDefault')).toBe(true)
  })

  it('still grounds the derived fallback on the terrain', async () => {
    // `AURELIA_STARTING_SPAWN` is a ground XZ; using its raw y would place the
    // fallback spawn under the meadow. Existing behaviour, pinned so the
    // authoritative branch cannot quietly remove it.
    const result = makeConfig()
    const coordinator = makeCoordinator(result.config)
    coordinator.startMultiplayerMatch(FRONTIER as never)
    await settle()

    const position = placedPosition(result.calls)
    expect(position.y).toBe(getAureliaTerrainHeight(AURELIA_STARTING_SPAWN.x, AURELIA_STARTING_SPAWN.z) + AURELIA_SPAWN_CLEARANCE)
  })
})
