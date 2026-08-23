import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { onReady, register, get, getAsset, getPayloadStatus, markPayloadPending, registerReceivedPayload, requestPayload, retain, release, has, isReady, getNames, getSize, listAssets, dispose, setBaseUrl } from '../../../../../client/src/2-systems/gameplay/systems/AssetLoader'
import { clearRegistry } from '../../../../../client/src/2-systems/gameplay/systems/AssetRegistry'
import { createContentAddressedAssetId, sha256Hash } from '../../../../../client/src/2-systems/gameplay/systems/DeterministicPlaceholderFactory'

describe('AssetLoader', () => {
  beforeEach(() => {
    clearRegistry()
    dispose('object-1')
    dispose('texture-1')
    dispose('asset-late-load')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('registers and retrieves object3D assets', () => {
    const object = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    register('object-1', object)

    expect(has('object-1')).toBe(true)
    expect(isReady('object-1')).toBe(true)
    expect(get<THREE.Mesh>('object-1')).toBe(object)
    expect(getNames()).toContain('object-1')
    expect(getSize()).toBe(1)

    const assets = listAssets()
    expect(assets).toEqual([{ name: 'object-1', kind: 'object3d' }])

    dispose('object-1')
    expect(has('object-1')).toBe(false)
    expect(isReady('object-1')).toBe(false)
  })

  it('registers a texture asset and lists it', () => {
    const texture = new THREE.Texture()
    register('texture-1', texture)

    expect(has('texture-1')).toBe(true)
    expect(isReady('texture-1')).toBe(true)
    expect(get<THREE.Texture>('texture-1')).toBe(texture)
    expect(getSize()).toBe(1)

    dispose('texture-1')
    expect(has('texture-1')).toBe(false)
  })

  it('sets base url without throwing', () => {
    expect(() => setBaseUrl('/assets/')).not.toThrow()
  })

  it('returns a deterministic placeholder when an asset is missing or delayed', () => {
    const assetId = 'asset-missing-test'
    const placeholder = getAsset<any>(assetId)

    expect(placeholder).toBeDefined()
    expect(placeholder).toHaveProperty('scene')
    expect(placeholder.scene.userData.placeholderAssetId).toBe(assetId)
    expect(getPayloadStatus(assetId)).toEqual({
      state: 'not-registered',
      loading: false,
      failed: false,
      placeholderActive: true,
    })
  })

  it('rejects invalid payloads and preserves the placeholder', async () => {
    const assetId = 'asset-invalid-hash'
    markPayloadPending(assetId)
    const invalidBlob = new Blob(['invalid payload'])

    await expect(registerReceivedPayload(assetId, invalidBlob, '0000000000000000000000000000000000000000000000000000000000000000')).rejects.toThrow(/hash mismatch/)
    expect(getPayloadStatus(assetId).state).toBe('failed')
    const placeholder = getAsset<any>(assetId)
    expect(placeholder).toBeDefined()
    expect(placeholder.scene.userData.placeholderAssetId).toBe(assetId)
  })

  it('creates the same content-addressed id for identical binary payloads', async () => {
    const payload = new TextEncoder().encode('phase-1 deterministic asset content').buffer
    const hashA = await sha256Hash(payload)
    const hashB = await sha256Hash(payload)

    expect(hashA).toBe(hashB)
    expect(createContentAddressedAssetId(hashA)).toBe(createContentAddressedAssetId(hashB))
    expect(createContentAddressedAssetId(hashA)).toMatch(/^asset-[0-9a-f]{16}$/)
  })

  it('swaps a placeholder safely once a late payload is registered', () => {
    const assetId = 'asset-late-load'
    markPayloadPending(assetId)

    const placeholder = getAsset<any>(assetId)
    expect(placeholder).toBeDefined()
    expect(placeholder.scene.userData.placeholderAssetId).toBe(assetId)
    expect(getPayloadStatus(assetId).state).toBe('pending-payload')

    const actual = new THREE.Object3D()
    register(assetId, actual)

    const resolved = getAsset<THREE.Object3D>(assetId)
    expect(resolved).toBe(actual)
    expect(getPayloadStatus(assetId).state).toBe('ready')
  })

  it('keeps an asset alive until all references are released', () => {
    const assetId = 'asset-ref-count'
    retain(assetId)
    retain(assetId)

    register(assetId, new THREE.Object3D())

    release(assetId)
    expect(has(assetId)).toBe(true)
    expect(getPayloadStatus(assetId).state).toBe('ready')

    release(assetId)
    expect(has(assetId)).toBe(false)
    expect(getPayloadStatus(assetId).state).toBe('not-registered')
  })

  it('aborts an HTTP payload request when references are released and allows restart after retain', async () => {
    const assetId = 'asset-abort-and-retry'
    const hash = '0000000000000000000000000000000000000000000000000000000000000000'
    const source = {
      assetId,
      hash,
      transport: 'http' as const,
      payloadUri: 'https://cdn.example.com/asset.glb',
    }

    let abortHandler: (() => void) | null = null
    const fetchMock = vi.fn().mockImplementation((_url, { signal }) => {
      return new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error('aborted'))
          return
        }
        abortHandler = () => reject(new Error('aborted'))
        signal.addEventListener('abort', abortHandler)
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    retain(assetId)
    const requestPromise = requestPayload(source)

    release(assetId)
    await expect(requestPromise).rejects.toThrow(/Transfer aborted|aborted/)
    expect(has(assetId)).toBe(false)

    retain(assetId)
    const nextBlob = new Blob(['{}'])
    const nextHash = await sha256Hash(nextBlob)
    fetchMock.mockImplementationOnce(() => Promise.resolve({
      ok: true,
      blob: async () => nextBlob,
      status: 200,
      statusText: 'OK',
    }))

    const retrySource = { ...source, hash: nextHash }
    const retryPromise = requestPayload(retrySource)
    await expect(retryPromise).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('calls onReady immediately for already registered assets', () => {
    const object = new THREE.Object3D()
    register('object-1', object)

    let callbackCalled = false
    onReady('object-1', () => {
      callbackCalled = true
    })

    expect(callbackCalled).toBe(true)
  })

  it('calls onReady after deferred asset registration', () => {
    let callbackCalled = false
    onReady('object-1', () => {
      callbackCalled = true
    })

    expect(callbackCalled).toBe(false)

    const object = new THREE.Object3D()
    register('object-1', object)

    expect(callbackCalled).toBe(true)
  })
})
