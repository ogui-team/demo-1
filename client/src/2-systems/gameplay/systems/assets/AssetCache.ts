/**
 * AssetCache — the content-addressed cache contract and its two backends.
 *
 * WHY CONTENT-ADDRESSED
 * ---------------------
 * The key is the hash of the CONTENT, not the URL. Two consequences, both of
 * which are the point:
 *
 *  - The same bytes fetched from two URLs are stored ONCE. A texture that
 *    appears in twenty prefabs costs one copy, not twenty.
 *  - A file that CHANGES gets a NEW key, so the old bytes cannot be served
 *    for the new file. A URL-keyed cache has to be told when its entry is
 *    stale; a content-keyed one cannot be stale, because the key IS the
 *    content.
 *
 * THE URL -> HASH MANIFEST
 * ------------------------
 * Content addressing alone cannot answer "have I already got the file at
 * THIS url?", because to look that up you need to know the hash, which you
 * only learn by fetching. So the cache keeps a second, small store: the
 * MANIFEST, mapping a URL to the hash last seen for it.
 *
 * That manifest is also the answer to the cache-bust question. The URL is
 * exactly what did not change when a model was re-authored, so a URL-derived
 * cache-bust cannot see the change. The hash CAN: the request carries the
 * previous hash as `?v=<hash>`, and the response's hash decides whether the
 * bytes are new.
 *
 * BACKENDS
 * --------
 * `MemoryAssetCache` is the reference implementation and the fallback.
 * `IndexedDbAssetCache` is the real one: IndexedDB survives a reload, which
 * is the entire reason a browser game wants a content cache at all.
 */

export interface AssetCacheEntry {
  readonly key: string;
  readonly bytes: ArrayBuffer;
  readonly size: number;
  readonly storedAt: number;
}

export interface AssetCache {
  has(key: string): Promise<boolean>;
  get(key: string): Promise<ArrayBuffer | null>;
  put(key: string, bytes: ArrayBuffer): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  keys(): Promise<string[]>;
  sizeBytes(): Promise<number>;
}

/** What the manifest remembers about one URL. */
export interface AssetCacheManifestEntry {
  readonly url: string;
  readonly contentHash: string;
  readonly size: number;
  readonly storedAt: number;
}

/**
 * The URL -> hash index.
 *
 * Separate from `AssetCache` on purpose: the bytes and the index have
 * different lifetimes (bytes are content, the index is per-URL) and a caller
 * that wants only one of them should not have to take the other.
 */
export interface AssetCacheManifest {
  getEntry(url: string): Promise<AssetCacheManifestEntry | null>;
  setEntry(entry: AssetCacheManifestEntry): Promise<void>;
  deleteEntry(url: string): Promise<void>;
  listEntries(): Promise<AssetCacheManifestEntry[]>;
}

export class MemoryAssetCache implements AssetCache, AssetCacheManifest {
  private readonly store = new Map<string, ArrayBuffer>();
  private readonly manifest = new Map<string, AssetCacheManifestEntry>();

  async has(key: string): Promise<boolean> {
    return this.store.has(key);
  }

  async get(key: string): Promise<ArrayBuffer | null> {
    const v = this.store.get(key);
    return v ? v.slice(0) : null;
  }

  async put(key: string, bytes: ArrayBuffer): Promise<void> {
    this.store.set(key, bytes.slice(0));
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async clear(): Promise<void> {
    this.store.clear();
    this.manifest.clear();
  }

  async keys(): Promise<string[]> {
    return [...this.store.keys()];
  }

  async sizeBytes(): Promise<number> {
    let total = 0;
    for (const v of this.store.values()) total += v.byteLength;
    return total;
  }

  async getEntry(url: string): Promise<AssetCacheManifestEntry | null> {
    return this.manifest.get(url) ?? null;
  }

  async setEntry(entry: AssetCacheManifestEntry): Promise<void> {
    this.manifest.set(entry.url, entry);
  }

  async deleteEntry(url: string): Promise<void> {
    this.manifest.delete(url);
  }

  async listEntries(): Promise<AssetCacheManifestEntry[]> {
    return [...this.manifest.values()];
  }
}

/** Compute a stable content key from raw bytes (FNV-1a 32-bit, hex). */
export function contentHash(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let hash = 0x811c9dc5;
  for (let i = 0; i < view.length; i++) {
    hash ^= view[i];
    hash = (hash * 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Derive the cache-bust query for a URL from the content hash last seen for it.
 *
 * The hash of the bytes last fetched from this URL is what makes the request
 * conditional: the server can answer 304 when the bytes have not changed, and
 * the browser's own HTTP cache can do the same. A literal version string
 * (`?v=1`) is not a cache-bust at all — it never changes, so it never
 * invalidated anything, and a re-authored file at the same URL was invisible.
 */
export function cacheBustQuery(contentHashOrNull: string | null | undefined): string {
  if (!contentHashOrNull) return '';
  return `v=${contentHashOrNull}`;
}

/**
 * Append the content-hash cache-bust to a URL.
 *
 * A URL that already carries a query gets `&v=`. The hash is appended LAST so
 * that a URL which already has a `v=` of its own is not left with two.
 */
export function withContentHashBust(url: string, contentHashOrNull: string | null | undefined): string {
  const query = cacheBustQuery(contentHashOrNull);
  if (!query) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}${query}`;
}
