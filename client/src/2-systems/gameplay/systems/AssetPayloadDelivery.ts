import { sha256Hash } from './DeterministicPlaceholderFactory';

export interface AssetPayloadSource {
  assetId: string;
  hash: string;
  transport: 'p2p' | 'http';
  payloadUri?: string;
}

export interface AssetPayloadProgress {
  receivedBytes: number;
  totalBytes?: number;
  state: 'pending' | 'in-flight' | 'complete' | 'failed';
  error?: string;
}

export interface AssetPayloadChunkMessage {
  type: 'asset-payload-chunk';
  assetId: string;
  hash: string;
  chunkIndex: number;
  totalChunks: number;
  data: ArrayBuffer;
}

export interface AssetPayloadRequestMessage {
  type: 'asset-payload-request';
  assetId: string;
  hash: string;
}

export interface AssetPayloadChunkRequestMessage {
  type: 'asset-chunk-request';
  assetId: string;
  hash: string;
  chunkIndex: number;
  requesterId: string;
}

interface PendingTransfer {
  assetId: string;
  hash: string;
  totalChunks?: number;
  chunks: Map<number, Uint8Array>;
  receivedBytes: number;
  resolve: (value: Blob) => void;
  reject: (reason?: unknown) => void;
  timer: ReturnType<typeof setTimeout> | null;
  fallbackStarted: boolean;
  state: 'pending' | 'complete' | 'failed';
}

export interface AssetPayloadDeliveryOptions {
  p2pTimeoutMs?: number;
  httpTimeoutMs?: number;
  sendP2PRequest?: (request: AssetPayloadRequestMessage) => void;
}

interface AvailablePayload {
  hash: string;
  chunks: AssetPayloadChunkMessage[];
}

const DEFAULT_CHUNK_SIZE = 16 * 1024;
const DEFAULT_P2P_TIMEOUT_MS = 5000;
const DEFAULT_HTTP_TIMEOUT_MS = 30000;

export class AssetPayloadDelivery {
  private readonly _pendingTransfers = new Map<string, PendingTransfer & { promise: Promise<Blob> }>();
  private readonly _progress = new Map<string, AssetPayloadProgress>();
  private readonly _abortControllers = new Map<string, AbortController>();
  private readonly _availablePayloads = new Map<string, AvailablePayload>();
  private readonly _p2pTimeoutMs: number;
  private readonly _httpTimeoutMs: number;
  private _sendP2PRequest?: (request: AssetPayloadRequestMessage) => void;

  constructor(options: AssetPayloadDeliveryOptions = {}) {
    this._p2pTimeoutMs = options.p2pTimeoutMs ?? DEFAULT_P2P_TIMEOUT_MS;
    this._httpTimeoutMs = options.httpTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
    this._sendP2PRequest = options.sendP2PRequest;
  }

  public static async chunkPayload(
    assetId: string,
    hash: string,
    payload: Blob,
    chunkSize: number = DEFAULT_CHUNK_SIZE,
  ): Promise<AssetPayloadChunkMessage[]> {
    const buffer = await payload.arrayBuffer();
    const totalChunks = Math.ceil(buffer.byteLength / chunkSize);
    const chunks: AssetPayloadChunkMessage[] = [];

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const start = chunkIndex * chunkSize;
      const end = Math.min(start + chunkSize, buffer.byteLength);
      chunks.push({
        type: 'asset-payload-chunk',
        assetId,
        hash,
        chunkIndex,
        totalChunks,
        data: buffer.slice(start, end),
      });
    }

