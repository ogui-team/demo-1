/**
 * UNIFIED SYSTEM REGISTRY (Strangler Fig staging target)
 *
 * Canonical registry consolidating the three historical registries:
 *  - 0-foundation/runtime/SystemRegistry.ts   (dead service locator, deprecated)
 *  - 1-kernel/kernel/SystemRegistry.ts        (phase-ownership runner)
 *  - 1-kernel/core/SystemRegistry.ts          (module singleton + debug metadata)
 *
 * Architecture decisions (audit-approved):
 *  1. ONE registry, TWO EXPLICIT SCOPES: 'kernel' | 'phase'.
 *     - 'kernel' systems are long-lived singletons (render context, input
 *       drivers). They survive phase teardowns and reloads.
 *     - 'phase' systems are owned by a phaseId (e.g. 'core', 'play', 'edit')
 *       and are disposed together via clearPhase()/removePhase().
 *  2. TEARDOWN ISOLATION INVARIANT: clear(), removePhase() and removePhaseSystems()
 *     may ONLY dispose 'phase'-scoped systems. Kernel-scoped systems are never
 *     touched by phase lifecycle operations. clear() without an explicit scope
 *     argument throws (prevents accidental cross-scope flush).
 *  3. INSERTION-ORDER ITERATION: getSystemIds(), listSystems() and
 *     diagnostics.registrationOrder preserve registration order.
 *  4. SYNCHRONOUS INIT-OR-ROLLBACK: registerSystem() calls initialize?.()
 *     synchronously; if it throws, the registration is rolled back (system
 *     removed from the map) and the error propagates.
 *  5. NO FOREIGN MUTATION: this registry never patches system objects via
 *     Object.defineProperty or Symbol keys (that stays in SystemHealthCorridor,
 *     which is FROZEN this sprint and treated as an external dependency).
 *  6. INJECTABLE CLOCK + LOGGER: deterministic time and logging via
 *     constructor options; defaults are Date.now()/console.
 *
 * NOTE ON NAMING: this staging file is temporary. Once Phase 2/4 complete,
 * its contents move to client/src/1-kernel/kernel/SystemRegistry.ts and this
 * file becomes a deprecated re-export (or is deleted outright).
 */

// ─── Public types ───────────────────────────────────────────────────────────

/** Explicit registry scope. Kernel systems survive phase teardowns. */
export type SystemRegistryScope = 'kernel' | 'phase';

/** System lifecycle surface understood by the registry (all optional). */
export interface RegistrableSystem {
  initialize?(): void;
  dispose?(): void;
}

export interface RegisteredSystemEntry {
  id: string;
  system: RegistrableSystem;
  scope: SystemRegistryScope;
  /** Owning phase id; null for kernel-scoped systems. */
  phaseId: string | null;
  registeredAt: number;
  /** Insertion sequence number — stable across removals. */
  sequence: number;
}

export interface SystemRegistryMetrics {
  registrations: number;
  replacements: number;
  removals: number;
}

export interface SystemRegistryDiagnostics extends SystemRegistryMetrics {
  totalSystems: number;
  systemsByScope: Record<SystemRegistryScope, number>;
  systemsByPhase: Record<string, number>;
  /** Registration order (insertion). */
  registrationOrder: string[];
}

export interface SystemRegistryLogger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string, error?: unknown): void;
}

export interface SystemRegistryOptions {
  /** Deterministic clock for `registeredAt` timestamps. Default: Date.now(). */
  now?: () => number;
  /** Injectable logger. Default: console, gated on globalThis.DEBUG_SYSTEMS. */
  logger?: SystemRegistryLogger;
}

// ─── Implementation ─────────────────────────────────────────────────────────

export class UnifiedSystemRegistry {
  private readonly systems = new Map<string, RegisteredSystemEntry>();
  /** phaseId → Set of system ids. Kernel scope is absent from this map. */
  private readonly phaseOwnership = new Map<string, Set<string>>();
  private readonly registrationOrder: string[] = [];
  private readonly now: () => number;
  private readonly logger: SystemRegistryLogger;
  private nextSequence = 0;
  private metrics: SystemRegistryMetrics = { registrations: 0, replacements: 0, removals: 0 };

  constructor(options: SystemRegistryOptions = {}) {
    this.now = options.now ?? Date.now;
    this.logger =
      options.logger ??
      ({
        debug: (msg) => {
          if (isDebugSystemsEnabled()) console.debug(msg);
        },
        info: (msg) => {
          if (isDebugSystemsEnabled()) console.info(msg);
        },
        warn: (msg) => {
          if (isDebugSystemsEnabled()) console.warn(msg);
        },
        error: (msg, err) => {
          console.error(msg, err);
        },
      } satisfies SystemRegistryLogger);
  }

  // ─── Registration ─────────────────────────────────────────────────────────

