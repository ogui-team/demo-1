import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_CACHED_MODELS,
  clearGltfModelCache,
  getPreviewModel,
  loadGltfModel,
  resolveModel,
} from '@engine/2-systems/gameplay/systems/assets/GltfModelCache';

/** A packed GLB whose scene holds one named (empty) node per key. */
function packedGlb(keys: string[]): Response {
  const nodes = keys.map((name) => ({ name }));
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: keys.map((_, i) => i) }],
    nodes,
  });
  const jsonBytes = new TextEncoder().encode(json);
  const padded = (jsonBytes.length + 3) & ~3;
  const total = 12 + 8 + padded;
  const buffer = new ArrayBuffer(total);
  const view = new DataView(buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, padded, true);
  view.setUint32(16, 0x4e4f534a, true);
  const out = new Uint8Array(buffer);
  out.set(jsonBytes, 20);
  for (let i = 0; i < padded - jsonBytes.length; i += 1) out[20 + jsonBytes.length + i] = 0x20;
  return new Response(buffer, { headers: { 'content-type': 'model/gltf-binary' } });
}

describe('resolveModel / preview cache', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearGltfModelCache();
  });

  it('loading -> loaded for a packed key', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => packedGlb(['a'])));
    expect(resolveModel('a').state).toBe('loading');
    await loadGltfModel('a');
    expect(resolveModel('a').state).toBe('loaded');
  });

  it('missing for a key with no node and no template', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => packedGlb(['a'])));
    await loadGltfModel('nope');
    expect(resolveModel('nope').state).toBe('missing');
  });

  it('preview cache is NON-evicting (hover never 404s after load)', async () => {
    const keys = ['a', ...Array.from({ length: MAX_CACHED_MODELS + 5 }, (_, i) => `k${i}`)];
    vi.stubGlobal('fetch', vi.fn(async () => packedGlb(keys)));
    await loadGltfModel('a');
    expect(getPreviewModel('a')).not.toBeNull();
    // Evict 'a' from the world LRU.
    for (let i = 0; i < MAX_CACHED_MODELS + 1; i += 1) await loadGltfModel(`k${i}`);
    // The preview cache still holds it.
    expect(getPreviewModel('a')).not.toBeNull();
  });
});