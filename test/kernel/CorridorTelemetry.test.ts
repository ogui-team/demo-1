import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  bindSystemContext,
  createNetworkFacade,
  createReplicationFacade,
  createSystemAccessProxy,
  deriveSystemCapabilities,
  ensureEngineSystemContract,
  enforceSystemDisposeContract,
  getBoundSystemContext,
  getCorridorLogger,
  markBootstrapComplete,
  resetCorridorBootstrapState,
  setCorridorLogger,
  NULL_ENGINE_LOGGER,
  SystemContractStore,
  type SystemContext,
} from '../../client/src/1-kernel/core/public-api';
import { SystemRegistry } from '../../client/src/1-kernel/kernel/SystemRegistry';

/**
 * PHASE C2 GATE TESTS (audit-approved corridor rewrite, step 3).
 *
 * Directives under test:
 *  1. MODULE STATE KILLED: no corridorWarnings Set — warnings flow through
 *     the injectable IEngineLogger; default is a silent No-Op.
 *  2. GLOBAL SNIFFING ELIMINATED: the corridor never touches
 *     globalThis.__bootstrapState; explicit markBootstrapComplete() /
 *     resetCorridorBootstrapState() lifecycle flags instead.
 *  3. 10x REPEAT INSTANTIATION: ten sequential registry init -> dispose
 *     cycles in the same process without warning leaks or globalThis
 *     rest-state.
 */

function makeContext(marker: string): SystemContext {
  return {
    eventBus: { on: vi.fn(), emit: vi.fn(), off: vi.fn(), once: vi.fn(), clear: vi.fn() } as unknown as SystemContext['eventBus'],
    entityManager: null,
    network: createNetworkFacade({ networkManager: null, networkSyncSystem: null, replicationSystem: null }),
    replication: {
      getSnapshot: vi.fn(),
      applySnapshot: vi.fn(),
      applySnapshots: vi.fn(),
      getDiagnostics: vi.fn(),
      getSystem: vi.fn(),
    },
    resources: null,
    systems: {},
    marker,
  } as unknown as SystemContext;
}

