// File: client/src/1-kernel/netcode/ClientPredictionMath.ts
// Phase 4 — Deterministic Time & Task Scheduler Core (netcode layer).
//
// Client-side prediction and server reconciliation math.
//
//   - PredictionHistoryRingbuffer stores (tick, input, predictedState) tuples
//     so the client can re-apply unconfirmed inputs after a server correction.
//   - reconcile() compares the server-authoritative position against the
//     locally predicted position; when the deviation exceeds
//     `correctionThreshold`, the server wins and all unconfirmed inputs newer
//     than `lastAckedTick` are replayed on top of the corrected state.
//   - RttTracker is an EWMA-smoothed round-trip-time tracker used to size the
//     jitter buffer and the prediction lookahead.
//
// Design rules:
//  - Data-driven only: pure number math, no DOM / WebRTC / Socket imports.
//  - Deterministic: same input sequence → same output; no Math.random.
//  - The ringbuffer is fixed-capacity; old entries are overwritten in FIFO
//    order once full (oldest confirmed inputs drop off naturally).

import { Vec3 } from '@engine/1-kernel/core/runtime';

export type Vec3Like = { x: number; y: number; z: number };

function toVec3(v: Vec3Like): Vec3 {
  return new Vec3(v.x, v.y, v.z);
}

function vec3Equals(a: Vec3, b: Vec3, epsilon = 1e-4): boolean {
  return (
    Math.abs(a.x - b.x) <= epsilon &&
    Math.abs(a.y - b.y) <= epsilon &&
    Math.abs(a.z - b.z) <= epsilon
  );
}

