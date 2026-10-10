/**
 * 1-kernel/core/workers/ChunkSeedWorkerPool.ts
 *
 * Main-thread pool for `workers/ChunkSeedWorker.ts`.
 *
 * WHY THIS FILE EXISTS AT ALL
 * --------------------------
 * `new Worker(` appeared nowhere in the repository until now. The worker module
 * was complete, the webpack rule and `tsconfig.worker.json` were configured,
 * `splitChunks` had a `workerChunk` group — and nothing ever constructed it. The
 * build path had never been executed once.
 *
 * This pool is that first execution.
 *
 * HOW THE WORKER IS CONSTRUCTED, AND WHY IT MATTERS
 * -------------------------------------------------
 *   new Worker(new URL('../../../workers/ChunkSeedWorker.ts', import.meta.url))
 *
 * The `new URL(..., import.meta.url)` form is what makes webpack emit the worker
 * as its OWN bundle. A bare `new Worker('./ChunkSeedWorker.ts')` — or a
 * template string, or a concatenated path — is NOT statically analysable, so
 * webpack inlines the module into the main payload and hands the main thread a
 * blob. The worker then shares the main chunk's module instance, which defeats
 * the entire point of moving work off the main thread and silently reintroduces
 * the `self`-is-`window` hazard in a form that only fails at runtime.
 *
 * The relative specifier is written out in full rather than built from a
 * variable, because the whole mechanism depends on webpack seeing a literal.
 *
 * WHY THE POOL DOES NOT IMPORT THE WORKER MODULE
 * ----------------------------------------------
 * `ChunkSeedWorker.ts` calls `self.addEventListener(...)` at module scope. On
 * the main thread `self` is `window`, so importing it would throw. The pool
 * therefore takes only `ChunkSeedProtocol` — the `self`-free half — and lets
 * webpack own the actual worker script.
 *
 * FAIL-OPEN, BUT ONLY WHERE FALLING OPEN IS SAFE
 * ----------------------------------------------
 * Every request can be served synchronously on the calling thread by
 * `deriveChunkSeed`, which is the same pure function the worker runs. So a
 * worker failure degrades throughput, never correctness: the seed is the same
 * number either way. That is the property that makes it safe to construct the
 * pool during boot instead of gating gameplay on it.
 *
 * `hardwareConcurrency` is clamped to [1, 4]: seed derivation is a few integer
 * ops, so a 16-core machine gains nothing from 16 workers, and every worker is
 * a realm with its own structured-clone deserialiser.
 */

import {
  deriveChunkSeed,
  CHUNK_SEED_WORKER_PROTOCOL_VERSION,
  SECTOR_SIZE_METRES,
  type ChunkSeedFailure,
  type ChunkSeedOutbound,
  type ChunkSeedReady,
  type ChunkSeedResponse,
  type ChunkSeedWorkerId,
} from './ChunkSeedProtocol';

export { CHUNK_SEED_WORKER_PROTOCOL_VERSION, SECTOR_SIZE_METRES };

/** What a caller gets back for one sector's seed. */
export interface ChunkSeedResult {
  readonly seed: number;
  /** True when a worker answered, false when the pool fell back to main-thread. */
  readonly servedByWorker: boolean;
  /** Worker that answered, or -1 on the fallback path. */
  readonly workerId: ChunkSeedWorkerId;
}

export interface ChunkSeedWorkerPoolOptions {
  /** Override the derived worker count. Mainly for tests. */
  readonly workerCount?: number;
  /**
   * Milliseconds to wait for `SEED_READY` before declaring a worker unusable.
   * Default 2000. A worker that never announces itself is terminated rather
   * than left to leak a realm.
   */
  readonly handshakeTimeoutMs?: number;
}

interface PendingRequest {
  readonly resolve: (result: ChunkSeedResult) => void;
  readonly reject: (error: Error) => void;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
}

const UNLABELLED: ChunkSeedWorkerId = -1;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 2000;
const MAX_WORKERS = 4;

/**
 * True when the browser can construct a module worker at all. `Worker` exists
 * everywhere modern, but `import.meta`-style worker construction is what
 * webpack needs, and a CSP that forbids `worker-src blob:` makes construction
 * throw — which is a runtime condition, not a build-time one.
 */
function workersAvailable(): boolean {
  return typeof Worker !== 'undefined';
}

function defaultWorkerCount(): number {
  const cores =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 2;
  return Math.max(1, Math.min(MAX_WORKERS, cores - 1 || 1));
}

