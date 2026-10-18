/**
 * Content-addressed asset cache abstraction.
 *
 * Web builds back this with IndexedDB; the native (Tauri) shell backs it with
 * the filesystem. The key is a content hash, so identical bytes are stored once
 * and delta updates only fetch changed chunks. This module only defines the
 * contract and an in-memory reference implementation; concrete backends live in
 * the runtime layer.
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

export class MemoryAssetCache implements AssetCache {
  private readonly store = new Map<string, ArrayBuffer>();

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
  }

  async keys(): Promise<string[]> {
    return [...this.store.keys()];
  }

  async sizeBytes(): Promise<number> {
    let total = 0;
    for (const v of this.store.values()) total += v.byteLength;
    return total;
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
