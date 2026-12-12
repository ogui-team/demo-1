import {
  deriveSystemCapabilities,
  deriveSystemDebugState,
  enforceSystemDisposeContract,
  ensureEngineSystemContract,
  type SystemCapabilities,
} from './SystemContract';
import {
  SystemRegistry as KernelSystemRegistry,
  type SystemRegistryLogger,
} from '../kernel/SystemRegistry';

export type SystemStatus = 'active' | 'disabled' | 'error';

export type DebugControlType = 'boolean' | 'number' | 'string' | 'readonly' | 'action';

export interface SystemDebugProperty {
  key: string;
  label?: string;
  type: DebugControlType;
  min?: number;
  max?: number;
  step?: number;
  description?: string;
  get?: (system: unknown, entry: RegisteredSystem) => unknown;
  set?: (system: unknown, value: unknown, entry: RegisteredSystem) => void;
  action?: (system: unknown, entry: RegisteredSystem) => void;
}

export interface SystemDebugMetadata {
  displayName?: string;
  category?: string;
  order?: number;
  properties?: SystemDebugProperty[];
  getState?: (system: unknown, entry: RegisteredSystem) => Record<string, unknown>;
  getCapabilities?: (system: unknown, entry: RegisteredSystem) => SystemCapabilities;
}

export interface RegisteredSystem {
  name: string;
  system: unknown;
  status: SystemStatus;
  registeredAt: number;
  lastUpdateAt: number;
  updateCount: number;
  lastError: string | null;
  metadata: SystemDebugMetadata;
}

/**
 * Module-scoped observability envelope layered over the canonical registry.
 *
 * SEAM 2 of the Strangler Fig migration (audit-approved): raw storage
 * (id -> system) delegates to a module-scoped kernel SystemRegistry
 * instance using kernel scope, while THIS module keeps the status/
 * metadata/metrics envelope that consumers (CorridorOrchestrator,
 * EngineController, SystemWatchdog, debug UIs) observe.
 *
 * PHASE 3 RUNTIME WIRING: bindRuntimeRegistry(container) re-points storage
 * to the engine's runtime container (EngineBootstrapCore's single kernel
 * SystemRegistry), migrating any fallback-registered entries into it so
 * early corridor registrations are never lost. The fallback instance is
 * retained so standalone unit tests that access this module directly
 * (without a bootstrapped engine) never hit uninitialized state.
 * unbindRuntimeRegistry()/resetKernelRegistry() restore the fallback during
 * engine teardown / test cleanup to prevent cross-test leaks.
 *
 * Delegation contract preserved byte-for-byte:
 *  - register(): corridor contract enforcement first (unchanged), then
 *    silent storage upsert that NEVER calls initialize()/dispose() and
 *    preserves status/registeredAt/metadata merges on re-register.
 *  - No unregister API existed before and none is added (C never removed).
 */
class SystemRegistry {
  private storage: KernelSystemRegistry;
  private readonly fallbackStorage: KernelSystemRegistry;
  private readonly envelope = new Map<string, RegisteredSystem>();

  constructor(options: { now?: (() => number) | undefined; logger?: SystemRegistryLogger } = {}) {
    this.fallbackStorage = new KernelSystemRegistry({
      now: options.now,
      logger: options.logger ?? { debug() {}, info() {}, warn() {}, error() {} },
      messagePrefix: '[SystemRegistry]',
    });
    this.storage = this.fallbackStorage;
  }

  /**
   * PHASE 3: point storage at the engine runtime container. Entries already
   * registered on the fallback instance are migrated (upserted, no lifecycle
   * side-effects) so systems registered before bootstrap survive.
   */
  bindRuntimeRegistry(container: KernelSystemRegistry): void {
    if (container === this.storage) return;
    for (const entry of this.storage.listSystems()) {
      container.upsertSystem(entry.id, entry.system, { scope: 'kernel' });
    }
    this.storage = container;
  }

  /**
   * PHASE 3: detach the runtime container and restore the internal fallback
   * instance. Registered systems are NOT disposed here — teardown ordering is
   * owned by the engine lifecycle (the container itself is disposed by its
   * owner); this only restores module state so a subsequent test/bootstrap
   * starts clean.
   */
  unbindRuntimeRegistry(): void {
    this.storage = this.fallbackStorage;
  }