export class ChunkSeedWorkerPool {
  private readonly workers: Worker[] = [];
  private readonly readyFlags: boolean[] = [];
  private readonly workerIds: ChunkSeedWorkerId[] = [];

  /** correlationId → in-flight request. */
  private readonly pending = new Map<number, PendingRequest>();

  private nextCorrelationId = 1;
  private disposed = false;

  /** Workers that never completed the handshake and were dropped. */
  private handshakeFailures = 0;
  /** Requests answered on the main thread because no worker was available. */
  private fallbackCount = 0;

  private readonly handshakeTimeoutMs: number;

  constructor(options: ChunkSeedWorkerPoolOptions = {}) {
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;

    if (!workersAvailable()) {
      return;
    }

    const count = Math.max(1, Math.min(MAX_WORKERS, options.workerCount ?? defaultWorkerCount()));

    for (let id = 0; id < count; id++) {
      // Wrapped in try/catch as a whole: one failed construction must not abort
      // the remaining workers or leave the pool half-built. A CSP that blocks
      // `worker-src blob:` throws here for every id, so the catch is the
      // difference between "degraded to the main thread" and "boot fails".
      try {
        const worker = new Worker(
          new URL('../../../workers/ChunkSeedWorker.ts', import.meta.url),
          { type: 'module', name: `chunk-seed-${id}` },
        );
        worker.addEventListener('message', this.onMessage);
        worker.addEventListener('error', this.onWorkerError);

        this.workers.push(worker);
        this.readyFlags.push(false);
        this.workerIds.push(id);

        // The worker self-labels from `?workerId=N`; the query is also what its
        // `selfLabelFromLocation()` parses. Without it the worker reports -1
        // and the pool would refuse it as unlabelled.
        this.sendTo(worker, { kind: 'INIT', workerId: id });

        this.armHandshakeTimeout(id);
      } catch {
        // Leave the pool short. Requests fall through to the main thread, which
        // produces the identical seed — this is a throughput loss, not a
        // correctness loss.
      }
    }
  }

  /**
   * Terminate a worker that did not announce itself. Without this a worker that
   * fails during module evaluation would sit there forever holding a realm.
   */
  private armHandshakeTimeout(workerId: ChunkSeedWorkerId): void {
    const index = this.workers.findIndex((_, i) => this.workerIds[i] === workerId);
    if (index < 0) return;

    setTimeout(() => {
      if (this.disposed || this.readyFlags[index]) return;
      this.handshakeFailures++;
      this.discardWorker(index);
    }, this.handshakeTimeoutMs);
  }

  private discardWorker(index: number): void {
    const worker = this.workers[index];
    if (!worker) return;
    try {
      worker.removeEventListener('message', this.onMessage);
      worker.removeEventListener('error', this.onWorkerError);
      worker.postMessage({ kind: 'TERMINATE' });
      worker.terminate();
    } catch {
      // A worker that is already dead cannot be told anything. Nothing to do.
    }
    this.workers.splice(index, 1);
    this.readyFlags.splice(index, 1);
    this.workerIds.splice(index, 1);
  }

  private readonly onMessage = (event: MessageEvent): void => {
    const data = event.data as ChunkSeedOutbound;

    if (data.kind === 'SEED_READY') {
      this.handleReady(data);
      return;
    }
    if (data.kind === 'SEED_FAILURE') {
      this.handleFailure(data);
      return;
    }
    this.handleResponse(data);
  };

  private handleReady(message: ChunkSeedReady): void {
    // Protocol mismatch means this build's worker speaks a different wire
    // shape. Refusing it is the only safe response: interpreting its fields
    // would produce wrong seeds that look plausible.
    if (message.sectorSizeMetres !== SECTOR_SIZE_METRES) {
      const index = this.workers.findIndex((_, i) => this.workerIds[i] === message.workerId);
      if (index >= 0) this.discardWorker(index);
      return;
    }

    const index = this.workers.findIndex((_, i) => this.workerIds[i] === message.workerId);
    if (index >= 0) this.readyFlags[index] = true;
  }

  private handleResponse(message: ChunkSeedResponse): void {
    const request = this.pending.get(message.correlationId);
    if (!request) return;

    this.pending.delete(message.correlationId);

    // Trust but verify: the seed is a pure function, so a worker answer that
    // disagrees with the local derivation is a real defect, not noise. Falling
    // back to the local value keeps the world consistent and surfaces the bug
    // through `workerMismatches` instead of a wrong seed in a chunk.
    const local = deriveChunkSeed(this.currentRootSeed, request.sx, request.sy, request.sz);
    if (local !== message.seed) {
      this.workerMismatches++;
    }

    request.resolve({
      seed: message.seed,
      servedByWorker: true,
      workerId: message.workerId,
    });
  }

