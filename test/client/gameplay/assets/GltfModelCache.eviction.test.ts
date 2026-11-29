import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BoundedCache,
  MAX_CACHED_MODELS,
  MAX_MODEL_REPORTS,
  clearGltfModelCache,
  createGltfInstance,
  getGltfModelCacheStats,
  getGltfModelReport,
  hasLoadedGltfModel,
  listGltfModelReports,
  loadGltfModel,
} from '@engine/2-systems/gameplay/systems/assets/GltfModelCache'

/**
 * Punkt 10's asset half: the leak.
 *
 * `GltfModelCache.cache` and `.reports` were module-level
 * `Map`s with a full-clear-only dispose. The growth driver is
 * not exotic: `createBestAvailableInstance` fires a load for
 * every uncached key, and every key whose `.glb` is absent —
 * which is most keys, the library is procedural — writes a
 * `missing` report that nothing ever removed. Over a long
 * session both maps grew with the level's key count.
 *
 * These tests pin the bound: the policy on `BoundedCache`
 * directly, and the bound itself through the real
 * `loadGltfModel` path with a stubbed `fetch` (the
 * `historyApiFallback` shape for misses, a minimal valid GLB
 * for loads).
 */

describe('BoundedCache', () => {
  it('evicts the least recently used entry at the cap', () => {
    const cache = new BoundedCache<string, number>(3)

    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('c', 3)
    expect(cache.size).toBe(3)

    cache.set('d', 4)
    expect(cache.size).toBe(3)
    expect(cache.has('a')).toBe(false)
    expect(cache.get('d')).toBe(4)
  })

  it('a read refreshes an entry so it survives the next eviction', () => {
    const cache = new BoundedCache<string, number>(3)

    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('c', 3)
    // `a` is the LRU until it is read.
    expect(cache.get('a')).toBe(1)

    cache.set('d', 4)
    expect(cache.has('a')).toBe(true)
    expect(cache.has('b')).toBe(false)
  })

  it('re-setting an existing key refreshes it without growing the cache', () => {
    const cache = new BoundedCache<string, number>(3)

    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('c', 3)
    cache.set('a', 10)

    expect(cache.size).toBe(3)
    expect(cache.get('a')).toBe(10)

    // `a` was refreshed by the re-set, so `b` is the LRU now.
    cache.set('d', 4)
    expect(cache.has('b')).toBe(false)
    expect(cache.get('a')).toBe(10)
  })

  it('disposes the evicted entry through onEvict, after removal', () => {
    const disposed: string[] = []
    const cache = new BoundedCache<string, string>(1, (_key, value) => {
      disposed.push(value)
    })

    cache.set('a', 'first')
    cache.set('b', 'second')

    expect(disposed).toEqual(['first'])
    // The hook fires after the entry left the map: an evicted
    // entry is never observable through the cache again.
    expect(cache.has('a')).toBe(false)
    expect(cache.size).toBe(1)
  })

  it('counts evictions', () => {
    const cache = new BoundedCache<string, number>(2)

    expect(cache.evictions).toBe(0)
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('c', 3)
    cache.set('d', 4)

    expect(cache.evictions).toBe(2)
  })
})

/** The `historyApiFallback` answer: HTML with a 200. */
function htmlResponse(): Response {
  return new Response('<!doctype html>', {
    headers: { 'content-type': 'text/html' },
  })
}

/**
 * A minimal valid GLB: header plus a JSON chunk whose scene
 * has no nodes. Parses to an empty hierarchy — enough for
 * `buildPrototype` to produce a real cache entry without any
 * network or authored file.
 */
function minimalGlbResponse(): Response {
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [] }],
  })
  const bytes = new TextEncoder().encode(json)
  const padding = (4 - (bytes.length % 4)) % 4
  const paddedLength = bytes.length + padding
  const totalLength = 12 + 8 + paddedLength

  const buffer = new ArrayBuffer(totalLength)
  const view = new DataView(buffer)
  view.setUint32(0, 0x46546c67, true) // 'glTF'
  view.setUint32(4, 2, true) // version
  view.setUint32(8, totalLength, true)
  view.setUint32(12, paddedLength, true)
  view.setUint32(16, 0x4e4f534a, true) // 'JSON'
  const out = new Uint8Array(buffer)
  out.set(bytes, 20)
  for (let i = 0; i < padding; i++) out[20 + bytes.length + i] = 0x20

  return new Response(buffer, {
    headers: { 'content-type': 'model/gltf-binary' },
  })
}

/**
 * Routes by key prefix: `glb_` keys serve the minimal model,
 * everything else serves the HTML the dev server answers
 * unknown paths with.
 *
 * Since the packed-model migration the cache fetches ONE file
 * (`all_models.glb`) and extracts each model by NODE NAME — the per-model
 * URL routing below is kept for the `probe_*` miss cases, and the packed
 * URL serves a GLB with one named (empty) node per key the test loads.
 */
function stubFetch(keys: string[] = []): ReturnType<typeof vi.fn> {
  const packed = packedGlbResponse(keys);
  return vi.fn(async (url: string) =>
    url.includes('all_models.glb')
      ? packed
      : url.includes('/assets/models/glb_')
        ? minimalGlbResponse()
        : htmlResponse(),
  )
}

