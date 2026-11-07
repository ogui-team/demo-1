// File: client/src/1-kernel/netcode/EntityReplicationBuffer.ts
// Phase 4 — Deterministic Time & Task Scheduler Core (netcode layer.
//
// Interpolation buffer for remote entities (players, mobs). The server sends
// snapshots at discrete ticks; the client renders between them by interpolating
// from the snapshot at tick N-1 to the snapshot at tick N using the sub-tick
// alpha (accumulator / fixedDeltaTime). This keeps remote movement smooth even
// when snapshots arrive only at the server tick rate.
//
// Design rules:
//  - Data-driven only: pure number math, no DOM / WebRTC / Socket imports.
//  - Deterministic: same snapshot sequence → same interpolated state.
//  - Per-entity circular buffer of snapshot frames; out-of-order and duplicate
//    ticks are handled gracefully.
//  - Entities that stop receiving snapshots are held at their last known state
//    until evicted by `evictStale` (based on maxAgeMs).

import { Vec3 } from '@engine/1-kernel/core/runtime';

export type Vec3Like = { x: number; y: number; z: number };

function toVec3(v: Vec3Like): Vec3 {
  return new Vec3(v.x, v.y, v.z);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return new Vec3(lerp(a.x, b.x, t), lerp(a.y, b.y, t), lerp(a.z, b.z, t));
}

// ─── Snapshot frame ─────────────────────────────────────────────────────────

/** One replicated entity snapshot at a given tick. */
export interface ReplicationFrame {
  /** Simulation tick this snapshot was taken at. */
  readonly tick: number;
  /** Position at this tick. */
  readonly position: Vec3;
  /** Velocity at this tick (for extrapolation fallback). */
  readonly velocity: Vec3;
  /** Yaw at this tick. */
  readonly yaw: number;
  /** When this snapshot was received (ms, for staleness eviction). */
  readonly receivedAtMs: number;
}

// ─── Per-entity buffer ─────────────────────────────────────────────────────

/**
 * Circular snapshot buffer for a single entity.
 *
 * Keeps the two most recent frames (tick N-1 and tick N) plus any newer frame
 * that has arrived but not yet become the current render target. Interpolation
 * always happens between the latest two fully-received frames.
 */
export class EntityReplicationEntry {
  private readonly capacity: number;
  private readonly frames: ReplicationFrame[];
  private writeIndex = 0;
  private count = 0;

  constructor(capacity = 8) {
    if (!Number.isInteger(capacity) || capacity < 2) {
      throw new RangeError('EntityReplicationEntry: capacity must be >= 2');
    }
    this.capacity = capacity;
    this.frames = new Array(capacity).fill(null as unknown as ReplicationFrame);
  }

  /** Number of frames stored. */
  get size(): number {
    return this.count;
  }

  /** Push a newly received snapshot frame. Out-of-order ticks are kept. */
  push(frame: ReplicationFrame): void {
    // Insert in tick order to keep the buffer monotonic; replace an identical
    // tick (duplicate) rather than growing.
    const insertIdx = this._findInsertIndex(frame.tick);
    if (insertIdx !== -1 && this.frames[insertIdx]!.tick === frame.tick) {
      this.frames[insertIdx] = frame; // duplicate tick: overwrite
      return;
    }
    const idx = this.writeIndex;
    this.frames[idx] = frame;
    this.writeIndex = (idx + 1) % this.capacity;
    if (this.count < this.capacity) this.count += 1;
  }

  /** Find the index where `tick` would insert to keep ascending order, or -1 if present. */
  private _findInsertIndex(tick: number): number {
    for (let i = 0; i < this.count; i += 1) {
      const idx = (this.writeIndex - this.count + i + this.capacity) % this.capacity;
      const f = this.frames[idx];
      if (!f) continue;
      if (f.tick === tick) return idx;
      if (f.tick > tick) return idx;
    }
    return -1; // not found, append
  }

  /**
   * Get the two frames surrounding `targetTick` for interpolation.
   *
   * Returns { prev, next } where prev.tick <= targetTick <= next.tick. When
   * only one frame exists, both are that frame (alpha clamped to 0). Returns
   * null when no frames are stored.
   */
  surround(targetTick: number): { prev: ReplicationFrame; next: ReplicationFrame } | null {
    if (this.count === 0) return null;

    // Collect frames in tick order.
    const ordered: ReplicationFrame[] = [];
    for (let i = 0; i < this.count; i += 1) {
      const idx = (this.writeIndex - this.count + i + this.capacity) % this.capacity;
      const f = this.frames[idx];
      if (f) ordered.push(f);
    }
    ordered.sort((a, b) => a.tick - b.tick);

    // Clamp target into the available range.
    const first = ordered[0];
    const last = ordered[ordered.length - 1];
    let t = targetTick;
    if (t < first.tick) t = first.tick;
    if (t > last.tick) t = last.tick;

    // Find the bracket.
    let prev = first;
    let next = last;
    for (let i = 0; i < ordered.length - 1; i += 1) {
      if (ordered[i].tick <= t && ordered[i + 1].tick >= t) {
        prev = ordered[i];
        next = ordered[i + 1];
        break;
      }
    }
    return { prev, next };
  }

