import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'

// The GLTF loader is mocked so the decode step is deterministic. The load
// path is budget-routed now: the bytes come from `fetch`, and the loader
// decodes them with `parse`.
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => {
  const load = vi.fn()
  const parse = vi.fn(
    (_data: unknown, _path: string, _onLoad: unknown, onError?: (event: unknown) => void) => {
      onError?.({ message: '404 Not Found' })
    },
  )
  // Plain constructor so `new GLTFLoader()` works inside AssetLoader.
  function GLTFLoaderMock(this: { load: typeof load; parse: typeof parse; setPath: ReturnType<typeof vi.fn>; setMeshoptDecoder: ReturnType<typeof vi.fn> }) {
    this.load = load
    this.parse = parse
    this.setPath = vi.fn()
    // AssetLoader wires the meshopt decoder on every loader (legacy-core M4).
    this.setMeshoptDecoder = vi.fn()
  }
  return { GLTFLoader: GLTFLoaderMock }
})

import { dispose, isReady, loadGLTF } from '@engine/gameplay/systems/assets/AssetLoader'
import { assetLoadReport } from '@engine/gameplay/systems/assets/AssetLoadReport'
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger'

// The logger owns the console sink now (see test/network/VoiceChat.signal.test.ts
// for the full why): assert on its ring buffer, with the dedup window flushed,
// instead of on raw console.warn calls.
function warnSum(category: string): number {
  getEngineLogger().flushDedup()
  return getEngineLogger()
    .getRecentLogs(250)
    .filter((line) => line.includes(`] WARN [${category}]`))
    .reduce((sum, line) => {
      const count = Number(/\(x(\d+)\)\s*$/.exec(line)?.[1] ?? 1)
      // A tally line's N includes the first occurrence already emitted live as
      // `(x1)`; add N-1 so a repeat counts once. See VoiceChat.signal.test.ts.
      return sum + (count > 1 ? count - 1 : count)
    }, 0)
}

const MISSING = 'model_missing_glb_404'
const MISSING_URL = '/assets/models/model_missing_glb_404.glb'

function warnSpy() {
  return vi.spyOn(console, 'warn').mockImplementation(() => {})
}

/** A 404, which is the server's ANSWER and is therefore not worth retrying. */
function notFoundResponse() {
  return {
    ok: false,
    status: 404,
    arrayBuffer: async () => new ArrayBuffer(0),
  }
}

function findMeshes(object: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = []
  object.traverse((child) => {
    if (child instanceof THREE.Mesh) meshes.push(child)
  })
  return meshes
}

beforeEach(() => {
  dispose(MISSING)
  assetLoadReport.reset()
  vi.stubGlobal('fetch', vi.fn(async () => notFoundResponse()))
})

afterEach(() => {
  dispose(MISSING)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('AssetLoader GLB 404 headless fallback (M1 / Domäne 10)', () => {
  it('resolves a primitive/bounding-box fallback instead of throwing', async () => {
    const gltf = await loadGLTF(MISSING, MISSING_URL)

    expect(gltf.scene).toBeInstanceOf(THREE.Group)
    expect(gltf.scene.userData.missingAsset).toBe(true)
    expect(gltf.scene.userData.assetLoadFallback).toBe(true)
    expect(findMeshes(gltf.scene).length).toBeGreaterThan(0)
    expect(isReady(MISSING)).toBe(true)
  })

  it('logs exactly once, never twice', async () => {
    const before = warnSum('AssetLoader')
    await loadGLTF(MISSING, MISSING_URL)

    expect(warnSum('AssetLoader') - before).toBe(1)
    const line = getEngineLogger()
      .getRecentLogs(250)
      .filter((entry) => entry.includes('] WARN [AssetLoader]'))
      .slice(-1)[0]
    expect(line).toContain(MISSING)
    expect(line).toContain('primitive fallback')
    // The policy CHANGED, and the wording says what the policy now is: the
    // failure is RECORDED and the player is told. The old text promised
    // "will not retry", which was true of a policy that gave up silently —
    // and a silent give-up is exactly the defect this wave closed.
    expect(line).toContain('the failure is recorded')
  })

  it('RECORDS the failure, so "some content is missing" can be told to the player', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await loadGLTF(MISSING, MISSING_URL)

    const failure = assetLoadReport.failureList.find((entry) => entry.key === MISSING)
    expect(failure).toBeDefined()
    expect(failure!.kind).toBe('model')
    expect(failure!.url).toContain(MISSING_URL)
    // A 404 is the server's ANSWER. Retrying it buys the same answer, slower.
    expect(failure!.terminal).toBe(true)
    expect(assetLoadReport.missingCount).toBe(1)
  })

  it('does NOT retry a 404 — the retry budget is for causes that can resolve themselves', async () => {
    const before = warnSum('AssetLoader')
    await loadGLTF(MISSING, MISSING_URL)

    const fetchMock = globalThis.fetch as unknown as { mock: { calls: unknown[][] } }
    expect(fetchMock.mock.calls.length).toBe(1)
    expect(warnSum('AssetLoader') - before).toBe(1)
  })

  it('caches the failure — second call returns the same fallback and does not log again', async () => {
    const first = await loadGLTF(MISSING, MISSING_URL)
    const afterFirst = warnSum('AssetLoader')

    const second = await loadGLTF(MISSING, MISSING_URL)
    expect(warnSum('AssetLoader') - afterFirst).toBe(0) // no re-attempt, no re-log
    expect(second.scene).toBe(first.scene) // same cached object
    expect(isReady(MISSING)).toBe(true)
  })

  it('re-attempts and re-logs once after the cached fallback is disposed', async () => {
    const before = warnSum('AssetLoader')
    await loadGLTF(MISSING, MISSING_URL)
    expect(warnSum('AssetLoader') - before).toBe(1)

    dispose(MISSING)
    expect(isReady(MISSING)).toBe(false)

    const afterFirst = warnSum('AssetLoader')
    await loadGLTF(MISSING, MISSING_URL)
    expect(warnSum('AssetLoader') - afterFirst).toBe(1)
    expect(isReady(MISSING)).toBe(true)
  })

  it('uses the asset name as the url when none is provided', async () => {
    const name = 'asset_no_url_404'
    dispose(name)
    const gltf = await loadGLTF(name)
    expect(gltf.scene).toBeInstanceOf(THREE.Group)
    expect(gltf.scene.userData.missingAsset).toBe(true)
    dispose(name)
  })

  it('never throws for a 404 and exposes a non-empty bounding box', async () => {
    const gltf = await loadGLTF(MISSING, MISSING_URL)
    const box = new THREE.Box3().setFromObject(gltf.scene)
    expect(box.isEmpty()).toBe(false)
  })
})
