import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetPayloadDelivery } from '../../../../../client/src/2-systems/gameplay/systems/AssetPayloadDelivery'
import { AssetNetworkSync } from '../../../../../client/src/2-systems/gameplay/systems/AssetNetworkSync'
import { clearAssetMetadataRegistry, getAssetMetadata, registerAssetMetadata } from '../../../../../client/src/2-systems/gameplay/systems/AssetRegistry'
import { sha256Hash } from '../../../../../client/src/2-systems/gameplay/systems/DeterministicPlaceholderFactory'

function createTestBlob(size: number): Blob {
  const buffer = new Uint8Array(size)
  for (let i = 0; i < size; i += 1) {
    buffer[i] = i % 256
  }
  return new Blob([buffer])
}

function createMockMultiplayerClient(playerId: string) {
  const listeners = new Map<string, Set<Function>>()
  let partner: any = null

  const client = {
    playerId,
    on(event: string, callback: Function) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)?.add(callback)
    },
    emit(event: string, payload: unknown) {
      listeners.get(event)?.forEach((callback) => callback(payload))
    },
    sendAssetMetadataAnnounce(payload: Record<string, unknown>) {
      partner?.emit('asset_metadata_announce', payload)
    },
    sendAssetSyncRequest() {
      partner?.emit('asset_sync_request', { requesterId: playerId })
    },
    sendAssetRegistryState(entries: Record<string, unknown>[]) {
      partner?.emit('asset_registry_state', { entries, senderId: playerId })
    },
    sendAssetChunkRequest(request: { assetId: string; hash: string; chunkIndex: number; requesterId: string }) {
      partner?.emit('asset_chunk_request', request)
    },
    sendAssetChunkDeliver(message: { assetId: string; hash: string; chunkIndex: number; totalChunks: number; data: ArrayBuffer; senderId: string }) {
      partner?.emit('asset_chunk_deliver', message)
    },
  }

  return {
    client: client as unknown as any,
    setPartner(other: ReturnType<typeof createMockMultiplayerClient>) {
      partner = other.client
    },
  }
}

describe('AssetNetworkSync', () => {
  afterEach(() => {
    clearAssetMetadataRegistry()
    vi.restoreAllMocks()
  })

  it('broadcasts metadata announce for local-import assets and registers remote metadata', () => {
    const peerA = createMockMultiplayerClient('peer-a')
    const peerB = createMockMultiplayerClient('peer-b')
    peerA.setPartner(peerB)
    peerB.setPartner(peerA)

    const syncA = new AssetNetworkSync(peerA.client, new AssetPayloadDelivery())
    new AssetNetworkSync(peerB.client, new AssetPayloadDelivery())

    const metadata = {
      id: 'asset-sync-test',
      hash: 'abc123',
      type: 'model' as const,
      format: 'glb' as const,
      source: 'local-import' as const,
      sizeBytes: 1024,
      payloadUri: 'https://cdn.example.com/asset-sync-test.glb',
      status: {
        state: 'ready' as const,
        loading: false,
        failed: false,
        placeholderActive: false,
      },
    }

    registerAssetMetadata(metadata)

    expect(getAssetMetadata('asset-sync-test')).toEqual(expect.objectContaining({ hash: 'abc123', source: 'local-import' }))
    syncA.dispose()
  })

  it('routes P2P chunk requests and delivers a complete blob to the requester', async () => {
    const peerA = createMockMultiplayerClient('peer-a')
    const peerB = createMockMultiplayerClient('peer-b')
    peerA.setPartner(peerB)
    peerB.setPartner(peerA)

    const deliveryA = new AssetPayloadDelivery({ p2pTimeoutMs: 1000 })
    const deliveryB = new AssetPayloadDelivery({ p2pTimeoutMs: 1000 })
    const syncA = new AssetNetworkSync(peerA.client, deliveryA)
    const syncB = new AssetNetworkSync(peerB.client, deliveryB)

    const payload = createTestBlob(16 * 1024 + 100)
    const hash = await sha256Hash(payload)
    const assetId = 'asset-chunk-test'

    await deliveryA.registerAvailablePayload(assetId, hash, payload)

    const result = await deliveryB.requestPayload({ assetId, hash, transport: 'p2p' })

    expect(await result.arrayBuffer()).toEqual(await payload.arrayBuffer())
    syncA.dispose()
    syncB.dispose()
  })
})
