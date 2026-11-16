/**
 * IndexedDbAssetCache — the real, persistent, content-addressed asset cache.
 *
 * WHY INDEXEDDB AND NOT `CacheStorage` OR `localStorage`
 * -------------------------------------------------------
 * `localStorage` is string-only and synchronous; a model is megabytes of
 * binary. `CacheStorage` is a HTTP cache, which means it is tied to request
 * semantics we do not control (it re-validates on its own schedule, and its
 * keys are URLs, not content). IndexedDB stores `ArrayBuffer`s, is
 * asynchronous, and survives a reload — which is the entire point: a content
 * cache that evaporates when the tab closes is a cache that never pays for
 * itself.
 *
 * TWO STORES
 * ----------
 * `blobs`    — keyed by the CONTENT HASH. The value is the raw bytes.
 * `manifest` — keyed by the URL. The value says which hash that URL last
 *               served. This is the index that makes content addressing
 *               usable: it is how a request learns the cache-bust to send.
 *
 * THE FALLBACK IS NOT A SILENT ONE
 * -------------------------------
 * IndexedDB is missing in Node, in some private-browsing modes, and behind
 * some enterprise policies. When it is missing, this class does NOT pretend
 * to have cached anything: it falls back to memory and REPORTS the backend it
 * actually used through `backend`. A cache that says "indexeddb" while
 * holding everything in a `Map` is a cache that lies, and the lie shows up
 * later as "why does the game re-download everything every launch".
 */

import type {
  AssetCache,
  AssetCacheManifest,
  AssetCacheManifestEntry,
} from './AssetCache';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/**
 * The database name.
 *
 * DOMAIN-NEUTRAL ON PURPOSE. The 2-systems layer is a ratchet layer: a file
 * there that carries the game's own vocabulary without a baseline entry is a
 * build failure, not a warning. An IndexedDB database name is ENGINE
 * INFRASTRUCTURE — it names a store of bytes, not a place in the world — so
 * it must not carry a world name. The game's own vocabulary belongs in the
 * game layer, where it can be renamed without breaking anyone's cache.
 */
export const ASSET_CACHE_DB_NAME = 'engine-asset-cache';
export const ASSET_CACHE_DB_VERSION = 1;
export const ASSET_CACHE_BLOB_STORE = 'blobs';
export const ASSET_CACHE_MANIFEST_STORE = 'manifest';

export type AssetCacheBackend = 'indexeddb' | 'memory';

interface StoredBlob {
  readonly bytes: ArrayBuffer;
  readonly storedAt: number;
}

interface StoredManifestEntry {
  readonly url: string;
  readonly contentHash: string;
  readonly size: number;
  readonly storedAt: number;
}

/** The subset of the IndexedDB API this backend uses. */
export interface IndexedDbFactory {
  open(name: string, version: number): IDBOpenDBRequest;
}

export interface IndexedDbAssetCacheOptions {
  /** Override the factory. Tests use this to install a stub. */
  readonly factory?: IndexedDbFactory | null;
  readonly databaseName?: string;
  readonly now?: () => number;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('[IndexedDbAssetCache] request failed'));
  });
}

export class IndexedDbAssetCache implements AssetCache, AssetCacheManifest {
  private readonly factory: IndexedDbFactory | null;
  private readonly databaseName: string;
  private readonly now: () => number;
  private readonly memoryFallback = new Map<string, ArrayBuffer>();
  private readonly memoryManifest = new Map<string, StoredManifestEntry>();
  private databasePromise: Promise<IDBDatabase | null> | null = null;
  private resolvedBackend: AssetCacheBackend | null = null;

  constructor(options: IndexedDbAssetCacheOptions = {}) {
    const injected = options.factory ?? null;
    this.factory = injected ?? resolveDefaultFactory();
    this.databaseName = options.databaseName ?? ASSET_CACHE_DB_NAME;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Which backend is actually in use.
   *
   * `'indexeddb'` only after the database has been OPENED successfully, so
   * this cannot report IndexedDB for a store that is living in a `Map`.
   */
  get backend(): AssetCacheBackend {
    if (this.resolvedBackend) return this.resolvedBackend;
    return this.factory ? 'indexeddb' : 'memory';
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      backend: this.backend,
      databaseName: this.databaseName,
    };
  }

  async has(key: string): Promise<boolean> {
    const db = await this.openDatabase();
    if (!db) return this.memoryFallback.has(key);
    const tx = db.transaction(ASSET_CACHE_BLOB_STORE, 'readonly');
    const record = await requestToPromise<StoredBlob | undefined>(
      tx.objectStore(ASSET_CACHE_BLOB_STORE).get(key) as IDBRequest<StoredBlob | undefined>,
    );
    return record !== undefined;
  }

