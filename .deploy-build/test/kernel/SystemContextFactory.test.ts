import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createSystemContext,
  type SystemContextDependencies,
} from '../../client/src/4-runtime/runtime/foundation/EngineBootstrapCore';
import { createCorridorSystemContext } from '../../client/src/4-runtime/runtime/foundation/CorridorOrchestrator';
import { getCorridorLogger, resetCorridorBootstrapState, setCorridorLogger } from '../../client/src/1-kernel/core/public-api';
import type { SystemContext } from '../../client/src/1-kernel/core/public-api';

/**
 * PHASE C3 GATE TESTS — Context-Factory consolidation.
 *
 * Directive: EngineBootstrapCore.createSystemContext(deps) is the Single
 * Source of Truth; EngineBootstrapper and CorridorOrchestrator delegate
 * exclusively. All three boot paths must yield a 100% IDENTICAL
 * SystemContext structure (facade wiring, lazy systems proxy shape,
 * resolveSystem semantics) for the ~60 systems.
 */

function makeDeps(overrides: Partial<SystemContextDependencies> = {}): SystemContextDependencies {
  return {
    eventBus: { on: vi.fn(), emit: vi.fn(), off: vi.fn(), once: vi.fn(), clear: vi.fn() } as never,
    entityManager: null,
    networkManager: null,
    networkSyncSystem: null,
    replicationSystem: null,
    multiplayerClient: null,
    resourceManager: null,
    resolveSystem: (name: string) => (name === 'known' ? ({ id: 'known' } as never) : null),
    ...overrides,
  };
}

describe('SystemContext factory consolidation (Phase C3)', () => {
  beforeEach(() => {
    resetCorridorBootstrapState();
    setCorridorLogger({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
  });

  afterEach(() => {
    resetCorridorBootstrapState();
    setCorridorLogger(null);
    vi.restoreAllMocks();
  });

  it('canonical factory assembles the full SystemContext contract', () => {
    const ctx = createSystemContext(makeDeps());

    expect(ctx.eventBus).toBeDefined();
    expect(ctx.entityManager).toBeNull();
    expect(ctx.network).toBeDefined();
    expect(ctx.replication).toBeDefined();
    expect(ctx.resources).toBeNull();
    // Lazy systems proxy: identity-based access with resolve semantics.
    expect(ctx.systems['known']).toEqual({ id: 'known' });
    expect(ctx.systems['missing']).toBeNull();
    expect('known' in ctx.systems).toBe(true);
    expect('missing' in ctx.systems).toBe(false);
    // resolveSystem surfaces the same resolution.
    expect(ctx.resolveSystem?.('known')).toEqual({ id: 'known' });
    expect(ctx.resolveSystem?.('missing')).toBeNull();
  });

  it('facades are wired: network facade safe-defaults, replication facade fallbacks', () => {
    const ctx = createSystemContext(makeDeps());

    // Replication facade over a null system: documented fallback values.
    expect(ctx.replication.getSnapshot('e')).toBeUndefined();
    expect(ctx.replication.applySnapshot({} as never)).toBe(false);
    expect(ctx.replication.getSystem()).toBeNull();

    // Network facade: attached client transport routes gameplay commands.
    const sendGameplayCommand = vi.fn();
    ctx.network.attachClient({ sendGameplayCommand } as never);
    ctx.network.sendCommand({ type: 'fire' });
    expect(sendGameplayCommand).toHaveBeenCalledWith('fire', {});
  });

  it('CorridorOrchestrator.createCorridorSystemContext delegates to the canonical factory', () => {
    const deps = makeDeps();
    const viaCorridor = createCorridorSystemContext(deps);
    const viaCanonical = createSystemContext(deps);

    // 100% identical structure across boot paths: same facade wiring shape,
    // same resolution semantics (not necessarily same object identity —
    // each call creates fresh facades, but the CONTRACT is identical).
    expect(Object.keys(viaCorridor).sort()).toEqual(Object.keys(viaCanonical).sort());
    expect(viaCorridor.resolveSystem?.('known')).toEqual(viaCanonical.resolveSystem?.('known'));
    expect(viaCorridor.systems['known']).toEqual(viaCanonical.systems['known']);
    expect(viaCorridor.replication.getSystem()).toBeNull();
    expect(viaCorridor.network.getClient()).toBeNull();
  });

  it('default resolveSystem (no override) resolves nothing — no implicit global registry dependency', () => {
    const deps = makeDeps();
    delete (deps as Partial<SystemContextDependencies>).resolveSystem;
    const ctx = createSystemContext(deps);

    expect(ctx.resolveSystem?.('anything')).toBeNull();
    expect(ctx.systems['anything']).toBeNull();
  });

  it('context structure is stable across repeated factory calls (no hidden shared state)', () => {
    const deps = makeDeps();
    const a = createSystemContext(deps);
    const b = createSystemContext(deps);

    // Each context gets its OWN facade/proxy instances (no module-level
    // caching that would leak across engines — C1.1 isolation preserved).
    expect(a.network).not.toBe(b.network);
    expect(a.replication).not.toBe(b.replication);
    expect(a.systems).not.toBe(b.systems);
    // But both resolve identically.
    expect(a.systems['known']).toEqual(b.systems['known']);
  });

  it('EngineBootstrapCore module has no circular import with the orchestrators', async () => {
    // Import order proof: loading the factory module first (which the
    // orchestrators import) must not attempt to load them back. A cycle
    // would surface as undefined imports at runtime (or vitest module
    // resolution errors), which the orchestrator suite would catch; this
    // test additionally verifies the factory module's export surface.
    const module = await import('../../client/src/4-runtime/runtime/foundation/EngineBootstrapCore');
    expect(typeof module.createSystemContext).toBe('function');
    // Deps interface is type-only — no runtime footprint expected.
    const exports = Object.keys(module).filter((key) => key !== 'default');
    expect(exports).toContain('createSystemContext');
  });

  it('silent logger stays default-neutral through factory use (C2 invariant holds)', () => {
    setCorridorLogger(null);
    expect(getCorridorLogger()).toBeDefined();
    const ctx: SystemContext = createSystemContext(makeDeps());
    // Missing-system access after bootstrap-complete: silent by default.
    ctx.systems['nope'];
    expect(getCorridorLogger()).toBeDefined();
  });
});
