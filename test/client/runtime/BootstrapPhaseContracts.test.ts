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

import { beforeEach, describe, expect, it, vi } from 'vitest';

// WHY THESE ARE STATIC IMPORTS AND NOT `await import(...)` INSIDE EACH TEST
// ------------------------------------------------------------------------
// They were dynamic, and every test began with `await import(...phases)`. That
// put the module-graph load INSIDE the test body, which means the cost of
// transforming and executing the whole phase graph was charged to the 30 s
// `testTimeout` — the budget the assertions are supposed to be measured
// against. In isolation the file runs in ~4 s; under a full parallel suite the
// event loop is contended enough that the same work exceeded 30 s and Phase 3
// reported `Test timed out in 30000ms`, having asserted nothing.
//
// This is a measurement error rather than a slow test. Paying a load cost
// inside an assertion window makes the timeout a function of machine load, and a
// timeout that is a function of machine load trains everyone to re-run the
// suite instead of reading it. `vi.mock` above is hoisted above these imports
// by vitest's transform, so the mocks still apply — that is the documented
// ordering, and the suite passing below is the proof.
//
// The imports are not per-test-fresh either way: nothing calls `resetModules()`,
// so each dynamic `import()` returned the same cached module. No isolation was
// given up by making them static.
import {
  Phase3_GameplayRuntime,
  Phase4_NetworkingRuntime,
  Phase5_UIRuntime,
} from '../../../client/src/4-runtime/runtime/bootstrap/phases';
import { completePhase6CoordinatorWiring } from '../../../client/src/4-runtime/runtime/bootstrap/phase6CoordinatorWiring';

// `vi.hoisted` IS LOAD-BEARING HERE, NOT COSMETIC.
//
// `vi.mock(...)` factories are hoisted to the top of the file, above ordinary
// declarations. With plain `const x = vi.fn()`, the factory closes over a binding
// that is still in its temporal dead zone when the factory runs, and the static
// imports at the top of this file — which trigger the Engine mock while
// evaluating `bootstrap/phases` — fail with `Cannot access
// 'registerRuntimeSystemMock' before initialization` before a single test runs.
//
// That failure is also WHY this file used `await import(...)` inside every test:
// dynamic imports deferred the load until after module init, which papered over
// the ordering problem rather than fixing it. `vi.hoisted` fixes it properly, so
// the modules can load at collection time and their cost stops being charged to
// an assertion's timeout budget.
const { registerRuntimeSystemMock, wireRuntimeAssembliesMock } = vi.hoisted(() => ({
  registerRuntimeSystemMock: vi.fn(),
  wireRuntimeAssembliesMock: vi.fn(),
}));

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
    getGasEffectSystem: () => effectSystemMock,
    getGasItemSystem: () => ({}),
    getModeManger: () => ({}) as unknown,
    registerRuntimeSystem: registerRuntimeSystemMock,
  };
});

/**
 * The GAS effect system, mocked with the two SUBSCRIPTION ports the status-tag
 * bridge calls unguarded.
 *
 * `StatusTagGasBridge` subscribes to the effect system's apply and expire
 * streams in its constructor - `effectSystem.onApply(...)` and
 * `effectSystem.onExpire(...)` - with no guard, exactly like `setImpactSink`
 * and `setShakeSink` a few lines below. An empty object mock made Phase 3
 * throw "onApply is not a function", and the case that reports it is about
 * DISPOSABLE SYSTEMS, not about the effect system at all.
 *
 * Both ports return an unsubscribe function, which is what the bridge stores.
 */
const effectSystemMock = {
  onApply: vi.fn(() => () => {}),
  onExpire: vi.fn(() => () => {}),
};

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
  // Same stale-mock shape as the two ports documented above: `phase5-ui.ts`
  // calls `setToolbar` and `setSatchel` unguarded, so a mock with only
  // `mount`/`dispose` fails as `gameHUD.setSatchel is not a function` and
  // reads like a broken bootstrap phase rather than a lagging factory.
  HUDSystem: class {
    dispose = vi.fn();
    mount = vi.fn();
    setToolbar = vi.fn();
    setSatchel = vi.fn();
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

    expect(Object.keys(result.systems)).toEqual(['hud', 'inventory', 'staminaGate']);
    const systems = Object.values(result.systems) as Array<{ dispose?: ReturnType<typeof vi.fn> }>;
    result.dispose();
    systems.forEach((system) => {
      // staminaGate is a real StaminaRuntime (data, no dispose); Phase5 tears it
      // down by nulling it, and its dispose loop uses `?.()` for the same reason.
      if (!system.dispose) return
      expect(system.dispose).toHaveBeenCalledTimes(1)
    });
  });

  it('Phase6 wiring exposes reload and wires assemblies', async () => {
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