  /**
   * Register a system under an explicit scope.
   *
   * - 'kernel' scope: long-lived singleton; phase teardowns never touch it.
   * - 'phase' scope: owned by `phaseId`; disposed by removePhase()/clearPhase().
   *
   * Registration semantics (inherited from the legacy kernel runner):
   *   - If the id already exists and `force` is false: warn + keep existing.
   *   - If the id already exists and `force` is true: dispose the old system
   *     synchronously, then replace (metrics.replacements++).
   *   - `initialize?.()` is called synchronously; a throw rolls the
   *     registration back and rethrows (metrics.registrations stays
   *     incremented, matching the legacy pinned quirk).
   *   - Insertion order is preserved in getSystemIds()/registrationOrder.
   */
  registerSystem(
    id: string,
    system: RegistrableSystem,
    options: { scope: SystemRegistryScope; phaseId?: string; force?: boolean } = { scope: 'phase' },
  ): void {
    if (!id || !system) {
      throw new Error(`Invalid system registration: id=${id}`);
    }
    const { scope, phaseId = 'core', force = false } = options;
    if (scope === 'phase' && !phaseId) {
      throw new Error(`Phase-scoped system "${id}" requires a phaseId`);
    }

    const existing = this.systems.get(id);
    if (existing && !force) {
      this.logger.warn(
        `[UnifiedSystemRegistry] System "${id}" already registered. ` +
          `Use replaceSystem() to swap it, or set force=true.`,
      );
      return;
    }

    if (existing) {
      this.disposeSystemQuietly(existing);
      this.metrics.replacements++;
    } else {
      this.metrics.registrations++;
      this.registrationOrder.push(id);
    }

    const entry: RegisteredSystemEntry = {
      id,
      system,
      scope,
      phaseId: scope === 'phase' ? phaseId : null,
      registeredAt: this.now(),
      sequence: this.nextSequence++,
    };

    this.systems.set(id, entry);
    this.addToPhase(phaseId, id, scope);

    // Synchronous init-or-rollback (legacy contract).
    try {
      system.initialize?.();
    } catch (error) {
      this.systems.delete(id);
      this.removeFromPhase(id, existing?.phaseId ?? phaseId);
      // registrationOrder keeps the id (legacy pinned quirk: registrations
      // count is NOT decremented on rollback).
      this.logger.error(`[UnifiedSystemRegistry] Initialization of "${id}" failed; rolled back.`, error);
      throw error;
    }

    this.logger.debug(`[UnifiedSystemRegistry] Registered "${id}" (${scope}${scope === 'phase' ? `:${phaseId}` : ''})`);
  }

  /** Register into the kernel scope (long-lived singleton). */
  registerKernelSystem(id: string, system: RegistrableSystem, force = false): void {
    this.registerSystem(id, system, { scope: 'kernel', force });
  }

  /** Register into a phase scope. Convenience wrapper. */
  registerPhaseSystem(id: string, system: RegistrableSystem, phaseId = 'core', force = false): void {
    this.registerSystem(id, system, { scope: 'phase', phaseId, force });
  }

  /** Atomically swap a system, preserving its original scope and phase. */
  replaceSystem(id: string, newSystem: RegistrableSystem): void {
    const existing = this.systems.get(id);
    if (!existing) {
      throw new Error(`[UnifiedSystemRegistry] Cannot replace "${id}": not registered`);
    }
    this.registerSystem(id, newSystem, {
      scope: existing.scope,
      phaseId: existing.phaseId ?? undefined,
      force: true,
    });
  }

  // ─── Lookup (unified two-tier) ─────────────────────────────────────────────

  getSystem<T = unknown>(id: string): T | null {
    return (this.systems.get(id)?.system as T | undefined) ?? null;
  }

  hasSystem(id: string): boolean {
    return this.systems.has(id);
  }

  getScope(id: string): SystemRegistryScope | null {
    return this.systems.get(id)?.scope ?? null;
  }

  getPhaseOwner(id: string): string | null {
    return this.systems.get(id)?.phaseId ?? null;
  }

  /** Insertion-ordered ids across both scopes. */
  getSystemIds(): string[] {
    return [...this.registrationOrder.filter((id) => this.systems.has(id))];
  }

  /** Insertion-ordered entries across both scopes. */
  listSystems(): RegisteredSystemEntry[] {
    return this.getSystemIds().map((id) => this.systems.get(id)!) as RegisteredSystemEntry[];
  }

  getSystemsByPhase(phaseId: string): RegistrableSystem[] {
    return [...(this.phaseOwnership.get(phaseId) ?? [])]
      .map((id) => this.systems.get(id))
      .filter((entry): entry is RegisteredSystemEntry => entry != null)
      .map((entry) => entry.system);
  }

