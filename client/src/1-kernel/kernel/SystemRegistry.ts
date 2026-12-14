/**
 * client/src/1-kernel/kernel/SystemRegistry.ts — CANONICAL SYSTEM REGISTRY
 *
 * End-state of the SystemRegistry Strangler Fig migration (Phases 0-3B).
 * This file merges:
 *  - the UnifiedSystemRegistry storage core (scopes, teardown isolation,
 *    insertion order, init-or-rollback, injectable clock/logger), and
 *  - the legacy phase-ownership runner surface (registerSystem/phase
 *    semantics, diagnostics shape, printDiagnostics) that the 5 runtime
 *    importers and 13 legacy tests consume.
 *
 * Architecture decisions (audit-approved):
 *  1. ONE registry, TWO EXPLICIT SCOPES: 'kernel' | 'phase'.
 *     - 'kernel' systems are long-lived singletons (render context, input
 *       drivers). They survive phase teardowns and reloads.
 *     - 'phase' systems are owned by a phaseId ('core', 'play', 'edit', ...)
 *       and are disposed together via removePhase()/clearPhase().
 *  2. TEARDOWN ISOLATION INVARIANT: removePhase()/removePhaseSystems()/
 *     clear('phase') only dispose 'phase'-scoped systems. Kernel-scoped
 *     systems are never touched by phase lifecycles. clear('all') requires
 *     { confirmFullTeardown: true }. Bare clear() is the legacy B contract
 *     (dispose everything) retained because the B facade owned an
 *     all-phase registry.
 *  3. INSERTION-ORDER ITERATION: getSystemIds()/listSystems()/diagnostics
 *     registrationOrder preserve registration order, stable across removals.
 *  4. SYNCHRONOUS INIT-OR-ROLLBACK: registerSystem() calls initialize?.()
 *     synchronously; a throw rolls back the registration and rethrows
 *     (metrics.registrations stays incremented — legacy pinned quirk).
 *  5. NO FOREIGN MUTATION: this registry never patches system objects via
 *     Object.defineProperty or Symbol keys (SystemHealthCorridor remains
 *     the sole patcher and is FROZEN).
 *  6. INJECTABLE CLOCK + LOGGER: deterministic time and logging via
 *     constructor options; defaults are Date.now()/console.
 *
 * Lifecycle wiring (Phase 3A): EngineBootstrapCore constructs one instance
 * as the engine runtime container; the core module registry
 * (1-kernel/core/SystemRegistry.ts) binds its storage to it via
 * bindRuntimeRegistry()/unbindRuntimeRegistry(), and PublicSystemRegistry
 * adapts it for plugin consumption.
 */

import { System } from '../core/types';
import { SystemContractStore } from '../core/SystemContract';
import type { RegistryAdminPort } from '../core/RegistryPort';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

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
  /**
   * When set, this entry is a SPELLING ALIAS of the canonical entry named
   * here (`healthSystem` <-> `health`). Alias entries share the canonical
   * entry's system instance, never appear in registrationOrder/listings,
   * and never own disposal. Written automatically at registration time —
   * see `writeAliases`.
   */
  aliasOf?: string;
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
  now?: (() => number) | undefined;
  /** Injectable logger. Default: console, gated on globalThis.DEBUG_SYSTEMS. */
  logger?: SystemRegistryLogger;
  /**
   * Prefix for all log/warn messages (e.g. '[SystemRegistry]'). Used by
   * legacy facades that must reproduce their historical console output.
   */
  messagePrefix?: string;
}

// ─── Implementation ─────────────────────────────────────────────────────────

/**
 * Canonical system registry: storage core + legacy runner surface.
 *
 * Construct it bare for a fresh registry (per-engine container, tests) or
 * pass options to control clock/logger/prefix. The class is its own
 * storage — there is no hidden inner instance.
 */
export class SystemRegistry implements RegistryAdminPort {
  private readonly systems = new Map<string, RegisteredSystemEntry>();
  /** phaseId → Set of system ids. Kernel scope is absent from this map. */
  private readonly phaseOwnership = new Map<string, Set<string>>();
  private readonly registrationOrder: string[] = [];
  private readonly now: () => number;
  private readonly logger: SystemRegistryLogger;
  private readonly messagePrefix: string;

