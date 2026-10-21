/**
 * The content-addressed cache — the real backend, and the cache-bust.
 *
 * THE POINT OF THIS SUITE
 * -----------------------
 * The cache had a contract, a `MemoryAssetCache` and no users. The bug was
 * never "the contract was wrong"; it was that nothing implemented the
 * contract and nothing read it. So this suite does three things:
 *
 *  1. Drives the REAL IndexedDB backend and asserts the bytes come back out
 *     of the object store. The backend reports which backend it actually
 *     used, and the test asserts it is `indexeddb` — a cache that quietly
 *     held everything in a `Map` while claiming to be persistent is exactly
 *     the kind of lie this wave is about.
 *  2. Asserts the cache is addressed by CONTENT: the same bytes from two
 *     URLs are stored once, and different bytes get different keys.
 *  3. Asserts the cache-bust is derived from the content hash, and that it
 *     CHANGES when the content changes — the property the literal `?v=1`
 *     could not have.
 */

import { describe, expect, it } from 'vitest';
import {
  IndexedDbAssetCache,
  ASSET_CACHE_BLOB_STORE,
  ASSET_CACHE_DB_NAME,
  ASSET_CACHE_MANIFEST_STORE,
} from '@engine/gameplay/systems/assets/IndexedDbAssetCache';
import {
  cacheBustQuery,
  contentHash,
  withContentHashBust,
} from '@engine/gameplay/systems/assets/AssetCache';
import { FakeIndexedDbFactory, FailingIndexedDbFactory } from './support/FakeIndexedDb';
import { getLastKnownContentHash, setContentHash } from '@engine/gameplay/systems/assets/AssetLoader';

describe('IndexedDbAssetCache — the real backend', () => {
  it('uses IndexedDB when it is available, and says so', async () => {
    const factory = new FakeIndexedDbFactory();
    const cache = new IndexedDbAssetCache({ factory });

    const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
    await cache.put('hash-a', bytes);

    // PROVE THE SCAN MATCHED: the backend under test really opened a
    // database, and really created BOTH object stores. Without this the
    // assertions below could be satisfied by a memory fallback that never
    // touched IndexedDB at all.
    expect(factory.openCount).toBe(1);
    expect(cache.backend).toBe('indexeddb');
    const stores = factory.databases.get(ASSET_CACHE_DB_NAME);
    expect(stores).toBeDefined();
    expect([...(stores!.keys())].sort()).toEqual(
      [ASSET_CACHE_BLOB_STORE, ASSET_CACHE_MANIFEST_STORE].sort(),
    );
  });

  it('round-trips bytes through the blob store', async () => {
    const factory = new FakeIndexedDbFactory();
    const cache = new IndexedDbAssetCache({ factory });

    const bytes = new Uint8Array([9, 8, 7, 6, 5]).buffer;
    await cache.put('hash-b', bytes);

    expect(await cache.has('hash-b')).toBe(true);
    const read = await cache.get('hash-b');
    expect(read).not.toBeNull();
    expect(new Uint8Array(read!)).toEqual(new Uint8Array(bytes));
    expect(await cache.keys()).toEqual(['hash-b']);
    expect(await cache.sizeBytes()).toBe(5);
  });

  it('keeps the URL -> hash manifest in its own store', async () => {
    const factory = new FakeIndexedDbFactory();
    const cache = new IndexedDbAssetCache({ factory });

    await cache.setEntry({ url: '/models/tree.glb', contentHash: 'deadbeef', size: 10, storedAt: 1 });
    const entry = await cache.getEntry('/models/tree.glb');

    expect(entry).not.toBeNull();
    expect(entry!.contentHash).toBe('deadbeef');
    expect(entry!.size).toBe(10);
    expect(await cache.listEntries()).toHaveLength(1);

    await cache.deleteEntry('/models/tree.glb');
    expect(await cache.getEntry('/models/tree.glb')).toBeNull();
  });

  it('falls back to memory — and SAYS so — when IndexedDB is missing', async () => {
    const cache = new IndexedDbAssetCache({ factory: null });
    await cache.put('hash-c', new Uint8Array([1]).buffer);
    expect(cache.backend).toBe('memory');
    expect(await cache.has('hash-c')).toBe(true);
  });

  it('falls back to memory — and SAYS so — when IndexedDB refuses to open', async () => {
    const cache = new IndexedDbAssetCache({ factory: new FailingIndexedDbFactory() });
    await cache.put('hash-d', new Uint8Array([1]).buffer);
    expect(cache.backend).toBe('memory');
    expect(await cache.has('hash-d')).toBe(true);
    expect(cache.getDiagnostics().backend).toBe('memory');
  });

  it('prunes the oldest blobs until the store is under its byte cap', async () => {
    let clock = 0;
    const cache = new IndexedDbAssetCache({
      factory: new FakeIndexedDbFactory(),
      now: () => ++clock,
    });

    await cache.put('old', new Uint8Array(100).buffer);
    await cache.put('new', new Uint8Array(100).buffer);
    expect(await cache.sizeBytes()).toBe(200);

    const removed = await cache.prune(120);
    expect(removed).toBe(1);
    expect(await cache.sizeBytes()).toBe(100);
    expect(await cache.has('old')).toBe(false);
    expect(await cache.has('new')).toBe(true);
  });
});

describe('content addressing', () => {
  it('gives identical bytes the same key and different bytes different keys', () => {
    const a = contentHash(new Uint8Array([1, 2, 3]));
    const b = contentHash(new Uint8Array([1, 2, 3]));
    const c = contentHash(new Uint8Array([1, 2, 4]));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('stores the same bytes from two URLs once', async () => {
    const cache = new IndexedDbAssetCache({ factory: new FakeIndexedDbFactory() });
    const bytes = new Uint8Array([4, 5, 6]).buffer;
    const hash = contentHash(bytes);

    await cache.put(hash, bytes);
    await cache.put(hash, bytes);

    expect(await cache.keys()).toEqual([hash]);
    expect(await cache.sizeBytes()).toBe(3);
  });
});

describe('the manifest helpers the loaders share', () => {
  it('round-trips a URL -> hash through the shared cache', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]).buffer;
    const hash = await setContentHash('/models/shared.glb', bytes);
    expect(hash).toBe(contentHash(bytes));
    expect(await getLastKnownContentHash('/models/shared.glb')).toBe(hash);
  });

  it('knows nothing about a URL it has never seen', async () => {
    expect(await getLastKnownContentHash('/models/never-seen.glb')).toBeNull();
  });
});

describe('the cache-bust is derived from the content', () => {  it('is empty when nothing is known about the URL', () => {
    expect(cacheBustQuery(null)).toBe('');
    expect(cacheBustQuery(undefined)).toBe('');
    expect(withContentHashBust('/models/tree.glb', null)).toBe('/models/tree.glb');
  });

  it('carries the hash', () => {
    const hash = contentHash(new Uint8Array([1, 2, 3]));
    expect(cacheBustQuery(hash)).toBe(`v=${hash}`);
    expect(withContentHashBust('/models/tree.glb', hash)).toBe(`/models/tree.glb?v=${hash}`);
  });

  it('changes when the content changes — the property ?v=1 could not have', () => {
    const first = withContentHashBust('/models/tree.glb', contentHash(new Uint8Array([1])));
    const second = withContentHashBust('/models/tree.glb', contentHash(new Uint8Array([2])));
    expect(first).not.toBe(second);
    expect(first).not.toContain('v=1');
  });

  it('appends to a URL that already carries a query', () => {
    expect(withContentHashBust('/a.glb?x=1', 'abcd')).toBe('/a.glb?x=1&v=abcd');
  });
});
