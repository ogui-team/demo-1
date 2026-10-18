import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'

// AssetLoader dynamically imports the GLTFLoader; mock it so every request
// fails with a 404, isolating the headless fallback path.
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => {
  const load = vi.fn((_url: string, _onLoad: unknown, _onProgress: unknown, onError: (event: unknown) => void) => {
    onError({ message: '404 Not Found' })
  })
  // Plain constructor so `new GLTFLoader()` works inside AssetLoader.
  function GLTFLoaderMock() {
    this.load = load
    this.setPath = vi.fn()
  }
  return { GLTFLoader: GLTFLoaderMock }
})

import { dispose, isReady, loadGLTF } from '@engine/gameplay/systems/assets/AssetLoader'

const MISSING = 'model_missing_glb_404'
const MISSING_URL = '/assets/models/model_missing_glb_404.glb'

function warnSpy() {
  return vi.spyOn(console, 'warn').mockImplementation(() => {})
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
})

afterEach(() => {
  dispose(MISSING)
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
    const warn = warnSpy()
    await loadGLTF(MISSING, MISSING_URL)

    expect(warn).toHaveBeenCalledTimes(1)
    const message = warn.mock.calls[0][0]
    expect(String(message)).toContain(MISSING)
    expect(String(message)).toContain('primitive fallback')
    expect(String(message)).toContain('will not retry')
  })

  it('caches the failure — second call returns the same fallback and does not log again', async () => {
    const warn = warnSpy()
    const first = await loadGLTF(MISSING, MISSING_URL)
    expect(warn).toHaveBeenCalledTimes(1)

    warn.mockClear()
    const second = await loadGLTF(MISSING, MISSING_URL)
    expect(warn).toHaveBeenCalledTimes(0) // no re-attempt, no re-log
    expect(second.scene).toBe(first.scene) // same cached object
    expect(isReady(MISSING)).toBe(true)
  })

  it('re-attempts and re-logs once after the cached fallback is disposed', async () => {
    const warn = warnSpy()
    await loadGLTF(MISSING, MISSING_URL)
    expect(warn).toHaveBeenCalledTimes(1)

    dispose(MISSING)
    expect(isReady(MISSING)).toBe(false)

    warn.mockClear()
    await loadGLTF(MISSING, MISSING_URL)
    expect(warn).toHaveBeenCalledTimes(1)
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
