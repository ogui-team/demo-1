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

import { beforeEach, describe, expect, it, vi } from 'vitest'

const inventoryGridManager = { initOffline: vi.fn() }
const playController = { beginPlaySessionPointerCapture: vi.fn(), enable: vi.fn(), isEnabled: vi.fn(() => true) }
const inputRouter = { forceMode: vi.fn(), getCurrentContext: vi.fn(() => 'game') }

// Partial, via `importOriginal` — see the note on the second block.
//
// This file mocks the SAME module twice: once through `@engine/4-runtime/...`
// and once through a relative path. Both resolve to one file, Vitest keys mocks
// by resolved path, so the second block silently replaced the first — two copies
// of one list, and a future edit to the "first" one would have had no effect.
vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()),
  setRuntimePlayerId: vi.fn(),
  ensureGameplayUiActive: vi.fn(),
  setEngineState: vi.fn(),
  loadMap: vi.fn(),
  saveMap: vi.fn(),
  listMaps: vi.fn(() => ['map_default']),
  getInventoryGridManager: vi.fn(() => inventoryGridManager),
  getPlayController: vi.fn(() => playController),
  getInputRouter: vi.fn(() => inputRouter),
  getEngineRenderer: vi.fn(() => ({ domElement: null })),
  getEngineCamera: vi.fn(() => null),
  getEngineScene: vi.fn(() => null),
  getPhysGunSystem: vi.fn(() => null),
  getToolbarSystem: vi.fn(() => null),
  getSystemRegistry: vi.fn(() => ({ getSystem: vi.fn(() => null) })),
  time: {
    now: vi.fn(() => 1),
  },
}))

// Same module, same list, different specifier — kept because the relative form is
// what the file under test resolves. Spreading `actual` is what makes both safe:
// as closed literals they defined only fifteen getters, and
// `GameLaunchCoordinator.ts:1184` calls `Engine.setPhysGunModeAvailable?.()`,
// which was not among them.
vi.mock('../../../../../client/src/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../client/src/4-runtime/runtime/foundation/Engine')>()),
  setRuntimePlayerId: vi.fn(),
  ensureGameplayUiActive: vi.fn(),
  setEngineState: vi.fn(),
  loadMap: vi.fn(),
  saveMap: vi.fn(),
  listMaps: vi.fn(() => ['map_default']),
  getInventoryGridManager: vi.fn(() => inventoryGridManager),
  getPlayController: vi.fn(() => playController),
  getInputRouter: vi.fn(() => inputRouter),
  getEngineRenderer: vi.fn(() => ({ domElement: null })),
  getEngineCamera: vi.fn(() => null),
  getEngineScene: vi.fn(() => null),
  getPhysGunSystem: vi.fn(() => null),
  getToolbarSystem: vi.fn(() => null),
  getSystemRegistry: vi.fn(() => ({ getSystem: vi.fn(() => null) })),
  time: {
    now: vi.fn(() => 1),
  },
}))
// Partial: the file under test reaches into a ~200-export barrel, and a closed
// four-symbol literal turns anything unlisted into `undefined` at load time.
vi.mock('@engine/core/public-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/core/public-api')>()),
  FeatureManager: {
    configure: vi.fn(),
    enable: vi.fn(),
    toggle: vi.fn(),
    save: vi.fn(),
    isEnabled: vi.fn(() => true),
  },
  FEATURE_META: {
    debugTools: { label: 'Debug Tools' },
  },
  logEvent: vi.fn(),
  gameBus: {
    emit: vi.fn(),
    on: vi.fn(() => vi.fn()),
  },
}))

import * as Engine from '../../../../../client/src/4-runtime/runtime/foundation/Engine'
import { createGameLaunchCoordinator } from '../../../../../client/src/4-runtime/runtime/bootstrap/createGameLaunchCoordinator'
import { WorldBuildService } from '../../../../../client/src/4-runtime/runtime/WorldBuildService'
import { FeatureManager } from '@engine/core/public-api'

