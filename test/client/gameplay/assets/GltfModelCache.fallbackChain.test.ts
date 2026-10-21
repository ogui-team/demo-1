import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { registerBuiltinModelAssets } from '../../../../client/src/assets/models'
import {
  createBestAvailableInstance,
  createGltfInstance,
  clearGltfModelCache,
  getGltfModelReport,
  loadGltfModel,
} from '@engine/2-systems/gameplay/systems/assets/GltfModelCache'

registerBuiltinModelAssets()

/**
 * GltfModelCache fallback chain integration.
 *
 * Pins the contract that `createBestAvailableInstance` is the one call most
 * callers want: it prefers the authored model, falls back to the procedural
 * template, and — once a load has terminated without a model — never fetches
 * that key again. A frontier pack rebuilds hundreds of mobs across dozens of
 * keys; without this guard it fires one 404 per caller, forever.
 */
describe('GltfModelCache fallback chain', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    clearGltfModelCache()
  })

  it('returns a procedural instance for a key with no authored model', () => {
    const fetch = vi.fn(async () => {
      return new Response('<!doctype html>', {
        headers: { 'content-type': 'text/html' },
      })
    })
    vi.stubGlobal('fetch', fetch)

    const instance = createBestAvailableInstance('model_crate_supply')
    expect(instance).not.toBeNull()
    expect(instance).toBeInstanceOf(THREE.Group)
    // Nothing is cached for an authored model — the fallback was not loaded.
    expect(createGltfInstance('model_crate_supply')).toBeNull()
  })

  it('does not re-fetch a key whose load already terminated missing', async () => {
    const fetch = vi.fn(async () => {
      return new Response('<!doctype html>', {
        headers: { 'content-type': 'text/html' },
      })
    })
    vi.stubGlobal('fetch', fetch)

    // First call triggers a load (report is undefined, cache empty).
    const first = createBestAvailableInstance('model_barrel_rust')
    expect(first).not.toBeNull()

    // THE REQUEST IS NO LONGER SYNCHRONOUS, and that is a real change.
    //
    // The URL's content hash is AWAITED before the fetch, because a
    // content-addressed cache-bust has to look the hash up first — and the
    // old literal `?v=1` never changed, so it never invalidated anything.
    // The fetch therefore starts one microtask later than it used to.
    //
    // `loadGltfModel` returns the SHARED in-flight promise, so awaiting it
    // here awaits the very request `createBestAvailableInstance` started.
    await loadGltfModel('model_barrel_rust')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(getGltfModelReport('model_barrel_rust')!.status).toBe('missing')

    fetch.mockClear()
    // Second call: cache empty, report set → no fetch, just the fallback.
    const second = createBestAvailableInstance('model_barrel_rust')
    expect(second).not.toBeNull()
    expect(fetch).toHaveBeenCalledTimes(0)
  })

  it('re-fetches after the cache is cleared', async () => {
    const fetch = vi.fn(async () => {
      return new Response('<!doctype html>', {
        headers: { 'content-type': 'text/html' },
      })
    })
    vi.stubGlobal('fetch', fetch)

    createBestAvailableInstance('model_rock_large')
    await loadGltfModel('model_rock_large')
    expect(fetch).toHaveBeenCalledTimes(1)

    clearGltfModelCache()
    expect(getGltfModelReport('model_rock_large')).toBeNull()

    fetch.mockClear()
    createBestAvailableInstance('model_rock_large')
    // Awaited for the same reason as above: the content-hash lookup makes
    // the request start a microtask later than the call that triggers it.
    await loadGltfModel('model_rock_large')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
