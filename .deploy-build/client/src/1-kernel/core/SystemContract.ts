import type { EventBus } from './EventBus';
import type { GameEvents } from './types';
import type { EntityManager } from './EntityManager';

/**
 * SYSTEM CONTRACT — canonical implementation (formerly SystemHealthCorridor).
 *
 * Final home of the corridor rewrite (Phases C0-C4, audit-approved). The
 * historical SystemHealthCorridor.ts survives as a @deprecated re-export
 * shim of this module; new imports should target SystemContract.
 *
 * Architecture summary of the rewrite:
 *  - C0: structural facade seams (no `any`), hybrid GameplayCommand typing
 *  - C1.1: registry-owned SystemContractStore (dual-track binding with the
 *    legacy CONTEXT_SYMBOL fallback; proxy-transparent identity lookups)
 *  - C2: injectable IEngineLogger (silent default), explicit bootstrap
 *    lifecycle flags (no globalThis sniffing, no module-level warning state)
 *  - C3: SystemContext assembly consolidated in EngineBootstrapCore's
 *    createSystemContext() (this module provides the facade primitives)
 *
 * PHASE C0 — STRUCTURAL FACADE SEAMS.
 *
 * The legacy `*Like = any` aliases are replaced below by minimal structural
 * interfaces mirroring the REAL public methods of the implementing classes:
 *   - NetworkManager        (3-network/network/NetworkManager.ts)
 *   - NetworkSyncSystem     (3-network/network/NetworkSyncSystemImplCore.ts)
 *   - ReplicationSystem     (3-network/network/ReplicationSystem.ts)
 *   - MultiplayerClient     (3-network/network/MultiplayerClient.ts)
 *   - ResourceManager       (2-systems/gameplay/systems/assets/ResourceManager.ts)
 *
 * C0 constraints (per directive): type declarations ONLY — no function-body
 * changes, no new parameters, no runtime modifications to command structures.
 * The interfaces are intentionally NARROW (only what the corridor calls) so
 * they cannot over-constrain the implementing classes; the classes satisfy
 * them structurally without knowing about them.
 *
 * GameplayCommand stays a hybrid shape: an OPTIONAL `kind` discriminator is
 * introduced, but existing duck-typed producers continue to compile; the
 * corridor's own type guards (isInputCommand / isAbilityCommand) remain the
 * routing authority. A hard discriminated union is deliberately NOT enforced
 * while producers still emit ad-hoc payloads (C0 premise: zero call-site
 * breakage).
 */

/** Snapshot shape flowing through the network facade (structural mirror of NetworkSnapshot). */
interface NetworkSnapshotLike {
  tick: number;
  timestamp: number;
  ackInputSeq: number;
  entities: Array<{
    entityId: string;
    tick: number;
    transform?: {
      position: { x: number; y: number; z: number };
      rotation?: { x: number; y: number; z: number };
      scale?: { x: number; y: number; z: number };
    };
    velocity?: { x: number; y: number; z: number };
    replicated?: Record<string, unknown>;
  }>;
}

/** Structural seam of NetworkManager — only methods the corridor invokes. */
interface NetworkManagerFacade {
  sendInputCommand(command: {
    playerId: string;
    seq: number;
    tick: number;
    timestamp: number;
    input: Record<string, unknown>;
  }): void;
  sendAbilityRequest(request: {
    playerId: string;
    abilityId: string;
    timestamp: number;
    payload?: Record<string, unknown>;
  }): void;
  onSnapshot(callback: (snapshot: NetworkSnapshotLike) => void): () => void;
}

/** Structural seam of NetworkSyncSystem — diagnostics surface only. */
interface NetworkSyncSystemFacade {
  getDiagnostics(): Record<string, unknown>;
  update?(dt: number): void;
}

/** Structural seam of ReplicationSystem — snapshot apply/read surface. */
interface ReplicationSystemFacade {
  getSnapshot(entityId: string): Record<string, unknown> | undefined;
  applySnapshot(snapshot: unknown): boolean;
  applySnapshots(snapshots: unknown[]): string[];
  getDiagnostics(): Record<string, unknown>;
}