  /**
   * C1.1 — registry-owned SystemContractStore.
   *
   * Contract metadata (id, capabilities, bound context) lives BESIDE the
   * systems in this store instead of Symbol-stamped onto the objects (the
   * Symbol stamps remain as the dual-track fallback, still written by the
   * corridor's bind functions). Exactly one store per registry instance —
   * no global instance; multi-engine scenarios get isolated contract stores.
   * Cleared completely on registry teardown paths.
   */
  private readonly contracts = new SystemContractStore();
  private nextSequence = 0;
  private metrics: SystemRegistryMetrics = { registrations: 0, replacements: 0, removals: 0 };

  constructor(options: SystemRegistryOptions = {}) {
    this.now = options.now ?? Date.now;
    this.messagePrefix = options.messagePrefix ?? '[SystemRegistry]';
    this.logger =
      options.logger ??
      ({
        // Legacy B logger contract, routed through the engine logger:
        // warn/error are unconditional; debug/info are noise-gated.
        debug: (msg) => {
          if (isDebugSystemsEnabled()) getEngineLogger().debug('SystemRegistry', msg);
        },
        info: (msg) => {
          if (isDebugSystemsEnabled()) getEngineLogger().info('SystemRegistry', msg);
        },
        warn: (msg) => {
          getEngineLogger().warn('SystemRegistry', msg);
        },
        error: (msg, err) => {
          getEngineLogger().error('SystemRegistry', msg, err);
        },
      } satisfies SystemRegistryLogger);
  }

  // ─── Registration ─────────────────────────────────────────────────────────

  /**
   * Register a system (legacy runner signature).
   *
   * Legacy contract: phase-scoped by default with optional phaseId
   * (unowned phase systems allowed, mirroring the legacy runner).
   * initialize?.() runs synchronously; a throw rolls back the registration
   * and rethrows. Duplicate ids warn unless force=true, which disposes the
   * old system first. Insertion order preserved.
   */
  registerSystem(
    id: string,
    system: System | RegistrableSystem | object,
    phaseId?: string | null,
    force?: boolean,
  ): void;

  /**
   * Register a system under an explicit scope (unified signature).
   *
   * - 'kernel' scope: long-lived singleton; phase teardowns never touch it.
   * - 'phase' scope: owned by `phaseId`; disposed by removePhase()/
   *     removePhaseSystems()/clear('phase').
   */
  registerSystem(
    id: string,
    system: System | RegistrableSystem | object,
    options: {
      scope: SystemRegistryScope;
      phaseId?: string | null;
      force?: boolean;
      allowUnownedPhase?: boolean;
    },
  ): void;

