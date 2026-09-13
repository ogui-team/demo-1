import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  SystemContractStore,
  bindSystemContext,
  getBoundSystemContext,
  markCorridorProxy,
  createSystemAccessProxy,
  createNetworkFacade,
  type SystemContext,
  type SystemCapabilities,
} from '../../client/src/1-kernel/core/public-api';
import { SystemRegistry } from '../../client/src/1-kernel/kernel/SystemRegistry';

/**
 * PHASE C1.1 GATE TESTS (audit-approved corridor rewrite).
 *
 * Directives under test:
 *  1. OWNERSHIP: SystemContractStore is instantiated & owned by the
 *     SystemRegistry (no global instance); registry dispose/clear fully
 *     empties it.
 *  2. PROXY TRANSPARENCY: store.get(proxy) resolves the root target.
 *  3. DUAL-TRACK FALLBACK: system[CONTEXT_SYMBOL] stays readable and keeps
 *     being written at bind time; unmigrated call-sites never break.
 *  4. MULTI-INSTANCE ISOLATION: two registry/bootstrap instances cannot
 *     see each other's contract contexts.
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

describe('SystemContractStore (Phase C1.1)', () => {
  it('bind records entry with context and capabilities', () => {
    const store = new SystemContractStore();
    const system = { dispose: vi.fn() };
    const ctx = makeContext('ctx-a');
    const caps: Partial<SystemCapabilities> = { usesEventBus: true, deterministic: false };

    store.bind(system, 'sysA', ctx, caps, () => 1234);

    const entry = store.get(system);
    expect(entry).not.toBeNull();
    expect(entry?.id).toBe('sysA');
    expect(entry?.context).toBe(ctx);
    expect(entry?.capabilities).toEqual(caps);
    expect(entry?.boundAt).toBe(1234);
    expect(store.size).toBe(1);
    expect(store.list()).toHaveLength(1);
  });

  it('re-registration with a new instance drops the orphaned identity mapping', () => {
    const store = new SystemContractStore();
    const first = { dispose: vi.fn() };
    const second = { dispose: vi.fn() };
    const ctx = makeContext('ctx-a');

    store.bind(first, 'sysA', ctx, {}, () => 1);
    store.bind(second, 'sysA', ctx, {}, () => 2);

    // Old object no longer resolves.
    expect(store.get(first)).toBeNull();
    // New object resolves with preserved boundAt from prior entry lineage.
    const entry = store.get(second);
    expect(entry?.system).toBe(second);
    expect(entry?.boundAt).toBe(1);
  });

  it('remove(id) and clear() fully empty the store', () => {
    const store = new SystemContractStore();
    store.bind({ dispose: vi.fn() }, 'a', null, {}, () => 1);
    store.bind({ dispose: vi.fn() }, 'b', null, {}, () => 1);
    expect(store.size).toBe(2);

    store.remove('a');
    expect(store.size).toBe(1);

    store.clear();
    expect(store.size).toBe(0);
    expect(store.list()).toEqual([]);
  });

  it('falls back to the legacy CONTEXT_SYMBOL stamp when store misses', () => {
    // Dual-track: a system bound WITHOUT a store still resolves through
    // the symbol fallback in getBoundSystemContext.
    const ctx = makeContext('legacy');
    const system = { dispose: vi.fn() };
    bindSystemContext(system, 'legacySys', ctx);

    // No store passed — falls back to symbol track.
    expect(getBoundSystemContext(system)).toBe(ctx);
    // Symbol stamp remains written on the object (dual-track contract).
    expect(getBoundSystemContext(system, new SystemContractStore())).toBe(ctx);
  });

  it('proxy transparency: marked wrapper resolves identically to its target', () => {
    const store = new SystemContractStore();
    const target = { dispose: vi.fn() };
    const ctx = makeContext('ctx-p');
    store.bind(target, 'sysP', ctx, {}, () => 1);

    // Corridor wrappers are PLAIN objects (JS Proxy default traps forward
    // Object.defineProperty to the target, so a bare Proxy cannot carry its
    // own unwrap marker).
    const wrapper: Record<PropertyKey, unknown> = { __brand: 'corridor-wrapper' };
    markCorridorProxy(wrapper, target);

    const entryViaWrapper = store.get(wrapper);
    expect(entryViaWrapper).not.toBeNull();
    expect(entryViaWrapper?.system).toBe(target);
    expect(getBoundSystemContext(wrapper, store)).toBe(ctx);

    // GATE: getBoundSystemContext(wrapper) === getBoundSystemContext(target)
    expect(getBoundSystemContext(wrapper, store)).toBe(getBoundSystemContext(target, store));
  });

  it('third-party proxies resolve through the dual-track symbol fallback', () => {
    const store = new SystemContractStore();
    const target = { dispose: vi.fn() };
    const ctx = makeContext('ctx-tp');
    // Bound WITHOUT a store (pure legacy track): symbol stamped on target.
    bindSystemContext(target, 'thirdParty', ctx);

    // A user-land Proxy over the bound system: get/has forward to the
    // target, so the symbol fallback resolves the context transparently.
    const userProxy = new Proxy(target, {});
    expect(store.get(userProxy)?.context).toBe(ctx);
    expect(getBoundSystemContext(userProxy, store)).toBe(ctx);
  });

  it('unwrap chains resolve depth-bounded to the root target', () => {
    const store = new SystemContractStore();
    const target = { dispose: vi.fn() };
    store.bind(target, 'sysChain', makeContext('ctx-c'), {}, () => 1);

    const inner: Record<PropertyKey, unknown> = {};
    markCorridorProxy(inner, target);
    const outer: Record<PropertyKey, unknown> = {};
    markCorridorProxy(outer, inner);

    const entry = store.get(outer);
    expect(entry?.system).toBe(target);
    expect(entry?.context).not.toBeNull();
  });
});

describe('Registry-owned contract store (Phase C1.1 ownership)', () => {
  it('registry owns one store per instance — no global instance', () => {
    const registryA = new SystemRegistry({ now: () => 1 });
    const registryB = new SystemRegistry({ now: () => 1 });
    expect(registryA.getContractStore()).not.toBe(registryB.getContractStore());
    expect(registryA.getContractStore()).toBeInstanceOf(SystemContractStore);
  });

  it('registering a system records its contract entry in the owning store', () => {
    const registry = new SystemRegistry({ now: () => 1, logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
    const system = { initialize: vi.fn(), dispose: vi.fn() };
    registry.registerPhaseSystem('phaseSys', system, 'core');

    const entry = registry.getContractStore().get(system);
    expect(entry).not.toBeNull();
    expect(entry?.id).toBe('phaseSys');
  });

  it('removeSystem cleans the contract entry; clear() empties the store', () => {
    const registry = new SystemRegistry({ now: () => 1, logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
    const system = { initialize: vi.fn(), dispose: vi.fn() };
    registry.registerPhaseSystem('sysX', system, 'core');
    expect(registry.getContractStore().size).toBe(1);

    registry.removeSystem('sysX');
    expect(registry.getContractStore().size).toBe(0);
    expect(registry.getContractStore().get(system)).toBeNull();

    registry.registerPhaseSystem('sysY', { initialize: vi.fn(), dispose: vi.fn() }, 'core');
    registry.registerPhaseSystem('sysZ', { initialize: vi.fn(), dispose: vi.fn() }, 'core');
    registry.clear();
    expect(registry.getContractStore().size).toBe(0);
    expect(registry.getContractStore().list()).toEqual([]);
  });

  it('clear("phase") preserves kernel-scoped contract entries (teardown isolation)', () => {
    const registry = new SystemRegistry({ now: () => 1, logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
    registry.registerPhaseSystem('phaseSys', { initialize: vi.fn(), dispose: vi.fn() }, 'core');
    registry.registerKernelSystem('kernelSys', { initialize: vi.fn(), dispose: vi.fn() });
    expect(registry.getContractStore().size).toBe(2);

    registry.clear('phase');
    expect(registry.getContractStore().size).toBe(1);
    expect(registry.getContractStore().list()[0]?.id).toBe('kernelSys');
  });

  it('bindSystemContext through the registry store: symbol fallback and store agree', () => {
    const registry = new SystemRegistry({ now: () => 1, logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
    const store = registry.getContractStore();
    const system = { dispose: vi.fn() };
    const ctx = makeContext('dual');

    bindSystemContext(system, 'dualSys', ctx, { usesEventBus: true }, store);

    // Primary: store.
    expect(getBoundSystemContext(system, store)).toBe(ctx);
    // Fallback: symbol stamp still readable without store.
    expect(getBoundSystemContext(system)).toBe(ctx);
    // Store entry visible in ordered iteration.
    expect(store.list().some((entry) => entry.id === 'dualSys' && entry.capabilities.usesEventBus === true)).toBe(true);
  });

  it('MULTI-INSTANCE ISOLATION: instance A systems cannot see instance B contexts', () => {
    // Simulates EngineBootstrapCore wiring: two independent registries,
    // each binding its own systems through its own contract store.
    const registryA = new SystemRegistry({ now: () => 1, logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
    const registryB = new SystemRegistry({ now: () => 1, logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
    const storeA = registryA.getContractStore();
    const storeB = registryB.getContractStore();

    const ctxA = makeContext('engine-A');
    const ctxB = makeContext('engine-B');
    const systemA = { dispose: vi.fn() };
    const systemB = { dispose: vi.fn() };

    bindSystemContext(systemA, 'sharedName', ctxA, {}, storeA);
    bindSystemContext(systemB, 'sharedName', ctxB, {}, storeB);

    // Each system's context is its own — never the other engine's.
    expect(getBoundSystemContext(systemA, storeA)).toBe(ctxA);
    expect(getBoundSystemContext(systemB, storeB)).toBe(ctxB);
    expect(getBoundSystemContext(systemA, storeA)).not.toBe(ctxB);
    expect(getBoundSystemContext(systemB, storeB)).not.toBe(ctxA);

    // Cross-STORE identity lookups fail: A's store has no ENTRY for B's
    // system and vice versa (dual-track fallback can still resolve a
    // system's OWN context — that is the documented compatibility contract,
    // not cross-instance leakage).
    expect(storeA.list().every((entry) => entry.system !== systemB)).toBe(true);
    expect(storeB.list().every((entry) => entry.system !== systemA)).toBe(true);

    // Both stores hold their own entry under the same id (per-engine scoping).
    expect(storeA.list().map((e) => e.id)).toEqual(['sharedName']);
    expect(storeB.list().map((e) => e.id)).toEqual(['sharedName']);
    expect(storeA.list()[0]?.context).toBe(ctxA);
    expect(storeB.list()[0]?.context).toBe(ctxB);

    // Registry A's systems-surface cannot resolve B's system objects.
    registryA.registerPhaseSystem('engineOnlyA', systemA, 'core');
    registryB.registerPhaseSystem('engineOnlyB', systemB, 'core');
    expect(registryA.getSystem('engineOnlyB')).toBeNull();
    expect(registryB.getSystem('engineOnlyA')).toBeNull();
  });

  it('createSystemAccessProxy resolves through registry lookups (systems surface unchanged)', () => {
    const registry = new SystemRegistry({ now: () => 1, logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } });
    const system = { initialize: vi.fn(), dispose: vi.fn() };
    registry.registerPhaseSystem('resolvable', system, 'core');

    const systems = createSystemAccessProxy((name) => registry.getSystem(name));
    expect(systems['resolvable']).toBe(system);
    expect('resolvable' in systems).toBe(true);
    // Legacy lookup contract: unresolved names yield null via the resolver
    // (registry.getSystem returns null), surfaced as null on the proxy.
    expect(systems['missing']).toBeNull();
  });
});
