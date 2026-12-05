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
 * The GAS wiring that was constructed but never connected.
 *
 * THE THREE HOLES THIS FILE CLOSES
 * --------------------------------
 * All three were on the client side of the ability system, and all three had the
 * same shape: the port existed, the data existed, the consumer existed, and the
 * one line that joined them did not.
 *
 *   1. `EffectSystem.update()` was never called. The system was constructed,
 *      registered, applied-to and READ from — four things that make a system
 *      look alive — while no tick advanced it, so every Duration effect was
 *      permanent. `status_rooted` rooting forever is a soft-lock, not a missing
 *      feature: the same effect decides whether the player may move.
 *   2. `AbilitySystem.setAnimationSink` was never called. All 40 ability
 *      templates declare an `animClip`; the sink was `null`, so
 *      `if (ability.animClip && this.animationSink)` was false on every cast.
 *      This is the bug the WEAPON sink documents on its own path — see
 *      `RuntimeAuxiliaryAssembly.configureWeaponPresentation`.
 *   3. `setShakeSink` is still unwired, and that is CORRECT: `phase3-gameplay`
 *      mounts `healthSystem.setImpactSink` instead, which covers every damage
 *      path including abilities, and wiring both would double-count every hit.
 *      The case below pins that decision so a later reader does not "helpfully"
 *      add the second sink and make every impact shake twice.
 *
 * Each case drives the REAL `RuntimeAuxiliaryAssembly` through its REAL
 * registration path, because the bug was in the wiring and only the wiring can
 * prove the wiring. The assembly is constructed with the same partial doubles
 * `test/client/engine/runtime/RuntimeAuxiliaryAssembly.test.ts` uses.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@engine/core/public-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/core/public-api')>();
  return {
    ...actual,
    getRuntimePerformanceMode: () => 'dev',
    RuntimePerformanceMode: { DEV: 'dev', RELEASE: 'release', CAPTURE: 'capture' },
  };
});

vi.mock('../../../client/src/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../client/src/4-runtime/runtime/foundation/Engine')>();
  return {
    ...actual,
    getToolbarSystem: vi.fn(() => ({
      getActiveSlot: vi.fn(() => ({ index: 1, itemId: 'weapon_rifle' })),
      // `configureToolbar` subscribes from `register()`. Without this the
      // constructor succeeds and every case dies on the first register call,
      // which is the same shape the existing assembly suite documents.
      onActiveSlotChange: vi.fn(() => () => {}),
      setCooldownProvider: vi.fn(),
      setSatchelProvider: vi.fn(),
    })),
    getInputRouter: vi.fn(() => ({ setCombatSystem: vi.fn() })),
    getEngineCamera: vi.fn(() => ({
      position: { x: 0, y: 0, z: 0 },
      getWorldDirection: vi.fn(() => ({ x: 1, y: 0, z: 0, normalize: vi.fn(() => ({ x: 1, y: 0, z: 0 })) })),
    })),
    getEntityManager: vi.fn(() => ({ getEntities: vi.fn(() => []) })),
    getGasEffectSystem: vi.fn(() => effectSystem),
    getSystemContext: vi.fn(() => null),
  };
});

/** The effect system double. `update` is the whole point of the first case. */
const effectSystem = {
  update: vi.fn(),
  /** Set by the mount cases so a rooted/chilled effect can be made active. */
  active: [] as Array<{ templateId: string }>,
  getActiveEffects: vi.fn(function getActiveEffects(this: unknown) {
    return effectSystem.active;
  }),
  clearAll: vi.fn(),
};

/**
 * A standing mount system double, or null for "not riding".
 *
 * `isMounted()` and `getVariant()` are the only methods the assembly reads — the
 * port is deliberately that narrow, and a double with more would be a double of
 * a surface the consumer does not have.
 */
function mountDouble(variant: string | null) {
  return variant ? { isMounted: () => true, getVariant: () => variant } : null;
}

import { RuntimeAuxiliaryAssembly } from '../../../client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly';