/** Structural seam of MultiplayerClient — gameplay command transport + debug stats. */
interface MultiplayerClientFacade {
  sendGameplayCommand(command: string, data: Record<string, unknown>): void;
  /**
   * Debug-stats surface. Deliberately untyped (`object | null`) so concrete
   * interfaces without index signatures (MultiplayerDebugStats) remain
   * assignable; consumers narrow via their own structural casts, which is
   * the corridor's established convention.
   */
  getDebugStats?(): object | null;
}

/** Structural seam of ResourceManager — capability metadata only for now. */
interface ResourceManagerFacade {
  registerResource?(descriptor: { id: string; url: string; kind: string; unloadDelayMs?: number }): void;
  acquire?(id: string): Promise<unknown>;
}

/**
 * Facade aliases — kept under their historical `*Like` names so existing
 * signatures inside this module (and any external `type` re-exports) stay
 * source-compatible. The classes satisfy these interfaces structurally;
 * `null` members model the corridor's optional-dependency reality.
 */
type NetworkSnapshot = NetworkSnapshotLike;
type NetworkManagerLike = NetworkManagerFacade | null;
type NetworkSyncSystemLike = NetworkSyncSystemFacade | null;
type ReplicationSystemLike = ReplicationSystemFacade | null;
type MultiplayerClientLike = MultiplayerClientFacade | null;
type ResourceManagerLike = ResourceManagerFacade | null;

export interface EngineEvent<K extends keyof GameEvents = keyof GameEvents> {
  type: K;
  payload: GameEvents[K];
}

export interface SystemCapabilities {
  usesEventBus: boolean;
  usesReplication: boolean;
  exposesDebug: boolean;
  hasDebugIntegration?: boolean;
  deterministic: boolean;
  usesSystemContext?: boolean;
  usesNetworkFacade?: boolean;
}

export interface SystemContextSystems {
  [name: string]: unknown;
}

export interface GameplayCommand {
  /**
   * Optional command discriminator (hybrid typing — PROBED IN C4, KEPT).
   *
   * The C4 hard-union probe (kind required, three narrowed variants)
   * compiled with errors at real call-sites: WeaponSystem.ts emits
   * `{ type, payload, timestamp }` without a kind, and AbilitySystem.ts
   * types playerId as optional — duck-typed producers still exist. Per
   * the C4 directive, breaking changes are NOT acceptable, so the hybrid
   * shape stays: `kind` remains optional, and the corridor's structural
   * guards (isInputCommand / isAbilityCommand) remain the routing
   * authority. Re-probe after the gameplay producers migrate.
   */
  kind?: 'input' | 'ability' | 'gameplay';
  type: string;
  payload?: Record<string, unknown>;
  playerId?: string;
  seq?: number;
  tick?: number;
  timestamp?: number;
  input?: Record<string, unknown>;
  abilityId?: string;
}

export interface NetworkFacade {
  sendCommand(cmd: GameplayCommand): void;
  getSnapshot(): NetworkSnapshot | null;
  onSnapshot(cb: (snapshot: NetworkSnapshot) => void): () => void;
  getClient(): MultiplayerClientLike | null;
  getSync(): NetworkSyncSystemLike | null;
  attachClient(client: MultiplayerClientLike | null): void;
}

export interface ReplicationFacade {
  getSnapshot(entityId: string): Record<string, unknown> | undefined;
  applySnapshot(snapshot: any): boolean;
  applySnapshots(snapshots: any[]): string[];
  getDiagnostics(): Record<string, unknown>;
  getSystem(): ReplicationSystemLike | null;
}

export interface SystemContext {
  eventBus: EventBus<GameEvents>;
  entityManager: EntityManager | null;
  network: NetworkFacade;
  replication: ReplicationFacade;
  resources: ResourceManagerLike | null;
  systems: SystemContextSystems;
  resolveSystem?: <T = unknown>(name: string) => T | null;
}

export interface EngineSystem {
  id: string;
  init?(ctx: SystemContext): void;
  update?(dt: number): void;
  dispose?(): void;
  onEvent?(event: EngineEvent): void;
  getDebugState?(): Record<string, unknown>;
  getCapabilities?(): SystemCapabilities;
}

const SYSTEM_CONTEXT_KEY = Symbol('engine.systemContext');
const SYSTEM_CAPABILITIES_KEY = Symbol('engine.systemCapabilities');
const SYSTEM_ID_KEY = Symbol('engine.systemId');

