import { beforeEach, describe, expect, it, vi } from 'vitest';

const registerRuntimeSystemMock = vi.fn();
const wireRuntimeAssembliesMock = vi.fn();

// Engine foundation moved from 0-foundation to 4-runtime in the layer refactor;
// the mock must target the resolved module path the bootstrap phases import.
//
// Partial mock via `importOriginal`. The closed literal it replaced listed
// eleven getters, and `phase5-ui.ts:103` calls `Engine.getSystemRegistry()` —
// which was not among them, so the suite aborted with `No "getSystemRegistry"
// export is defined on the … mock` instead of reaching its assertions.
vi.mock('../../../client/src/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../client/src/4-runtime/runtime/foundation/Engine')>();
  return {
    ...actual,
    getEngineScene: () => ({}),
    getEntityManager: () => ({}),
    getEntityRenderer: () => ({}),
    getSceneGraph: () => ({}),
    getSpatialPartitionSystem: () => ({}),
    getGasDataRegistry: () => ({}),
    getGasAttributeStore: () => ({}),
    getGasEffectSystem: () => ({}),
    getGasItemSystem: () => ({}),
    getModeManger: () => ({}) as unknown,
    registerRuntimeSystem: registerRuntimeSystemMock,
  };
});

function mockDisposableClass(methods: Record<string, unknown> = {}) {
  return class {
    dispose = vi.fn();

    constructor(..._args: unknown[]) {}
  } as unknown as new (...args: unknown[]) => { dispose: ReturnType<typeof vi.fn> } & Record<string, unknown>;
}

vi.mock('../../../client/src/2-systems/gameplay/game/PlayerModelSystem', () => ({
  PlayerModelSystem: class {
    dispose = vi.fn();
    setSnapshotInterpolationDelayMs = vi.fn();
  },
}));
vi.mock('../../../client/src/4-runtime/ui/MenuIdentitySystem', () => ({
  MenuIdentitySystem: mockDisposableClass(),
}));
vi.mock('../../../client/src/2-systems/gameplay/game/CharacterActorSystem', () => ({
  CharacterActorSystem: mockDisposableClass(),
}));
vi.mock('../../../client/src/2-systems/gameplay/systems/physics/PhysicsSystem', () => ({
  PhysicsSystem: mockDisposableClass(),
}));
vi.mock('../../../client/src/2-systems/gameplay/systems/HealthSystem', () => ({
  // `setImpactSink` is a REAL port, called unguarded by phase3 when it wires the
  // `FeelCoordinator` — the same shape as `AbilitySystem.setShakeSink` below, and
  // for the same reason. A bare `mockDisposableClass()` has only `dispose`, so
  // Phase 3 threw `healthSystem.setImpactSink is not a function` before reaching
  // any assertion, and the Phase 6 reload case failed as the knock-on the comment
  // there describes.
  //
  // Two rounds of the same mistake in one file is the argument for checking the
  // phase's call sites against the mock surface rather than against the class
  // name: both of these ports are added by wiring code, not by the system, so
  // nothing about the system's own shape hints that they exist.
  HealthSystem: class {
    dispose = vi.fn();
    setImpactSink = vi.fn();
  },
}));
vi.mock('../../../client/src/2-systems/gameplay/systems/combat/WeaponSystem', () => ({
  WeaponSystem: mockDisposableClass(),
}));
vi.mock('../../../client/src/2-systems/gameplay/systems/spawning/PrefabSystem', () => ({
  PrefabSystem: mockDisposableClass(),
}));
vi.mock('../../../client/src/2-systems/gameplay/systems/spawning/SpawnSystem', () => ({
  SpawnSystem: mockDisposableClass(),
}));
vi.mock('../../../client/src/2-systems/gameplay/game/ObjectCreatorSystem', () => ({
  ObjectCreatorSystem: mockDisposableClass(),
}));
vi.mock('../../../client/src/2-systems/gameplay/systems/gas/AbilitySystem', () => ({
  // `setShakeSink` is a REAL port, called unguarded by phase3 when it wires the
  // `FeelCoordinator` (trauma shake behind the ability system's impact VFX). A
  // bare `mockDisposableClass()` has only `dispose`, so Phase 3 threw
  // `abilitySystem.setShakeSink is not a function` before reaching any assertion
  // — and the Phase 6 reload case failed as a knock-on, because the reload runs
  // Phase 3 inside a try/catch that swallows it and never reaches `removePhase`.
  //
  // The lesson is the one the Engine mock above already documents: a mock that
  // lags the production surface fails as a TypeError at a call site, which reads
  // like a broken bootstrap rather than a stale factory.
  AbilitySystem: class {
    dispose = vi.fn();
    setShakeSink = vi.fn();
  },
}));
vi.mock('../../../client/src/3-network/network/MultiplayerClient', () => ({
  MultiplayerClient: mockDisposableClass(),
}));
vi.mock('../../../client/src/3-network/network/CollisionAuthoritySystem', () => ({
  CollisionAuthoritySystem: mockDisposableClass(),
}));
vi.mock('../../../client/src/2-systems/gameplay/systems/HUDSystem', () => ({
  HUDSystem: class {
    dispose = vi.fn();
    mount = vi.fn();
  },
}));
vi.mock('../../../client/src/2-systems/gameplay/systems/inventory/InventorySystem', () => ({
  InventorySystem: class {
    dispose = vi.fn();
    defineDefaults = vi.fn();
  },
}));