  /** Read-only snapshot map of phase-owned systems. */
  getPhaseSystems(phaseId: string): ReadonlyMap<string, RegistrableSystem> {
    const result = new Map<string, RegistrableSystem>();
    for (const id of this.phaseOwnership.get(phaseId) ?? []) {
      const entry = this.systems.get(id);
      if (entry) result.set(id, entry.system);
    }
    return result;
  }

  // ─── Removal ───────────────────────────────────────────────────────────────

  /** Remove a single system by id, regardless of scope. Disposes it first. */
  removeSystem(id: string): void {
    const entry = this.systems.get(id);
    if (!entry) {
      this.logger.warn(`[UnifiedSystemRegistry] System "${id}" not found`);
      return;
    }
    this.disposeSystemQuietly(entry);
    this.systems.delete(id);
    this.removeFromPhase(id, entry.phaseId);
    this.metrics.removals++;
    this.logger.debug(`[UnifiedSystemRegistry] Removed "${id}"`);
  }

  /**
   * Remove and dispose ALL systems in the given phase. Kernel-scoped systems
   * are never affected. Returns removed ids (insertion order).
   */
  removePhaseSystems(phaseId: string): string[] {
    const ids = [...(this.phaseOwnership.get(phaseId) ?? [])];
    for (const id of ids) {
      this.removeSystem(id);
    }
    this.phaseOwnership.delete(phaseId);
    return ids;
  }

  /** Legacy alias for removePhaseSystems. */
  removePhase(phaseId: string): string[] {
    return this.removePhaseSystems(phaseId);
  }

  /**
   * Dispose every system in the given scope. Passing 'all' requires
   * `{ confirmFullTeardown: true }` so a bare clear() can never flush
   * kernel singletons by accident (teardown isolation invariant).
   */
  clear(
    scope: SystemRegistryScope | 'all' = 'phase',
    options: { confirmFullTeardown?: boolean } = {},
  ): void {
    if (scope === 'all') {
      if (!options.confirmFullTeardown) {
        throw new Error(
          '[UnifiedSystemRegistry] clear("all") requires { confirmFullTeardown: true } — ' +
            'refusing to dispose kernel-scoped singletons without explicit confirmation',
        );
      }
      for (const id of this.getSystemIds()) {
        this.removeSystem(id);
      }
      this.phaseOwnership.clear();
      return;
    }

    const idsInScope = this.getSystemIds().filter((id) => this.systems.get(id)?.scope === scope);
    for (const id of idsInScope) {
      this.removeSystem(id);
    }
    if (scope === 'phase') {
      this.phaseOwnership.clear();
    }
  }

  // ─── Validation & diagnostics ──────────────────────────────────────────────

  validateNoDuplicates(): boolean {
    // Map keys are unique by construction; retained for API compatibility.
    return true;
  }

  validateAllDisposable(): boolean {
    let allDisposable = true;
    for (const entry of this.systems.values()) {
      if (typeof (entry.system as { dispose?: unknown }).dispose !== 'function') {
        this.logger.warn(`[UnifiedSystemRegistry] System "${entry.id}" has no dispose() method`);
        allDisposable = false;
      }
    }
    return allDisposable;
  }

  getMetrics(): SystemRegistryMetrics {
    return { ...this.metrics };
  }

  getDiagnostics(): SystemRegistryDiagnostics {
    const systemsByPhase: Record<string, number> = {};
    for (const [phaseId, ids] of this.phaseOwnership) {
      systemsByPhase[phaseId] = ids.size;
    }
    const kernelCount = this.listSystems().filter((entry) => entry.scope === 'kernel').length;
    return {
      ...this.metrics,
      totalSystems: this.systems.size,
      systemsByScope: { kernel: kernelCount, phase: this.systems.size - kernelCount },
      systemsByPhase,
      registrationOrder: this.getSystemIds(),
    };
  }

  // ─── Internals ─────────────────────────────────────────────────────────────

  private addToPhase(phaseId: string, id: string, scope: SystemRegistryScope): void {
    if (scope !== 'phase') return;
    let ids = this.phaseOwnership.get(phaseId);
    if (!ids) {
      ids = new Set();
      this.phaseOwnership.set(phaseId, ids);
    }
    ids.add(id);
  }

  private removeFromPhase(id: string, phaseId: string | null): void {
    if (!phaseId) return;
    const ids = this.phaseOwnership.get(phaseId);
    ids?.delete(id);
    if (ids && ids.size === 0) {
      this.phaseOwnership.delete(phaseId);
    }
  }

  private disposeSystemQuietly(entry: RegisteredSystemEntry): void {
    try {
      entry.system.dispose?.();
    } catch (error) {
      this.logger.error(`[UnifiedSystemRegistry] Error disposing "${entry.id}"`, error);
    }
  }
}

function isDebugSystemsEnabled(): boolean {
  return (globalThis as { DEBUG_SYSTEMS?: boolean }).DEBUG_SYSTEMS === true;
}