function makeConfig(mountVariant: string | null = null): Record<string, unknown> {
  return {
    engineController: {
      registerSystems: vi.fn(),
    },
    stateManager: { set: vi.fn(), getRaw: vi.fn(() => null) },
    mpClient: { connected: false },
    networkSyncSystem: {
      getAllMovementAuthorityDebugStates: vi.fn(() => []),
      getMovementTuningDebugState: vi.fn(() => ({ hasDebugOverride: false, live: null, hooks: null })),
      getLocalPlayerTransform: vi.fn(() => ({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } })),
      queueMovementIntent: vi.fn(),
      setDerivedStatusMovementModifier: vi.fn(),
      setDebugStatusMovementModifier: vi.fn(),
      setMovementFeelDebugConfig: vi.fn(),
      update: vi.fn(),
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
    playerModelSystem: {
      update: vi.fn(),
      getPlayerIds: vi.fn(() => []),
      getGroup: vi.fn(() => null),
      getMovementDebugStates: vi.fn(() => []),
    },
    weaponPresentationSystem: {
      update: vi.fn(),
      handleFire: vi.fn(),
      handleImpact: vi.fn(),
      handleAnimationClip: vi.fn(),
      handleAbilityClip: vi.fn(),
      getDiagnostics: vi.fn(() => ({ pressure: 1 })),
    },
    characterActorSystem: { update: vi.fn(), getDiagnostics: vi.fn(() => ({ active: true })) },
    runtimeDiagnosticsCoordinator: { update: vi.fn() },
    worldRuntime: {
      getActiveRuntimePlayerId: vi.fn(() => 'player_1'),
      getLocalPlayerBootstrapCoordinator: vi.fn(() => ({ isLocalPlayerDead: vi.fn(() => false) })),
      syncActiveHealthChannels: vi.fn(),
      syncHealthChannelsFromGAS: vi.fn(),
      syncGasVitalsFromHealth: vi.fn(),
      syncAdaptiveRuntime: vi.fn(),
      getLocalPlayerEntity: vi.fn(() => ({ getRotation: vi.fn(() => ({ y: 0 })) })),
      syncCameraToLocalPlayerEntity: vi.fn(),
      update: vi.fn(),
    },
    multiplayerRuntime: { isGameplaySessionActive: vi.fn(() => false), updateInput: vi.fn(), update: vi.fn() },
    healthSystem: {
      update: vi.fn(),
      onDeath: vi.fn(() => () => {}),
      onDamage: vi.fn(),
      // The adaptive-runtime sync reads the player's vitals at the end of the
      // frame; a double without it dies after the ability tick this case is
      // here to assert.
      get: vi.fn(() => ({ hp: 100, maxHp: 100, shield: 0 })),
    },
    weaponSystem: {
      update: vi.fn(),
      onFire: vi.fn(),
      onHit: vi.fn(),
      setAnimationSink: vi.fn(),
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
    inventorySystem: { update: vi.fn(), equipSlot: vi.fn(() => true), quickSwap: vi.fn(() => true) },
    prefabSystem: { update: vi.fn() },
    adaptiveRuntime: { update: vi.fn(), syncRuntimeState: vi.fn() },
    audioManager: { attachCamera: vi.fn(), update: vi.fn() },
    vfxMaker: { setCamera: vi.fn() },
    mountSystem: mountDouble(mountVariant),
    abilitySystem: {
      setMovementIntentSink: vi.fn(),
      setAnimationSink: vi.fn(),
      setShakeSink: vi.fn(),
      update: vi.fn(),
      resolveInput: vi.fn(() => ({ kind: 'weapon' as const })),
    },
    netGraphBridge: { isVisible: vi.fn(() => true), update: vi.fn() },
    hitFeedbackBridge: {
      update: vi.fn(),
      showHitMarker: vi.fn(),
      showDamageTaken: vi.fn(),
      showKillConfirm: vi.fn(),
      setDeathActions: vi.fn(),
      setDeathActionsSuppressed: vi.fn(),
      destroy: vi.fn(),
    },
    runtimeIssueInspectorBridge: { update: vi.fn() },
    runtimeMetricsReporterRef: vi.fn(() => ({ update: vi.fn(), getLastSample: vi.fn(() => null) })),
    worldObjectAuthorityDiagnostics: vi.fn(() => ({})),
    spriteSystems: {},
    engineGameModes: {},
    // `register()` asks the mode system where the player is looking, to seed
    // the combat resolvers' first frame.
    getFocusPosition: () => ({ x: 0, y: 0, z: 0 }),
    pathfindingSystem: { update: vi.fn() },
    objectBehaviorSystem: { update: vi.fn(), getTrackedObjectCount: vi.fn(() => 0) },
    runtimeEventQueue: { update: vi.fn(), getDebugState: vi.fn(() => ({})) },
    runtimeSimulationDirector: { update: vi.fn(), getDebugState: vi.fn(() => ({})), resetRuntimeState: vi.fn(), beginFrame: vi.fn(), advanceFrame: vi.fn(), drainQueuedWork: vi.fn(), refreshChunkStates: vi.fn() },
    // The director asks which chunk the player is looking at while it advances
    // the frame, and the assembly answers through the spatial grid.
    spatialGridSystem: {
      getCellFromWorldPosition: vi.fn(() => 'cell_0_0'),
      getCells: vi.fn(() => []),
    },
    // The offline horde encounter runtime reads this while advancing the frame.
    hordeSystem: {
      getEncounterState: vi.fn(() => ({ active: false })),
      restartFromWaveOne: vi.fn(),
    },
    runtimeDeterminismTrace: { update: vi.fn(), getDebugState: vi.fn(() => ({})) },
  };
}

/** The gameplayRuntime system the assembly registers with EngineController. */
function registerGameplaySystem(config: Record<string, unknown>): { update: (dt: number) => void } {
  const assembly = new RuntimeAuxiliaryAssembly(config as never);
  assembly.register({ tick: vi.fn() });
  const registered = (config.engineController as { registerSystems: ReturnType<typeof vi.fn> }).registerSystems.mock
    .calls[0]?.[0] as Record<string, { update: (dt: number) => void }> | undefined;
  expect(registered?.gameplayRuntime, 'the assembly registered no gameplayRuntime system').toBeDefined();
  assembly.enableGameplayRuntime();
  return registered!.gameplayRuntime;
}

describe('the ability system is WIRED, not merely constructed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('ticks the gas effect system every gameplay frame', () => {
    // The whole regression: nothing called `EffectSystem.update`, so every
    // Duration effect never advanced — `status_burning` dealt no damage and
    // `status_rooted` rooted forever. The tick is exactly one call, and this
    // case asserts the call happens with the frame's dt.
    const config = makeConfig();
    const gameplayRuntime = registerGameplaySystem(config);

    gameplayRuntime.update(1 / 60);

    expect(effectSystem.update).toHaveBeenCalledTimes(1);
    expect(effectSystem.update).toHaveBeenCalledWith(1 / 60);
  });

  it('does not tick the effect system while gameplay is inactive', () => {
    // The tick sits inside `updateGameplaySystems`, which is gated on
    // `gameplayRuntimeActive` — the editor must not advance DoTs. A tick that
    // ran in every app state would burn the player's shield timer in the editor.
    const config = makeConfig();
    const assembly = new RuntimeAuxiliaryAssembly(config as never);
    assembly.register({ tick: vi.fn() });
    const registered = (config.engineController as { registerSystems: ReturnType<typeof vi.fn> }).registerSystems.mock
      .calls[0]?.[0] as Record<string, { update: (dt: number) => void }>;

    registered.gameplayRuntime.update(1 / 60);

    expect(effectSystem.update).not.toHaveBeenCalled();
  });

  it('binds the ability animation sink to a consumer', () => {
    // All 40 ability templates declare an `animClip`; the sink was null, so not
    // one of them played. The weapon sink next door had the identical bug and
    // its fix is documented in the assembly; this is the ability half.
    const config = makeConfig();
    new RuntimeAuxiliaryAssembly(config as never).register({ tick: vi.fn() });

    const setAnimationSink = (config.abilitySystem as { setAnimationSink: ReturnType<typeof vi.fn> })
      .setAnimationSink;
    expect(setAnimationSink).toHaveBeenCalledTimes(1);

    // And the bound sink really reaches the presentation layer, which is the
    // part a `toHaveBeenCalled()` alone would not prove.
    const sink = setAnimationSink.mock.calls[0]?.[0] as (casterId: string, _id: string, clip: string) => void;
    expect(typeof sink).toBe('function');
    sink('player_1', 'ability_fireball', 'tome_cast');

    const handleAbilityClip = (config.weaponPresentationSystem as { handleAbilityClip: ReturnType<typeof vi.fn> })
      .handleAbilityClip;
    expect(handleAbilityClip).toHaveBeenCalledWith('player_1', 'tome_cast');
  });

  it('leaves the shake sink to the health impact sink', () => {
    // NOT a missing wire. `phase3-gameplay.ts` mounts
    // `healthSystem.setImpactSink`, which is where all three damage paths meet
    // (GAS, weapons, server hitscan), and that file documents that also wiring
    // the GAS sink would double-count every ability hit. If this case ever sees
    // a `setShakeSink` call, someone has "fixed" half a decision and every
    // impact in the game now shakes twice.
    const config = makeConfig();
    new RuntimeAuxiliaryAssembly(config as never).register({ tick: vi.fn() });

    expect((config.abilitySystem as { setShakeSink: ReturnType<typeof vi.fn> }).setShakeSink).not.toHaveBeenCalled();
  });
});