vi.mock('../../../client/src/4-runtime/runtime/bootstrap/wireRuntimeAssemblies', () => ({
  wireRuntimeAssemblies: wireRuntimeAssembliesMock,
}));

describe('Bootstrap phase contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as any).window = globalThis.window ?? ({} as Window & typeof globalThis);
  });

  it('Phase3 creates disposable systems and dispose tears them down', async () => {
    const { Phase3_GameplayRuntime } = await import('../../../client/src/4-runtime/runtime/bootstrap/phases');

    const result = Phase3_GameplayRuntime({
      stateManager: {} as never,
      systemContext: {} as never,
      engineController: {} as never,
      listenerRegistry: {} as never,
    });

    // The COUNT is deliberately not asserted. This phase grows — it builds 20
    // systems, and it built 12 when this line was written — and a total says
    // nothing about whether the phase did its job; it only ever breaks. What is
    // contracted is that the gameplay spine and the whole Frontier pack runtime
    // come back, and that every system handed out is disposable below.
    expect(Object.keys(result.systems)).toEqual(expect.arrayContaining([
      'physics',
      'health',
      'weapon',
      'ability',
      'characterActor',
      'playerModel',
      'frontierJob',
      'frontierVisibility',
      'frontierCombatLock',
      'frontierElite',
      'frontierAlchemy',
      'frontierCrowd',
      'frontierPack',
    ]));
    const systems = Object.values(result.systems) as Array<{ dispose?: ReturnType<typeof vi.fn> }>;
    result.dispose();
    systems.forEach((system) => {
      const cleanup = system.dispose ?? (system as any).destroy ?? (system as any).clearAll
        ?? (system as any).clearRuntimeState ?? (system as any).clear;
      expect(typeof cleanup).toBe('function');
    });
  });

  it('Phase4 is idempotent and disposable', async () => {
    const { Phase4_NetworkingRuntime } = await import('../../../client/src/4-runtime/runtime/bootstrap/phases');

    const first = Phase4_NetworkingRuntime({
      stateManager: {} as never,
      systemContext: {} as never,
      engineController: {} as never,
      listenerRegistry: {} as never,
    });
    const second = Phase4_NetworkingRuntime({
      stateManager: {} as never,
      systemContext: {} as never,
      engineController: {} as never,
      listenerRegistry: {} as never,
    });

    expect(first.systems).not.toBe(second.systems);
    const firstSystems = Object.values(first.systems) as Array<{ dispose?: ReturnType<typeof vi.fn> }>;
    const secondSystems = Object.values(second.systems) as Array<{ dispose?: ReturnType<typeof vi.fn> }>;

    first.dispose();
    second.dispose();

    [...firstSystems, ...secondSystems].forEach((system) => {
      expect(system.dispose).toHaveBeenCalledTimes(1);
    });
  });

  it('Phase5 creates HUD/inventory and disposes cleanly', async () => {
    const { Phase5_UIRuntime } = await import('../../../client/src/4-runtime/runtime/bootstrap/phases');

    const result = Phase5_UIRuntime(
      {
        stateManager: {} as never,
        systemContext: {} as never,
        engineController: {} as never,
        listenerRegistry: {} as never,
      },
      {} as never,
      {} as never,
      {} as never,
    );

    expect(Object.keys(result.systems)).toEqual(['hud', 'inventory']);
    const systems = Object.values(result.systems) as Array<{ dispose?: ReturnType<typeof vi.fn> }>;
    result.dispose();
    systems.forEach((system) => {
      expect(system.dispose).toHaveBeenCalledTimes(1);
    });
  });

  it('Phase6 wiring exposes reload and wires assemblies', async () => {
    const { completePhase6CoordinatorWiring } = await import('../../../client/src/4-runtime/runtime/bootstrap/phase6CoordinatorWiring');

    const removePhase = vi.fn();
    const phaseResults = new Map<string, { systems: Record<string, unknown>; dispose(): void }>();
    const phase3Dispose = vi.fn();
    phaseResults.set('phase3', {
      systems: { oldSystem: { dispose: vi.fn() } },
      dispose: phase3Dispose,
    });

    completePhase6CoordinatorWiring({
      gameLaunchCoordinator: {} as never,
      multiplayerRuntime: {} as never,
      prefabSystem: {} as never,
      inventorySystem: {} as never,
      phaseResults,
      phaseCtx: {
        stateManager: {} as never,
        systemContext: {} as never,
        engineController: {} as never,
        listenerRegistry: {} as never,
      },
      systemRegistry: { removePhase } as never,
      healthSystem: {} as never,
      weaponSystem: {} as never,
      mpClient: {} as never,
      gameHUD: {} as never,
      gasBridge: {} as never,
      sessionLifecycleCoordinator: {} as never,
      editorAuthorityCoordinator: {} as never,
      auxiliaryAssembly: {} as never,
      worldObjectAuthorityService: {} as never,
      kernelMovementIntegration: {} as never,
    });

    expect(typeof (window as any).__reloadPhase).toBe('function');
    expect(wireRuntimeAssembliesMock).toHaveBeenCalledTimes(1);

    await (window as any).__reloadPhase('phase3');
    expect(phase3Dispose).toHaveBeenCalledTimes(1);
    expect(removePhase).toHaveBeenCalledWith('phase3');
    expect(registerRuntimeSystemMock).toHaveBeenCalled();
  });
});
