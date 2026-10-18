/**
 * 4-runtime/runtime/SimulationWorkerClient.ts
 *
 * Main-thread handle to the simulation worker (client/src/workers/SimulationWorker.ts).
 *
 * Owns the SharedArrayBuffer transform region, the worker lifecycle, and the
 * degradation path when SharedArrayBuffer is unavailable (falls back to a
 * main-thread passthrough so the game keeps running).
 *
 * The render thread never calls Atomics.wait; it polls the atomic head index
 * between frames and interpolates via {@link TransformSABLayout} views.
 */

import { buildTransformSABLayout, type TransformSABViews } from '@engine/0-foundation/memory/TransformSABLayout';

export interface SimulationWorkerClientConfig {
  /** URL of the worker script. Defaults to the bundled SimulationWorker. */
  workerUrl?: string;
  /** Max entities the shared transform region must hold. */
  capacity?: number;
  /** Force the main-thread fallback even when SharedArrayBuffer exists. */
  forceFallback?: boolean;
}

export interface SimulationFrame {
  /** Monotonic frame stamp written by the worker. */
  readonly frame: number;
  /** Number of entities with transforms this frame. */
  readonly count: number;
}

export interface SimBody {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  isStatic: boolean;
  shape: 'sphere' | 'aabb';
  radius: number;
  halfExtents: { x: number; y: number; z: number };
}

interface ClientState {
  readonly views: TransformSABViews;
  readonly layout: ReturnType<typeof buildTransformSABLayout>;
  /** Shared buffer transferred to the worker (null in fallback mode). */
  readonly buffer: SharedArrayBuffer | ArrayBuffer | null;
  readonly worker: Worker | null;
  readonly fallback: boolean;
}

export class SimulationWorkerClient {
  private readonly workerUrl: string;
  private readonly capacity: number;
  private readonly forceFallback: boolean;

  private state: ClientState | null = null;
  private disposed = false;

  constructor(config: SimulationWorkerClientConfig = {}) {
    this.workerUrl = config.workerUrl ?? '@engine/workers/SimulationWorker';
    this.capacity = Math.max(1, config.capacity ?? 1024);
    this.forceFallback = config.forceFallback ?? false;
  }

  /** Whether a shared buffer is in use (cross-origin isolated page) or fallback. */
  get shared(): boolean {
    return this.state ? !this.state.fallback : false;
  }

  /** Whether the client has been started. */
  get started(): boolean {
    return this.state !== null;
  }

  /** Whether the client has been disposed. */
  get destroyed(): boolean {
    return this.disposed;
  }

  /** Start the worker and transfer the shared buffer. Resolves when ready. */
  async start(): Promise<void> {
    if (this.disposed) throw new Error('[SimulationWorkerClient] client is disposed');
    if (this.state) return;

    const shared =
      !this.forceFallback && typeof SharedArrayBuffer !== 'undefined';

    let buffer: SharedArrayBuffer | ArrayBuffer | null = null;
    if (shared) {
      try {
        buffer = new SharedArrayBuffer(this.layoutBytes());
      } catch {
        buffer = null;
      }
    }
    // Fall back to a private ArrayBuffer so views always exist; the worker is
    // simply not started and the main thread reads identity transforms.
    if (!buffer) {
      buffer = new ArrayBuffer(this.layoutBytes());
    }

    let worker: Worker | null = null;
    if (buffer instanceof SharedArrayBuffer) {
      try {
        worker = new Worker(this.workerUrl, { type: 'module' });
      } catch {
        worker = null;
      }
    }

    const layout = buildTransformSABLayout(this.capacity);
    const views = layout.views(buffer);

    if (worker && buffer) {
      worker.postMessage(
        {
          type: 'init',
          buffer,
          capacity: this.capacity,
          gravity: { x: 0, y: -9.8, z: 0 },
        } as unknown as Transferable[],
        [buffer],
      );
      await this.awaitReady(worker);
    }

    this.state = { views, layout, buffer, worker, fallback: !(worker && buffer) };
  }

  /** Stop the worker and release the buffer. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const state = this.state;
    this.state = null;
    if (!state) return;
    if (state.worker) {
      try {
        state.worker.postMessage({ type: 'dispose' } as unknown as Transferable[]);
      } catch {
        // worker may already be gone
      }
      state.worker.terminate();
    }
  }

  /** Submit a simulation tick delta-time to the worker. */
  tick(dt: number): void {
    const state = this.state;
    if (!state || state.fallback || !state.worker) return;
    state.worker.postMessage({ type: 'tick', dt } as unknown as Transferable[]);
  }

  /** Initialize the optional Rapier narrowphase in the worker with a gravity vector. */
  initRapier(gravity: { x: number; y: number; z: number }): void {
    const state = this.state;
    if (!state || state.fallback || !state.worker) return;
    state.worker.postMessage({ type: 'initRapier', gravity } as unknown as Transferable[]);
  }

  /** Sync body poses to the worker, step one Rapier frame, and read results back into the SAB. */
  tickRapier(dt: number, bodies: SimBody[]): void {
    const state = this.state;
    if (!state || state.fallback || !state.worker) return;
    state.worker.postMessage({ type: 'tick', dt, bodies } as unknown as Transferable[]);
  }

  /** Read the latest interpolated transform for entity index `index` at `alpha`. */
  readTransform(index: number, alpha: number, out: { x: number; y: number; z: number }): boolean {
    const state = this.state;
    if (!state) return false;
    const { views } = state;
    const count = views.currX.length;
    if (index < 0 || index >= count) return false;
    const a = Math.max(0, Math.min(1, alpha));
    out.x = views.prevX[index] + (views.currX[index] - views.prevX[index]) * a;
    out.y = views.prevY[index] + (views.currY[index] - views.prevY[index]) * a;
    out.z = views.prevZ[index] + (views.currZ[index] - views.prevZ[index]) * a;
    return true;
  }

  /** Latest frame stamp from the worker (0 in fallback). */
  frame(): number {
    const state = this.state;
    if (!state) return 0;
    return state.views.frameCounter[0];
  }

  /** Number of entities the shared region holds. */
  getCapacity(): number {
    return this.capacity;
  }

  private layoutBytes(): number {
    return buildTransformSABLayout(this.capacity).byteLength;
  }

  private awaitReady(worker: Worker): Promise<void> {
    return new Promise((resolve, reject) => {
      const onMessage = (event: MessageEvent) => {
        const data = event.data as { type?: string };
        if (data && data.type === 'ready') {
          cleanup();
          resolve();
        }
      };
      const onError = (err: ErrorEvent) => {
        cleanup();
        reject(new Error(`[SimulationWorkerClient] worker error: ${err.message}`));
      };
      const cleanup = () => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      // Timeout so a silent worker doesn't hang startup forever.
      setTimeout(() => {
        if (!this.disposed) {
          cleanup();
          resolve(); // degraded: proceed without ready handshake
        }
      }, 2000);
    });
  }
}

// Default export for convenience.
export default SimulationWorkerClient;
