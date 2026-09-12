/**
 * client/src/1-kernel/kernel/SystemRegistry.ts
 *
 * BACKWARD-COMPATIBLE FACADE over UnifiedSystemRegistry (Seam 1 of the
 * Strangler Fig migration; audit-approved).
 *
 * Historical role: per-engine "phase-ownership runner" registry. It lives on
 * as a thin facade so the 5 runtime importers and 13 legacy tests keep
 * working unchanged. All storage, ordering, metrics and lifecycle semantics
 * delegate to a UnifiedSystemRegistry instance configured with:
 *   - scope: 'phase' (systems are registered phase-scoped by default)
 *   - messagePrefix: '[SystemRegistry]' (byte-identical console contracts)
 *
 * INSTANCE ISOLATION GUARDRAIL (Phase 2): this facade owns its own
 * UnifiedSystemRegistry instance (created per facade instance, matching the
 * legacy per-engine construction pattern). It does NOT share memory with the
 * core/SystemRegistry module singleton; true instance unification happens in
 * Phase 3 when EngineBootstrapCore wires the runtime container.
 *
 * Preserved legacy semantics:
 *  - registerSystem(id, system, phaseId?, force?): synchronous initialize?.()
 *    with rollback on throw; duplicate warn without force; dispose-old on
 *    force; phaseId optional (unowned systems allowed).
 *  - removePhase(phaseId) disposes only that phase's systems.
 *  - getSystemIds()/getAllSystems() preserve insertion order.
 *  - getDiagnostics(): { totalSystems, systemsByPhase, metrics, registrationOrder }.
 *  - validateNoDuplicates()/validateAllDisposable() checks.
 *  - clear(): disposes everything (legacy B had no scope concept; the facade
 *    opts into the unified registry's full teardown since B-owned systems are
 *    all phase-scoped here by construction).
 */

import {
  UnifiedSystemRegistry,
  type RegistrableSystem,
  type RegisteredSystemEntry,
  type SystemRegistryLogger,
  type SystemRegistryMetrics,
} from './UnifiedSystemRegistry';
import { System } from '../core/types';

/** Diagnostics shape pinned by legacy consumers (EngineBootstrapper, SystemsPanel). */
export interface SystemRegistryDiagnostics {
  totalSystems: number;
  systemsByPhase: Record<string, number>;
  metrics: SystemRegistryMetrics;
  registrationOrder: string[];
}

const legacyLogger: SystemRegistryLogger = {
  debug: (msg) => console.log(msg),
  info: (msg) => console.info(msg),
  warn: (msg) => console.warn(msg),
  error: (msg, err) => {
    if (err !== undefined) console.error(msg, err);
    else console.error(msg);
  },
};

export class SystemRegistry {
  private readonly unified: UnifiedSystemRegistry;

  constructor(options: { now?: () => number; logger?: SystemRegistryLogger; unified?: UnifiedSystemRegistry } = {}) {
    this.unified =
      options.unified ??
      new UnifiedSystemRegistry({
        now: options.now,
        logger: options.logger ?? legacyLogger,
        messagePrefix: '[SystemRegistry]',
      });
  }

  /** Escape hatch for Phase 3 container wiring. */
  getUnifiedRegistry(): UnifiedSystemRegistry {
    return this.unified;
  }

  /**
   * Register a new system or replace existing (legacy signature).
   *
   * Legacy contract: initialize?.() runs synchronously; a throw rolls back
   * the registration and rethrows. Duplicate ids warn unless force=true,
   * which disposes the old system first.
   */
  registerSystem(id: string, system: System | RegistrableSystem | object, phaseId?: string | null, force = false): void {
    this.unified.registerSystem(id, system as RegistrableSystem, {
      scope: 'phase',
      phaseId: phaseId ?? null,
      force,
      allowUnownedPhase: true,
    });
  }

  /** Swap a system atomically, preserving its phase ownership. */
  replaceSystem(id: string, newSystem: System | RegistrableSystem): void {
    const phaseId = this.getPhaseOwner(id);
    if (phaseId == null && !this.unified.hasSystem(id)) {
      // Legacy threw implicitly via registerSystem's force path on missing id;
      // unified replaceSystem throws an explicit error. Either way it throws.
      this.unified.replaceSystem(id, newSystem as RegistrableSystem);
      return;
    }
    this.unified.replaceSystem(id, newSystem as RegistrableSystem);
  }

  /** Remove a system permanently; disposes and removes from registry. */
  removeSystem(id: string): void {
    this.unified.removeSystem(id);
  }

  /** Legacy alias for removeSystem. */
  unregisterSystem(id: string): void {
    this.removeSystem(id);
  }

  getSystem<T = unknown>(id: string): T | null {
    return this.unified.getSystem<T>(id);
  }

  hasSystem(id: string): boolean {
    return this.unified.hasSystem(id);
  }

  /** Read-only snapshot map (legacy returned a fresh Map copy). */
  getAllSystems(): ReadonlyMap<string, System | RegistrableSystem> {
    const result = new Map<string, System | RegistrableSystem>();
    for (const entry of this.unified.listSystems()) {
      result.set(entry.id, entry.system as System);
    }
    return result;
  }

  getSystemIds(): string[] {
    return this.unified.getSystemIds();
  }

  getSystemsByPhase(phaseId: string): Array<System | RegistrableSystem> {
    return this.unified.getSystemsByPhase(phaseId) as Array<System>;
  }

  getPhaseOwner(systemId: string): string | null {
    return this.unified.getPhaseOwner(systemId);
  }

  /** Remove all systems from a specific phase (hot reload). Returns removed ids. */
  removePhase(phaseId: string): string[] {
    return this.unified.removePhase(phaseId);
  }

  /** Legacy alias. */
  removePhaseSystems(phaseId: string): string[] {
    return this.unified.removePhaseSystems(phaseId);
  }

  validateNoDuplicates(): boolean {
    return this.unified.validateNoDuplicates();
  }

  validateAllDisposable(): boolean {
    return this.unified.validateAllDisposable();
  }

  getMetrics(): SystemRegistryMetrics {
    return this.unified.getMetrics();
  }

  getDiagnostics(): SystemRegistryDiagnostics {
    const diag = this.unified.getDiagnostics();
    return {
      totalSystems: diag.totalSystems,
      systemsByPhase: diag.systemsByPhase,
      metrics: { registrations: diag.registrations, replacements: diag.replacements, removals: diag.removals },
      registrationOrder: diag.registrationOrder,
    };
  }

  /** Debug output to console (legacy shape). */
  printDiagnostics(): void {
    const diag = this.getDiagnostics();
    console.group(`[SystemRegistry] Diagnostics`);
    console.log(`Total Systems: ${diag.totalSystems}`);
    console.table(diag.systemsByPhase);
    console.table(diag.metrics);
    console.log(`Registration Order:`, diag.registrationOrder);
    console.groupEnd();
  }

  /**
   * Clear all systems (legacy reset/testing). The facade owns an
   * all-phase-scoped registry, so full teardown is the faithful equivalent.
   */
  clear(): void {
    this.unified.clear('all', { confirmFullTeardown: true });
  }
}

export type { RegistrableSystem, RegisteredSystemEntry };
