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
 * THE GATE ADOPTS THE SERVER'S SPAWN — EVEN WHEN THE LAST FRAME OMITS IT.
 *
 * A join on the shared frontier used to open with the player standing where the
 * client had guessed, not where the server had put them, and the mismatch stayed
 * open for the entire world build. The live evidence (current tree, measured on
 * a two-process session, server :8081 + headless client):
 *
 *   [SpawnDiagnostics] PLAYER SPAWN REQUEST {source: multiplayer_client_snapshot …}
 *   [INPUT_REPLAY] Correction Applied {correctionDistance: 1.500000000000003,
 *     planar: 1.5, vertical: 9.5e-8, clientY: 3.9}      ← repeated, unchanged,
 *     for every snapshot of the build window, with `[PERF_WARNING] Physics
 *     Desync Detected` firing on its streak alongside it.
 *
 * The client was at (180.0, 3.9, 128) — its own walkability-relocated zone centre.
 * The server had it at (181.000, 3.9, 128), and had said so.
 *
 * WHY the answer was not read. `SNAPSHOT_ENTITY_DELTA` is on by default, and a
 * delta frame carries only what changed — so a player standing still at spawn is
 * NOT in the frame. `handleMultiplayerGameStart` reads
 * `getLastAuthoritativeSnapshot()`, finds `entities.length > 0` (true: wolves,
 * props), looks for the local player, gets null, and falls back to
 * `getLocalPlayerTransform()` — the client's own guess. The gate then "promoted"
 * on the strength of the very position it was supposed to correct, and nothing
 * downstream could tell the difference.
 *
 * The fix makes the authority a sticky record (see
 * `LocalPlayerBootstrapCoordinator.getLastAuthoritativeLocalPlayerTransform`) and
 * reads it as the second choice. This file pins that ORDER, because the order is
 * the whole fix: with the client transform before the sticky record, the bug is
 * back and every case below still passes.
 */

import { describe, expect, it, vi, afterEach } from 'vitest'

vi.mock('../../../../../client/src/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../client/src/4-runtime/runtime/foundation/Engine')>()
  return {
    ...actual,
    setRuntimePlayerId: vi.fn(),
  }
})

import { MultiplayerRuntimeCoordinator } from '../../../../../client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator'

afterEach(() => {
  vi.clearAllMocks()
})

/** The server's ring anchor on Aurelia (measured: the client converges onto it). */
const SERVER_ANCHOR = { x: 181, y: 3.9, z: 128 }
const PLAYER_ID = 'guest_late_joiner'

interface AdoptionOptions {
  /** Entities in the LAST delta frame the client holds. */
  snapshotEntities?: Array<Record<string, unknown>>
  /** The sticky authority: the last frame that DID carry the local player. */
  sticky?: { position: { x: number; y: number; z: number }; tick: number } | null
  clientTransform?: { x: number; y: number; z: number } | null
}

const adoption = (options: AdoptionOptions = {}) => {
  const bootstrapCoordinator = {
    isAwaitingAuthoritativeSpawn: vi.fn(() => false),
    isLocalPlayerDead: vi.fn(() => false),
    getLastAuthoritativeLocalPlayerTransform: vi.fn(() => options.sticky ?? null),
    requestAuthoritativeSpawnSync: vi.fn(),
  }
  const syncLocalPlayerToAuthoritativeSpawn = vi.fn()
  const mpClient = {
    connected: true,
    inGame: true,
    playerId: PLAYER_ID,
    roomId: 'lobby_1',
    on: vi.fn(),
    off: vi.fn(),
    markGameplayReady: vi.fn(),
    getLastAuthoritativeSnapshot: vi.fn(() => ({
      tick: 29_400,
      ack: 29_400,
      timestamp: 1_700_000_000_000,
      entities: options.snapshotEntities ?? [],
      events: [],
    })),
  }

  const coordinator = new MultiplayerRuntimeCoordinator({
    engineController: { is: vi.fn(() => false), transition: vi.fn(() => true), state: 'in_game' },
    mpClient,
    networkSyncSystem: {
      clearLiveLocalInput: vi.fn(),
      setReplicatedStateFactory: vi.fn(),
      applyAuthoritativeSnapshot: vi.fn(),
      getLocalPlayerTransform: vi.fn(() =>
        options.clientTransform === null
          ? null
          : {
              position: { ...(options.clientTransform ?? { x: 180, y: 3.9, z: 128 }) },
              rotation: { x: 0, y: 0, z: 0 },
              velocity: { x: 0, y: 0, z: 0 },
            }),
    },
    playerModelSystem: {
      setLocalPlayerId: vi.fn(),
      setLocalAppearance: vi.fn(),
      syncFromPayload: vi.fn(),
      syncRemotePlayerBindings: vi.fn(),
      releaseRemotePlayerBindings: vi.fn(),
      getLocalAppearance: vi.fn(() => ({ modelVariant: 'default', bodyColor: 0 })),
    },
    weaponSystem: {},
    healthSystem: {},
    gameModeManager: { on: vi.fn(), off: vi.fn() },
    gameHUD: { getPlayerMode: vi.fn(() => 'play'), showNotification: vi.fn() },
    worldRuntime: {
      getLocalPlayerBootstrapCoordinator: vi.fn(() => bootstrapCoordinator),
      getActiveLevelGroup: vi.fn(() => null),
      hardResetRuntimeState: vi.fn(),
      injectAuthoritativeSnapshotBinding: vi.fn(),
      updateAuthoritativeSnapshotTracking: vi.fn(),
      findLocalAuthoritativeSnapshotEntity: vi.fn((entities: Array<Record<string, unknown>>) =>
        entities.find((entity) => entity.id === PLAYER_ID) ?? null),
      syncLocalPlayerToAuthoritativeSpawn,
    },
    runtimeDiagnosticsCoordinator: {},
    liveCullingSystem: { getDiagnostics: vi.fn(() => ({ active: true })) },
    hitFeedback: {
      showHitMarker: vi.fn(),
      showDamageTaken: vi.fn(),
      showKillConfirm: vi.fn(),
      showDeathScreen: vi.fn(),
    },
    overlayRuntime: {
      setInGameMode: vi.fn(),
      attachInGameModePanelClient: vi.fn(),
      showServerBrowser: vi.fn(),
      reopenServerBrowserToList: vi.fn(),
      prewarmPersistedServerBrowser: vi.fn(),
      buildRuntimeIssueSnapshot: vi.fn(() => ({ ok: true })),
    },
    gameLaunchCoordinator: { startMultiplayerMatch: vi.fn() },
  } as never)

  // The `game_start` listener is registered by `wire()`, and `wire()` refuses to
  // run without a lifecycle coordinator attached — so attach one and wire, which
  // is what production does. Driving the listener then drives the real path
  // rather than a private method.
  coordinator.setSessionLifecycleCoordinator({
    handleLocalPlayerActualized: vi.fn(),
    handleConnected: vi.fn(),
    handleDisconnected: vi.fn(),
    handleLocalPlayerDeath: vi.fn(),
    handlePlayerRespawn: vi.fn(),
    handleRoundEnd: vi.fn(),
    handleInitializeRound: vi.fn(),
    setRuntimeMetricsSession: vi.fn(),
    getRuntimeMetricsSessionId: vi.fn(() => null),
    shouldCaptureRuntimeMetrics: vi.fn(() => false),
  })
  coordinator.wire()

  const registered = (mpClient.on as unknown as { mock: { calls: Array<[string, (payload: never) => void]> } })
    .mock.calls.find((call) => call[0] === 'game_start')
  expect(registered).toBeDefined()
  registered?.[1]({
    map: 'aurelia_frontier',
    mode: 'aurelia_frontier',
    sessionId: 'lobby_1',
    late: true,
  } as never)

  return { coordinator, bootstrapCoordinator, syncLocalPlayerToAuthoritativeSpawn }
}