/** A GLB whose scene holds one named node per key (the packed format). */
function packedGlbResponse(keys: string[]): Response {
  const nodes = keys.map((name) => ({ name }));
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: keys.map((_, index) => index) }],
    nodes,
  });
  const jsonBytes = new TextEncoder().encode(json);
  const padded = (jsonBytes.length + 3) & ~3;
  const total = 12 + 8 + padded;
  const buffer = new ArrayBuffer(total);
  const view = new DataView(buffer);
  view.setUint32(0, 0x46546c67, true) // 'glTF'
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  view.setUint32(12, padded, true)
  view.setUint32(16, 0x4e4f534a, true) // 'JSON'
  const out = new Uint8Array(buffer)
  out.set(jsonBytes, 20)
  // JSON chunks pad with 0x20 (spaces) — zero padding is a null byte and
  // the loader's JSON.parse rejects it ("non-whitespace character after
  // JSON"), which read as a parse failure on a valid packed file.
  for (let i = 0; i < padded - jsonBytes.length; i += 1) out[20 + jsonBytes.length + i] = 0x20
  return new Response(buffer, { headers: { 'content-type': 'model/gltf-binary' } })
}

describe('GltfModelCache bounds', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    clearGltfModelCache()
  })

  it('bounds the report history: a missing key per procedural key no longer accumulates forever', async () => {
    vi.stubGlobal('fetch', stubFetch())

    // The leak's actual driver: every distinct key ever asked
    // about writes a report, and the library is procedural, so
    // most keys have no authored model at all.
    for (let i = 0; i < MAX_MODEL_REPORTS + 88; i++) {
      await loadGltfModel(`probe_${i}`)
    }

    expect(listGltfModelReports().length).toBeLessThanOrEqual(MAX_MODEL_REPORTS)
    // The oldest fell out of the history …
    expect(getGltfModelReport('probe_0')).toBeNull()
    // … and the newest is still there for the model browser.
    const newest = getGltfModelReport(`probe_${MAX_MODEL_REPORTS + 87}`)
    expect(newest).not.toBeNull()
    expect(newest!.status).toBe('missing')
  })

  it('bounds the model cache and evicts the least recently loaded model', async () => {
    const overflow = MAX_CACHED_MODELS + 5
    vi.stubGlobal('fetch', stubFetch(
      Array.from({ length: overflow + 5 }, (_, index) => `glb_evict_${index}`),
    ))
    for (let i = 0; i < overflow; i++) {
      await loadGltfModel(`glb_evict_${i}`)
    }

    const stats = getGltfModelCacheStats()
    expect(stats.cachedModels).toBe(MAX_CACHED_MODELS)
    expect(stats.modelEvictions).toBe(overflow - MAX_CACHED_MODELS)

    // The oldest five fell out: no longer loadable, and the
    // synchronous instance path falls back to the procedural
    // template for them.
    expect(hasLoadedGltfModel('glb_evict_0')).toBe(false)
    expect(hasLoadedGltfModel('glb_evict_4')).toBe(false)
    expect(createGltfInstance('glb_evict_0')).toBeNull()

    // The newest are resident and instantiable.
    expect(hasLoadedGltfModel(`glb_evict_${overflow - 1}`)).toBe(true)
    expect(createGltfInstance(`glb_evict_${overflow - 1}`)).not.toBeNull()
  })

  it('keeps a model that is still being instantiated when the cap forces an eviction', async () => {
    vi.stubGlobal('fetch', stubFetch(
      Array.from({ length: MAX_CACHED_MODELS + 2 }, (_, index) => `glb_lru_${index}`),
    ))

    for (let i = 0; i < MAX_CACHED_MODELS + 1; i++) {
      await loadGltfModel(`glb_lru_${i}`)
    }
    // Cache now holds glb_lru_1 … glb_lru_32; glb_lru_1 is the LRU.

    // An entity spawns from glb_lru_1 — a read, which refreshes it.
    const instance = createGltfInstance('glb_lru_1')
    expect(instance).not.toBeNull()

    // One more distinct key forces exactly one eviction, and it
    // must take glb_lru_2, not the model still in use.
    await loadGltfModel(`glb_lru_${MAX_CACHED_MODELS + 1}`)

    expect(hasLoadedGltfModel('glb_lru_2')).toBe(false)
    expect(hasLoadedGltfModel('glb_lru_1')).toBe(true)
    expect(createGltfInstance('glb_lru_1')).not.toBeNull()
  })

  it('clearGltfModelCache empties every bound and the stats say so', async () => {
    vi.stubGlobal('fetch', stubFetch(
      Array.from({ length: MAX_CACHED_MODELS + 3 }, (_, index) => `glb_clear_${index}`),
    ))

    for (let i = 0; i < MAX_CACHED_MODELS + 3; i++) {
      await loadGltfModel(`glb_clear_${i}`)
    }
    expect(getGltfModelCacheStats().cachedModels).toBe(MAX_CACHED_MODELS)

    clearGltfModelCache()

    const stats = getGltfModelCacheStats()
    expect(stats.cachedModels).toBe(0)
    expect(stats.pendingLoads).toBe(0)
    expect(stats.reports).toBe(0)
    expect(stats.modelEvictions).toBe(0)
    expect(hasLoadedGltfModel('glb_clear_0')).toBe(false)
  })
})
