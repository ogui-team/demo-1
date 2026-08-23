import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetPayloadDelivery } from '../../../../../client/src/2-systems/gameplay/systems/AssetPayloadDelivery'
import { sha256Hash } from '../../../../../client/src/2-systems/gameplay/systems/DeterministicPlaceholderFactory'

function createTestBlob(size: number): Blob {
  const buffer = new Uint8Array(size)
  for (let i = 0; i < size; i += 1) {
    buffer[i] = i % 256
  }
  return new Blob([buffer])
}

describe('AssetPayloadDelivery', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('splits a payload into 16KB chunks and reassembles it correctly', async () => {
    const assetId = 'asset-chunk-test'
    const blob = createTestBlob(16 * 1024 * 3 + 100)
    const hash = await sha256Hash(blob)
    const delivery = new AssetPayloadDelivery({ sendP2PRequest: vi.fn(), p2pTimeoutMs: 1000 })

    const promise = delivery.requestPayload({ assetId, hash, transport: 'p2p' })
    const chunks = await AssetPayloadDelivery.chunkPayload(assetId, hash, blob)
    for (const chunk of chunks) {
      delivery.receiveP2PChunk(chunk)
    }

    const result = await promise
    expect(await result.arrayBuffer()).toEqual(await blob.arrayBuffer())
    expect(delivery.getPayloadProgress(assetId).state).toBe('complete')
  })

  it('rejects a malformed P2P transfer when the final payload hash does not match', async () => {
    const assetId = 'asset-corrupt-chunk'
    const blob = createTestBlob(16 * 1024 * 2)
    const hash = await sha256Hash(blob)
    const delivery = new AssetPayloadDelivery({ sendP2PRequest: vi.fn(), p2pTimeoutMs: 1000 })

    const promise = delivery.requestPayload({ assetId, hash, transport: 'p2p' })
    const chunks = await AssetPayloadDelivery.chunkPayload(assetId, hash, blob)
    const firstChunk = new Uint8Array(chunks[0].data)
    firstChunk[0] ^= 0xff
    chunks[0].data = firstChunk.buffer

    for (const chunk of chunks) {
      delivery.receiveP2PChunk(chunk)
    }

    await expect(promise).rejects.toThrow(/hash mismatch/)
    expect(delivery.getPayloadProgress(assetId).state).toBe('failed')
  })

  it('uses HTTP fallback after a P2P timeout if payloadUri is available', async () => {
    vi.useFakeTimers()

    const assetId = 'asset-http-fallback'
    const blob = createTestBlob(8 * 1024)
    const hash = await sha256Hash(blob)
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      blob: async () => blob,
      status: 200,
      statusText: 'OK',
    })
    vi.stubGlobal('fetch', fetchMock)

    const sendP2PRequest = vi.fn()
    const delivery = new AssetPayloadDelivery({ sendP2PRequest, p2pTimeoutMs: 20, httpTimeoutMs: 1000 })

    const source = {
      assetId,
      hash,
      transport: 'p2p' as const,
      payloadUri: 'https://cdn.example.com/asset.glb',
    }

    const promise = delivery.requestPayload(source)
    expect(sendP2PRequest).toHaveBeenCalledWith({ type: 'asset-payload-request', assetId, hash })

    await vi.advanceTimersByTimeAsync(25)
    const result = await promise

    expect(await result.arrayBuffer()).toEqual(await blob.arrayBuffer())
    expect(fetchMock).toHaveBeenCalledWith(source.payloadUri, expect.objectContaining({ signal: expect.anything() }))
    expect(delivery.getPayloadProgress(assetId).state).toBe('complete')
  })

  it('aborts an HTTP payload transfer when abortTransfer is called', async () => {
    const assetId = 'asset-abort-http'
    const hash = '0000000000000000000000000000000000000000000000000000000000000000'
    const source = {
      assetId,
      hash,
      transport: 'http' as const,
      payloadUri: 'https://cdn.example.com/asset.glb',
    }

    const fetchMock = vi.fn().mockImplementation((_url, { signal }) => {
      return new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error('aborted'))
          return
        }
        signal.addEventListener('abort', () => reject(new Error('aborted')))
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const delivery = new AssetPayloadDelivery({ httpTimeoutMs: 1000 })
    const promise = delivery.requestPayload(source)

    delivery.abortTransfer(assetId)
    await expect(promise).rejects.toThrow(/Transfer aborted|aborted/)
    expect(delivery.getPayloadProgress(assetId).state).toBe('failed')
  })
})