    return chunks;
  }

  public requestPayload(source: AssetPayloadSource): Promise<Blob> {
    const transfer = this.getOrCreateTransfer(source.assetId, source.hash);
    transfer.state = 'pending';
    this.updateProgress(source.assetId, {
      receivedBytes: transfer.receivedBytes,
      totalBytes: transfer.totalChunks ? transfer.totalChunks * DEFAULT_CHUNK_SIZE : undefined,
      state: 'pending',
    });

    if (source.transport === 'p2p' && this._sendP2PRequest) {
      this._sendP2PRequest({ type: 'asset-payload-request', assetId: source.assetId, hash: source.hash });
    }

    if (source.transport === 'p2p' && source.payloadUri) {
      transfer.timer = setTimeout(() => {
        if (!transfer.fallbackStarted && transfer.state === 'pending') {
          transfer.fallbackStarted = true;
          void this.fetchPayload(source, transfer).catch((error) => {
            if (transfer.state !== 'complete') {
              transfer.state = 'failed';
              transfer.reject(error);
            }
          });
        }
      }, this._p2pTimeoutMs);
    }

    if (source.transport === 'http') {
      void this.fetchPayload(source, transfer).catch((error) => {
        if (transfer.state !== 'complete') {
          transfer.state = 'failed';
          transfer.reject(error);
        }
      });
    }

    return transfer.promise;
  }

  public getPayloadProgress(assetId: string): AssetPayloadProgress {
    return this._progress.get(assetId) ?? { receivedBytes: 0, state: 'pending' };
  }

  public async registerAvailablePayload(assetId: string, hash: string, payload: Blob): Promise<void> {
    const chunks = await AssetPayloadDelivery.chunkPayload(assetId, hash, payload);
    this._availablePayloads.set(assetId, { hash, chunks });
  }

  public getAssetChunk(assetId: string, hash: string, chunkIndex: number): AssetPayloadChunkMessage {
    const available = this._availablePayloads.get(assetId);
    if (!available || available.hash !== hash) {
      throw new Error(`No available payload for '${assetId}' or hash mismatch`);
    }
    const chunk = available.chunks[chunkIndex];
    if (!chunk) {
      throw new Error(`Chunk ${chunkIndex} unavailable for '${assetId}'`);
    }
    return chunk;
  }

  public getAvailablePayloadChunks(assetId: string, hash: string): AssetPayloadChunkMessage[] {
    const available = this._availablePayloads.get(assetId);
    if (!available || available.hash !== hash) {
      throw new Error(`No available payload for '${assetId}' or hash mismatch`);
    }
    return [...available.chunks];
  }

  public registerChunk(message: AssetPayloadChunkMessage): void {
    this.receiveP2PChunk(message);
  }

  public setP2PRequestSender(sender: (request: AssetPayloadRequestMessage) => void): void {
    this._sendP2PRequest = sender;
  }

  public async registerReceivedPayload(assetId: string, payload: Blob, expectedHash: string): Promise<Blob> {
    const actualHash = await sha256Hash(payload);
    if (actualHash !== expectedHash) {
      this.updateProgress(assetId, {
        receivedBytes: 0,
        state: 'failed',
        error: `Hash mismatch: expected ${expectedHash} got ${actualHash}`,
      });
      throw new Error(`Asset payload hash mismatch for '${assetId}'`);
    }

    await this.registerAvailablePayload(assetId, actualHash, payload);
    this.updateProgress(assetId, {
      receivedBytes: payload.size,
      totalBytes: payload.size,
      state: 'complete',
    });
    return payload;
  }

  public receiveP2PChunk(message: AssetPayloadChunkMessage): void {
    const transfer = this.getOrCreateTransfer(message.assetId, message.hash);
    if (transfer.state !== 'pending') return;
    if (message.hash !== transfer.hash) return;
    if (message.totalChunks <= 0) return;
    if (transfer.totalChunks === undefined) {
      transfer.totalChunks = message.totalChunks;
    }
    if (message.totalChunks !== transfer.totalChunks) return;
    if (message.chunkIndex < 0 || message.chunkIndex >= message.totalChunks) return;
    if (transfer.chunks.has(message.chunkIndex)) return;

    transfer.chunks.set(message.chunkIndex, new Uint8Array(message.data));
    transfer.receivedBytes += message.data.byteLength;

    this.updateProgress(message.assetId, {
      receivedBytes: transfer.receivedBytes,
      totalBytes: transfer.totalChunks * DEFAULT_CHUNK_SIZE,
      state: 'in-flight',
    });

    if (transfer.chunks.size === transfer.totalChunks) {
      void this.completeTransfer(transfer);
    }
  }

  private getOrCreateTransfer(assetId: string, hash: string): PendingTransfer & { promise: Promise<Blob> } {
    const existing = this._pendingTransfers.get(assetId) as PendingTransfer & { promise: Promise<Blob> } | undefined;
    if (existing) return existing;

    let resolve: (value: Blob) => void;
    let reject: (reason?: unknown) => void;
    const promise = new Promise<Blob>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    const transfer: PendingTransfer & { promise: Promise<Blob> } = {
      assetId,
      hash,
      totalChunks: undefined,
      chunks: new Map(),
      receivedBytes: 0,
      resolve: resolve!,
      reject: reject!,
      timer: null,
      fallbackStarted: false,
      state: 'pending',
      promise,
    } as PendingTransfer & { promise: Promise<Blob> };

    this._pendingTransfers.set(assetId, transfer);
    this.updateProgress(assetId, { receivedBytes: 0, state: 'pending' });
    return transfer;
  }

  private async completeTransfer(transfer: PendingTransfer & { promise: Promise<Blob> }): Promise<void> {
    if (transfer.state !== 'pending') return;
    transfer.state = 'complete';
    if (transfer.timer) {
      clearTimeout(transfer.timer);
      transfer.timer = null;
    }

    const totalByteLength = Array.from(transfer.chunks.values()).reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const assembled = new Uint8Array(totalByteLength);
    let offset = 0;
    for (let chunkIndex = 0; chunkIndex < (transfer.totalChunks ?? 0); chunkIndex += 1) {
      const chunk = transfer.chunks.get(chunkIndex);
      if (!chunk) {
        transfer.state = 'failed';
        transfer.reject(new Error(`Missing chunk ${chunkIndex} for '${transfer.assetId}'`));
        return;
      }
      assembled.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const blob = new Blob([assembled.buffer]);
    const hash = await sha256Hash(blob);
    if (hash !== transfer.hash) {
      transfer.state = 'failed';
      transfer.reject(new Error(`Asset payload hash mismatch for '${transfer.assetId}'`));
      this.updateProgress(transfer.assetId, {
        receivedBytes: totalByteLength,
        totalBytes: totalByteLength,
        state: 'failed',
        error: `Hash mismatch for '${transfer.assetId}'`,
      });
      this._pendingTransfers.delete(transfer.assetId);
      return;
    }

    this.updateProgress(transfer.assetId, {
      receivedBytes: totalByteLength,
      totalBytes: totalByteLength,
      state: 'complete',
    });
    transfer.resolve(blob);
    this._pendingTransfers.delete(transfer.assetId);
  }

  private async fetchPayload(source: AssetPayloadSource, transfer: PendingTransfer & { promise: Promise<Blob> }): Promise<void> {
    if (!source.payloadUri) {
      throw new Error(`No payloadUri available for HTTP fallback of '${source.assetId}'`);
    }

    const controller = new AbortController();
    this._abortControllers.set(source.assetId, controller);
    const timeout = setTimeout(() => controller.abort(), this._httpTimeoutMs);
    try {
      const response = await fetch(source.payloadUri, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`HTTP payload fetch failed for '${source.assetId}': ${response.status} ${response.statusText}`);
      }
      const blob = await response.blob();
      const verifiedBlob = await this.registerReceivedPayload(source.assetId, blob, source.hash);
      if (transfer.state === 'pending') {
        transfer.resolve(verifiedBlob);
      }
    } finally {
      clearTimeout(timeout);
      this._abortControllers.delete(source.assetId);
    }
  }

  public abortTransfer(assetId: string): void {
    const transfer = this._pendingTransfers.get(assetId);
    if (!transfer) {
      const controller = this._abortControllers.get(assetId);
      if (controller) {
        controller.abort();
        this._abortControllers.delete(assetId);
      }
      return;
    }

    if (transfer.timer) {
      clearTimeout(transfer.timer);
      transfer.timer = null;
    }
    transfer.chunks.clear();
    transfer.state = 'failed';
    transfer.reject(new Error(`Transfer aborted for '${assetId}'`));
    this._pendingTransfers.delete(assetId);

    const controller = this._abortControllers.get(assetId);
    if (controller) {
      controller.abort();
      this._abortControllers.delete(assetId);
    }

    this.updateProgress(assetId, {
      receivedBytes: 0,
      state: 'failed',
      error: 'Transfer aborted',
    });
  }

  private updateProgress(assetId: string, progress: AssetPayloadProgress): void {
    this._progress.set(assetId, progress);
  }
}
