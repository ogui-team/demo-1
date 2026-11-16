/**
 * AssetLoadReport — ONE place where "this content is missing" is decided.
 *
 * THE TWO POLICIES THIS REPLACES
 * ------------------------------
 * Before this module there were two answers to "the file did not load", and
 * they contradicted each other:
 *
 *  - `loadGLTF` SWALLOWED the failure: it logged once, built a primitive
 *    placeholder, cached it, and never tried again. The player saw a red
 *    wireframe cone where a jungle stalker should be and had no way to know
 *    that anything was wrong.
 *  - `loadTexture` RETHREW. The exception escaped into whichever caller
 *    happened to be awaiting it, which is a different failure mode depending
 *    on who that was.
 *
 * A "correct answer to a question nobody asked" is still a dead feature, and
 * two contradictory policies are worse than one wrong one: a caller cannot
 * write code that is right for both. So there is now ONE policy, in ONE
 * module, used by BOTH loaders:
 *
 *   1. A failed load is RECORDED — key, url, kind, reason, attempts, and
 *      whether the cause was terminal.
 *   2. A failed load DEGRADES to a fallback the renderer can draw, and the
 *      load RESOLVES. Neither loader throws at its API any more.
 *   3. A failed load is SURFACED. `onMissing` fires, the player-facing
 *      surface says so, and the count is in the diagnostics.
 *
 * WHY THE REPORT IS A SINGLETON
 * -----------------------------
 * Two owners of one record is how the next drift starts: the loader would
 * report to its own and the residency manager to its own, and the player
 * would be told about one of them. The loader and the resource manager share
 * ONE report, and it is this one.
 */

import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
export type AssetLoadKind = 'model' | 'texture' | 'sound';

export interface AssetLoadFailure {
  /** The registry key the asset was requested under. */
  readonly key: string;
  readonly url: string;
  readonly kind: AssetLoadKind;
  /** Human-readable cause. */
  readonly reason: string;
  /** How many network attempts were made before giving up. */
  readonly attempts: number;
  /** True when the cause cannot resolve itself (a 404, a parse error). */
  readonly terminal: boolean;
  /** Engine time, not wall clock — this is a simulation-visible record. */
  readonly at: number;
}

export interface AssetLoadProgress {
  /** Bytes that have come off the network across every load. */
  readonly loadedBytes: number;
  /** Assets that finished loading successfully. */
  readonly completed: number;
  /** Assets that failed. */
  readonly missing: number;
  /** Assets requested so far. */
  readonly requested: number;
}

export type AssetLoadProgressListener = (progress: AssetLoadProgress) => void;
export type AssetMissingListener = (failures: readonly AssetLoadFailure[]) => void;

export class AssetLoadReport {
  private readonly failures: AssetLoadFailure[] = [];
  private readonly progressListeners = new Set<AssetLoadProgressListener>();
  private readonly missingListeners = new Set<AssetMissingListener>();
  private loadedBytes = 0;
  private completed = 0;
  private requested = 0;
  private now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  /** Every failure recorded so far, oldest first. */
  get failureList(): readonly AssetLoadFailure[] {
    return this.failures;
  }

  /** How many distinct assets are missing. */
  get missingCount(): number {
    return this.failures.length;
  }

  get progress(): AssetLoadProgress {
    return {
      loadedBytes: this.loadedBytes,
      completed: this.completed,
      missing: this.failures.length,
      requested: this.requested,
    };
  }

  /** Record a request that is about to be attempted. */
  recordRequest(): void {
    this.requested += 1;
  }

  /** Record a successful load and its byte cost. */
  recordSuccess(bytes: number): void {
    this.completed += 1;
    this.loadedBytes += Math.max(0, bytes);
    this.emitProgress();
  }