/**
 * PHASE C1.1 — unwrap marker for proxy transparency.
 *
 * markCorridorProxy stamps this non-enumerable symbol on every first-party
 * proxy it marks; SystemContractStore unwraps it during identity lookups so
 * store.get(proxy) resolves to the proxy's root target. External proxies
 * (user-land Proxy around a system) are NOT unwrapped — only first-party
 * corridor proxies participate. Module-internal by design: markCorridorProxy
 * is the public API for stamping, nothing else needs the symbol.
 */
const CORRIDOR_UNWRAP_KEY = Symbol('engine.corridorUnwrap');

/**
 * PHASE C1.1 — SystemContractStore.
 *
 * Registry-owned contract metadata store (audit-approved corridor rewrite).
 * Ownership rules (per directive):
 *   - NO global/module-level store instance. Exactly one store per
 *     SystemRegistry instance; the registry constructs, owns, and empties it
 *     (registry dispose/clear wipes contract entries completely).
 *   - Dual-track binding: the CONTEXT_SYMBOL stamp on the system object
 *     remains readable AND keeps being written during binding, so legacy
 *     call-sites that read system[CONTEXT_SYMBOL] directly never break.
 *     The store is the PRIMARY source; the symbol is the FALLBACK.
 *
 * Structure:
 *   - entries: Map<SystemId, ContractEntry> — ordered iteration for
 *     snapshots, serialization, capability audits (WeakMap alone cannot be
 *     traversed).
 *   - identity: WeakMap<object, SystemId> — object-identity lookup
 *     (proxy-transparent via unwrapTarget).
 *
 * Lifecycle: re-registration with a new instance for the same id replaces
 * the identity mapping; orphaned bindings are dropped with the old entry so
 * facades can never point at dead context state after hot reload.
 */
export interface ContractEntry {
  id: string;
  system: object;
  context: SystemContext | null;
  capabilities: Partial<SystemCapabilities>;
  boundAt: number;
}

export class SystemContractStore {
  private readonly entries = new Map<string, ContractEntry>();
  private readonly identity = new WeakMap<object, string>();

  /** Register/refresh a contract entry. Re-binding replaces prior state. */
  bind(system: object, id: string, context: SystemContext | null, capabilities: Partial<SystemCapabilities>, now: () => number): void {
    const existing = this.entries.get(id);
    if (existing && existing.system !== system) {
      // Re-registration with a NEW instance: drop the orphaned identity
      // mapping so lookups never resolve to the dead object.
      this.identity.delete(existing.system);
    }
    const entry: ContractEntry = {
      id,
      system,
      context,
      capabilities: { ...capabilities },
      boundAt: existing?.boundAt ?? now(),
    };
    this.entries.set(id, entry);
    this.identity.set(system, id);
  }

  /** Record capability metadata without a context (ensure-contract track). */
  recordCapabilities(system: object, id: string, capabilities: Partial<SystemCapabilities>): void {
    const entry = this.entries.get(id);
    if (entry && entry.system === system) {
      entry.capabilities = { ...entry.capabilities, ...capabilities };
      return;
    }
    this.entries.set(id, {
      id,
      system,
      context: entry?.context ?? null,
      capabilities: { ...capabilities },
      boundAt: entry?.boundAt ?? 0,
    });
    this.identity.set(system, id);
  }

  /**
   * Identity-first lookup: resolves proxies created by
   * createSystemAccessProxy to their root target, then falls back to the
   * dual-track CONTEXT_SYMBOL stamp on the object itself.
   */
  get(system: object): ContractEntry | null {
    const target = unwrapTarget(system);
    const id = this.identity.get(target) ?? this.identity.get(system);
    if (id != null) {
      const entry = this.entries.get(id);
      if (entry && (entry.system === target || entry.system === system)) {
        return entry;
      }
    }
    // Dual-track fallback: legacy symbol stamp (still written at bind time).
    const context = (system as MutableSystemShape)[SYSTEM_CONTEXT_KEY] ?? null;
    if (context == null) return null;
    const symbolId = (system as MutableSystemShape)[SYSTEM_ID_KEY];
    if (typeof symbolId !== 'string') return null;
    return {
      id: symbolId,
      system,
      context,
      capabilities: (system as MutableSystemShape)[SYSTEM_CAPABILITIES_KEY] ?? {},
      boundAt: 0,
    };
  }