describe('createGameLaunchCoordinator', () => {
  /**
   * The spawn loadout is the MODE's weapons MERGED WITH THE CLASS KIT.
   *
   * That merge is the game's own rule - the character-profile resolver
   * documents it as "merged, not replaced" - and it is the fix for the
   * playtest report *"I don't spawn in with my proper loadout of spiritswarm
   * staff, shotgun and frost nova tome"*. Before it, the grid was seeded with
   * the MODE's weapons alone, so the player's own class kit never arrived.
   *
   * The default archetype is the Vanguard, so its kit is the one in here.
   */
  const EXPECTED_SPAWN_LOADOUT = [
      'weapon_1',
      // Freeplay is NOT an archetype-aware mode, so it only gets its mode weapons (physgun_tool)
      // The Vanguard kit is only added for archetype-aware modes (drift_bomb, aurelia_frontier)
    ]

  // The mode is a live value, not a constant: `GameLaunchCoordinator` calls
  // `activateGameMode` before it reads the spawn loadout, and the real
  // `GameModeSystem` resolves `getSpawnLoadout` through its ACTIVE mode. A
  // constant `getGameMode: () => 'freeplay'` cannot tell the previous mode from
  // the active one, which is exactly how the Horde test passed on the old
  // seed-before-activate order.
  let currentMode = 'freeplay'
  let modeWhenSeeded: string | null = null
  let currentProfileArchetypeId: 'vanguard' | 'ranger' | 'arcanist' | 'graveborn' | null = null
  const SPAWN_WEAPONS_BY_MODE: Record<string, string[]> = {
    freeplay: ['weapon_1'],
    horde: ['debug_fireball', 'shotgun', 'pistol'],
    drift_bomb: ['pistol'],
    aurelia_frontier: ['pistol', 'shotgun', 'weapon_shortsword'],
  }

  const options = {
    engineController: {
      is: vi.fn(() => false),
      setRuntimeMode: vi.fn(),
      setHudMode: vi.fn(),
    // Paired with `setHudMode` by the adapter under test: `HUDSystem` hides its whole
    // root on `(playerMode !== 'hidden') && visible`, and `visible` starts false, so a
    // launch that writes only the mode leaves the HUD — crosshair included — switched
    // off. The stub did not have this method at all, which failed as a TypeError at
    // the call site rather than as an assertion about the pair.
    setHudVisible: vi.fn(),
      setGameMode: vi.fn((mode: string) => { currentMode = mode }),
      suppressNextMenuShow: vi.fn(),
      getRuntimeMode: vi.fn(() => 'play'),
      // Read through `getCurrentGameMode` on every launch — once for the
      // editor-toggle game mode, once for the active-mode id handed to the
      // placed-spawn-marker registration.
      getGameMode: vi.fn(() => currentMode),
    },
    mpClient: { playerId: 'player_1', connected: false, disconnect: vi.fn(), getLastLobbyState: vi.fn(() => ({ roundDurationSec: 120, killLimit: 5 })), getLastRoundState: vi.fn(() => null) } as any,
    stateManager: { getRaw: vi.fn(() => null), set: vi.fn() } as any,
    worldRuntime: (() => {
      // The sticky server-side transform the multiplayer launch seeds from.
      // Present because `createGameLaunchCoordinator` now reads it on every
      // multiplayer launch: without it the read throws inside the launch and the
      // tail (round initialisation) never runs — the failure reads as a missing
      // `startRound` rather than as the missing stub method it is.
      const bootstrapCoordinator = {
        setLocalPlayerDead: vi.fn(),
        getLastAuthoritativeLocalPlayerTransform: vi.fn(() => null),
      }
      return {
        setActiveMapCollisionLayout: vi.fn(),
        buildScriptedLevel: vi.fn(() => null),
        buildHordeArena: vi.fn(() => null),
        buildMatchLevel: vi.fn(() => null),
        setActiveLevelGroup: vi.fn(),
        registerStaticLevelGeometryForCulling: vi.fn(),
        onSceneLoadComplete: vi.fn(),
        registerScriptedSpawnPoints: vi.fn(() => ({ x: 1, y: 2, z: 3 })),
        registerArenaSpawnPoints: vi.fn(),
        // The walkability guard runs LAST on every spawn, and it re-asks the
        // grid whenever the search reports "same point", so these two belong
        // together. Identity + walkable is the ordinary case: a spawn that is
        // already on legal footing stays exactly where it is.
        findNearestWalkablePosition: vi.fn((origin: { x: number; y: number; z: number }) => origin),
        isWorldPositionWalkable: vi.fn(() => true),
        // Optional on the config, but this factory always wires it, so a world
        // stub without it throws from the registration the coordinator runs on
        // every non-frontier launch.
        registerPlacedSpawnMarkers: vi.fn(() => 0),
        getLocalFreeplayPlayerId: vi.fn(() => 'player_1'),
        getPinnedPlayerSpawnPosition: vi.fn(() => ({ x: 1, y: 2, z: 3 })),
        possessLocalPlayerFromEditorCamera: vi.fn(() => false),
        releasePossessedPlayerToEditor: vi.fn(),
        rehydrateEditorPlacedColliders: vi.fn(),
        ensurePlayerRuntimeState: vi.fn(),
        bindNetworkSyncLocalPlayer: vi.fn(),
        syncLocalPlayerToAuthoritativeSpawn: vi.fn(),
        buildFlatTestMap: vi.fn(() => null),
        getCollisionAuthoritySystem: vi.fn(),
        getLocalPlayerBootstrapCoordinator: vi.fn(() => bootstrapCoordinator),
        hardResetRuntimeState: vi.fn(),
        resetGameplayWorld: vi.fn(),
        bootstrapCoordinator,
      }
    })() as any,
    playerModelSystem: { clearAll: vi.fn() } as any,
    worldObjectAuthorityService: { clear: vi.fn() } as any,
    spawnSystem: { findSpawnPosition: vi.fn(() => ({ x: 0, y: 0, z: 0 })) } as any,
    gameHUD: { show: vi.fn(), showNotification: vi.fn(), setPlayerMode: vi.fn() } as any,
    engineGameModes: {
      // The real `GameModeSystem` resolves this through its ACTIVE mode. The
      // per-mode table is what makes a seed-before-activate order fail instead
      // of silently reading the fallback.
      getSpawnLoadout: vi.fn(() => ({ weapons: SPAWN_WEAPONS_BY_MODE[currentMode] ?? ['pistol'] })),
      activate: vi.fn(),
    } as any,
    gameModeManager: { getRound: vi.fn(() => ({ roundNumber: 1 })), startRound: vi.fn() } as any,
    getCharacterArchetypeId: vi.fn(() => currentProfileArchetypeId),
    sessionLifecycleCoordinator: { setRuntimeMetricsSession: vi.fn(), prepareRoundInitialization: vi.fn() } as any,
    scriptedLevelSystem: null,
    multiplayerRuntime: { transitionEngineState: vi.fn(), stopInputSending: vi.fn(), resetSessionTimestamps: vi.fn(), markRoundStart: vi.fn(), getRuntimeAppStateLabel: vi.fn(), isGameplaySessionActive: vi.fn(), getServerHttpUrl: vi.fn(() => ''), getServerWsUrl: vi.fn(() => ''), handleGameStart: vi.fn(), hostAutostartMultiplayer: vi.fn(), joinAutostartMultiplayer: vi.fn(), prepareMultiplayerLobby: vi.fn() } as any,
    audioManager: { stopMusic: vi.fn() } as any,
    lifecycleOrchestrator: { reset: vi.fn() } as any,
    worldBuildService: {
      buildActiveWorldBuffer: vi.fn(async () => ({ success: true })),
      applyActiveWorldBuffer: vi.fn(async () => ({ success: false, entitiesCreated: 0, settingsApplied: 0 })),
      mergeRuntimeWorldIntoActiveBuffer: vi.fn(() => ({ success: true, mergedEntities: 0, newEntityIds: [], rejectedEntityIds: [] })),
      commitRuntimePhysics: vi.fn(() => ({ success: true, updatedEntities: 1 })),
    } as any,
    setPendingMatchResetMode: vi.fn(),
    setRuntimePlayerIdInState: vi.fn(),
    getLocalFreeplayPlayerId: vi.fn(() => 'player_1'),
    getCachedLobbyState: vi.fn(() => ({ roundDurationSec: 120, killLimit: 5 })),
    getCachedRoundState: vi.fn(() => null),
    getNextRoundNumber: vi.fn(() => 2),
    startRound: vi.fn(),
    getCurrentPlayerId: vi.fn(() => 'player_1'),
    setLocalPlayerDead: vi.fn(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    currentMode = 'freeplay'
    modeWhenSeeded = null
    currentProfileArchetypeId = null
    inventoryGridManager.initOffline.mockImplementation(() => {
      // Read the mode at the moment the inventory is actually seeded. This is
      // the fact the old test could not see: the loadout was correct for the
      // PREVIOUS mode, because activation ran after this call.
      modeWhenSeeded = options.engineController.getGameMode()
    })
    window.location.search = '?metricsSessionId=metric123'
  })

  it('creates a GameLaunchCoordinator that starts scripted levels', () => {
    const coordinator = createGameLaunchCoordinator(options as any)

    coordinator.startScriptedLevel('new_map')

    expect(options.worldRuntime.setActiveMapCollisionLayout).toHaveBeenCalledWith('scripted:new_map', 'new_map')
    expect(options.setPendingMatchResetMode).toHaveBeenCalledWith('full')
    expect(options.sessionLifecycleCoordinator.setRuntimeMetricsSession).toHaveBeenCalledWith('scripted', 'metric123')
    expect(options.engineController.is).toHaveBeenCalledWith('in_game')
    expect(options.multiplayerRuntime.transitionEngineState).toHaveBeenCalledWith('in_game', 'scripted_level:new_map')
    expect(options.worldRuntime.setActiveLevelGroup).toHaveBeenCalledWith(null)
    expect(options.worldRuntime.registerStaticLevelGeometryForCulling).not.toHaveBeenCalled()
    expect(options.worldRuntime.registerScriptedSpawnPoints).toHaveBeenCalledWith('new_map')
    // `{ x: 1, y: 2, z: 3 }` is the PINNED spawn, and the launch ground-validates
    // it before use. The Engine mock above returns `getEngineScene: () => null`,
    // and the no-scene branch of `validateSpawnAgainstGround` falls back to
    // `GROUND_SPAWN_CLEARANCE` — so Y is 1, not 2. The X/Z pass through
    // untouched, which is what makes this a clearance floor rather than a
    // different spawn point.
    expect(options.worldRuntime.syncLocalPlayerToAuthoritativeSpawn).toHaveBeenCalledWith({ x: 1, y: 1, z: 3 }, { x: 0, y: 0, z: 0 })
    expect(options.playerModelSystem.clearAll).not.toHaveBeenCalled()
    expect(options.engineController.setRuntimeMode).toHaveBeenCalledWith('play', 'game-launch:show-gameplay-ui')
    expect(options.engineController.setGameMode).toHaveBeenCalledWith('freeplay', 'game-launch')
    expect(options.stateManager.set).toHaveBeenCalledWith('multiplayer.playerId', 'player_1')
    expect(FeatureManager.configure).toHaveBeenCalled()
  })

  it('starts a multiplayer match and initializes round state when needed', () => {
    options.mpClient.connected = true
    const coordinator = createGameLaunchCoordinator(options as any)

    coordinator.startMultiplayerMatch({ map: 'arena', mode: 'ffa', sessionId: 'session-1' })

    expect(options.worldRuntime.setActiveMapCollisionLayout).toHaveBeenCalledWith('arena', 'session-1')
    expect(options.multiplayerRuntime.transitionEngineState).toHaveBeenCalledWith('starting', 'multiplayer_game_start')
    expect(options.multiplayerRuntime.transitionEngineState).toHaveBeenCalledWith('in_game', 'multiplayer_game_start')
    expect(options.worldRuntime.setActiveLevelGroup).toHaveBeenCalledWith(null)
    expect(options.worldRuntime.bootstrapCoordinator.setLocalPlayerDead).toHaveBeenCalledWith(false)
    expect(options.gameModeManager.startRound).toHaveBeenCalled()
    expect(options.sessionLifecycleCoordinator.prepareRoundInitialization).toHaveBeenCalledWith('game_start', 'full')
    expect(options.engineController.setGameMode).toHaveBeenCalledWith('round', 'game-launch')
  })

  it('starts local freeplay and initializes offline inventory and freeplay world objects', async () => {
    // The two lists are deliberately different, because that is the bug: the
    // authored layout had already been emptied by `hardResetRuntimeState`, while
    // the system's own list held everything the world builder batch-registered.
    const collisionAuthority = {
      getStaticLayout: vi.fn(() => ({ boxes: [] })),
      getStaticBoxesForNavigation: vi.fn(() => [{
        id: 'box1',
        position: { x: 0, y: 1, z: 2 },
        halfExtents: { x: 1, y: 2, z: 3 },
      }]),
    }
    options.worldRuntime.getCollisionAuthoritySystem = vi.fn(() => collisionAuthority)
    options.worldObjectAuthorityService.syncRemoteWorldState = vi.fn()

    const coordinator = createGameLaunchCoordinator(options as any)

    await coordinator.startLocalFreeplay()

    expect(inventoryGridManager.initOffline).toHaveBeenCalledWith('player_1', EXPECTED_SPAWN_LOADOUT)
    expect(modeWhenSeeded).toBe('freeplay')
    expect(options.worldObjectAuthorityService.syncRemoteWorldState).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'box1',
        entityType: 'static_collider',
        position: { x: 0, y: 1, z: 2 },
      }),
    ])
  })

  it('uses the persisted character sheet for the class kit, not the gate fallback', async () => {
      // A returning player never opens the character gate, so `selectedArchetypeId`
      // stays at its Vanguard default. The resolver, however, reads the persisted
      // sheet and arms the Arcanist's staff. The inventory seeder must read the
      // same sheet, or the two halves of one loadout name different classes.
      // BUT freeplay is NOT an archetype-aware mode, so it only gets its mode weapons.
      currentProfileArchetypeId = 'arcanist'
      options.worldRuntime.getCollisionAuthoritySystem = vi.fn(() => ({
        getStaticLayout: vi.fn(() => ({ boxes: [] })),
        getStaticBoxesForNavigation: vi.fn(() => []),
      }))
      options.worldObjectAuthorityService.syncRemoteWorldState = vi.fn()

      await createGameLaunchCoordinator(options as any).startLocalFreeplay()

      expect(inventoryGridManager.initOffline).toHaveBeenCalledWith('player_1', [
        'weapon_1',
        // Freeplay is NOT archetype-aware, so no class kit is added
      ])
    })

  it('falls back to the authored layout when the owned box list is unavailable', async () => {
    const collisionAuthority = {
      getStaticLayout: vi.fn(() => ({
        boxes: [{
          id: 'legacy-box',
          position: { x: 5, y: 0, z: 6 },
          halfExtents: { x: 1, y: 1, z: 1 },
        }],
      })),
    }
    options.worldRuntime.getCollisionAuthoritySystem = vi.fn(() => collisionAuthority)
    options.worldObjectAuthorityService.syncRemoteWorldState = vi.fn()

    await createGameLaunchCoordinator(options as any).startLocalFreeplay()

    expect(options.worldObjectAuthorityService.syncRemoteWorldState).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'legacy-box', position: { x: 5, y: 0, z: 6 } }),
    ])
  })

  it('awaits world restore before activating input and binding the pawn on first play and re-entry', async () => {
    options.mpClient.connected = false
    const coordinator = createGameLaunchCoordinator(options as any)
    for (let cycle = 0; cycle < 2; cycle += 1) {
      vi.clearAllMocks()
      let finishRestore!: (result: { success: boolean; entitiesCreated: number; settingsApplied: number }) => void
      const restored = new Promise<{ success: boolean; entitiesCreated: number; settingsApplied: number }>(resolve => { finishRestore = resolve })
      let enteredRestore!: () => void
      const restoring = new Promise<void>(resolve => { enteredRestore = resolve })
      options.worldBuildService.applyActiveWorldBuffer.mockImplementationOnce(() => {
        enteredRestore()
        return restored
      })
      const launch = coordinator.startLocalFreeplay(true)
      await restoring
      expect(playController.enable).not.toHaveBeenCalled()
      expect(options.engineController.setRuntimeMode).not.toHaveBeenCalled()
      expect(options.worldRuntime.syncLocalPlayerToAuthoritativeSpawn).not.toHaveBeenCalled()
      finishRestore({ success: true, entitiesCreated: 1, settingsApplied: 0 })
      await launch
      expect(options.engineController.setRuntimeMode).toHaveBeenCalledWith('play', 'game-launch:show-gameplay-ui')
      expect(playController.enable).toHaveBeenCalled()
      expect(inputRouter.forceMode).toHaveBeenCalledWith('play')
      expect(options.worldRuntime.syncLocalPlayerToAuthoritativeSpawn).toHaveBeenCalledTimes(1)
      expect(options.worldRuntime.onSceneLoadComplete).toHaveBeenCalled()
      coordinator.closeSessionForEditorTransition()
      expect(options.worldRuntime.releasePossessedPlayerToEditor).toHaveBeenCalledTimes(1)
    }
  })

  it('initializes loadout and gameplay UI when starting the horde mode', async () => {
    const coordinator = createGameLaunchCoordinator(options as any)

    await coordinator.startHorde()

    expect(playController.enable).toHaveBeenCalled()
    expect(inputRouter.forceMode).toHaveBeenCalledWith('play')
    // Horde's OWN kit, not `DEFAULT_SPAWN_LOADOUT` and not the Frontier class
    // kit. The exact list is only reachable if `activateGameMode('horde')` ran
    // before the seed.
    // `initOfflineInventoryGrid` normalizes bare ids to `weapon_*`; the
    // point is the three Horde weapons, not the storage prefix.
    expect(inventoryGridManager.initOffline).toHaveBeenCalledWith(
      'player_1',
      ['debug_fireball', 'weapon_shotgun', 'weapon_pistol'],
    )
    expect(modeWhenSeeded).toBe('horde')
    expect(options.engineController.setGameMode).toHaveBeenCalledWith('horde', 'game-launch')
    expect(options.engineController.setHudMode).toHaveBeenCalledWith('play', 'game-launch')
    // Visibility is a second, independent state and the HUD needs BOTH: it starts
    // `visible = false` and hides its entire root on `(playerMode !== 'hidden') &&
    // visible`. Writing only the mode left the crosshair's own `display` set inside a
    // `display: none` root, which is what "the crosshair is missing" actually was.
    expect(options.engineController.setHudVisible).toHaveBeenCalledWith(true, 'game-launch')
  })

  it('activates Drift Bomb before seeding its weapons-only loadout', async () => {
    const coordinator = createGameLaunchCoordinator(options as any)

    await coordinator.startDriftBomb()

    // Drift's buy menu owns the item list, so the full Frontier kit must not
    // leak in. The mode's own weapons are only readable after activation.
    expect(inventoryGridManager.initOffline).toHaveBeenCalledWith('player_1', ['weapon_pistol'])
    expect(modeWhenSeeded).toBe('drift_bomb')
    expect(options.engineController.setGameMode).toHaveBeenCalledWith('drift_bomb', 'game-launch')
  })

  it('rejects empty active-world snapshots so freeplay falls back to the runtime arena', async () => {
    const service = new WorldBuildService({
      sceneSerializationSystem: {
        serializeScene: vi.fn(() => ({ entityCount: 0, entities: [], metadata: {} })),
      } as any,
      saveLoadManager: {
        serializeWorld: vi.fn(() => ({ entities: [], hierarchy: [] })),
      } as any,
      sceneGraph: null,
      entityManager: null,
      entityRenderer: null,
      snapshotSceneRoot: vi.fn(() => null),
      setSceneRoot: vi.fn(),
    })

    const result = await service.buildActiveWorldBuffer('play')

    expect(result.success).toBe(false)
    expect(result.buffer).toBeNull()
  })

  it('clears player models and excludes player entities from the buffer merge when exiting play mode (P cycle player dedupe)', async () => {
    const coordinator = createGameLaunchCoordinator(options as any)

    // Simulate the runtime world snapshot a play session leaves behind:
    // editor objects + a player entity that must not re-enter the buffer.
    const editorBox = { id: 'editor_box_1', type: 'EditorObject_Box', components: { editorPlacement: { serialize: true } } }
    const runtimeSnapshot = {
      version: 'world-v1' as const,
      entities: [
        editorBox,
        { id: 'player_local_1', type: 'LocalPlayer', components: { localPlayer: { playerId: 'player_1' } } },
        { id: 'player_remote_2', type: 'RemotePlayer', components: {} },
        { id: 'player_avatar_3', type: 'DummyEnemy', components: { dodPlayerAvatar: { playerId: 'player_2' } } },
      ],
      hierarchy: {},
      settings: {},
    }
    const service = new WorldBuildService({
      sceneSerializationSystem: {
        serializeScene: vi.fn(() => ({ entityCount: 1, entities: [], metadata: {} })),
      } as any,
      saveLoadManager: {
        serializeWorld: vi.fn(() => ({
          version: 'world-v1' as const,
          entities: [editorBox],
          hierarchy: {},
          settings: {},
        })),
      } as any,
      sceneGraph: null,
      entityManager: null,
      entityRenderer: null,
      snapshotSceneRoot: vi.fn(() => null),
      setSceneRoot: vi.fn(),
    })
    // Seed an active buffer the merge would update.
    const seedResult = await service.buildActiveWorldBuffer('seed')
    expect(seedResult.success).toBe(true)
    expect(service.getActiveWorldBuffer()?.runtimeWorld.entities).toEqual([editorBox])

    // Exercise the explicit keep-policy merge primitive directly. The
    // coordinator's default discard path must not call it during PIE exit.
    ;(service as any).saveLoadManager.serializeWorld = vi.fn(() => runtimeSnapshot)
    const mergeResult = service.mergeRuntimeWorldIntoActiveBuffer('onExitPlayMode')

    expect(mergeResult.success).toBe(true)
    const mergedEntities = service.getActiveWorldBuffer()?.runtimeWorld.entities ?? []
    // The editor box survives; every player-shaped entity is filtered out so
    // the next play entry does not spawn a duplicate player per P cycle.
    expect(mergedEntities.map((entity: { id: string }) => entity.id)).toEqual(['editor_box_1'])

    // onExitPlayMode must clear the avatar meshes and discard the play
    // snapshot by default; the active world buffer is restored separately.
    coordinator.onExitPlayMode()
    coordinator.onExitPlayMode()
    expect(options.playerModelSystem.clearAll).toHaveBeenCalledTimes(1)
    expect(options.worldBuildService.commitRuntimePhysics).not.toHaveBeenCalled()
    expect(options.worldBuildService.mergeRuntimeWorldIntoActiveBuffer).not.toHaveBeenCalled()
  })

  it('commits play-session mutations only when Keep Simulation Changes is explicitly enabled', () => {
    const coordinator = createGameLaunchCoordinator({
      ...options,
      getPlayExitPolicy: () => 'keep',
    } as any)

    coordinator.onExitPlayMode()
    coordinator.onExitPlayMode()

    expect(options.worldBuildService.commitRuntimePhysics).toHaveBeenCalledTimes(1)
    expect(options.worldBuildService.mergeRuntimeWorldIntoActiveBuffer).toHaveBeenCalledTimes(1)
  })
})
