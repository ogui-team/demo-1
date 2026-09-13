import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  registerSystem,
  getSystem,
  bindRuntimeRegistry,
  unbindRuntimeRegistry,
  resetKernelRegistry,
  isRuntimeRegistryBound,
} from '../../client/src/1-kernel/core/public-api';
import { SystemRegistry as KernelSystemRegistry } from '../../client/src/1-kernel/kernel/SystemRegistry';

/**
 * PHASE 3A binding guardrails for the core module registry (C),
 * updated for the 3B merge (the canonical kernel SystemRegistry IS the
 * runtime container — no facade wrapper anymore).
 *
 * Scenarios pinned here:
 *  1. Standalone fallback: C works without any runtime container bound
 *     (module-level singleton never throws / never uninitialized).
 *  2. Migration-on-bind: systems registered BEFORE the container arrives
 *     (early corridor registrations) are upserted into the container on
 *     bindRuntimeRegistry — lookups through the container resolve them.
 *  3. Teardown reset: unbindRuntimeRegistry()/resetKernelRegistry() restore
 *     the fallback so a subsequent bootstrap/test starts clean; lookups
 *     against the (now stale) container stop leaking through C.
 *  4. Unified lookup: phase-scoped (engine bootstrap) and kernel-scoped
 *     (corridor) registrations resolve through one container instance.
 *  5. EngineBootstrapCore parity: one container; C bound to it; both
 *     registration paths visible through the same instance.
 */
describe('core SystemRegistry runtime binding guardrails (Phase 3A/3B)', () => {
  beforeEach(() => {
    // Corridor contract enforcement logs via console.groupCollapsed;
    // silence to keep test output clean. Restore in afterEach.
    vi.spyOn(console, 'groupCollapsed').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'groupEnd').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    // Start every test from the unbound fallback state.
    unbindRuntimeRegistry();
  });

  afterEach(() => {
    unbindRuntimeRegistry();
    vi.restoreAllMocks();
  });

  it('works standalone without a runtime container (fallback instance)', () => {
    expect(isRuntimeRegistryBound()).toBe(false);
    const system = { dispose: vi.fn() };

    registerSystem('standalone_sys', system);

    expect(getSystem('standalone_sys')).toBe(system);
    expect(isRuntimeRegistryBound()).toBe(false);
  });

  it('does not throw on unbind when never bound (idempotent teardown)', () => {
    expect(() => unbindRuntimeRegistry()).not.toThrow();
    expect(() => resetKernelRegistry()).not.toThrow();
  });

  it('migrates pre-bind registrations into the container on bind', () => {
    const earlySystem = { dispose: vi.fn() };
    // Registered before any container exists (module fallback).
    registerSystem('early_corridor_sys', earlySystem);

    const container = new KernelSystemRegistry({ now: () => 1 });
    bindRuntimeRegistry(container);

    expect(isRuntimeRegistryBound()).toBe(true);
    // Lookups through C now resolve via the container.
    expect(getSystem('early_corridor_sys')).toBe(earlySystem);
    // ...and through the container directly (kernel scope).
    expect(container.getSystem('early_corridor_sys')).toBe(earlySystem);
    expect(container.getScope('early_corridor_sys')).toBe('kernel');
  });

  it('post-bind registrations land in the container, not the fallback', () => {
    const container = new KernelSystemRegistry({ now: () => 1 });
    bindRuntimeRegistry(container);

    const system = { dispose: vi.fn() };
    registerSystem('late_sys', system);

    expect(container.getSystem('late_sys')).toBe(system);
    expect(getSystem('late_sys')).toBe(system);
  });

  it('teardown reset detaches the container without disposing systems', () => {
    const container = new KernelSystemRegistry({ now: () => 1 });
    bindRuntimeRegistry(container);
    const system = { dispose: vi.fn() };
    registerSystem('teardown_sys', system);

    unbindRuntimeRegistry();

    expect(isRuntimeRegistryBound()).toBe(false);
    // System disposal is owned by the engine lifecycle, NOT the unbind:
    expect(system.dispose).not.toHaveBeenCalled();
    // The detached container still holds the entry (engine scope disposes it):
    expect(container.getSystem('teardown_sys')).toBe(system);
    // C's lookups no longer see the detached container:
    expect(getSystem('teardown_sys')).toBeNull();
  });

  it('resetKernelRegistry is a functional alias for unbind', () => {
    const container = new KernelSystemRegistry({ now: () => 1 });
    bindRuntimeRegistry(container);
    expect(isRuntimeRegistryBound()).toBe(true);

    resetKernelRegistry();
    expect(isRuntimeRegistryBound()).toBe(false);
  });

  it('phase and kernel registrations resolve through one container (EngineBootstrapCore wiring parity)', () => {
    // Production wiring from bootstrapCoreEngine (post-3B): one canonical
    // SystemRegistry container; C bound to it.
    const container = new KernelSystemRegistry({ now: () => 1 });
    bindRuntimeRegistry(container);

    // Engine bootstrap path: phase-scoped registration (initialize runs
    // synchronously).
    const phaseSystem = { initialize: vi.fn(), dispose: vi.fn() };
    container.registerSystem('phase_sys', phaseSystem, 'core');

    // Corridor path: kernel-scoped silent registration via C (contract
    // enforcement inside registerSystem).
    const kernelSystem = { dispose: vi.fn() };
    registerSystem('kernel_sys', kernelSystem);

    // One lookup surface sees both scopes:
    expect(container.getSystem('phase_sys')).toBe(phaseSystem);
    expect(container.getSystem('kernel_sys')).toBe(kernelSystem);
    expect(container.getScope('phase_sys')).toBe('phase');
    expect(container.getScope('kernel_sys')).toBe('kernel');

    // C's own getSystem resolves through the shared container too:
    expect(getSystem('phase_sys')).toBe(phaseSystem);

    // Phase teardown only touches phase-scoped entries (teardown isolation
    // across the shared container):
    container.removePhase('core');
    expect(container.getSystem('phase_sys')).toBeNull();
    expect(container.getSystem('kernel_sys')).toBe(kernelSystem);
  });

  it('binding a second container re-migrates and does not double-register', () => {
    const first = new KernelSystemRegistry({ now: () => 1 });
    bindRuntimeRegistry(first);
    const shared = { dispose: vi.fn() };
    registerSystem('shared_sys', shared);

    const second = new KernelSystemRegistry({ now: () => 2 });
    bindRuntimeRegistry(second);

    expect(second.getSystem('shared_sys')).toBe(shared);
    expect(first.getSystem('shared_sys')).toBe(shared); // first container keeps its copy (detached)
    expect(getSystem('shared_sys')).toBe(shared);       // resolves via second now
  });
});