  /** @deprecated Use unbindRuntimeRegistry() (alias retained for teardown naming). */
  resetKernelRegistry(): void {
    this.unbindRuntimeRegistry();
  }

  /** True when bound to the engine runtime container (diagnostics/testing). */
  isRuntimeRegistryBound(): boolean {
    return this.storage !== this.fallbackStorage;
  }

  register(name: string, system: unknown, metadata: SystemDebugMetadata = {}): void {
    ensureEngineSystemContract(system, name);
    enforceSystemDisposeContract(system, name);
    const existing = this.envelope.get(name);
    // Silent storage upsert: kernel scope, no lifecycle side-effects.
    this.storage.upsertSystem(name, system as { initialize?(): void; dispose?(): void }, { scope: 'kernel' });
    this.envelope.set(name, {
      name,
      system,
      status: existing?.status ?? 'active',
      registeredAt: existing?.registeredAt ?? Engine.time.now(),
      lastUpdateAt: existing?.lastUpdateAt ?? 0,
      updateCount: existing?.updateCount ?? 0,
      lastError: existing?.lastError ?? null,
      metadata: { ...(existing?.metadata ?? {}), ...metadata },
    });
  }

  updateMetadata(name: string, metadata: SystemDebugMetadata): void {
    const existing = this.envelope.get(name);
    if (!existing) return;
    existing.metadata = { ...existing.metadata, ...metadata };
  }

  get<T = unknown>(name: string): T | null {
    return this.storage.getSystem<T>(name);
  }

  list(): RegisteredSystem[] {
    // Insertion order via the unified registry; envelope data joined in.
    return this.storage
      .getSystemIds()
      .map((name) => this.envelope.get(name))
      .filter((entry): entry is RegisteredSystem => entry != null);
  }

  markUpdated(name: string): void {
    const entry = this.envelope.get(name);
    if (!entry) return;
    entry.lastUpdateAt = Engine.time.now();
    entry.updateCount += 1;
    entry.status = 'active';
    entry.lastError = null;
  }

  markError(name: string, error: unknown): void {
    const entry = this.envelope.get(name);
    if (!entry) return;
    entry.status = 'error';
    entry.lastError = error instanceof Error ? error.message : String(error);
  }

  disable(name: string, reason?: string): void {
    const entry = this.envelope.get(name);
    if (!entry) return;
    entry.status = 'disabled';
    if (reason) entry.lastError = reason;

    const candidate = entry.system as { disable?: () => void };
    candidate.disable?.();
  }

  getActiveSystemNames(): string[] {
    return this.list()
      .filter((entry) => {
        if (entry.status !== 'active') return false;
        const candidate = entry.system as { isEnabled?: () => boolean; isVisible?: () => boolean };
        if (typeof candidate.isEnabled === 'function') {
          return candidate.isEnabled();
        }
        if (typeof candidate.isVisible === 'function') {
          return candidate.isVisible();
        }
        return true;
      })
      .map((entry) => entry.name)
      .sort();
  }

  getStateSnapshot(name: string): Record<string, unknown> {
    const entry = this.envelope.get(name);
    if (!entry) return {};

    if (typeof entry.metadata.getState === 'function') {
      return entry.metadata.getState(entry.system, entry);
    }

    const candidate = entry.system as {
      getDiagnostics?: () => Record<string, unknown>;
      getDebugStats?: () => Record<string, unknown>;
      getProtocolDiagnostics?: () => Record<string, unknown>;
      isEnabled?: () => boolean;
      isVisible?: () => boolean;
    };
    const snapshot: Record<string, unknown> = {
      status: entry.status,
      updateCount: entry.updateCount,
      lastUpdateAt: entry.lastUpdateAt,
      lastError: entry.lastError,
      systemId: name,
      capabilities: this.getCapabilitiesSnapshot(name),
    };

    const debugState = deriveSystemDebugState(entry.system);
    if (Object.keys(debugState).length > 0) {
      snapshot.debugState = debugState;
    }

    if (typeof candidate.getDiagnostics === 'function') {
      Object.assign(snapshot, candidate.getDiagnostics());
    }
    if (typeof candidate.getDebugStats === 'function') {
      Object.assign(snapshot, candidate.getDebugStats());
    }
    if (typeof candidate.getProtocolDiagnostics === 'function') {
      snapshot.protocol = candidate.getProtocolDiagnostics();
    }
    if (typeof candidate.isEnabled === 'function') {
      snapshot.enabled = candidate.isEnabled();
    }
    if (typeof candidate.isVisible === 'function') {
      snapshot.visible = candidate.isVisible();
    }

    return snapshot;
  }