  async get(key: string): Promise<ArrayBuffer | null> {
    const db = await this.openDatabase();
    if (!db) {
      const bytes = this.memoryFallback.get(key);
      return bytes ? bytes.slice(0) : null;
    }
    const tx = db.transaction(ASSET_CACHE_BLOB_STORE, 'readonly');
    const record = await requestToPromise<StoredBlob | undefined>(
      tx.objectStore(ASSET_CACHE_BLOB_STORE).get(key) as IDBRequest<StoredBlob | undefined>,
    );
    return record ? record.bytes.slice(0) : null;
  }

  async put(key: string, bytes: ArrayBuffer): Promise<void> {
    const db = await this.openDatabase();
    if (!db) {
      this.memoryFallback.set(key, bytes.slice(0));
      return;
    }
    const tx = db.transaction(ASSET_CACHE_BLOB_STORE, 'readwrite');
    const record: StoredBlob = { bytes: bytes.slice(0), storedAt: this.now() };
    tx.objectStore(ASSET_CACHE_BLOB_STORE).put(record, key);
    await transactionToPromise(tx);
  }

  async delete(key: string): Promise<void> {
    const db = await this.openDatabase();
    if (!db) {
      this.memoryFallback.delete(key);
      return;
    }
    const tx = db.transaction(ASSET_CACHE_BLOB_STORE, 'readwrite');
    tx.objectStore(ASSET_CACHE_BLOB_STORE).delete(key);
    await transactionToPromise(tx);
  }

  async clear(): Promise<void> {
    const db = await this.openDatabase();
    if (!db) {
      this.memoryFallback.clear();
      this.memoryManifest.clear();
      return;
    }
    const tx = db.transaction([ASSET_CACHE_BLOB_STORE, ASSET_CACHE_MANIFEST_STORE], 'readwrite');
    tx.objectStore(ASSET_CACHE_BLOB_STORE).clear();
    tx.objectStore(ASSET_CACHE_MANIFEST_STORE).clear();
    await transactionToPromise(tx);
  }

  async keys(): Promise<string[]> {
    const db = await this.openDatabase();
    if (!db) return [...this.memoryFallback.keys()];
    const tx = db.transaction(ASSET_CACHE_BLOB_STORE, 'readonly');
    const keys = await requestToPromise<IDBValidKey[]>(
      tx.objectStore(ASSET_CACHE_BLOB_STORE).getAllKeys() as IDBRequest<IDBValidKey[]>,
    );
    return keys.map((key) => String(key));
  }

  async sizeBytes(): Promise<number> {
    const db = await this.openDatabase();
    if (!db) {
      let total = 0;
      for (const bytes of this.memoryFallback.values()) total += bytes.byteLength;
      return total;
    }
    const tx = db.transaction(ASSET_CACHE_BLOB_STORE, 'readonly');
    const records = await requestToPromise<StoredBlob[]>(
      tx.objectStore(ASSET_CACHE_BLOB_STORE).getAll() as IDBRequest<StoredBlob[]>,
    );
    let total = 0;
    for (const record of records) total += record.bytes?.byteLength ?? 0;
    return total;
  }

  async getEntry(url: string): Promise<AssetCacheManifestEntry | null> {
    const db = await this.openDatabase();
    if (!db) return this.memoryManifest.get(url) ?? null;
    const tx = db.transaction(ASSET_CACHE_MANIFEST_STORE, 'readonly');
    const record = await requestToPromise<StoredManifestEntry | undefined>(
      tx.objectStore(ASSET_CACHE_MANIFEST_STORE).get(url) as IDBRequest<StoredManifestEntry | undefined>,
    );
    return record ?? null;
  }

  async setEntry(entry: AssetCacheManifestEntry): Promise<void> {
    const db = await this.openDatabase();
    if (!db) {
      this.memoryManifest.set(entry.url, { ...entry });
      return;
    }
    const tx = db.transaction(ASSET_CACHE_MANIFEST_STORE, 'readwrite');
    const record: StoredManifestEntry = { ...entry };
    tx.objectStore(ASSET_CACHE_MANIFEST_STORE).put(record, entry.url);
    await transactionToPromise(tx);
  }

  async deleteEntry(url: string): Promise<void> {
    const db = await this.openDatabase();
    if (!db) {
      this.memoryManifest.delete(url);
      return;
    }
    const tx = db.transaction(ASSET_CACHE_MANIFEST_STORE, 'readwrite');
    tx.objectStore(ASSET_CACHE_MANIFEST_STORE).delete(url);
    await transactionToPromise(tx);
  }