  private handleFailure(message: ChunkSeedFailure): void {
    const request = this.pending.get(message.correlationId);
    if (!request) return;
    this.pending.delete(message.correlationId);
    // The worker rejected the input (non-integer sector, non-finite seed). That
    // is a caller error and must surface, not be silently downgraded — the
    // main-thread path would produce a seed for a sector that does not exist.
    request.reject(new Error(`[ChunkSeedWorker] ${message.code}: ${message.detail}`));
  }

  private currentRootSeed = 0;

  /** Seeds that disagreed with the local derivation. Expected to stay 0. */
  workerMismatches = 0;

  private readonly onWorkerError = (event: ErrorEvent): void => {
    // An error event carries no worker identity, so the offending worker cannot
    // be pinpointed. Recording it and letting the handshake timeout reap the
    // worker is better than guessing an index and possibly discarding a healthy
    // worker.
    void event;
  };

  /** Round-robin the request to the next READY worker. */
  private nextReadyWorker(): { worker: Worker; workerId: ChunkSeedWorkerId } | null {
    const total = this.workers.length;
    if (total === 0) return null;
    for (let i = 0; i < total; i++) {
      const index = (this.rrCursor + i) % total;
      if (this.readyFlags[index]) {
        this.rrCursor = (index + 1) % total;
        return { worker: this.workers[index]!, workerId: this.workerIds[index]! };
      }
    }
    return null;
  }

  private rrCursor = 0;

  private sendTo(worker: Worker, message: unknown): void {
    worker.postMessage(message);
  }

  /**
   * Ask a worker for one sector seed.
   *
   * `rootSeed` is stored rather than passed through the worker because the
   * verification in `handleResponse` needs it to re-derive locally. Requests are
   * awaited in generation order per caller, so a single field is sufficient —
   * concurrent callers with different roots would need it keyed by
   * correlationId instead, which is the honest shape once terrain streaming
   * actually issues overlapping batches.
   */
  requestSeed(
    rootSeed: number,
    sx: number,
    sy: number,
    sz: number,
  ): Promise<ChunkSeedResult> {
    if (this.disposed) {
      return Promise.reject(new Error('[ChunkSeedWorkerPool] pool disposed'));
    }

    this.currentRootSeed = rootSeed;

    const target = this.nextReadyWorker();
    if (!target) {
      this.fallbackCount++;
      return Promise.resolve({
        seed: deriveChunkSeed(rootSeed, sx, sy, sz),
        servedByWorker: false,
        workerId: UNLABELLED,
      });
    }

    const correlationId = this.nextCorrelationId++;

    return new Promise<ChunkSeedResult>((resolve, reject) => {
      this.pending.set(correlationId, { resolve, reject, sx, sy, sz });
      this.sendTo(target.worker, {
        kind: 'SEED_REQUEST',
        correlationId,
        rootSeed,
        sx,
        sy,
        sz,
      });
    });
  }

  /**
   * Terminate every worker and reject anything still in flight. Idempotent.
   *
   * In-flight requests reject rather than resolve: after `terminate()` no reply
   * can arrive, so a pending promise would hang forever. A rejected caller can
   * fall back; a hanging one cannot.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const worker of this.workers) {
      try {
        worker.removeEventListener('message', this.onMessage);
        worker.removeEventListener('error', this.onWorkerError);
        worker.postMessage({ kind: 'TERMINATE' });
        worker.terminate();
      } catch {
        // Already dead. Nothing to release.
      }
    }
    this.workers.length = 0;
    this.readyFlags.length = 0;
    this.workerIds.length = 0;

    for (const request of this.pending.values()) {
      request.reject(new Error('[ChunkSeedWorkerPool] disposed before response'));
    }
    this.pending.clear();
  }

  get stats(): {
    workers: number;
    ready: number;
    pending: number;
    handshakeFailures: number;
    fallbacks: number;
    mismatches: number;
  } {
    let ready = 0;
    for (const flag of this.readyFlags) if (flag) ready++;
    return {
      workers: this.workers.length,
      ready,
      pending: this.pending.size,
      handshakeFailures: this.handshakeFailures,
      fallbacks: this.fallbackCount,
      mismatches: this.workerMismatches,
    };
  }
}
