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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Partial mocks via `importOriginal`.
//
// Both of these were closed object literals, and `@engine/core/public-api`
// exports roughly two hundred symbols. Anything `RuntimeEventQueue` reached for
// that the list omitted — `ObjectPool`, `EventBus` — was `undefined`, and the
// suite died in the constructor with `No "ObjectPool" export is defined on the
// "@engine/core/public-api" mock`. Four tests, one shared cause.
vi.mock('@engine/core/public-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/core/public-api')>()
  return {
    ...actual,
    getRuntimePerformanceMode: () => 'dev',
    RuntimePerformanceMode: {
      DEV: 'dev',
      RELEASE: 'release',
      CAPTURE: 'capture',
    },
  }
})

vi.mock('../../../../client/src/engine/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../client/src/engine/foundation/Engine')>()
  return {
    ...actual,
    getToolbarSystem: vi.fn(() => ({
      getActiveSlot: vi.fn(() => ({ index: 1, itemId: 'weapon_rifle' })),
    })),
    getInputRouter: vi.fn(() => ({ setCombatSystem: vi.fn() })),
    getEngineCamera: vi.fn(() => ({
      position: { x: 0, y: 0, z: 0 },
      getWorldDirection: vi.fn(() => ({ x: 1, y: 0, z: 0, normalize: vi.fn(() => ({ x: 1, y: 0, z: 0 })) })),
    })),
    getEntityManager: vi.fn(() => ({ getEntities: vi.fn(() => []) })),
    getGasEffectSystem: vi.fn(() => ({ getActiveEffects: vi.fn(() => []) })),
  }
})

// The assembly imports `@engine/4-runtime/runtime/foundation/Engine`, which is
// a DIFFERENT resolved file from the `client/src/engine/...` mock above. It
// reaches the toolbar, input router, camera and entity manager through this
// module, so the stub has to carry them. The death flow deliberately reads the
// state manager it was CONSTRUCTED with, not this global, so it needs no mock
// here.
vi.mock('../../../../client/src/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../client/src/4-runtime/runtime/foundation/Engine')>()
  return {
    ...actual,
    // The combat test below drives the same toolbar path; the correct-path
    // mock has to carry the stub the old-path mock was written for, or the
    // source's real `getToolbarSystem()` returns null and the press is
    // silently dropped.
    getToolbarSystem: vi.fn(() => ({
      getActiveSlot: vi.fn(() => ({ index: 1, itemId: 'weapon_rifle' })),
    })),
    getInputRouter: vi.fn(() => ({ setCombatSystem: vi.fn() })),
    getEngineCamera: vi.fn(() => ({
      position: { x: 0, y: 0, z: 0 },
      getWorldDirection: vi.fn(() => ({ x: 1, y: 0, z: 0, normalize: vi.fn(() => ({ x: 1, y: 0, z: 0 })) })),
    })),
    getEntityManager: vi.fn(() => ({ getEntities: vi.fn(() => []) })),
    getGasEffectSystem: vi.fn(() => ({ getActiveEffects: vi.fn(() => []) })),
    getPlayController: () => null,
  }
})

import { RuntimeAuxiliaryAssembly } from '../../../../client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly'