  /** Ordered iteration surface (WeakMap cannot be traversed). */
  list(): ContractEntry[] {
    return [...this.entries.values()];
  }

  get size(): number {
    return this.entries.size;
  }

  /** Remove the contract entry for an id (registry removal paths). */
  remove(id: string): void {
    this.entries.delete(id);
  }

  /** Full teardown — invoked by registry dispose()/clear(). */
  clear(): void {
    this.entries.clear();
  }
}

/** Resolve a first-party corridor proxy to its root target (no-op otherwise). */
function unwrapTarget(system: object): object {
  let current = system as { [CORRIDOR_UNWRAP_KEY]?: object } | object;
  // Depth-bounded unwrap chain (proxies wrapping proxies).
  for (let depth = 0; depth < 8; depth += 1) {
    const marker = (current as { [CORRIDOR_UNWRAP_KEY]?: object })[CORRIDOR_UNWRAP_KEY];
    if (marker == null) return current;
    current = marker;
  }
  return current;
}

interface MutableSystemShape extends Partial<EngineSystem> {
  destroy?: () => void;
  disable?: () => void;
  isEnabled?: () => boolean;
  isVisible?: () => boolean;
  getDiagnostics?: () => Record<string, unknown>;
  getDebugStats?: () => Record<string, unknown>;
  getProtocolDiagnostics?: () => Record<string, unknown>;
  setSystemContext?: (ctx: SystemContext) => void;
  [SYSTEM_CONTEXT_KEY]?: SystemContext;
  [SYSTEM_CAPABILITIES_KEY]?: Partial<SystemCapabilities>;
  [SYSTEM_ID_KEY]?: string;
  [key: string]: unknown;
}

/**
 * PHASE C2 — INJECTABLE LOGGER (audit-approved corridor rewrite, step 3).
 *
 * Minimal logger seam. Default: silent No-Op (tests and production hot
 * paths must be free of console spam). The engine's bootstrap wires a real
 * implementation; the corridor itself never touches console directly.
 */
export interface IEngineLogger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string, error?: unknown): void;
  group?(label: string): void;
  groupEnd?(): void;
}

export const NULL_ENGINE_LOGGER: IEngineLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

/** Module-level logger slot; silent by default (C2 directive). */
let corridorLogger: IEngineLogger = NULL_ENGINE_LOGGER;

/** Replace the corridor logger (engine bootstrap / tests). */
export function setCorridorLogger(logger: IEngineLogger | null): void {
  corridorLogger = logger ?? NULL_ENGINE_LOGGER;
}

/** Read the corridor logger (tests). */
export function getCorridorLogger(): IEngineLogger {
  return corridorLogger;
}

/**
 * PHASE C2 — EXPLICIT BOOTSTRAP LIFECYCLE FLAG.
 *
 * Replaces globalThis.__bootstrapState sniffing. The corridor no longer
 * reads ANY global scope: the boot sequence (phase6CoordinatorWiring)
 * invokes markBootstrapComplete() when corridor registration has finished,
 * and resetCorridorBootstrapState() at teardown. Warn-on-miss heuristics
 * key off this flag instead of guessing from global side effects.
 * The window.__bootstrapState debug payload itself remains owned by the
 * runtime layer (DebugMenu / hot reload read it); the corridor never
 * touches it again.
 */
let corridorBootstrapComplete = false;

/** Called by the boot sequence when corridor system registration is done. */
export function markBootstrapComplete(): void {
  corridorBootstrapComplete = true;
}

/** Called at engine teardown / test cleanup to restore initial corridor state. */
export function resetCorridorBootstrapState(): void {
  corridorBootstrapComplete = false;
}

function hasCompletedBootstrapRegistration(): boolean {
  return corridorBootstrapComplete;
}

