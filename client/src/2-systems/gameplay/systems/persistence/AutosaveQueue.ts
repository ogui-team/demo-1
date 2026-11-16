/**
 * File: client/src/2-systems/gameplay/systems/persistence/AutosaveQueue.ts
 *
 * THE CLIENT AUTOSAVE QUEUE — debounced, schema-versioned, backend-agnostic.
 *
 * WHY THIS EXISTS
 * ---------------
 * Client-side persistence today (`LevelPersistenceService`) writes on
 * explicit save actions. A game that autosaves does something else entirely:
 * it writes OFTEN (every few seconds, while the player is playing), and
 * naive frequent writes are the two classic bugs at once:
 *
 *   1. MANY WRITES, ONE OUTCOME. Three progress changes inside one tick-burst
 *      are one state, not three. Writing each of them is three IndexedDB
 *      transactions whose first two results are immediately overwritten —
 *      last-write-wins means the queue can COLLAPSE them before the disk
 *      ever hears about it.
 *   2. STALE SCHEMAS COMING BACK. A record written by an older build and
 *      read by a newer one is not "old data", it is a deserialization trap.
 *      Every record carries `schemaVersion`; loading a record whose version
 *      differs from the code's version is DISCARDED, loudly enough to count
 *      (via `getLoadReport`-shaped counts, not silently).
 *
 * THE DEBOUNCE CONTRACT
 * ---------------------
 * `enqueue(key, payload)` never writes synchronously. Every call reschedules
 * a flush at `flushDelayMs` (default 800 ms) and replaces the pending
 * payload for its key. When the flush fires, ONE backend `put` per dirty key
 * carries the LATEST payload. `flushNow()` forces the collapse immediately
 * (on unload, on match end); `dispose()` flushes and closes the backend.
 *
 * BACKEND
 * -------
 * `IndexedDbAutosaveBackend` is the real one (survives reloads). Without
 * `indexedDB` (tests, non-secure contexts) the fallback is memory — WITH the
 * difference made visible through `getBackendName()`, because a silent
 * fallback is exactly how "my autosave doesn't survive reload" gets
 * discovered a month too late.
 *
 * LAYER: 2-systems. No 4-runtime imports; consumers wire it.
 */

/** The schema version of the RECORD shape this module writes. Bump on format changes. */
export const AUTOSAVE_SCHEMA_VERSION = 1;

/** A record as it is stored — metadata and payload. */
export interface AutosaveRecord {
  key: string;
  schemaVersion: number;
  /** Wall-clock ms at flush time. Diagnostics, not ordering (keys are the order). */
  savedAt: number;
  payload: unknown;
}

/** The narrow storage seam. One implementation per medium. */
export interface AutosaveBackend {
  put(key: string, record: AutosaveRecord): Promise<void>;
  get(key: string): Promise<AutosaveRecord | null>;
  delete(key: string): Promise<void>;
  /** Every stored key (cleanup + diagnostics). */
  keys(): Promise<string[]>;
  /** Release the backend (DB handles, etc.). Idempotent. */
  close(): void;
}

/** In-memory backend — the fallback that must never pretend to be durable. */
export class MemoryAutosaveBackend implements AutosaveBackend {
  private readonly store = new Map<string, AutosaveRecord>();

  async put(key: string, record: AutosaveRecord): Promise<void> {
    this.store.set(key, record);
  }

  async get(key: string): Promise<AutosaveRecord | null> {
    return this.store.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async keys(): Promise<string[]> {
    return [...this.store.keys()];
  }

  close(): void {
    this.store.clear();
  }
}

const AUTOSAVE_DB_NAME = 'engine_autosave';
const AUTOSAVE_STORE_NAME = 'records';

/** The real backend: IndexedDB, one transaction per flushed key. */
export class IndexedDbAutosaveBackend implements AutosaveBackend {
  private readonly factory: IDBFactory;
  private database: IDBDatabase | null = null;
  private opening: Promise<IDBDatabase> | null = null;
  private closed = false;

  constructor(factory: IDBFactory) {
    this.factory = factory;
  }

  private open(): Promise<IDBDatabase> {
    if (this.database) return Promise.resolve(this.database);
    if (this.opening) return this.opening;
    this.opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory.open(AUTOSAVE_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(AUTOSAVE_STORE_NAME)) {
          db.createObjectStore(AUTOSAVE_STORE_NAME);
        }
      };
      request.onsuccess = () => {
        this.database = request.result;
        resolve(request.result);
      };
      request.onerror = () => reject(request.error ?? new Error('[AutosaveQueue] failed to open IndexedDB'));
    });
    return this.opening;
  }

  private async transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(AUTOSAVE_STORE_NAME, mode);
      const request = run(tx.objectStore(AUTOSAVE_STORE_NAME));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('[AutosaveQueue] request failed'));
    });
  }

  async put(key: string, record: AutosaveRecord): Promise<void> {
    await this.transaction('readwrite', (store) => store.put(record, key) as IDBRequest<IDBValidKey>);
  }

  async get(key: string): Promise<AutosaveRecord | null> {
    const record = await this.transaction<AutosaveRecord | undefined>(
      'readonly',
      (store) => store.get(key) as IDBRequest<AutosaveRecord | undefined>,
    );
    return record ?? null;
  }

  async delete(key: string): Promise<void> {
    await this.transaction('readwrite', (store) => store.delete(key) as unknown as IDBRequest<undefined>);
  }

  async keys(): Promise<string[]> {
    const keys = await this.transaction<IDBValidKey[]>('readonly', (store) => store.getAllKeys());
    return keys.map(String);
  }

  close(): void {
    this.closed = true;
    this.database?.close();
    this.database = null;
    this.opening = null;
  }

  get isClosed(): boolean {
    return this.closed;
  }
}