/**
 * THE RIDING SPEED, on the half that predicts it.
 *
 * The server half is `test/server/MountedSpeedMultiplier.test.ts`, and
 * `test/server/MountSpeedParity.test.ts` pins that the two resolve to the same
 * number. These cases pin the client composition itself, which is where the two
 * could still disagree about how to COMBINE a mount with a status.
 */
describe('the riding speed multiplier is composed into the movement modifier', () => {
  /**
   * Drive one gameplay frame and return the modifier the assembly published.
   *
   * Returns only the modifier: `config` and the raw `calls` array were part of
   * the return value but no call site ever read them.
   */
  function publishedModifier(mountVariant: string | null) {
    const config = makeConfig(mountVariant);
    const gameplayRuntime = registerGameplaySystem(config);
    (config.networkSyncSystem as { setDerivedStatusMovementModifier: ReturnType<typeof vi.fn> })
      .setDerivedStatusMovementModifier.mockClear();
    gameplayRuntime.update(1 / 60);
    const calls = (config.networkSyncSystem as { setDerivedStatusMovementModifier: ReturnType<typeof vi.fn> })
      .setDerivedStatusMovementModifier.mock.calls;
    return calls[calls.length - 1];
  }

  it('publishes nothing for a player who is not riding', () => {
    // No mount and no status: the modifier must stay null, or a ×1 object gets
    // published every frame for nothing.
    effectSystem.active = [];
    const last = publishedModifier(null);

    expect(last?.[1]).toBeNull();
  });

  it('publishes the mount multiplier while riding', () => {
    // The whole feature: pressing Z makes you faster, and the client's prediction
    // says so. Without this the server moves the player and the client does not,
    // which reads as a rubber-band on every step.
    effectSystem.active = [];
    const last = publishedModifier('frontier-strider');

    expect(last?.[1]).not.toBeNull();
    expect((last?.[1] as { speedMultiplier: number }).speedMultiplier).toBe(2.5);
    expect((last?.[1] as { blockMovement?: boolean }).blockMovement).toBeUndefined();
  });

  it('composes a status as a multiplier rather than letting it cancel the mount', () => {
    // The composition rule, on the predicting side. `min(0.5, 2.5)` would publish
    // 0.5 and a chilled rider would be slower than a chilled pedestrian.
    effectSystem.active = [{ templateId: 'status_chilled' }];
    const last = publishedModifier('frontier-strider');

    expect((last?.[1] as { speedMultiplier: number }).speedMultiplier).toBeCloseTo(1.25, 5);
    effectSystem.active = [];
  });

  it('still blocks a rooted rider', () => {
    // A root roots, mounted or not — and it must still be PUBLISHED, because a
    // rider who is rooted in place is the case the server composes identically.
    effectSystem.active = [{ templateId: 'status_rooted' }];
    const last = publishedModifier('frontier-strider');

    expect((last?.[1] as { blockMovement?: boolean }).blockMovement).toBe(true);
    expect((last?.[1] as { speedMultiplier: number }).speedMultiplier).toBe(0);
    effectSystem.active = [];
  });
});