describe('Corridor telemetry hardening (Phase C2)', () => {
  beforeEach(() => {
    resetCorridorBootstrapState();
  });

  afterEach(() => {
    resetCorridorBootstrapState();
    setCorridorLogger(null);
    vi.restoreAllMocks();
  });

  it('default logger is a silent No-Op — corridor operations produce zero console output', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const groupSpy = vi.spyOn(console, 'groupCollapsed').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

    expect(getCorridorLogger()).toBe(NULL_ENGINE_LOGGER);

    // Exercise every corridor code path that historically console-spammed.
    const store = new SystemContractStore();
    const system = {
      setSystemContext: vi.fn(),
      getCapabilities: vi.fn(() => ({ usesSystemContext: false, usesNetworkFacade: true })),
      dispose: vi.fn(),
    };
    const ctx = makeContext('ctx');
    ctx.network = createNetworkFacade({ networkManager: null, networkSyncSystem: null, replicationSystem: null });

    bindSystemContext(system, 'warny', ctx, {}, store);
    const facade = createNetworkFacade({ networkManager: null, networkSyncSystem: null, replicationSystem: null });
    facade.sendCommand({ type: 'x' });
    facade.getClient();
    facade.getSync();

    markBootstrapComplete();
    const proxy = createSystemAccessProxy(() => null);
    void (proxy as Record<string, unknown>)['missing'];
    resetCorridorBootstrapState();

    enforceSystemDisposeContract({ destroy: vi.fn() }, 'dispose-log-check');
    ensureEngineSystemContract({}, 'ensure-log-check');
    deriveSystemCapabilities({});

    expect(warnSpy).not.toHaveBeenCalled();
    expect(groupSpy).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    expect(debugSpy).not.toHaveBeenCalled();
  });

  it('injected logger receives corridor warnings (no module-global dedupe state)', () => {
    const warn = vi.fn();
    setCorridorLogger({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() });

    // The system declares usesSystemContext=false after binding -> warn path.
    const system = {
      setSystemContext: vi.fn(),
      getCapabilities: vi.fn(() => ({ usesSystemContext: false })),
      dispose: vi.fn(),
    };
    bindSystemContext(system, 'flagged', makeContext('ctx'));

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('usesSystemContext=false'));
  });

  it('corridor never reads globalThis.__bootstrapState (flag-driven warnings)', () => {
    const warn = vi.fn();
    setCorridorLogger({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() });

    // Simulate the OLD trigger: global scope carries __bootstrapState...
    (globalThis as Record<string, unknown>).__bootstrapState = { stale: true };
    try {
      // ...but without the explicit flag, no warn-on-miss heuristic fires.
      const facade = createNetworkFacade({ networkManager: null, networkSyncSystem: null, replicationSystem: null });
      facade.getClient();
      expect(warn).not.toHaveBeenCalled();

      // Explicit flag -> heuristic armed.
      markBootstrapComplete();
      facade.getClient();
      expect(warn).toHaveBeenCalledOnce();

      // Reset -> heuristic disarmed again.
      resetCorridorBootstrapState();
      facade.getSync();
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      delete (globalThis as Record<string, unknown>).__bootstrapState;
    }
  });

  it('GATE: 10x sequential init->dispose cycles leave no warning leaks or globalThis rest-state', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const globalKeysBefore = new Set(Object.keys(globalThis));

    for (let cycle = 0; cycle < 10; cycle += 1) {
      // Fresh registry (engine container) per cycle.
      const registry = new SystemRegistry({
        now: () => cycle,
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      });
      const store = registry.getContractStore();

      // "Boot": register systems, bind contexts (registry-owned store).
      const systems = Array.from({ length: 5 }, (_, i) => ({
        initialize: vi.fn(),
        dispose: vi.fn(),
      }));
      systems.forEach((system, i) => {
        registry.registerPhaseSystem(`sys-${i}`, system, 'core');
        bindSystemContext(system, `sys-${i}`, makeContext(`ctx-${cycle}-${i}`), {}, store);
      });
      const kernelSingleton = { initialize: vi.fn(), dispose: vi.fn() };
      registry.registerKernelSystem('singleton', kernelSingleton);
      bindSystemContext(kernelSingleton, 'singleton', makeContext(`ctx-${cycle}-kernel`), {}, store);

      markBootstrapComplete();

      // Full "engine" lifecycle exercise mid-cycle.
      expect(registry.getContractStore().size).toBe(6);
      expect(getBoundSystemContext(systems[0], store)).not.toBeNull();

      // "Teardown": engine scope disposes phase systems; registry cleared.
      registry.clear('phase');
      registry.clear('all', { confirmFullTeardown: true });
      resetCorridorBootstrapState();

      // No cross-cycle state in the STORE (primary track): the ordered
      // entry list is empty. (The dual-track symbol stamp remains on the
      // objects themselves by design — legacy call-site compat; it dies
      // with the objects. Store.get() honors that fallback, so the entry
      // LIST is the rest-state oracle.)
      expect(store.size).toBe(0);
      expect(store.list()).toEqual([]);
    }

    // Zero console warnings across all 10 cycles (silent default logger).
    expect(warnSpy).not.toHaveBeenCalled();

    // No new globals introduced by the corridor across all cycles.
    const globalKeysAfter = new Set(Object.keys(globalThis));
    const newKeys = [...globalKeysAfter].filter((key) => !globalKeysBefore.has(key));
    expect(newKeys).toEqual([]);
  });

  it('setCorridorLogger(null) restores the silent default', () => {
    const warn = vi.fn();
    setCorridorLogger({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() });
    const system = {
      setSystemContext: vi.fn(),
      getCapabilities: vi.fn(() => ({ usesSystemContext: false })),
      dispose: vi.fn(),
    };
    bindSystemContext(system, 'one', makeContext('ctx'));
    expect(warn).toHaveBeenCalledOnce();

    setCorridorLogger(null);
    bindSystemContext(system, 'two', makeContext('ctx'));
    expect(warn).toHaveBeenCalledOnce(); // no additional warn after reset
  });
});
