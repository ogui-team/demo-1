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

interface TerrainWorkerInit {
  seed: number;
  worldHalf: number;
  worldSize: number;
  terrainSegments: number;
  terrainChunks: number;
  seaLevel: number;
}

interface ChunkData {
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

export class TerrainWorkerClient {
  private worker: Worker | null = null;
  private workerReady = false;
  private readonly pendingChunks = new Map<string, { resolve: (chunk: ChunkData) => void; reject: (reason?: any) => void }>();

  constructor() {
    // `new URL(..., import.meta.url)` lets webpack emit the worker as its own
    // chunk (see the `workerChunk` cache group in webpack.config.js).
    this.worker = new Worker(new URL('./TerrainWorker.ts', import.meta.url), { type: 'module' });

    console.log('[TerrainWorkerClient] Worker created, import.meta.url:', import.meta.url);
    this.worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      console.log('[TerrainWorkerClient] Received message:', event.data.type);
      const { type } = event.data;
      if (type === 'ready') {
        this.workerReady = true;
      } else if (type === 'chunkReady') {
        const key = `${event.data.chunkX},${event.data.chunkZ}`;
        const pending = this.pendingChunks.get(key);
        if (pending) {
          pending.resolve({
            chunkX: event.data.chunkX,
            chunkZ: event.data.chunkZ,
            positions: event.data.positions,
            colors: event.data.colors,
            uvs: event.data.uvs,
            indices: event.data.indices,
          });
          this.pendingChunks.delete(key);
        }
      } else if (type === 'error') {
        console.error('[TerrainWorkerClient] Worker reported error:', event.data.message);
      }
    };

    this.worker.onerror = (error) => {
      console.error('[TerrainWorkerClient] Worker error:', error);
    };
  }

  async init(config: TerrainWorkerInit): Promise<void> {
    if (!this.worker) throw new Error('[TerrainWorkerClient] Worker not created');

    console.log('[TerrainWorkerClient] Sending init to worker', config);

    this.worker.postMessage({ type: 'init', ...config });

    // Wait for the worker's 'ready' response (with timeout).
    // A worker error during init rejects immediately instead of waiting for the
    // 30s timeout, so the real failure surfaces instead of a silent hang.
    let initReject: ((reason?: any) => void) | null = null;
    const initPromise = new Promise<void>((_resolve, reject) => {
      initReject = reject;
    });

    const worker = this.worker;
    if (!worker) throw new Error('[TerrainWorkerClient] Worker not created');
    const originalHandler = worker.onmessage;
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const { type } = event.data;
      if (type === 'error' && initReject) {
        const reject = initReject;
        initReject = null;
        reject(new Error(`[TerrainWorkerClient] Worker init failed: ${event.data.message}`));
        return;
      }
      if (originalHandler) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-call
        (originalHandler as (event: MessageEvent<WorkerMessage>) => void)(event);
      }
    };

    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('[TerrainWorkerClient] Worker init timeout after 30s')), 30000)
    );
    while (!this.workerReady) {
      await Promise.race([initPromise, new Promise((resolve) => setTimeout(resolve, 10)), timeout]);
    }
    initReject = null;
    console.log('[TerrainWorkerClient] Worker ready');
  }

  private async buildChunk(chunkX: number, chunkZ: number): Promise<ChunkData> {
    if (!this.worker) throw new Error('[TerrainWorkerClient] Worker not created');

    const key = `${chunkX},${chunkZ}`;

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
  }
}
