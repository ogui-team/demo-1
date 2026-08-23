import { gameBus } from '@engine/1-kernel/core/public-api';
import { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { AssetMetadata } from './AssetRegistry';
import * as AssetRegistry from './AssetRegistry';
import * as AssetLoader from './AssetLoader';
import type { AssetPayloadChunkMessage, AssetPayloadRequestMessage, AssetPayloadDelivery } from './AssetPayloadDelivery';

export class AssetNetworkSync {
  private readonly unloadCallbacks: Array<() => void> = [];

  constructor(private readonly client: MultiplayerClient, private readonly payloadDelivery: AssetPayloadDelivery) {
    this.client.on('connected', this.onConnected.bind(this));
    this.client.on('asset_metadata_announce', this.onAssetMetadataAnnounce.bind(this));
    this.client.on('asset_sync_request', this.onAssetSyncRequest.bind(this));
    this.client.on('asset_registry_state', this.onAssetRegistryState.bind(this));
    this.client.on('asset_chunk_request', this.onAssetChunkRequest.bind(this));
    this.client.on('asset_chunk_deliver', this.onAssetChunkDeliver.bind(this));

    const unsubscribe = gameBus.on('assetMetadataRegistered', (payload: unknown) => {
      const metadata = (payload as { metadata?: unknown })?.metadata;
      if (metadata && typeof metadata === 'object') {
        this.onLocalAssetMetadataRegistered(metadata as AssetMetadata);
      }
    });
    if (typeof unsubscribe === 'function') {
      this.unloadCallbacks.push(unsubscribe);
    }

    this.payloadDelivery.setP2PRequestSender(this.onP2PRequest.bind(this));
  }

  dispose(): void {
    this.unloadCallbacks.forEach((disposeFn) => disposeFn());
    this.unloadCallbacks.length = 0;
  }

  private onConnected(): void {
    this.client.sendAssetSyncRequest();
  }

  private onLocalAssetMetadataRegistered(metadata: AssetMetadata): void {
    if (metadata.source !== 'local-import') return;
    this.client.sendAssetMetadataAnnounce(metadata as unknown as Record<string, unknown>);
  }

  private onAssetMetadataAnnounce(payload: { metadata: Record<string, unknown>; senderId: string }): void {
    if (!payload.metadata || typeof payload.senderId !== 'string') return;
    try {
        AssetRegistry.registerAssetMetadata(payload.metadata as unknown as AssetMetadata);
    } catch (error) {
      console.warn('[AssetNetworkSync] Failed to register announced asset metadata', error);
    }
  }

  private onAssetSyncRequest(payload: { requesterId: string }): void {
    if (payload.requesterId === this.client.playerId) return;
    this.client.sendAssetRegistryState(AssetRegistry.listAssetMetadata().map((entry) => entry as unknown as Record<string, unknown>));
  }

  private onAssetRegistryState(payload: { entries: Record<string, unknown>[]; senderId: string }): void {
    if (!Array.isArray(payload.entries)) return;
    for (const entry of payload.entries) {
      if (!entry || typeof entry !== 'object') continue;
      try {
        AssetRegistry.registerAssetMetadata(entry as unknown as AssetMetadata);
      } catch (error) {
        console.warn('[AssetNetworkSync] Ignoring duplicate or mismatched registry entry', error);
      }
    }
  }

  private onAssetChunkRequest(payload: { assetId: string; hash: string; chunkIndex: number; requesterId: string }): void {
    if (payload.requesterId === this.client.playerId) return;
    try {
      if (payload.chunkIndex < 0) {
        const chunks = this.payloadDelivery.getAvailablePayloadChunks(payload.assetId, payload.hash);
        for (const chunk of chunks) {
          this.client.sendAssetChunkDeliver({
            ...chunk,
            senderId: this.client.playerId,
          });
        }
        return;
      }

      const chunk = this.payloadDelivery.getAssetChunk(payload.assetId, payload.hash, payload.chunkIndex);
      this.client.sendAssetChunkDeliver({
        ...chunk,
        senderId: this.client.playerId,
      });
    } catch (error) {
      console.warn('[AssetNetworkSync] Unable to satisfy chunk request', payload.assetId, payload.chunkIndex, error);
    }
  }

  private onAssetChunkDeliver(payload: { assetId: string; hash: string; chunkIndex: number; totalChunks: number; data: ArrayBuffer; senderId: string }): void {
    this.payloadDelivery.registerChunk({
      type: 'asset-payload-chunk',
      assetId: payload.assetId,
      hash: payload.hash,
      chunkIndex: payload.chunkIndex,
      totalChunks: payload.totalChunks,
      data: payload.data,
    });
  }

  private onP2PRequest(request: AssetPayloadRequestMessage): void {
    this.client.sendAssetChunkRequest({
      assetId: request.assetId,
      hash: request.hash,
      chunkIndex: -1,
      requesterId: this.client.playerId,
    });
  }

  public async requestPayloadForAsset(assetId: string): Promise<void> {
    const metadata = AssetRegistry.getAssetMetadata(assetId);
    if (!metadata) {
      throw new Error(`Asset metadata not found for '${assetId}'`);
    }

    const payloadUri = metadata.payloadUri ?? (metadata.metadata?.payloadUri as string | undefined);
    await AssetLoader.requestPayload({
      assetId,
      hash: metadata.hash,
      transport: 'p2p',
      payloadUri,
    });
  }
}