/** Resolves the default backend: IndexedDB when available, memory otherwise. */
export function createDefaultAutosaveBackend(): AutosaveBackend {
  const factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  return factory ? new IndexedDbAutosaveBackend(factory) : new MemoryAutosaveBackend();
}

export interface AutosaveQueueOptions {
  backend?: AutosaveBackend;
  /** Debounce window in ms. Default 800. */
  flushDelayMs?: number;
  /** Injectable clock (deterministic tests). */
  clock?: () => number;
  /** Injectable timer scheduling (deterministic tests). */
  schedule?: (fn: () => void, delayMs: number) => unknown;
  cancel?: (handle: unknown) => void;
}

export class AutosaveQueue {
  private readonly backend: AutosaveBackend;
  private readonly flushDelayMs: number;
  private readonly clock: () => number;
  private readonly scheduleFn: (fn: () => void, delayMs: number) => unknown;
  private readonly cancelFn: (handle: unknown) => void;

  /** Pending payloads, one per key: the collapse target. */
  private readonly pending = new Map<string, unknown>();
  private flushHandle: unknown = null;
  private disposed = false;

  /** Diagnostic counters: writes collapsed vs actually performed, and how load() answered. */
  private collapsedWrites = 0;
  private performedWrites = 0;
  private absentReads = 0;
  private staleDiscards = 0;

  constructor(options: AutosaveQueueOptions = {}) {
    this.backend = options.backend ?? createDefaultAutosaveBackend();
    this.flushDelayMs = Math.max(0, options.flushDelayMs ?? 800);
    this.clock = options.clock ?? (() => Date.now());
    this.scheduleFn = options.schedule ?? ((fn, delayMs) => setTimeout(fn, delayMs));
    this.cancelFn = options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** Which medium is actually in use — "memory" means NOT durable. */
  getBackendName(): string {
    return this.backend instanceof IndexedDbAutosaveBackend
      ? 'indexeddb'
      : this.backend instanceof MemoryAutosaveBackend
        ? 'memory'
        : 'custom';
  }

  /** Pending (dirty) key count — diagnostics and the unload prompt's ask. */
  get pendingCount(): number {
    return this.pending.size;
  }

  get stats(): {
    collapsedWrites: number;
    performedWrites: number;
    absentReads: number;
    staleDiscards: number;
  } {
    return {
      collapsedWrites: this.collapsedWrites,
      performedWrites: this.performedWrites,
      absentReads: this.absentReads,
      staleDiscards: this.staleDiscards,
    };
  }

  /**
   * Schedule a save for `key`. The LATEST payload for a key inside one
   * debounce window wins; earlier ones are collapsed (never written).
   */
  enqueue(key: string, payload: unknown): void {
    if (this.disposed) {
      throw new Error('[AutosaveQueue] enqueue after dispose — the queue is closed');
    }
    if (this.pending.has(key)) {
      this.collapsedWrites += 1;
    }
    this.pending.set(key, payload);
    this.scheduleFlush();
  }

  /** Removes a key's pending write and its stored record. */
  async drop(key: string): Promise<void> {
    this.pending.delete(key);
    await this.backend.delete(key);
  }

  /**
   * Load the CURRENT schema's record for `key`, or null. A record whose
   * `schemaVersion` differs is treated as absent: it was written by a build
   * whose shape this code cannot parse. It stays on disk (harmless) — the
   * code simply never offers data it would misread.
   */
  async load(key: string): Promise<unknown | null> {
    const record = await this.backend.get(key);
    if (!record) {
      this.absentReads += 1;
      return null;
    }
    if (record.schemaVersion !== AUTOSAVE_SCHEMA_VERSION) {
      this.staleDiscards += 1;
      return null;
    }
    return record.payload;
  }

  /** Flush NOW: one backend put per dirty key, then the pending set clears. */
  async flushNow(): Promise<void> {
    if (this.flushHandle !== null) {
      this.cancelFn(this.flushHandle);
      this.flushHandle = null;
    }
    const entries = [...this.pending.entries()];
    this.pending.clear();
    const savedAt = this.clock();
    for (const [key, payload] of entries) {
      await this.backend.put(key, { key, schemaVersion: AUTOSAVE_SCHEMA_VERSION, savedAt, payload });
      this.performedWrites += 1;
    }
  }

  /**
   * Drops every record this code can see. `matchPrefix` scopes it — the
   * engine shares one DB with nothing, but shares the INSTANCE with nothing,
   * and a scoped clear is the safe default for multi-map sessions.
   */
  async clearAll(matchPrefix?: string): Promise<void> {
    const keys = await this.backend.keys();
    for (const key of keys) {
      if (!matchPrefix || key.startsWith(matchPrefix)) {
        await this.backend.delete(key);
      }
    }
  }

  /** Flushes pending writes and closes the backend. The queue is DEAD after this. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.flushNow();
    this.backend.close();
  }

  private scheduleFlush(): void {
    if (this.flushHandle !== null) {
      this.cancelFn(this.flushHandle);
    }
    this.flushHandle = this.scheduleFn(() => {
      this.flushHandle = null;
      void this.flushNow();
    }, this.flushDelayMs);
  }
}
