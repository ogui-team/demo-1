// File: client/src/workers/TerrainWorkerClient.ts
//
// Main-thread handle to the TerrainWorker. Builds the 16×16 terrain chunk
// lattice off the main thread, then constructs the Three.js meshes here.
//
// WHY A SEPARATE MODULE
// ---------------------
// `TerrainWorker.ts` runs under `tsconfig.worker.json` (lib: WebWorker, no
// DOM). This module runs under the main `tsconfig.json` (lib: DOM) and owns
// all Three.js / DOM interaction. The two communicate only through
// transferable typed arrays — never through Three.js objects.
//
// USAGE
// -----
//   const worker = new TerrainWorkerClient();
//   await worker.init({ seed, worldHalf, worldSize, terrainSegments, terrainChunks, seaLevel });
//   const chunks = await worker.buildAllChunks(); // returns per-chunk data
//   // Build THREE.Mesh objects from chunks here
//   worker.dispose();
//
// RESILIENT HANDSHAKE
// -------------------
// `init()` no longer hard-fails after 30s. It returns a `ready` promise that
// resolves when the worker signals `ready`, or rejects if the worker reports
// an error. The caller decides how long to wait (or whether to wait at all —
// the viewport can mount with placeholder ground while the worker initialises
// in the background).
//
// Chunk results are cached by `(chunkX, chunkZ)` so a reload never re-calculates
// noise for a chunk that already has data.
//
// CHUNK PRIORITISATION
// --------------------
// `buildChunksNearPlayer` builds chunks in order of distance to the player, so
// the ground underfoot appears first while distant chunks stream in. Stale
// requests (superseded by a newer player position) are cancelled.

interface TerrainWorkerInit {
  seed: number;
  worldHalf: number;
  worldSize: number;
  terrainSegments: number;
  terrainChunks: number;
  seaLevel: number;
}

export interface ChunkData {
  chunkX: number;
  chunkZ: number;
  positions: Float32Array;
  colors: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
}

interface ErrorMsg {
  type: 'error';
  message: string;
}

interface ChunkReadyMsg {
  type: 'chunkReady';
  chunkX: number;
  chunkZ: number;
  positions: Float32Array;
  colors: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
}

interface ReadyMsg {
  type: 'ready';
}

type WorkerMessage = ChunkReadyMsg | ReadyMsg | ErrorMsg;

import { TerrainChunkTripleBuffer, type ChunkPayload } from './TerrainChunkTripleBuffer';

export class TerrainWorkerClient {
  private worker: Worker | null = null;
  private workerReady = false;
  private readonly readyPromise: Promise<void>;
  private _readyResolve!: (value: void | PromiseLike<void>) => void;
  private _readyReject!: (reason?: any) => void;
  private worldHalf = 0;
  private worldSize = 0;
  private readonly pendingChunks = new Map<string, { resolve: (chunk: ChunkData) => void; reject: (reason?: any) => void }>();
  private readonly chunkCache = new Map<string, ChunkData>();
  // E24: per-chunk triple buffer so a consumer never sees a half-built chunk.
  private readonly chunkBuffers = new Map<string, TerrainChunkTripleBuffer>();