  registerSystem(
    id: string,
    system: System | RegistrableSystem | object,
    phaseOrOptions?: string | null | { scope: SystemRegistryScope; phaseId?: string | null; force?: boolean; allowUnownedPhase?: boolean },
    forceFlag?: boolean,
  ): void {
    if (!id || !system) {
      throw new Error(`Invalid system registration: id=${id}`);
    }

    let scope: SystemRegistryScope;
    let phaseId: string | null;
    let force: boolean;
    let allowUnownedPhase: boolean;

    if (typeof phaseOrOptions === 'object' && phaseOrOptions !== null) {
      scope = phaseOrOptions.scope;
      phaseId = phaseOrOptions.phaseId ?? null;
      force = phaseOrOptions.force ?? false;
      allowUnownedPhase = phaseOrOptions.allowUnownedPhase ?? false;
    } else {
      scope = 'phase';
      phaseId = phaseOrOptions ?? null;
      force = forceFlag ?? false;
      allowUnownedPhase = true; // legacy runner allowed phase-less registration
    }

    if (scope === 'phase' && phaseId == null && !allowUnownedPhase) {
      throw new Error(`Phase-scoped system "${id}" requires a phaseId`);
    }

    let existing = this.systems.get(id);
    if (existing?.aliasOf) {
      // An alias slot NEVER blocks a canonical registration. (Pre-fix, the
      // duplicate guard below refused corridor registrations whose spelling
      // a phase-loop alias already occupied — silently keeping the phase
      // instance where callers expected the corridor one.)
      if (existing.system === (system as RegistrableSystem)) {
        // Same instance under another spelling: already resolvable through
        // the alias. No-op — the canonical door owns initialization, scope
        // and disposal. (Promoting to a second canonical entry would let
        // one door's teardown dispose the instance under the other.)
        this.logger.debug(
          `${this.messagePrefix} "${id}" already resolves via alias of "${existing.aliasOf}" (same instance)`,
        );
        return;
      }
      // Different instance: drop the alias (its canonical entry elsewhere
      // still owns that system) and fall through to normal registration.
      this.systems.delete(id);
      this.contracts.remove(id);
      existing = undefined;
    }
    if (existing && !force) {
      this.logger.warn(
        `${this.messagePrefix} System "${id}" already registered. ` +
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
      system: system as RegistrableSystem,
      scope,
      phaseId: scope === 'phase' ? phaseId : null,
      registeredAt: this.now(),
      sequence: this.nextSequence++,
    };

    this.systems.set(id, entry);
    if (entry.phaseId != null) {
      this.addToPhase(entry.phaseId, id);
    }

    // Synchronous init-or-rollback (legacy contract).
    try {
      (system as RegistrableSystem).initialize?.();
    } catch (error) {
      this.systems.delete(id);
      if (entry.phaseId != null) {
        this.removeFromPhase(id, entry.phaseId);
      }
      if (existing) {
        this.systems.set(id, existing);
        if (existing.phaseId != null) {
          this.addToPhase(existing.phaseId, id);
        }
      }
      // registrationOrder keeps the id (legacy pinned quirk: registrations
      // count is NOT decremented on rollback).
      this.logger.error(`${this.messagePrefix} Initialization of "${id}" failed; rolled back.`, error);
      throw error;
    }

    // C1.1: contract-store track (primary). The corridor's ensure/bind
    // functions write this store when given; direct registrations record
    // the capability/identity entry here so every registered system is
    // store-visible from day one.
    this.contracts.recordCapabilities(system as object, id, {});
    this.writeAliases(id, entry);

    this.logger.debug(
      `${this.messagePrefix} Registered "${id}" (${scope}${scope === 'phase' ? `:${entry.phaseId ?? 'unowned'}` : ''})`,
    );
  }

  /** Register into the kernel scope (long-lived singleton). */
  registerKernelSystem(id: string, system: System | RegistrableSystem, force = false): void {
    this.registerSystem(id, system, { scope: 'kernel', force });
  }

  /** Register into a phase scope. Convenience wrapper (phaseId optional). */
  registerPhaseSystem(
    id: string,
    system: System | RegistrableSystem,
    phaseId?: string | null,
    force = false,
  ): void {
    this.registerSystem(id, system, {
      scope: 'phase',
      phaseId: phaseId ?? null,
      force,
      allowUnownedPhase: true,
    });
  }

  // ─── RegistryPort: add / list ────────────────────────────────────────────

  /** RegistryPort: register a name without a system payload (silent upsert). */
  add(name: string): void {
    if (!this.systems.has(name)) {
      this.upsertSystem(name, {} as RegistrableSystem, { scope: 'kernel' });
    }
  }

  /** RegistryPort: return all registered system ids (insertion order). */
  list(): string[] {
    return this.getSystemIds();
  }

  /** RegistryPort: lookup a registered system by name; undefined when absent. */
  get<T = unknown>(name: string): T | undefined {
    return this.getSystem<T>(name) as T | undefined;
  }

  /** RegistryPort: register a system under an optional phase scope. */
  register<T = unknown>(name: string, system: T, phaseId?: string | null, force = false): void {
    this.registerSystem(name, system as System | RegistrableSystem | object, phaseId ?? null, force);
  }

  /** RegistryAdminPort: unregister (remove without dispose) a system by name. */
  unregister(name: string): boolean {
    const entry = this.systems.get(name);
    if (!entry) return false;
    this.systems.delete(name);
    this.contracts.remove(name);
    if (entry.aliasOf) return true; // alias removal only; canonical owns the system
    this.removeAliasesOf(name);
    this.removeFromPhase(name, entry.phaseId);
    this.metrics.removals++;
    return true;
  }

  /**
   * Silent upsert used by metadata-oriented registries: stores the entry
   * WITHOUT calling initialize() or dispose() and WITHOUT logging. Phase
   * ownership inherits from an existing entry when present, so re-registering
   * (the legacy "merge" pattern) preserves the original phase.
   */
  upsertSystem(
    id: string,
    system: System | RegistrableSystem | object,
    options: { scope?: SystemRegistryScope; phaseId?: string | null } = {},
  ): void {
    if (!id || !system) {
      throw new Error(`Invalid system registration: id=${id}`);
    }
    const scope = options.scope ?? 'kernel';
    const existing = this.systems.get(id);
    const effectivePhaseId = scope === 'phase' ? (options.phaseId ?? existing?.phaseId ?? null) : null;

    const entry: RegisteredSystemEntry = {
      id,
      system: system as RegistrableSystem,
      scope,
      phaseId: effectivePhaseId,
      registeredAt: existing?.registeredAt ?? this.now(),
      sequence: existing?.sequence ?? this.nextSequence++,
    };

    this.systems.set(id, entry);
    if (existing && existing.phaseId !== effectivePhaseId) {
      this.removeFromPhase(id, existing.phaseId);
    }
    if (effectivePhaseId != null) {
      this.addToPhase(effectivePhaseId, id);
    }
    if (!existing) {
      this.metrics.registrations++;
      this.registrationOrder.push(id);
    }
    // C1.1: silent upsert refreshes the contract-store identity mapping.
    this.contracts.recordCapabilities(system as object, id, {});
    this.writeAliases(id, entry);
  }

  /** Atomically swap a system, preserving its original scope and phase. */
  replaceSystem(id: string, newSystem: System | RegistrableSystem | object): void {
    const existing = this.systems.get(id);
    if (!existing) {
      throw new Error(`${this.messagePrefix} Cannot replace "${id}": not registered`);
    }
    this.registerSystem(id, newSystem, {
      scope: existing.scope,
      phaseId: existing.phaseId,
      force: true,
    });
  }

  // ─── Lookup ───────────────────────────────────────────────────────────────

  getSystem<T = unknown>(id: string): T | null {
    return (this.systems.get(id)?.system as T | undefined) ?? null;
  }

  hasSystem(id: string): boolean {
    return this.systems.has(id);
  }

  getScope(id: string): SystemRegistryScope | null {
    return this.systems.get(id)?.scope ?? null;
  }

  getPhaseOwner(systemId: string): string | null {
    return this.systems.get(systemId)?.phaseId ?? null;
  }

  /** Insertion-ordered ids across both scopes. */
  getSystemIds(): string[] {
    return [...this.registrationOrder.filter((id) => this.systems.has(id))];
  }

  /** Insertion-ordered entries across both scopes. */
  listSystems(): RegisteredSystemEntry[] {
    return this.getSystemIds().map((id) => this.systems.get(id)!) as RegisteredSystemEntry[];
  }

  getSystemsByPhase(phaseId: string): Array<System | RegistrableSystem> {
    return [...(this.phaseOwnership.get(phaseId) ?? [])]
      .map((id) => this.systems.get(id))
      .filter((entry): entry is RegisteredSystemEntry => entry != null)
      .map((entry) => entry.system as System);
  }

  /** Read-only snapshot map of phase-owned systems. */
  getPhaseSystems(phaseId: string): ReadonlyMap<string, System | RegistrableSystem> {
    const result = new Map<string, System | RegistrableSystem>();
    for (const id of this.phaseOwnership.get(phaseId) ?? []) {
      const entry = this.systems.get(id);
      if (entry) result.set(id, entry.system as System);
    }
    return result;
  }

  /** Read-only snapshot map of all systems (legacy B surface). */
  getAllSystems(): Map<string, unknown> {
    const result = new Map<string, unknown>();
    for (const entry of this.listSystems()) {
      result.set(entry.id, entry.system as unknown);
    }
    return result;
  }

  // ─── Removal ──────────────────────────────────────────────────────────────

  /** Remove a single system by id, regardless of scope. Disposes it first. */
  removeSystem(id: string): void {
    const entry = this.systems.get(id);
    if (!entry) {
      this.logger.warn(`${this.messagePrefix} System "${id}" not found`);
      return;
    }
    if (entry.aliasOf) {
      // Alias entries never own disposal — the canonical entry disposes the
      // shared instance exactly once.
      this.systems.delete(id);
      this.contracts.remove(id);
      this.logger.debug(`${this.messagePrefix} Removed alias "${id}" (-> "${entry.aliasOf}")`);
      return;
    }
    this.disposeSystemQuietly(entry);
    this.systems.delete(id);
    this.removeAliasesOf(id);
    this.contracts.remove(id);
    this.removeFromPhase(id, entry.phaseId);
    this.metrics.removals++;
    this.logger.debug(`${this.messagePrefix} Removed "${id}"`);
  }

  /** Legacy alias for removeSystem. */
  unregisterSystem(id: string): void {
    this.removeSystem(id);
  }

  /**
   * Remove a system WITHOUT disposing it (metrics + tracking still update).
   * Used by adapters whose caller contract already owns disposal.
   */
  deregisterSystem(id: string): void {
    const entry = this.systems.get(id);
    if (!entry) {
      this.logger.warn(`${this.messagePrefix} System "${id}" not found`);
      return;
    }
    this.systems.delete(id);
    this.contracts.remove(id);
    if (entry.aliasOf) return; // alias removal only
    this.removeAliasesOf(id);
    this.removeFromPhase(id, entry.phaseId);
    this.metrics.removals++;
    this.logger.debug(`${this.messagePrefix} Deregistered "${id}" (no dispose)`);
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

  /** Alias for removePhaseSystems. */
  removePhase(phaseId: string): string[] {
    return this.removePhaseSystems(phaseId);
  }

  /**
   * Dispose systems with scope-aware teardown isolation.
   *
   * Call forms:
   *  - clear(): legacy B contract — full teardown of everything (the B
   *    facade owned an all-phase registry; an explicit bare clear() is the
   *    intentional reset).
   *  - clear('phase'): dispose ONLY phase-scoped systems. Kernel-scoped
   *    singletons survive (teardown isolation invariant).
   *  - clear('kernel'): dispose ONLY kernel-scoped systems (full engine
   *    shutdown scenario).
   *  - clear('all', { confirmFullTeardown: true }): explicit full teardown.
   *    Passing 'all' WITHOUT confirmation throws — a scoping mistake must
   *    never silently flush kernel singletons.
   */  clear(
    scope?: SystemRegistryScope | 'all',
    options?: { confirmFullTeardown?: boolean },
  ): void {
    if (scope === undefined) {
      // Bare legacy call: full teardown (legacy B contract — the facade
      // owned an all-phase registry, so clear() was the intentional reset).
      for (const id of this.getSystemIds()) {
        this.removeSystem(id);
      }
      this.phaseOwnership.clear();
      this.contracts.clear();
      return;
    }

    if (scope === 'all') {
      if (!options?.confirmFullTeardown) {
        throw new Error(
          `${this.messagePrefix} clear("all") requires { confirmFullTeardown: true } — ` +
            `refusing to dispose kernel-scoped singletons without explicit confirmation`,
        );
      }
      for (const id of this.getSystemIds()) {
        this.removeSystem(id);
      }
      this.phaseOwnership.clear();
      this.contracts.clear();
      return;
    }

    const idsInScope = this.getSystemIds().filter((id) => this.systems.get(id)?.scope === scope);
    for (const id of idsInScope) {
      this.removeSystem(id);
    }
    if (scope === 'phase') {
      this.phaseOwnership.clear();
      // NOTE: contracts are cleaned per-id inside removeSystem(); the store
      // is NOT flushed here — kernel-scoped contract entries must survive
      // a phase teardown (teardown isolation invariant).
    }
  }

  /**
   * C1.1: this registry's contract store — the primary store of corridor
   * contract metadata (capabilities, bound contexts). Owned and lifecycle-
   * bound to this registry instance; never global.
   */
  getContractStore(): SystemContractStore {
    return this.contracts;
  }

  // ─── Validation & diagnostics ─────────────────────────────────────────────

  validateNoDuplicates(): boolean {
    // Map keys are unique by construction; retained for API compatibility.
    return true;
  }

  validateAllDisposable(): boolean {
    let allDisposable = true;
    for (const entry of this.systems.values()) {
      if (entry.aliasOf) continue; // aliases share the canonical instance; checked once there
      if (typeof (entry.system as { dispose?: unknown }).dispose !== 'function') {
        this.logger.warn(`${this.messagePrefix} System "${entry.id}" has no dispose() method`);
        allDisposable = false;
      }
    }
    return allDisposable;
  }

  getMetrics(): SystemRegistryMetrics {
    return { ...this.metrics };
  }

  /** Superset diagnostics: legacy B shape (metrics nested) + scope counts. */
  getDiagnostics(): Record<string, unknown> {
    const systemsByPhase: Record<string, number> = {};
    for (const [phaseId, ids] of this.phaseOwnership) {
      systemsByPhase[phaseId] = ids.size;
    }
    const canonical = this.listSystems();
    const kernelCount = canonical.filter((entry) => entry.scope === 'kernel').length;
    const metrics = { ...this.metrics };
    return {
      ...metrics,
      metrics,
      totalSystems: canonical.length,
      systemsByScope: { kernel: kernelCount, phase: canonical.length - kernelCount },
      systemsByPhase,
      registrationOrder: this.getSystemIds(),
    };
  }

  /** Debug output to console (legacy shape). */
  printDiagnostics(): void {
    const diag = this.getDiagnostics();
    getEngineLogger().group('SystemRegistry', `${this.messagePrefix} Diagnostics`);
    getEngineLogger().debug('SystemRegistry', `Total Systems: ${diag.totalSystems}`);
    getEngineLogger().debug('SystemRegistry', 'systemsByPhase', diag.systemsByPhase);
    getEngineLogger().debug('SystemRegistry', 'metrics', diag.metrics);
    getEngineLogger().debug('SystemRegistry', 'Registration Order:', diag.registrationOrder);
    getEngineLogger().groupEnd();
  }

  // ─── Internals ─────────────────────────────────────────────────────────────

  private addToPhase(phaseId: string, id: string): void {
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

  /**
   * Spelling variants of an id: the two vocabularies in use are the bare name
   * (`health`, phase loops) and the `System`-suffixed name (`healthSystem`,
   * corridor manifest), with occasional PascalCase (`HealthSystem`). Every
   * registration writes entries for all variants, so a lookup resolves under
   * any spelling whichever door registered the system.
   */
  private aliasIdsFor(id: string): string[] {
    const SUFFIX = 'System';
    const forms = new Set<string>([id]);
    if (id.endsWith(SUFFIX)) forms.add(id.slice(0, -SUFFIX.length));
    else forms.add(id + SUFFIX);
    for (const form of [...forms]) {
      if (form.length > 0) forms.add(form.charAt(0).toUpperCase() + form.slice(1));
    }
    forms.delete(id);
    forms.delete('');
    return [...forms];
  }

  /**
   * Write (or refresh) spelling-alias entries for a canonical registration.
   *
   * Collision rule: an alias is only written into an EMPTY slot or over this
   * canonical's own previous alias. A slot held by another canonical entry —
   * even for the same instance via the other door — is never clobbered:
   * that door's canonical entry already resolves, and scope/phase ownership
   * stays with whoever registered canonically. Aliases bypass
   * registrationOrder and phase ownership, so listings, counts and
   * removePhase see canonical entries only.
   */
  private writeAliases(canonicalId: string, entry: RegisteredSystemEntry): void {
    for (const aliasId of this.aliasIdsFor(canonicalId)) {
      const existing = this.systems.get(aliasId);
      if (existing && existing.aliasOf !== canonicalId) continue;
      this.systems.set(aliasId, {
        id: aliasId,
        system: entry.system,
        scope: entry.scope,
        phaseId: entry.phaseId,
        registeredAt: entry.registeredAt,
        sequence: entry.sequence,
        aliasOf: canonicalId,
      });
      // Deliberately NO contract-store entry: the store is the canonical
      // identity/metadata surface (counts, admin listings). Aliases resolve
      // through the systems map only and must not inflate it.
    }
  }

  /** Drop every alias entry pointing at a canonical id (no disposal — the canonical owns it). */
  private removeAliasesOf(canonicalId: string): void {
    for (const [id, entry] of [...this.systems.entries()]) {
      if (entry.aliasOf === canonicalId) {
        this.systems.delete(id);
        this.contracts.remove(id);
      }
    }
  }

  private disposeSystemQuietly(entry: RegisteredSystemEntry): void {
    if (entry.aliasOf) return; // aliases never own disposal (see removeSystem)
    try {
      entry.system.dispose?.();
    } catch (error) {
      this.logger.error(`${this.messagePrefix} Error disposing "${entry.id}"`, error);
    }
  }
}

function isDebugSystemsEnabled(): boolean {
  return (globalThis as { DEBUG_SYSTEMS?: boolean }).DEBUG_SYSTEMS === true;
}

/**
 * @deprecated Migration alias (Phase 3B naming finalization).
 * The canonical class is SystemRegistry in this module. Use it directly;
 * this alias exists so pre-merge import paths keep compiling and will be
 * removed once all consumers are repointed.
 */
export const UnifiedSystemRegistry = SystemRegistry;
