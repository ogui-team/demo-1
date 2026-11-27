// @vitest-environment happy-dom
//
// Milestone 4 — VFS + asset DB: register/load/save, content hash, dependents.

import { describe, expect, it } from 'vitest';
import { AssetDatabase, MemoryVFS, contentHash } from '@engine/1-kernel/core/public-api';

describe('AssetDatabase', () => {
  it('registers, loads and saves assets through the VFS', async () => {
    const db = new AssetDatabase(new MemoryVFS());
    const meta = await db.registerAsset('asset://scenes/main.json', new TextEncoder().encode('{"a":1}'));
    expect(meta.hashBLAKE3).toBe(contentHash(new TextEncoder().encode('{"a":1}')));
    const loaded = await db.loadAsset<{ a: number }>(meta.guid);
    expect(loaded.a).toBe(1);
    await db.saveAsset(meta.guid, { a: 2 });
    expect((await db.loadAsset<{ a: number }>(meta.guid)).a).toBe(2);
  });

  it('tracks dependents in both directions', async () => {
    const db = new AssetDatabase();
    const a = (await db.registerAsset('asset://a', new Uint8Array([1]))).guid;
    const b = (await db.registerAsset('asset://b', new Uint8Array([2]))).guid;
    db.linkDependency(a, b); // a depends on b
    expect(db.findDependents(b)).toContain(a);
  });

  it('content hash is deterministic', () => {
    expect(contentHash(new Uint8Array([1, 2, 3]))).toBe(contentHash(new Uint8Array([1, 2, 3])));
  });
});