describe('the sync gate places the local player on the server\'s answer', () => {
  it('uses the position from the frame when that frame carries the player', () => {
    // The normal case for a join that has already been streamed a full frame:
    // the frame's own record wins, because it is the freshest answer there is.
    const { syncLocalPlayerToAuthoritativeSpawn } = adoption({
      snapshotEntities: [{ id: PLAYER_ID, position: { ...SERVER_ANCHOR }, rotation: { x: 0, y: 0, z: 0 } }],
      sticky: { position: { x: 0, y: 1, z: 0 }, tick: 1 },
    })

    expect(syncLocalPlayerToAuthoritativeSpawn).toHaveBeenCalledTimes(1)
    expect(syncLocalPlayerToAuthoritativeSpawn.mock.calls[0][0]).toEqual(SERVER_ANCHOR)
  })

  it('falls back to the sticky record when the last frame omits the player', () => {
    // THE case. A standing player is not in a delta frame, and the join's whole
    // build window is spent standing still at spawn. Without the sticky record
    // this call receives the client's own transform — the guess — and the gate
    // promotes on it. That is the 1.5 m residual, measured.
    const { syncLocalPlayerToAuthoritativeSpawn } = adoption({
      snapshotEntities: [{ id: 'wolf_1', position: { x: 12, y: 4, z: 90 } }],
      sticky: { position: { ...SERVER_ANCHOR }, tick: 29_399 },
    })

    expect(syncLocalPlayerToAuthoritativeSpawn).toHaveBeenCalledTimes(1)
    const [position, rotation, options] = syncLocalPlayerToAuthoritativeSpawn.mock.calls[0]
    expect(position).toEqual(SERVER_ANCHOR)
    expect(rotation).toEqual({ x: 0, y: 0, z: 0 })
    expect(options.source).toBe('game_start_cached_snapshot')
    // The tick recorded is the frame the position came from, so a reader can
    // tell how old the answer is instead of assuming it is live.
    expect(options.tick).toBe(29_400)
  })

  it('falls back to the client transform only when neither source has an answer', () => {
    // Kept deliberately: a host whose first snapshot has not arrived yet has no
    // server position to adopt, and "place nothing" strands the player at the
    // world origin — inside the Crownspire keep on Aurelia. Note the frame still
    // has to carry SOMETHING (a wolf) for this branch to run at all: an empty
    // frame never entered the placement block in the first place.
    const { syncLocalPlayerToAuthoritativeSpawn } = adoption({
      snapshotEntities: [{ id: 'wolf_1', position: { x: 12, y: 4, z: 90 } }],
      sticky: null,
      clientTransform: { x: 181.5, y: 3.9, z: 128 },
    })

    expect(syncLocalPlayerToAuthoritativeSpawn).toHaveBeenCalledTimes(1)
    expect(syncLocalPlayerToAuthoritativeSpawn.mock.calls[0][0]).toEqual({ x: 181.5, y: 3.9, z: 128 })
  })

  it('places nothing when the frame carries nothing at all', () => {
    // The outer guard, unchanged by this fix: an empty frame is not a source of
    // truth about anything, and the whole adoption block is skipped rather than
    // half-run.
    const { syncLocalPlayerToAuthoritativeSpawn } = adoption({
      snapshotEntities: [],
      sticky: { position: { ...SERVER_ANCHOR }, tick: 29_399 },
      clientTransform: { x: 181.5, y: 3.9, z: 128 },
    })

    expect(syncLocalPlayerToAuthoritativeSpawn).not.toHaveBeenCalled()
  })
})
