import { describe, it, expect } from 'vitest';
import { MemoryAssetCache, contentHash } from '@engine/gameplay/systems/assets/AssetCache';

describe('Content-addressed asset cache', () => {
  it('round-trips bytes by content key', async () => {
    const cache = new MemoryAssetCache();
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
    const key = contentHash(bytes);
    await cache.put(key, bytes);
    expect(await cache.has(key)).toBe(true);
    const out = await cache.get(key);
    expect(out).not.toBeNull();
    expect(new Uint8Array(out!)).toEqual(new Uint8Array(bytes));
  });

  it('contentHash is stable', () => {
    const a = new Uint8Array([9, 8, 7]);
    expect(contentHash(a)).toBe(contentHash(a.slice()));
  });
});