function vec3Distance(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// ─── Prediction history entry ───────────────────────────────────────────────

/** One frame of client-side prediction state. */
export interface PredictionEntry {
  /** Simulation tick this input was applied at. */
  readonly tick: number;
  /** The input that was applied. */
  readonly input: unknown;
  /** The predicted position after applying this input. */
  readonly predictedPosition: Vec3;
  /** The predicted velocity after applying this input. */
  readonly predictedVelocity: Vec3;
}

/**
 * Fixed-capacity ringbuffer of prediction entries.
 *
 * The client pushes one entry per predicted tick and keeps them until the
 * server acknowledges the corresponding input (via `ackTick`). Entries at or
 * below `ackTick` are dropped on reconciliation; entries above it are replayed
 * on top of the corrected server state.
 */
export class PredictionHistoryRingbuffer {
  private readonly capacity: number;
  private readonly entries: PredictionEntry[];
  private writeIndex = 0;
  private count = 0;
  private oldestTick = 0;

  constructor(capacity = 120) {
    if (!Number.isInteger(capacity) || capacity < 2) {
      throw new RangeError('PredictionHistoryRingbuffer: capacity must be >= 2');
    }
    this.capacity = capacity;
    this.entries = new Array(capacity).fill(null as unknown as PredictionEntry);
  }

  /** Number of entries currently stored. */
  get size(): number {
    return this.count;
  }

  /** Whether the buffer is full (oldest entries will be overwritten). */
  get isFull(): boolean {
    return this.count === this.capacity;
  }

  /** The tick of the oldest retained entry, or 0 when empty. */
  get oldestTickValue(): number {
    return this.count === 0 ? 0 : this.oldestTick;
  }

  /** Push a predicted entry. Overwrites the oldest when full. */
  push(entry: PredictionEntry): void {
    const idx = this.writeIndex;
    this.entries[idx] = entry;
    this.writeIndex = (idx + 1) % this.capacity;
    if (this.count < this.capacity) this.count += 1;
    else this.oldestTick = this.entries[this.writeIndex]?.tick ?? entry.tick;
    if (this.count === 1) this.oldestTick = entry.tick;
  }

  /** The most recent entry, or null when empty. */
  peek(): PredictionEntry | null {
    if (this.count === 0) return null;
    return this.entries[(this.writeIndex - 1 + this.capacity) % this.capacity];
  }

  /**
   * All entries with tick > `ackTick`, in tick order (oldest first). These are
   * the inputs the server has not yet acknowledged and must be replayed after
   * a correction.
   */
  entriesAfter(ackTick: number): PredictionEntry[] {
    const result: PredictionEntry[] = [];
    for (let i = 0; i < this.count; i += 1) {
      const idx = (this.writeIndex - this.count + i + this.capacity) % this.capacity;
      const entry = this.entries[idx];
      if (entry && entry.tick > ackTick) result.push(entry);
    }
    return result;
  }

  /** Drop all entries with tick <= `ackTick` (confirmed by the server). */
  dropConfirmed(ackTick: number): number {
    let dropped = 0;
    while (this.count > 0) {
      const idx = (this.writeIndex - this.count + this.capacity) % this.capacity;
      const entry = this.entries[idx];
      if (!entry || entry.tick > ackTick) break;
      this.entries[idx] = null as unknown as PredictionEntry;
      this.count -= 1;
      dropped += 1;
    }
    if (this.count === 0) {
      this.writeIndex = 0;
      this.oldestTick = 0;
    } else {
      const firstIdx = (this.writeIndex - this.count + this.capacity) % this.capacity;
      this.oldestTick = this.entries[firstIdx]!.tick;
    }
    return dropped;
  }

  /** Clear the buffer (new session / disconnect). */
  clear(): void {
    for (let i = 0; i < this.capacity; i += 1) this.entries[i] = null as unknown as PredictionEntry;
    this.writeIndex = 0;
    this.count = 0;
    this.oldestTick = 0;
  }
}

// ─── Reconciliation ─────────────────────────────────────────────────────────

/** Outcome of a server reconciliation check. */
export interface ReconciliationResult {
  /** Whether the server position differs from the local prediction. */
  readonly corrected: boolean;
  /** The corrected position to adopt (server position when corrected). */
  readonly correctedPosition: Vec3;
  /** The corrected velocity to adopt (server velocity when corrected). */
  readonly correctedVelocity: Vec3;
  /** Deviation distance that triggered the correction (0 when not corrected). */
  readonly deviation: number;
  /** Number of unconfirmed inputs replayed on top of the correction. */
  readonly inputsReplayed: number;
}

/**
 * Compare server state against the locally predicted state and decide whether
 * a correction is needed.
 *
 * @param serverPosition     Server-authoritative position.
 * @param serverVelocity     Server-authoritative velocity.
 * @param predictedPosition  Client-predicted position for the same tick.
 * @param correctionThreshold Deviation (metres) above which the server wins.
 * @returns ReconciliationResult. `corrected === false` means the client
 *          prediction matches the server within tolerance and no replay is
 *          needed.
 */
export function checkReconciliation(
  serverPosition: Vec3Like,
  serverVelocity: Vec3Like,
  predictedPosition: Vec3Like,
  correctionThreshold: number,
): ReconciliationResult {
  const sPos = toVec3(serverPosition);
  const sVel = toVec3(serverVelocity);
  const pPos = toVec3(predictedPosition);
  const deviation = vec3Distance(sPos, pPos);
  const corrected = deviation > correctionThreshold;

  return {
    corrected,
    correctedPosition: corrected ? sPos : pPos,
    correctedVelocity: corrected ? sVel : new Vec3(0, 0, 0),
    deviation,
    inputsReplayed: 0, // filled in by applyReconciliation
  };
}

/**
 * Apply reconciliation: given the server-corrected state and the ringbuffer of
 * unconfirmed inputs, return the corrected state plus the count of inputs that
 * must be replayed. The actual input replay (applying each input's movement
 * math) is owned by the gameplay system; this returns the replay set so the
 * caller can re-simulate deterministically.
 *
 * @param result        ReconciliationResult from checkReconciliation.
 * @param history       Prediction history buffer.
 * @param lastAckedTick The tick the server last acknowledged.
 * @returns ReconciliationResult with `inputsReplayed` populated.
 */
export function applyReconciliation(
  result: ReconciliationResult,
  history: PredictionHistoryRingbuffer,
  lastAckedTick: number,
): ReconciliationResult {
  const toReplay = history.entriesAfter(lastAckedTick);
  history.dropConfirmed(lastAckedTick);
  return {
    ...result,
    inputsReplayed: toReplay.length,
  };
}

// ─── RTT tracker (EWMA) ─────────────────────────────────────────────────────

/**
 * Exponentially-weighted moving average round-trip-time tracker.
 *
 * Smooths noisy ping samples into a stable RTT estimate used to size the
 * jitter buffer and prediction lookahead. `alpha` controls how fast new
 * samples overwrite the old estimate (1 = instant, 0 = never update).
 */
export class RttTracker {
  private alpha: number;
  private smoothedRttMs: number | null = null;
  private rttVarianceMs = 0;

  constructor(alpha = 0.25, initialRttMs = 0) {
    if (alpha <= 0 || alpha > 1) {
      throw new RangeError('RttTracker: alpha must be in (0, 1]');
    }
    this.alpha = alpha;
    this.smoothedRttMs = initialRttMs > 0 ? initialRttMs : null;
  }

  /** Current smoothed RTT in milliseconds, or null when no sample yet. */
  get rttMs(): number | null {
    return this.smoothedRttMs;
  }

  /** Estimated RTT variance (mean deviation) in milliseconds. */
  get rttVarianceMsValue(): number {
    return this.rttVarianceMs;
  }

  /** Suggested jitter buffer size in milliseconds (smoothed + 2× deviation). */
  get jitterBufferMs(): number {
    if (this.smoothedRttMs === null) return 0;
    return this.smoothedRttMs + 2 * this.rttVarianceMs;
  }

  /** Feed a new RTT sample (milliseconds). */
  update(sampleMs: number): void {
    if (!Number.isFinite(sampleMs) || sampleMs < 0) return;
    if (this.smoothedRttMs === null) {
      this.smoothedRttMs = sampleMs;
      this.rttVarianceMs = 0;
      return;
    }
    const prev = this.smoothedRttMs;
    this.smoothedRttMs = this.alpha * sampleMs + (1 - this.alpha) * prev;
    const deviation = Math.abs(sampleMs - this.smoothedRttMs);
    this.rttVarianceMs = this.alpha * deviation + (1 - this.alpha) * this.rttVarianceMs;
  }

  /** Reset the tracker (new session / disconnect). */
  reset(): void {
    this.smoothedRttMs = null;
    this.rttVarianceMs = 0;
  }
}