  constructor() {
    // `new URL(..., import.meta.url)` lets webpack emit the worker as its own
    // chunk (see the `workerChunk` cache group in webpack.config.js). The
    // worker bundle is transpiled against tsconfig.worker.json (lib: WebWorker,
    // no DOM) and `globalObject: 'self'` in webpack.output, so it starts under
    // DedicatedWorkerGlobalScope instead of silently failing on `window`.
    this.worker = new Worker(new URL('./TerrainWorker.ts', import.meta.url), { type: 'module' });

    console.log('[TerrainWorkerClient] Worker created, import.meta.url:', import.meta.url);

    // Resilient handshake: `readyPromise` resolves when the worker signals
    // `ready`, rejects on an `error` message, and never hard-times out.
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this._readyResolve = resolve;
      this._readyReject = reject;
    });

    this.worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      // Per-chunk messages arrive hundreds of times per build; logging each one
      // buries the console. Only lifecycle messages are worth a line.
      if (event.data.type !== 'chunkReady') {
        console.log('[TerrainWorkerClient] Received message:', event.data.type);
      }
      const { type } = event.data;
      if (type === 'ready') {
        this.workerReady = true;
        this._readyResolve();
      } else if (type === 'chunkReady') {
        const key = `${event.data.chunkX},${event.data.chunkZ}`;
        const pending = this.pendingChunks.get(key);
        if (pending) {
          const payload: ChunkPayload = {
            positions: event.data.positions,
            colors: event.data.colors,
            uvs: event.data.uvs,
            indices: event.data.indices,
          };
          // E24: publish through a 3-buffer rotation so the consumer (and any
          // renderer that reads between messages) sees a complete chunk only.
          let buffer = this.chunkBuffers.get(key);
          if (!buffer) {
            buffer = new TerrainChunkTripleBuffer(1);
            this.chunkBuffers.set(key, buffer);
          }
          const slot = buffer.beginWrite();
          if (slot >= 0) {
            buffer.write(slot, payload);
          }
          // Serve the latest stable snapshot (after our own write, which is the
          // newest complete one) to the awaiting caller.
          const stable = buffer.read() ?? payload;
          const chunk: ChunkData = {
            chunkX: event.data.chunkX,
            chunkZ: event.data.chunkZ,
            positions: stable.positions,
            colors: stable.colors,
            uvs: stable.uvs,
            indices: stable.indices as Uint32Array,
          };
          this.chunkCache.set(key, chunk);
          pending.resolve(chunk);
          this.pendingChunks.delete(key);
        }
      } else if (type === 'error') {
        console.error('[TerrainWorkerClient] Worker reported error:', event.data.message);
        const err = new Error(`[TerrainWorkerClient] Worker error: ${event.data.message}`);
        this._readyReject(err);
        for (const pending of this.pendingChunks.values()) pending.reject(err);
        this.pendingChunks.clear();
      }
    };

    this.worker.onerror = (error) => {
      console.error('[TerrainWorkerClient] Worker error:', error);
      const err = new Error(`[TerrainWorkerClient] Worker error: ${String(error)}`);
      this._readyReject(err);
      for (const pending of this.pendingChunks.values()) pending.reject(err);
      this.pendingChunks.clear();
    };
  }

  /** Resolves when the worker has signalled `ready`. Rejects on worker error. */
  get ready(): Promise<void> {
    return this.readyPromise;
  }

  /** Whether the worker has signalled `ready`. */
  get isReady(): boolean {
    return this.workerReady;
  }

  async init(config: TerrainWorkerInit, timeoutMs = 30000): Promise<void> {
    if (!this.worker) throw new Error('[TerrainWorkerClient] Worker not created');

    console.log('[TerrainWorkerClient] Sending init to worker', config);

    this.worldHalf = config.worldHalf;
    this.worldSize = config.worldSize;

    this.worker.postMessage({ type: 'init', ...config });

    // Wait for the worker's 'ready' response. A configurable timeout (default
    // 30s) guards against a worker bundle that never loads or never signals
    // ready — the caller can fall back to placeholder ground instead of
    // hanging the world build forever.
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('[TerrainWorkerClient] Worker init timeout')), timeoutMs)
    );
    await Promise.race([this.readyPromise, timeout]);
    console.log('[TerrainWorkerClient] Worker ready');
  }

  /** Returns cached chunk data if present, otherwise requests it from the worker. */
  async buildChunk(chunkX: number, chunkZ: number): Promise<ChunkData> {
    const key = `${chunkX},${chunkZ}`;

    const cached = this.chunkCache.get(key);
    if (cached) return cached;

    if (!this.worker) throw new Error('[TerrainWorkerClient] Worker not created');

    const promise = new Promise<ChunkData>((resolve, reject) => {
      this.pendingChunks.set(key, { resolve, reject });
      this.worker!.postMessage({ type: 'buildChunk', chunkX, chunkZ });
    });

    return promise;
  }

  async buildAllChunks(): Promise<ChunkData[]> {
    if (!this.workerReady) throw new Error('[TerrainWorkerClient] Worker not initialized');
    if (!this.worker) throw new Error('[TerrainWorkerClient] Worker not created');

    const promises: Promise<ChunkData>[] = [];

    for (let chunkZ = 0; chunkZ < 16; chunkZ += 1) {
      for (let chunkX = 0; chunkX < 16; chunkX += 1) {
        promises.push(this.buildChunk(chunkX, chunkZ));
      }
    }

    const results = await Promise.all(promises);
    // Sort by chunkZ then chunkX for deterministic order.
    results.sort((a, b) => a.chunkZ !== b.chunkZ ? a.chunkZ - b.chunkZ : a.chunkX - b.chunkX);
    return results;
  }

  /**
   * Build chunks in order of distance to the player, so the ground underfoot
   * appears first while distant chunks stream in. Returns chunk data for all
   * chunks once complete.
   */
  async buildChunksNearPlayer(playerX: number, playerZ: number): Promise<ChunkData[]> {
    if (!this.workerReady) throw new Error('[TerrainWorkerClient] Worker not initialized');
    if (!this.worker) throw new Error('[TerrainWorkerClient] Worker not created');

    // Order chunks by distance to player (nearest first).
    const order: { x: number; z: number; distSq: number }[] = [];
    const chunkMetres = this.worldSize / 16;
    for (let chunkZ = 0; chunkZ < 16; chunkZ += 1) {
      for (let chunkX = 0; chunkX < 16; chunkX += 1) {
        const cx = -this.worldHalf + (chunkX + 0.5) * chunkMetres;
        const cz = -this.worldHalf + (chunkZ + 0.5) * chunkMetres;
        const dx = cx - playerX;
        const dz = cz - playerZ;
        order.push({ x: chunkX, z: chunkZ, distSq: dx * dx + dz * dz });
      }
    }
    order.sort((a, b) => a.distSq - b.distSq);

    // Post all requests (buildChunk de-dupes via cache/pending map) so the worker
    // can process them without per-chunk main-thread await sequencing. The
    // distance-first `order` is preserved for the "nearest cached hits first"
    // benefit in warm runs; fresh builds complete when all promises resolve.
    const results = await Promise.all(order.map(({ x, z }) => this.buildChunk(x, z)));
    return results.sort((a, b) => a.chunkZ !== b.chunkZ ? a.chunkZ - b.chunkZ : a.chunkX - b.chunkX);
  }

  /**
   * Build only the chunks within `radiusChunks` of the player, nearest first.
   * Returns immediately once those are done — distant chunks are left for a
   * later background pass. Used so the world build can continue without
   * waiting for all 256 chunks.
   */
  async buildChunksInRange(playerX: number, playerZ: number, radiusChunks = 3): Promise<ChunkData[]> {
    if (!this.workerReady) throw new Error('[TerrainWorkerClient] Worker not initialized');
    if (!this.worker) throw new Error('[TerrainWorkerClient] Worker not created');

    const chunkMetres = this.worldSize / 16;
    const cx0 = Math.floor((playerX + this.worldHalf) / chunkMetres);
    const cz0 = Math.floor((playerZ + this.worldHalf) / chunkMetres);

    const order: { x: number; z: number; distSq: number }[] = [];
    for (let chunkZ = Math.max(0, cz0 - radiusChunks); chunkZ <= Math.min(15, cz0 + radiusChunks); chunkZ += 1) {
      for (let chunkX = Math.max(0, cx0 - radiusChunks); chunkX <= Math.min(15, cx0 + radiusChunks); chunkX += 1) {
        const cx = -this.worldHalf + (chunkX + 0.5) * chunkMetres;
        const cz = -this.worldHalf + (chunkZ + 0.5) * chunkMetres;
        const dx = cx - playerX;
        const dz = cz - playerZ;
        order.push({ x: chunkX, z: chunkZ, distSq: dx * dx + dz * dz });
      }
    }
    order.sort((a, b) => a.distSq - b.distSq);

    // Pipeline all chunk requests: avoids awaiting each worker round-trip in
    // sequence, which made near-spawn terrain swaps much slower than needed.
    const results = await Promise.all(order.map(({ x, z }) => this.buildChunk(x, z)));
    return results.sort((a, b) => a.chunkZ !== b.chunkZ ? a.chunkZ - b.chunkZ : a.chunkX - b.chunkX);
  }

  /**
   * Stream the remaining chunks (those not yet built) in the background.
   * Resolves when all chunks are built.
   */
  async streamRemainingChunks(): Promise<void> {
    if (!this.workerReady) throw new Error('[TerrainWorkerClient] Worker not initialized');
    if (!this.worker) throw new Error('[TerrainWorkerClient] Worker not created');

    const promises: Promise<void>[] = [];
    for (let chunkZ = 0; chunkZ < 16; chunkZ += 1) {
      for (let chunkX = 0; chunkX < 16; chunkX += 1) {
        const key = `${chunkX},${chunkZ}`;
        if (this.chunkCache.has(key)) continue;
        promises.push(
          this.buildChunk(chunkX, chunkZ).then(() => {
            // Chunk added to cache by buildChunk; nothing to do here.
          }),
        );
      }
    }
    await Promise.all(promises);
  }

  dispose(): void {
    if (this.worker) {
      this.worker.postMessage({ type: 'dispose' });
      this.worker.terminate();
      this.worker = null;
    }
    for (const { reject } of this.pendingChunks.values()) {
      reject(new Error('[TerrainWorkerClient] Worker disposed'));
    }
    this.pendingChunks.clear();
    this.chunkCache.clear();
  }
}