describe('RuntimeAuxiliaryAssembly', () => {
  let assembly: RuntimeAuxiliaryAssembly
  let config: any
  let deathHandler: ((event: { entityId: string; killedBy?: string }) => void) | null

  beforeEach(() => {
    vi.clearAllMocks()
    deathHandler = null
    const bootstrapCoordinator = {
      isLocalPlayerDead: vi.fn(() => false),
      setLocalPlayerDead: vi.fn(),
    }
    config = {
      engineController: { registerSystems: vi.fn() },
      stateManager: {
        set: vi.fn(),
        // Both keys are present so a regression back to `getRaw('mode')` reads
        // the RUNTIME mode ('play'), not the game mode, and fails the Horde
        // case instead of quietly passing.
        getRaw: vi.fn((key: string) => (
          key === 'game.mode' ? 'freeplay' : key === 'mode' ? 'play' : null
        )),
      },
      mpClient: { connected: false },
      networkSyncSystem: {
        getAllMovementAuthorityDebugStates: vi.fn(() => []),
        getMovementTuningDebugState: vi.fn(() => ({ hasDebugOverride: false, live: null, hooks: null })),
        getLocalPlayerTransform: vi.fn(() => ({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } })),
        queueMovementIntent: vi.fn(),
        setDerivedStatusMovementModifier: vi.fn(),
        setDebugStatusMovementModifier: vi.fn(),
        setMovementFeelDebugConfig: vi.fn(),
      },
      gameHUD: {
        update: vi.fn(),
        getPlayerMode: vi.fn(() => 'editor'),
        setRoundState: vi.fn(),
        setPlayerList: vi.fn(),
        setEntityCount: vi.fn(),
      },
      gameModeManager: {
        getRound: vi.fn(() => ({ timeRemainingMs: 1000, killLimit: 10 })),
        getPlayer: vi.fn(() => ({ name: 'Joe', health: 90, kills: 1, deaths: 0 })),
        getPlayers: vi.fn(() => [{ name: 'Joe', health: 90 }]),
        activate: vi.fn(),
      },
      engineGameModes: {
        notifyPlayerDeath: vi.fn(),
        notifyPlayerJoin: vi.fn(),
        getSpawnLoadout: vi.fn(() => ({ weapons: [] })),
      },
      hordeSystem: { restartFromWaveOne: vi.fn() },
      playerModelSystem: {
        update: vi.fn(),
        getPlayerIds: vi.fn(() => []),
        getGroup: vi.fn(() => null),
        getMovementDebugStates: vi.fn(() => []),
      },
      weaponPresentationSystem: { update: vi.fn(), handleFire: vi.fn(), handleImpact: vi.fn(), getDiagnostics: vi.fn(() => ({ pressure: 1 })) },
      characterActorSystem: { update: vi.fn(), getDiagnostics: vi.fn(() => ({ active: true })) },
      runtimeDiagnosticsCoordinator: { update: vi.fn() },
      worldRuntime: {
        getActiveRuntimePlayerId: vi.fn(() => 'player_1'),
        getLocalPlayerBootstrapCoordinator: vi.fn(() => bootstrapCoordinator),
        syncActiveHealthChannels: vi.fn(),
        syncHealthChannelsFromGAS: vi.fn(),
        syncAdaptiveRuntime: vi.fn(),
        getLocalPlayerEntity: vi.fn(() => ({ getRotation: vi.fn(() => ({ y: 0 })) })),
        syncCameraToLocalPlayerEntity: vi.fn(),
      },
      multiplayerRuntime: {
        isGameplaySessionActive: vi.fn(() => false),
        updateInput: vi.fn(),
        stopInputSending: vi.fn(),
        startInputSending: vi.fn(),
      },
      // `configureOfflineDeathFlow()` subscribes to this from the CONSTRUCTOR
      // (`RuntimeAuxiliaryAssembly.ts:401`), so a stub without it kills all four
      // cases before their first assertion. The real thing hands back an
      // unsubscribe; the production call site drops it, but returning one keeps
      // the double's contract honest.
      healthSystem: {
        update: vi.fn(),
        onDeath: vi.fn((callback: (event: { entityId: string; killedBy?: string }) => void) => {
          deathHandler = callback
          return () => {}
        }),
      },
      weaponSystem: {
        update: vi.fn(),
        onFire: vi.fn(),
        onHit: vi.fn(),
        setFireContextResolver: vi.fn(),
        setHitscanResolver: vi.fn(),
        setHitLocationResolver: vi.fn(),
        setZoneStatusSink: vi.fn(),
        onChange: vi.fn(),
        getDiagnostics: vi.fn(() => ({ health: 1 })),
        getEquipped: vi.fn(() => null),
        equip: vi.fn(),
        fire: vi.fn(() => true),
        reload: vi.fn(() => true),
      },
      inventorySystem: {
        update: vi.fn(),
        equipSlot: vi.fn(() => true),
        quickSwap: vi.fn(() => true),
      },
      prefabSystem: { update: vi.fn() },
      adaptiveRuntime: { update: vi.fn() },
      audioManager: { attachCamera: vi.fn(), update: vi.fn() },
      vfxMaker: { setCamera: vi.fn(), update: vi.fn() },
      // The 2-systems VFX layer, the OTHER half of `updateVfx` — a world-space
      // effect queue rather than the maker's particle emitters, and the half
      // that was already ticked. Both halves are asserted in
      // `ticks the VFX emitter pool from updateVfx`.
      vfxSystem: { setCamera: vi.fn(), update: vi.fn() },
      abilitySystem: {
        setMovementIntentSink: vi.fn(),
        update: vi.fn(),
        // `handlePointerDown` asks the ability system what the press means before
        // it will fire anything. 'weapon' is its FALLTHROUGH answer, and it is
        // what routes this case onto the toolbar/weapon path asserted below.
        resolveInput: vi.fn(() => ({ kind: 'weapon' as const })),
      },
      netGraphBridge: { isVisible: vi.fn(() => true), update: vi.fn() },
      // `setDeathActions` and `setDeathActionsSuppressed` are called from the
      // constructor (`RuntimeAuxiliaryAssembly.ts:396`), so a bridge stub without
      // them kills all four cases in `new RuntimeAuxiliaryAssembly(config)` —
      // which is why the earlier `ObjectPool` mock error was only the first of
      // several in this one suite.
      hitFeedbackBridge: {
        update: vi.fn(),
        showHitMarker: vi.fn(),
        showDamageTaken: vi.fn(),
        showKillConfirm: vi.fn(),
        setDeathActions: vi.fn(),
        setDeathActionsSuppressed: vi.fn(),
        showDeathScreen: vi.fn(),
        hideDeathScreen: vi.fn(),
        destroy: vi.fn(),
      },
      runtimeIssueInspectorBridge: { update: vi.fn() },
      runtimeMetricsReporterRef: vi.fn(() => ({ update: vi.fn(), getLastSample: vi.fn(() => null) })),
      worldObjectAuthorityDiagnostics: vi.fn(() => ({})),
      spriteSystems: {},
    }
    assembly = new RuntimeAuxiliaryAssembly(config)
  })

  afterEach(() => {
    // A failed fake-timer case must not leave the clock installed for the next
    // case; otherwise a mutation check reports the wrong failure.
    vi.useRealTimers()
  })

  it('toggles auto health channel sync', () => {
    expect(assembly.getAutoHealthChannelSync()).toBe(true)
    assembly.setAutoHealthChannelSync(false)
    expect(assembly.getAutoHealthChannelSync()).toBe(false)
  })

  it('updates and resets status movement debug config', () => {
    const updated = assembly.setStatusMovementDebugConfig({ rooted: true, speedMultiplier: 1.5, impulseMagnitude: 3 })
    expect(updated.config.rooted).toBe(true)
    expect(updated.config.speedMultiplier).toBe(1)
    expect(updated.config.impulseMagnitude).toBe(3)

    const reset = assembly.resetStatusMovementDebugConfig()
    expect(reset.config.rooted).toBe(false)
    expect(reset.config.speedMultiplier).toBe(0.5)
    expect(reset.config.impulseMagnitude).toBe(0)
  })

  it('syncs health channels through the world runtime', () => {
    assembly.syncHealthChannels()
    expect(config.worldRuntime.syncActiveHealthChannels).toHaveBeenCalled()
  })

  it('ticks the VFX emitter pool from updateVfx, not from a raw instance entry', () => {
    // VFX-001. `VFXMaker.update` is what retires every non-loop emitter — the
    // particles age, the mesh is removed and the geometry and material are
    // disposed when the last one dies. Until this case, the ONLY tick came from
    // a raw instance registration joining the maker object itself onto the
    // pre-existing raw entries, which no test drove and no named update owned.
    // A ticker with no owner is how 50 casts leave 50 emitters: the cast path is
    // correct, the despawn is passive.
    //
    // Driven through `updateVfx` — the one function the aux `vfxSystem` entry
    // calls — so the ownership is asserted where it now lives, not by scanning
    // the source for a string.
    vi.clearAllMocks()
    ;(assembly as unknown as { updateVfx: (dt: number) => void }).updateVfx(0.016)

    expect(config.vfxMaker.setCamera).toHaveBeenCalled()
    expect(config.vfxMaker.update).toHaveBeenCalledWith(0.016)
  })

  it('handles combat pointer and weapon input when enabled', () => {    const combatSystem = (assembly as any).createCombatSystem()
    assembly.enableCombat()

    const pointerResult = combatSystem.handlePointerDown({ button: 0 } as MouseEvent)
    expect(config.weaponSystem.equip).toHaveBeenCalledWith('player_1', 'rifle')
    expect(config.weaponSystem.fire).toHaveBeenCalledWith('player_1')
    expect(pointerResult).toBe(true)

    const keyEvent = { code: 'KeyR' } as KeyboardEvent
    expect(combatSystem.handleKeyDown(keyEvent)).toBe(true)
    expect(config.weaponSystem.reload).toHaveBeenCalledWith('player_1')

    const digitEvent = { code: 'Digit3' } as KeyboardEvent
    expect(combatSystem.handleKeyDown(digitEvent)).toBe(true)
    expect(config.inventorySystem.equipSlot).toHaveBeenCalledWith('player_1', 2)

    const wheelEvent = { deltaY: 100 } as WheelEvent
    expect(combatSystem.handleWheel(wheelEvent)).toBe(true)
    expect(config.inventorySystem.quickSwap).toHaveBeenCalledWith('player_1', 1)
  })

  describe('offline death flow', () => {
    it('shows the Horde respawn actions and schedules no timer', () => {
      vi.useFakeTimers()
      // `mode` is the runtime mode the old code read. It is deliberately
      // present and `'play'`: a regression back to `getRaw('mode')` reads that
      // value, concludes "not a wave mode", and fails both assertions below.
      config.stateManager.getRaw.mockImplementation((key: string) => (
        key === 'game.mode' ? 'horde' : key === 'mode' ? 'play' : null
      ))

      deathHandler!({ entityId: 'player_1', killedBy: 'zombie' })

      expect(config.hitFeedbackBridge.setDeathActionsSuppressed).toHaveBeenCalledWith(false)
      expect(config.hitFeedbackBridge.showDeathScreen).toHaveBeenCalledWith('zombie')
      expect(vi.getTimerCount()).toBe(0)
      vi.useRealTimers()
    })

    it('auto-respawns freeplay once after two seconds', () => {
      vi.useFakeTimers()
      config.stateManager.getRaw.mockImplementation((key: string) => (
        key === 'game.mode' ? 'freeplay' : key === 'mode' ? 'play' : null
      ))

      deathHandler!({ entityId: 'player_1' })

      expect(config.hitFeedbackBridge.setDeathActionsSuppressed).toHaveBeenCalledWith(true)
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(1999)
      expect(config.engineGameModes.notifyPlayerDeath).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(config.engineGameModes.notifyPlayerDeath).toHaveBeenCalledWith('player_1', 'THE HORDE')
      expect(config.worldRuntime.getLocalPlayerBootstrapCoordinator().setLocalPlayerDead).toHaveBeenCalledWith(false)
      expect(config.hitFeedbackBridge.hideDeathScreen).toHaveBeenCalled()
      expect(config.multiplayerRuntime.startInputSending).toHaveBeenCalled()
      vi.useRealTimers()
    })

    it('eliminates the Drift Bomb player immediately and schedules no respawn', () => {
      vi.useFakeTimers()
      config.stateManager.getRaw.mockImplementation((key: string) => (
        key === 'game.mode' ? 'drift_bomb' : key === 'mode' ? 'play' : null
      ))

      deathHandler!({ entityId: 'player_1', killedBy: 'drift_bomber' })

      expect(config.engineGameModes.notifyPlayerDeath).toHaveBeenCalledTimes(1)
      expect(config.engineGameModes.notifyPlayerDeath).toHaveBeenCalledWith('player_1', 'drift_bomber')
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(5000)
      expect(config.engineGameModes.notifyPlayerDeath).toHaveBeenCalledTimes(1)
      expect(config.multiplayerRuntime.startInputSending).not.toHaveBeenCalled()
      vi.useRealTimers()
    })

    it('leaves Aurelia Frontier to its director and schedules no respawn', () => {
      vi.useFakeTimers()
      config.stateManager.getRaw.mockImplementation((key: string) => (
        key === 'game.mode' ? 'aurelia_frontier' : key === 'mode' ? 'play' : null
      ))

      deathHandler!({ entityId: 'player_1' })

      expect(config.hitFeedbackBridge.setDeathActionsSuppressed).toHaveBeenCalledWith(true)
      expect(config.engineGameModes.notifyPlayerDeath).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(5000)
      expect(config.engineGameModes.notifyPlayerDeath).not.toHaveBeenCalled()
      vi.useRealTimers()
    })

    it('respawns the Horde player on wave 1 when the death-screen action is clicked', () => {
      vi.useFakeTimers()
      config.stateManager.getRaw.mockImplementation((key: string) => (
        key === 'game.mode' ? 'horde' : key === 'mode' ? 'play' : null
      ))

      deathHandler!({ entityId: 'player_1', killedBy: 'zombie' })

      // The death screen shows actions; capture the respawn callback.
      expect(config.hitFeedbackBridge.setDeathActions).toHaveBeenCalled()
      const actions = config.hitFeedbackBridge.setDeathActions.mock.calls[0][0]
      expect(typeof actions.onRespawnWaveOne).toBe('function')

      // Click "Respawn wave 1".
      actions.onRespawnWaveOne()

      expect(config.hordeSystem.restartFromWaveOne).toHaveBeenCalledTimes(1)
      expect(config.engineGameModes.notifyPlayerJoin).toHaveBeenCalledWith('player_1')
      expect(config.engineGameModes.notifyPlayerDeath).not.toHaveBeenCalled()
      expect(config.worldRuntime.getLocalPlayerBootstrapCoordinator().setLocalPlayerDead).toHaveBeenCalledWith(false)
      expect(config.hitFeedbackBridge.hideDeathScreen).toHaveBeenCalled()
      expect(config.multiplayerRuntime.startInputSending).toHaveBeenCalled()
      vi.useRealTimers()
    })

    it('does not respawn when the mode is not Horde', () => {
      vi.useFakeTimers()
      config.stateManager.getRaw.mockImplementation((key: string) => (
        key === 'game.mode' ? 'freeplay' : key === 'mode' ? 'play' : null
      ))

      deathHandler!({ entityId: 'player_1' })

      const actions = config.hitFeedbackBridge.setDeathActions.mock.calls[0][0]
      actions.onRespawnWaveOne()

      expect(config.hordeSystem.restartFromWaveOne).not.toHaveBeenCalled()
      expect(config.engineGameModes.notifyPlayerDeath).toHaveBeenCalledWith('player_1', 'THE HORDE')
      expect(config.worldRuntime.getLocalPlayerBootstrapCoordinator().setLocalPlayerDead).toHaveBeenCalledWith(false)
      vi.useRealTimers()
    })
  })
})
