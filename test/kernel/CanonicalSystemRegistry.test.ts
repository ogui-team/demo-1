import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  SystemRegistry,
  type RegistrableSystem,
  type SystemRegistryLogger,
} from '../../client/src/1-kernel/kernel/SystemRegistry';

function makeSystem(overrides: Partial<RegistrableSystem> = {}): RegistrableSystem {
  return { initialize: vi.fn(), dispose: vi.fn(), ...overrides };
}

function makeLogger(): { logger: SystemRegistryLogger; warn: ReturnType<typeof vi.fn>; debug: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> } {
  const warn = vi.fn();
  const debug = vi.fn();
  const error = vi.fn();
  const info = vi.fn();
  return {
    logger: { debug, info, warn, error },
    warn,
    debug,
    error,
  };
}

/**
 * Canonical SystemRegistry invariants (formerly the unified registry
 * staging module; Phase 3B merge + Phase 4.1 alias removal).
 */
describe('SystemRegistry (canonical, scoped)', () => {
  let registry: SystemRegistry;
  let log: ReturnType<typeof makeLogger>;

  beforeEach(() => {
    log = makeLogger();
    registry = new SystemRegistry({ now: () => 42, logger: log.logger });
  });

  // ─── Registration semantics (legacy-pinned) ────────────────────────────────

  it('registers a phase system and initializes it synchronously', () => {
    const init = vi.fn();
    registry.registerSystem('a', makeSystem({ initialize: init }), { scope: 'phase', phaseId: 'p1' });
    expect(init).toHaveBeenCalledOnce();
    expect(registry.getSystem('a')).not.toBeNull();
    expect(registry.getPhaseOwner('a')).toBe('p1');
    expect(registry.getScope('a')).toBe('phase');
  });

  it('registers a kernel system and tracks its scope', () => {
    registry.registerKernelSystem('renderer', makeSystem());
    expect(registry.getScope('renderer')).toBe('kernel');
    expect(registry.getPhaseOwner('renderer')).toBeNull();
  });

  it('does not replace an existing system without force and warns', () => {
    registry.registerSystem('a', makeSystem(), { scope: 'phase', phaseId: 'p1' });
    const second = makeSystem();
    registry.registerSystem('a', second, { scope: 'phase', phaseId: 'p1' });
    expect(log.warn).toHaveBeenCalled();
    expect(registry.getSystem('a')).not.toBe(second);
    expect(registry.getMetrics().replacements).toBe(0);
  });

  it('replaces with force and disposes the old system', () => {
    const oldDispose = vi.fn();
    registry.registerSystem('a', makeSystem({ dispose: oldDispose }), { scope: 'phase', phaseId: 'p1' });
    registry.registerSystem('a', makeSystem(), { scope: 'phase', phaseId: 'p1', force: true });
    expect(oldDispose).toHaveBeenCalledOnce();
    expect(registry.getMetrics().replacements).toBe(1);
  });

  it('replaceSystem preserves the original scope and phase', () => {
    registry.registerSystem('a', makeSystem(), { scope: 'phase', phaseId: 'p7' });
    registry.replaceSystem('a', makeSystem());
    expect(registry.getScope('a')).toBe('phase');
    expect(registry.getPhaseOwner('a')).toBe('p7');
  });

  it('throws on invalid registration arguments', () => {
    expect(() => registry.registerSystem('', makeSystem(), { scope: 'phase' })).toThrow();
    expect(() => registry.registerSystem('x', null as any, { scope: 'phase' })).toThrow();
  });

  it('rolls back registration when initialization throws', () => {
    const bad = makeSystem({ initialize: vi.fn(() => { throw new Error('bad init'); }) });
    expect(() => registry.registerSystem('bad', bad, { scope: 'phase', phaseId: 'p1' })).toThrow('bad init');
    expect(registry.getSystem('bad')).toBeNull();
    // Legacy pinned quirk: registrations counter is NOT decremented on rollback.
    expect(registry.getMetrics().registrations).toBe(1);
  });

  // ─── Insertion order ───────────────────────────────────────────────────────

  it('preserves insertion order in getSystemIds and diagnostics', () => {
    registry.registerSystem('c', makeSystem(), { scope: 'phase', phaseId: 'p' });
    registry.registerSystem('a', makeSystem(), { scope: 'phase', phaseId: 'p' });
    registry.registerSystem('b', makeSystem(), { scope: 'kernel' });
    expect(registry.getSystemIds()).toEqual(['c', 'a', 'b']);
    expect(registry.getDiagnostics().registrationOrder).toEqual(['c', 'a', 'b']);
    // Removal does not resurrect earlier order.
    registry.removeSystem('a');
    expect(registry.getSystemIds()).toEqual(['c', 'b']);
  });

  // ─── TEARDOWN ISOLATION INVARIANT ──────────────────────────────────────────

  it('removePhaseSystems disposes only phase systems, never kernel systems', () => {
    const kernelDispose = vi.fn();
    const phaseDispose = vi.fn();
    const otherPhaseDispose = vi.fn();

    registry.registerKernelSystem('inputDriver', makeSystem({ dispose: kernelDispose }));
    registry.registerPhaseSystem('playHud', makeSystem({ dispose: phaseDispose }), 'play');
    registry.registerPhaseSystem('editGizmo', makeSystem({ dispose: otherPhaseDispose }), 'edit');

    const removed = registry.removePhaseSystems('play');
    expect(removed).toEqual(['playHud']);
    expect(phaseDispose).toHaveBeenCalledOnce();
    expect(kernelDispose).not.toHaveBeenCalled();
    expect(otherPhaseDispose).not.toHaveBeenCalled();
    expect(registry.getSystem('inputDriver')).not.toBeNull();
    expect(registry.getSystem('editGizmo')).not.toBeNull();
    expect(registry.getSystem('playHud')).toBeNull();
  });

  it('clear("phase") never disposes kernel systems', () => {
    const kernelDispose = vi.fn();
    const phaseDispose = vi.fn();
    registry.registerKernelSystem('renderContext', makeSystem({ dispose: kernelDispose }));
    registry.registerPhaseSystem('hud', makeSystem({ dispose: phaseDispose }), 'core');

    registry.clear('phase');
    expect(phaseDispose).toHaveBeenCalledOnce();
    expect(kernelDispose).not.toHaveBeenCalled();
    expect(registry.getSystem('renderContext')).not.toBeNull();
    expect(registry.getSystem('hud')).toBeNull();
  });

  it('clear("all") refuses without explicit confirmation', () => {
    registry.registerKernelSystem('inputDriver', makeSystem());
    expect(() => registry.clear('all')).toThrow(/confirmFullTeardown/);
    expect(registry.getSystem('inputDriver')).not.toBeNull();
  });

  it('clear("all", { confirmFullTeardown: true }) disposes everything', () => {
    const kDispose = vi.fn();
    const pDispose = vi.fn();
    registry.registerKernelSystem('inputDriver', makeSystem({ dispose: kDispose }));
    registry.registerPhaseSystem('hud', makeSystem({ dispose: pDispose }), 'core');
    registry.clear('all', { confirmFullTeardown: true });
    expect(kDispose).toHaveBeenCalledOnce();
    expect(pDispose).toHaveBeenCalledOnce();
    expect(registry.getSystemIds()).toEqual([]);
  });

  it('bare clear() is the legacy full-teardown contract', () => {
    const kDispose = vi.fn();
    const pDispose = vi.fn();
    registry.registerKernelSystem('inputDriver', makeSystem({ dispose: kDispose }));
    registry.registerPhaseSystem('hud', makeSystem({ dispose: pDispose }), 'core');
    registry.clear();
    expect(kDispose).toHaveBeenCalledOnce();
    expect(pDispose).toHaveBeenCalledOnce();
    expect(registry.getSystemIds()).toEqual([]);
  });

  it('phase re-registration after teardown starts clean', () => {
    const firstDispose = vi.fn();
    registry.registerPhaseSystem('hud', makeSystem({ dispose: firstDispose }), 'play');
    registry.removePhaseSystems('play');
    registry.registerPhaseSystem('hud', makeSystem(), 'play');
    expect(registry.getSystem('hud')).not.toBeNull();
    expect(registry.getMetrics().registrations).toBe(2);
  });

  // ─── Diagnostics & validation ─────────────────────────────────────────────

  it('reports diagnostics with per-scope and per-phase counts', () => {
    registry.registerKernelSystem('k1', makeSystem());
    registry.registerPhaseSystem('p1', makeSystem(), 'core');
    registry.registerPhaseSystem('p2', makeSystem(), 'core');
    registry.registerPhaseSystem('p3', makeSystem(), 'play');

    const diag = registry.getDiagnostics();
    expect(diag.totalSystems).toBe(4);
    expect(diag.systemsByScope).toEqual({ kernel: 1, phase: 3 });
    const systemsByPhase = diag.systemsByPhase as Record<string, number>;
    expect(systemsByPhase['core']).toBe(2);
    expect(systemsByPhase['play']).toBe(1);
    expect(diag.registrations).toBe(4);
  });

  it('validateAllDisposable flags systems without dispose', () => {
    registry.registerPhaseSystem('noDispose', { initialize: vi.fn() }, 'core');
    registry.registerPhaseSystem('hasDispose', makeSystem(), 'core');
    expect(registry.validateAllDisposable()).toBe(false);
    registry.removeSystem('noDispose');
    expect(registry.validateAllDisposable()).toBe(true);
  });

  it('removeSystem warns when not found and tracks removals', () => {
    registry.removeSystem('missing');
    expect(log.warn).toHaveBeenCalled();
    const sys = makeSystem();
    registry.registerPhaseSystem('gone', sys, 'core');
    registry.removeSystem('gone');
    expect(registry.getMetrics().removals).toBe(1);
  });

  it('uses the injectable clock for registeredAt', () => {
    let clock = 100;
    const reg = new SystemRegistry({ now: () => clock, logger: log.logger });
    reg.registerPhaseSystem('a', makeSystem(), 'core');
    clock = 200;
    reg.registerPhaseSystem('b', makeSystem(), 'core');
    const entries = reg.listSystems();
    expect(entries[0].registeredAt).toBe(100);
    expect(entries[1].registeredAt).toBe(200);
  });

  it('getSystemsByPhase returns only systems of that phase', () => {
    registry.registerPhaseSystem('a', makeSystem(), 'one');
    registry.registerPhaseSystem('b', makeSystem(), 'two');
    registry.registerKernelSystem('k', makeSystem());
    expect(registry.getSystemsByPhase('one')).toHaveLength(1);
    expect(registry.getSystemsByPhase('two')).toHaveLength(1);
    expect(registry.getSystemsByPhase('three')).toHaveLength(0);
  });

  // ─── Silent upsert + deregister (adapter contracts) ────────────────────────

  it('upsertSystem stores silently: no init, no dispose, no logs', () => {
    const init = vi.fn();
    const dispose = vi.fn();
    registry.upsertSystem('silent', { initialize: init, dispose });
    expect(registry.getSystem('silent')).not.toBeNull();
    expect(init).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    expect(log.debug).not.toHaveBeenCalled();
    expect(registry.getScope('silent')).toBe('kernel');
  });

  it('upsertSystem preserves phase ownership of an existing entry', () => {
    registry.registerPhaseSystem('kept', makeSystem(), 'orig');
    registry.upsertSystem('kept', makeSystem(), { scope: 'phase' });
    expect(registry.getPhaseOwner('kept')).toBe('orig');
    expect(registry.getSystemsByPhase('orig')).toHaveLength(1);
  });

  it('deregisterSystem removes without disposing', () => {
    const dispose = vi.fn();
    registry.registerPhaseSystem('gone', { dispose }, 'core');
    registry.deregisterSystem('gone');
    expect(dispose).not.toHaveBeenCalled();
    expect(registry.getSystem('gone')).toBeNull();
    expect(registry.getMetrics().removals).toBe(1);
  });
});