  getCapabilitiesSnapshot(name: string): SystemCapabilities {
    const entry = this.envelope.get(name);
    if (!entry) {
      return {
        usesEventBus: false,
        usesReplication: false,
        exposesDebug: false,
        deterministic: true,
        usesSystemContext: false,
        usesNetworkFacade: false,
      };
    }

    if (typeof entry.metadata.getCapabilities === 'function') {
      return entry.metadata.getCapabilities(entry.system, entry);
    }

    return deriveSystemCapabilities(entry.system);
  }

  getProperties(name: string): SystemDebugProperty[] {
    return [...(this.envelope.get(name)?.metadata.properties ?? [])];
  }

  readProperty(name: string, propertyKey: string): unknown {
    const entry = this.envelope.get(name);
    if (!entry) return undefined;
    const descriptor = entry.metadata.properties?.find((property) => property.key === propertyKey);
    if (!descriptor) return undefined;
    if (typeof descriptor.get === 'function') {
      return descriptor.get(entry.system, entry);
    }
    return (entry.system as Record<string, unknown>)[propertyKey];
  }

  writeProperty(name: string, propertyKey: string, value: unknown): void {
    const entry = this.envelope.get(name);
    if (!entry) return;
    const descriptor = entry.metadata.properties?.find((property) => property.key === propertyKey);
    if (!descriptor) return;
    if (descriptor.type === 'action') {
      descriptor.action?.(entry.system, entry);
      return;
    }
    if (typeof descriptor.set === 'function') {
      descriptor.set(entry.system, value, entry);
      return;
    }
    (entry.system as Record<string, unknown>)[propertyKey] = value;
  }
}

const registry = new SystemRegistry();

export function registerSystem(name: string, system: unknown, metadata: SystemDebugMetadata = {}): void {
  registry.register(name, system, metadata);
}

export function registerSystemMetadata(name: string, metadata: SystemDebugMetadata): void {
  registry.updateMetadata(name, metadata);
}

export function getSystem<T = unknown>(name: string): T | null {
  return registry.get<T>(name);
}

export function listSystems(): RegisteredSystem[] {
  return registry.list();
}

export function markSystemUpdated(name: string): void {
  registry.markUpdated(name);
}

export function markSystemError(name: string, error: unknown): void {
  registry.markError(name, error);
}

export function disableSystem(name: string, reason?: string): void {
  registry.disable(name, reason);
}

export function getActiveSystemNames(): string[] {
  return registry.getActiveSystemNames();
}

export function getSystemStateSnapshot(name: string): Record<string, unknown> {
  return registry.getStateSnapshot(name);
}

export function getSystemCapabilitiesSnapshot(name: string): SystemCapabilities {
  return registry.getCapabilitiesSnapshot(name);
}

export function getSystemDebugProperties(name: string): SystemDebugProperty[] {
  return registry.getProperties(name);
}

export function getSystemDebugValue(name: string, propertyKey: string): unknown {
  return registry.readProperty(name, propertyKey);
}

export function setSystemDebugValue(name: string, propertyKey: string, value: unknown): void {
  registry.writeProperty(name, propertyKey, value);
}

/**
 * PHASE 3 runtime wiring: point the module registry's storage at the
 * engine's runtime container (single kernel SystemRegistry). Migrates
 * fallback-registered entries into it. See class docs.
 */
export function bindRuntimeRegistry(container: KernelSystemRegistry): void {
  registry.bindRuntimeRegistry(container);
}

/**
 * PHASE 3 teardown: restore the internal fallback storage. Invoke during
 * engine teardown / test cleanup to prevent cross-test state leaks.
 * Does NOT dispose systems (container teardown owns lifecycle ordering).
 */
export function unbindRuntimeRegistry(): void {
  registry.unbindRuntimeRegistry();
}

/** @deprecated Alias for unbindRuntimeRegistry(). */
export function resetKernelRegistry(): void {
  registry.unbindRuntimeRegistry();
}

/** Diagnostics/testing: true when the module registry is bound to a runtime container. */
export function isRuntimeRegistryBound(): boolean {
  return registry.isRuntimeRegistryBound();
}