export function ensureEngineSystemContract(
  system: unknown,
  id: string,
  capabilities?: Partial<SystemCapabilities>,
  store?: SystemContractStore,
): void {
  if (!isObject(system)) return;
  const candidate = system as MutableSystemShape;

  candidate[SYSTEM_ID_KEY] = candidate[SYSTEM_ID_KEY] ?? id;
  const mergedCapabilities =
    typeof capabilities === 'object'
      ? {
          ...(candidate[SYSTEM_CAPABILITIES_KEY] ?? {}),
          ...capabilities,
        }
      : (candidate[SYSTEM_CAPABILITIES_KEY] ?? {});
  if (typeof capabilities === 'object') {
    candidate[SYSTEM_CAPABILITIES_KEY] = mergedCapabilities;
  }

  // Store track (primary) when the owning registry passed its store.
  if (store) {
    store.recordCapabilities(system, id, mergedCapabilities);
  }

  if (typeof candidate.id !== 'string') {
    Object.defineProperty(candidate, 'id', {
      value: id,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  }

  if (typeof candidate.getCapabilities !== 'function') {
    Object.defineProperty(candidate, 'getCapabilities', {
      value: () => deriveSystemCapabilities(candidate),
      writable: true,
      configurable: true,
    });
  }

  if (typeof candidate.getDebugState !== 'function') {
    Object.defineProperty(candidate, 'getDebugState', {
      value: () => deriveSystemDebugState(candidate),
      writable: true,
      configurable: true,
    });
  }

  if (typeof candidate.dispose !== 'function') {
    Object.defineProperty(candidate, 'dispose', {
      value: () => {
        if (typeof candidate.destroy === 'function') {
          candidate.destroy();
          return;
        }
        if (typeof candidate.disable === 'function') {
          candidate.disable();
        }
      },
      writable: true,
      configurable: true,
    });
  }
}

export function bindSystemContext(
  system: unknown,
  id: string,
  ctx: SystemContext,
  capabilities?: Partial<SystemCapabilities>,
  store?: SystemContractStore,
): void {
  ensureEngineSystemContract(system, id, capabilities, store);
  if (!isObject(system)) return;

  const candidate = system as MutableSystemShape;
  // Dual-track: symbol stamp STAYS written (fallback for unmigrated
  // call-sites) and the registry-owned store records the primary entry.
  candidate[SYSTEM_CONTEXT_KEY] = ctx;
  const mergedCapabilities = {
    ...(candidate[SYSTEM_CAPABILITIES_KEY] ?? {}),
    ...capabilities,
    usesSystemContext: true,
  };
  candidate[SYSTEM_CAPABILITIES_KEY] = mergedCapabilities;

  if (store) {
    store.bind(system, id, ctx, mergedCapabilities, Date.now);
  }

  if (typeof candidate.setSystemContext === 'function') {
    candidate.setSystemContext(ctx);
  }

  if (typeof candidate.getCapabilities === 'function') {
    const declared = candidate.getCapabilities();
    if (declared.usesSystemContext === false) {
      corridorLogger.warn(`[Corridor] ${id} reported usesSystemContext=false after context binding`);
    }
    if (declared.usesNetworkFacade && !ctx.network.getClient() && !ctx.network.getSync()) {
      corridorLogger.warn(`[Corridor] ${id} declared NetworkFacade usage but no client/sync transport is available yet`);
    }
  }
}

export function getBoundSystemContext(system: unknown, store?: SystemContractStore): SystemContext | null {
  if (!isObject(system)) return null;
  // Store track (primary): identity lookup with proxy transparency.
  if (store) {
    const entry = store.get(system);
    if (entry?.context != null) {
      return entry.context;
    }
  }
  // Dual-track fallback: legacy symbol stamp.
  return (system as MutableSystemShape)[SYSTEM_CONTEXT_KEY] ?? null;
}

export function deriveSystemCapabilities(system: unknown): SystemCapabilities {
  if (!isObject(system)) {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: false,
      deterministic: true,
      usesSystemContext: false,
      usesNetworkFacade: false,
    };
  }

  const candidate = system as MutableSystemShape;
  const declared = candidate[SYSTEM_CAPABILITIES_KEY] ?? {};
  const hasContext = Boolean(candidate[SYSTEM_CONTEXT_KEY]);

  return {
    usesEventBus: declared.usesEventBus ?? typeof candidate.onEvent === 'function',
    usesReplication: declared.usesReplication ?? (typeof candidate.applySnapshot === 'function' || typeof candidate.applySnapshots === 'function'),
    exposesDebug: declared.exposesDebug ?? (typeof candidate.getDebugState === 'function' || typeof candidate.getDiagnostics === 'function' || typeof candidate.getDebugStats === 'function'),
    hasDebugIntegration: declared.hasDebugIntegration ?? declared.exposesDebug ?? (typeof candidate.getDebugState === 'function' || typeof candidate.getDiagnostics === 'function' || typeof candidate.getDebugStats === 'function'),
    deterministic: declared.deterministic ?? true,
    usesSystemContext: declared.usesSystemContext ?? hasContext,
    usesNetworkFacade: declared.usesNetworkFacade ?? Boolean(hasContext && candidate[SYSTEM_CONTEXT_KEY]?.network),
  };
}

/**
 * Stamp a first-party wrapper as corridor-transparent: store lookups that
 * receive `wrapper` resolve to `target` (see SystemContractStore.get /
 * unwrapTarget). Non-enumerable, non-writable — invisible to consumers.
 */
export function markCorridorProxy(wrapper: object, target: object): void {
  Object.defineProperty(wrapper, CORRIDOR_UNWRAP_KEY, {
    value: target,
    writable: false,
    configurable: true,
    enumerable: false,
  });
}

export function createSystemAccessProxy(resolveSystem: (name: string) => unknown): SystemContextSystems {
  return new Proxy({}, {
    get: (_target, prop) => {
      if (typeof prop !== 'string') return undefined;
      const resolved = resolveSystem(prop);
      if (resolved == null && hasCompletedBootstrapRegistration()) {
        corridorLogger.warn(`[Corridor] ctx.systems.${String(prop)} was accessed before the system was registered or bound`);
      }
      return resolved;
    },
    has: (_target, prop) => typeof prop === 'string' && resolveSystem(prop) != null,
  }) as SystemContextSystems;
}

export function deriveSystemDebugState(system: unknown): Record<string, unknown> {
  if (!isObject(system)) {
    return {
      id: 'unknown',
      contractApplied: false,
    };
  }

  const candidate = system as MutableSystemShape;
  const snapshot: Record<string, unknown> = {
    id: typeof candidate.id === 'string' ? candidate.id : candidate[SYSTEM_ID_KEY] ?? 'unknown',
    contractApplied: true,
    hasSystemContext: Boolean(candidate[SYSTEM_CONTEXT_KEY]),
    capabilities: deriveSystemCapabilities(candidate),
  };

  if (typeof candidate.isEnabled === 'function') {
    snapshot.enabled = candidate.isEnabled();
  }
  if (typeof candidate.isVisible === 'function') {
    snapshot.visible = candidate.isVisible();
  }
  if (typeof candidate.getDiagnostics === 'function') {
    snapshot.diagnostics = candidate.getDiagnostics();
  }
  if (typeof candidate.getDebugStats === 'function') {
    snapshot.debugStats = candidate.getDebugStats();
  }
  if (typeof candidate.getProtocolDiagnostics === 'function') {
    snapshot.protocol = candidate.getProtocolDiagnostics();
  }

  return snapshot;
}

export function createNetworkFacade(deps: {
  networkManager: NetworkManagerLike | null;
  networkSyncSystem: NetworkSyncSystemLike | null;
  replicationSystem: ReplicationSystemLike | null;
  multiplayerClient?: MultiplayerClientLike | null;
}): NetworkFacade {
  let currentClient = deps.multiplayerClient ?? null;
  let latestSnapshot: NetworkSnapshot | null = null;
  const listeners = new Set<(snapshot: NetworkSnapshot) => void>();

  deps.networkManager?.onSnapshot((snapshot: NetworkSnapshot) => {
    latestSnapshot = snapshot;
    for (const listener of [...listeners]) {
      listener(snapshot);
    }
  });

  return {
    sendCommand(cmd: GameplayCommand): void {
      if (!deps.networkManager && !currentClient) {
        corridorLogger.warn('[Corridor] NetworkFacade.sendCommand() was called without a network manager or attached multiplayer client');
        return;
      }

      if (isInputCommand(cmd)) {
        deps.networkManager?.sendInputCommand(cmd as any);
        return;
      }

      if (isAbilityCommand(cmd)) {
        const request: any = {
          playerId: cmd.playerId,
          abilityId: cmd.abilityId,
          timestamp: cmd.timestamp ?? Date.now(),
          payload: cmd.payload,
        };
        deps.networkManager?.sendAbilityRequest(request);
        return;
      }

      currentClient?.sendGameplayCommand(cmd.type, cmd.payload ?? {});
    },
    getSnapshot(): NetworkSnapshot | null {
      return latestSnapshot;
    },
    onSnapshot(cb: (snapshot: NetworkSnapshot) => void): () => void {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getClient(): MultiplayerClientLike | null {
      if (!currentClient && hasCompletedBootstrapRegistration()) {
        corridorLogger.warn('[Corridor] NetworkFacade.getClient() returned null because no multiplayer client is attached');
      }
      return currentClient;
    },
    getSync(): NetworkSyncSystemLike | null {
      if (!deps.networkSyncSystem && hasCompletedBootstrapRegistration()) {
        corridorLogger.warn('[Corridor] NetworkFacade.getSync() returned null because no network sync system is attached');
      }
      return deps.networkSyncSystem;
    },
    attachClient(client: MultiplayerClientLike | null): void {
      currentClient = client;
    },
  };
}

export function createReplicationFacade(replicationSystem: ReplicationSystemLike | null): ReplicationFacade {
  return {
    getSnapshot(entityId: string): Record<string, unknown> | undefined {
      return replicationSystem?.getSnapshot(entityId);
    },
    applySnapshot(snapshot: any): boolean {
      return replicationSystem?.applySnapshot(snapshot) ?? false;
    },
    applySnapshots(snapshots: any[]): string[] {
      return replicationSystem?.applySnapshots(snapshots) ?? [];
    },
    getDiagnostics(): Record<string, unknown> {
      return replicationSystem?.getDiagnostics() ?? {};
    },
    getSystem(): ReplicationSystemLike | null {
      return replicationSystem;
    },
  };
}

function isInputCommand(value: GameplayCommand): boolean {
  return typeof value.playerId === 'string'
    && typeof value.seq === 'number'
    && typeof value.tick === 'number'
    && typeof value.timestamp === 'number'
    && typeof value.input === 'object'
    && value.input !== null;
}

function isAbilityCommand(value: GameplayCommand): value is GameplayCommand & { playerId: string; abilityId: string } {
  return typeof value.playerId === 'string' && typeof value.abilityId === 'string';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * TIER 0E: Enforce Lifecycle Contract
 * 
 * Validates that all registered systems have at least one cleanup method:
 * - dispose() (preferred)
 * - destroy()
 * - disable()
 * - clear()
 * 
 * Throws an error if a system has no cleanup method, preventing future leaks.
 * Called during system registration in SystemRegistry.
 */
export function enforceSystemDisposeContract(system: unknown, systemId: string): void {
  if (!isObject(system)) {
    throw new Error(`[SystemRegistry] System "${systemId}" is not an object`);
  }

  const candidate = system as MutableSystemShape;

  // Check for at least one cleanup method
  const hasDispose = typeof candidate.dispose === 'function';
  const hasDestroy = typeof candidate.destroy === 'function';
  const hasDisable = typeof candidate.disable === 'function';
  const hasClear = typeof candidate.clear === 'function';

  if (!hasDispose && !hasDestroy && !hasDisable && !hasClear) {
    throw new Error(
      `[SystemRegistry] System "${systemId}" MUST implement at least one cleanup method:` +
      ` dispose(), destroy(), disable(), or clear(). ` +
      `This is required for safe mode transitions and memory leak prevention.`
    );
  }

  // Ensure dispose() exists (even if it delegates to another method)
  if (!hasDispose) {
    Object.defineProperty(candidate, 'dispose', {
      value: () => {
        if (hasDestroy && typeof candidate.destroy === 'function') {
          candidate.destroy();
          return;
        }
        if (hasDisable && typeof candidate.disable === 'function') {
          candidate.disable();
          return;
        }
        if (hasClear && typeof candidate.clear === 'function') {
          candidate.clear();
        }
      },
      writable: true,
      configurable: true,
    });
  }

  // C2: registration confirmation goes through the injectable logger.
  // Silent by default — production registration no longer console-spams.
  if (typeof corridorLogger.group === 'function') {
    corridorLogger.group('[SystemRegistry] Enforced system lifecycle contracts');
    corridorLogger.debug(`✓ "${systemId}"`);
    corridorLogger.groupEnd?.();
  } else {
    corridorLogger.debug(`[SystemRegistry] ✓ "${systemId}"`);
  }
}