  /** The most recent frame, or null. */
  latest(): ReplicationFrame | null {
    if (this.count === 0) return null;
    // Most recent by receivedAtMs (arrival order), fallback to highest tick.
    let best: ReplicationFrame | null = null;
    for (let i = 0; i < this.count; i += 1) {
      const idx = (this.writeIndex - this.count + i + this.capacity) % this.capacity;
      const f = this.frames[idx];
      if (!f) continue;
      if (!best || f.receivedAtMs > best.receivedAtMs) best = f;
    }
    return best;
  }

  /** Remove frames older than `maxAgeMs` relative to `nowMs`. Returns dropped count. */
  evictOlderThan(nowMs: number, maxAgeMs: number): number {
    let dropped = 0;
    for (let i = 0; i < this.count; i += 1) {
      const idx = (this.writeIndex - this.count + i + this.capacity) % this.capacity;
      const f = this.frames[idx];
      if (f && nowMs - f.receivedAtMs > maxAgeMs) {
        this.frames[idx] = null as unknown as ReplicationFrame;
        dropped += 1;
      }
    }
    // Compact is not required; `size` counts only non-null frames on next read.
    // Recompute count by scanning (simple, correct).
    let n = 0;
    for (let i = 0; i < this.capacity; i += 1) {
      if (this.frames[i]) n += 1;
    }
    this.count = n;
    return dropped;
  }
}

// ─── Replication buffer (all entities) ─────────────────────────────────────

/**
 * Interpolation buffer for all replicated remote entities.
 *
 * `insert(entityId, frame)` stores a server snapshot. `interpolate(entityId,
 * targetTick, alpha)` returns the smoothly interpolated state between the two
 * surrounding snapshots. `evictStale(nowMs, maxAgeMs)` drops entities that
 * haven't received a snapshot in `maxAgeMs`.
 */
export class EntityReplicationBuffer {
  private readonly entries = new Map<string, EntityReplicationEntry>();
  private readonly defaultCapacity: number;

  constructor(defaultCapacity = 8) {
    this.defaultCapacity = defaultCapacity;
  }

  /** Number of entities tracked. */
  get entityCount(): number {
    return this.entries.size;
  }

  /** Insert (or update) a snapshot frame for an entity. */
  insert(entityId: string, frame: ReplicationFrame): void {
    let entry = this.entries.get(entityId);
    if (!entry) {
      entry = new EntityReplicationEntry(this.defaultCapacity);
      this.entries.set(entityId, entry);
    }
    entry.push(frame);
  }

  /**
   * Interpolate the entity state at `targetTick` using `alpha` (sub-tick
   * progress in [0, 1]).
   *
   * Returns null when the entity has no snapshots.
   *
   * @returns { position, velocity, yaw, tick } where position/yaw are the
   *          lerped values between prev and next snapshots.
   */
  interpolate(
    entityId: string,
    targetTick: number,
    alpha: number,
  ): {
    readonly position: Vec3;
    readonly velocity: Vec3;
    readonly yaw: number;
    readonly tick: number;
  } | null {
    const entry = this.entries.get(entityId);
    if (!entry) return null;
    const surround = entry.surround(targetTick);
    if (!surround) return null;

    const a = Math.max(0, Math.min(1, alpha));
    const { prev, next } = surround;

    // When prev === next (single frame or target outside range), alpha is moot.
    const position = lerpVec3(prev.position, next.position, a);
    const velocity = lerpVec3(prev.velocity, next.velocity, a);
    const yaw = lerp(prev.yaw, next.yaw, a);
    const tick = next.tick;

    return { position, velocity, yaw, tick };
  }

  /** The most recent snapshot for an entity, or null. */
  latest(entityId: string): ReplicationFrame | null {
    const entry = this.entries.get(entityId);
    return entry ? entry.latest() : null;
  }

  /** Evict entities whose newest frame is older than maxAgeMs. Returns dropped entity count. */
  evictStale(nowMs: number, maxAgeMs: number): number {
    let dropped = 0;
    for (const [entityId, entry] of this.entries.entries()) {
      const before = entry.size;
      entry.evictOlderThan(nowMs, maxAgeMs);
      if (entry.size === 0 && before > 0) {
        this.entries.delete(entityId);
        dropped += 1;
      }
    }
    return dropped;
  }

  /** Clear all entities (new session / disconnect). */
  clear(): void {
    this.entries.clear();
  }
}