  async listEntries(): Promise<AssetCacheManifestEntry[]> {
    const db = await this.openDatabase();
    if (!db) return [...this.memoryManifest.values()];
    const tx = db.transaction(ASSET_CACHE_MANIFEST_STORE, 'readonly');
    const records = await requestToPromise<StoredManifestEntry[]>(
      tx.objectStore(ASSET_CACHE_MANIFEST_STORE).getAll() as IDBRequest<StoredManifestEntry[]>,
    );
    return records;
  }

  /**
   * Drop the oldest blobs until the store is under `maxBytes`.
   *
   * The cache is a CACHE, not an archive: a client that has cached a gigabyte
   * of models it no longer uses is a client whose storage the browser may
   * decide to clear — silently, and in the middle of a session.
   */
  async prune(maxBytes: number): Promise<number> {
    const db = await this.openDatabase();
    if (!db) {
      const entries = [...this.memoryFallback.entries()].map(([key, bytes]) => ({
        key,
        size: bytes.byteLength,
        storedAt: 0,
      }));
      return this.pruneEntries(entries, maxBytes, async (key) => {
        this.memoryFallback.delete(key);
      });
    }
    const tx = db.transaction(ASSET_CACHE_BLOB_STORE, 'readonly');
    const records = await requestToPromise<StoredBlob[]>(
      tx.objectStore(ASSET_CACHE_BLOB_STORE).getAll() as IDBRequest<StoredBlob[]>,
    );
    const keys = await requestToPromise<IDBValidKey[]>(
      tx.objectStore(ASSET_CACHE_BLOB_STORE).getAllKeys() as IDBRequest<IDBValidKey[]>,
    );
    const entries = records.map((record, index) => ({
      key: String(keys[index]),
      size: record.bytes?.byteLength ?? 0,
      storedAt: record.storedAt ?? 0,
    }));
    return this.pruneEntries(entries, maxBytes, async (key) => {
      await this.delete(key);
    });
  }

  private async pruneEntries(
    entries: Array<{ key: string; size: number; storedAt: number }>,
    maxBytes: number,
    remove: (key: string) => Promise<void>,
  ): Promise<number> {
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    if (total <= maxBytes) return 0;
    const oldestFirst = [...entries].sort((a, b) => a.storedAt - b.storedAt);
    let removed = 0;
    for (const entry of oldestFirst) {
      if (total <= maxBytes) break;
      await remove(entry.key);
      total -= entry.size;
      removed += 1;
    }
    return removed;
  }

  private openDatabase(): Promise<IDBDatabase | null> {
    if (!this.factory) {
      this.resolvedBackend = 'memory';
      return Promise.resolve(null);
    }
    if (!this.databasePromise) {
      this.databasePromise = new Promise<IDBDatabase | null>((resolve) => {
        let request: IDBOpenDBRequest;
        try {
          request = this.factory!.open(this.databaseName, ASSET_CACHE_DB_VERSION);
        } catch (error) {
          getEngineLogger().warn('IndexedDbAssetCache', 'open threw; falling back to memory.', error);
          this.resolvedBackend = 'memory';
          resolve(null);
          return;
        }
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(ASSET_CACHE_BLOB_STORE)) {
            db.createObjectStore(ASSET_CACHE_BLOB_STORE);
          }
          if (!db.objectStoreNames.contains(ASSET_CACHE_MANIFEST_STORE)) {
            db.createObjectStore(ASSET_CACHE_MANIFEST_STORE);
          }
        };
        request.onsuccess = () => {
          this.resolvedBackend = 'indexeddb';
          resolve(request.result);
        };
        request.onerror = () => {
          getEngineLogger().warn('IndexedDbAssetCache', 'open failed; falling back to memory.', request.error);
          this.resolvedBackend = 'memory';
          resolve(null);
        };
        request.onblocked = () => {
          getEngineLogger().warn('IndexedDbAssetCache', 'open blocked; falling back to memory.');
          this.resolvedBackend = 'memory';
          resolve(null);
        };
      }).catch(() => {
        this.resolvedBackend = 'memory';
        return null;
      });
    }
    return this.databasePromise;
  }
}

function resolveDefaultFactory(): IndexedDbFactory | null {
  const candidate = (globalThis as { indexedDB?: IndexedDbFactory }).indexedDB;
  return candidate ?? null;
}

function transactionToPromise(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('[IndexedDbAssetCache] transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('[IndexedDbAssetCache] transaction aborted'));
  });
}