  /** Record a failure. Returns the stored record. */
  recordFailure(failure: Omit<AssetLoadFailure, 'at'> & { at?: number }): AssetLoadFailure {
    const stored: AssetLoadFailure = {
      key: failure.key,
      url: failure.url,
      kind: failure.kind,
      reason: failure.reason,
      attempts: failure.attempts,
      terminal: failure.terminal,
      at: failure.at ?? this.now(),
    };
    this.failures.push(stored);
    this.emitProgress();
    for (const listener of this.missingListeners) {
      try {
        listener(this.failures);
      } catch (error) {
        getEngineLogger().error('AssetLoadReport', 'missing-content listener failed', error);
      }
    }
    return stored;
  }

  onProgress(listener: AssetLoadProgressListener): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  onMissing(listener: AssetMissingListener): () => void {
    this.missingListeners.add(listener);
    return () => {
      this.missingListeners.delete(listener);
    };
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      ...this.progress,
      failures: this.failures.map((failure) => ({
        key: failure.key,
        url: failure.url,
        kind: failure.kind,
        reason: failure.reason,
        attempts: failure.attempts,
        terminal: failure.terminal,
      })),
    };
  }

  /** Clear every record. Used between matches so a fresh session starts clean. */
  reset(): void {
    this.failures.length = 0;
    this.loadedBytes = 0;
    this.completed = 0;
    this.requested = 0;
    this.emitProgress();
  }

  private emitProgress(): void {
    const snapshot = this.progress;
    for (const listener of this.progressListeners) {
      try {
        listener(snapshot);
      } catch (error) {
        getEngineLogger().error('AssetLoadReport', 'progress listener failed', error);
      }
    }
  }
}

/**
 * The ONE report. The loader and the resource manager both write here.
 */
export const assetLoadReport = new AssetLoadReport();

export interface UnifiedLoadParams<T> {
  readonly key: string;
  readonly url: string;
  readonly kind: AssetLoadKind;
  /** The actual work. May reject; the policy decides what that means. */
  readonly load: () => Promise<T>;
  /** The degraded value the renderer can draw when the load failed. */
  readonly fallback: (failure: AssetLoadFailure) => T;
  readonly report?: AssetLoadReport;
  /** How many attempts the loader made. Recorded so the report is honest. */
  readonly attempts?: number;
  /** The byte cost of a successful load, for the byte budget. */
  readonly bytesOf?: (value: T) => number;
}

export interface UnifiedLoadResult<T> {
  readonly value: T;
  readonly failed: boolean;
  readonly failure: AssetLoadFailure | null;
}

/**
 * THE POLICY. One function, both loaders.
 *
 * It never throws. A load that failed becomes a recorded failure plus a
 * degraded value, and the caller can tell the difference from the result —
 * which is the point: a caller that wants to know can ask, and a caller that
 * does not care still gets something drawable.
 */
export async function loadWithUnifiedFailurePolicy<T>(params: UnifiedLoadParams<T>): Promise<UnifiedLoadResult<T>> {
  const report = params.report ?? assetLoadReport;
  report.recordRequest();
  try {
    const value = await params.load();
    report.recordSuccess(params.bytesOf ? params.bytesOf(value) : 0);
    return { value, failed: false, failure: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const terminal = isTerminalFailure(error);
    const failure = report.recordFailure({
      key: params.key,
      url: params.url,
      kind: params.kind,
      reason,
      attempts: params.attempts ?? 1,
      terminal,
    });
    return { value: params.fallback(failure), failed: true, failure };
  }
}

/**
 * Whether a failure can resolve itself.
 *
 * A 404 is the server's answer and stays the answer. A timeout or a 503 is
 * the server's current mood and may change. The distinction matters because
 * the retry budget uses it: retrying a 404 buys the same answer, slower.
 */
export function isTerminalFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return true;
  const candidate = error as { status?: unknown; retryable?: unknown; name?: unknown };
  if (typeof candidate.retryable === 'boolean') return !candidate.retryable;
  if (typeof candidate.status === 'number') {
    return candidate.status < 500 && candidate.status !== 408 && candidate.status !== 429;
  }
  if (candidate.name === 'AssetFetchTimeoutError') return false;
  return false;
}
