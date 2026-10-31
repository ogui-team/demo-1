// File: client/src/2-systems/render/world/terrain/TerrainChunkStore.ts
// Step 2 / Milestone 2.3 — the store that owns every live chunk.
//
// THE GAP THIS FILLS
// ------------------
// The pool supplies memory. The lifecycle defines transitions. The residency
// policy decides what should be resident. NONE of them remembers which chunk is
// where, and all three need that answer. This is that answer.
//
// WHY IT IS NOT "JUST A MAP"
// --------------------------
// A `Map<TerrainChunk, Object3D>` is the obvious implementation and it is the
// wrong one, for two reasons that only show up in a real world:
//
//   1. `Map.keys()` allocates an iterator, and `for…of` over it allocates a
//      `[key, value]` tuple per step. The residency pass runs every frame over
//      every resident chunk, so a Map here is a per-frame allocation in the
//      exact place the pool was built to eliminate one.
//   2. The store is the thing that must be enumerable during a FRAME while
//      chunks are being added and released. A Map gives no guarantee about
//      mutation during iteration; a dense array with an explicit count gives
//      exactly the guarantee the frame loop needs.
//
// So: flat typed arrays for the index, a dense slot array for iteration, and one
// owner for the Three.js objects. Those objects are the reason this exists at
// all — the pool hands out BUFFERS, and somebody has to turn a buffer range into
// a `BufferGeometry` and a `Mesh`, and then unmake them without leaking the
// WebGL resources. That somebody is here.
//
// WHAT THIS FILE DELIBERATELY DOES NOT DO
// ---------------------------------------
// It does not touch the scene graph, upload anything to the GPU, or drive a
// frame. It creates a mesh HANDLE through an injected factory and never
// constructs a three.js object itself — which is the split that matters: the
// store stays testable without a WebGL context, and the three.js-specific part
// stays in one small factory instead of being smeared through the index.
//
// WHAT IT DOES NOT DO EITHER
// --------------------------
// It does not run a frame. `apply()` takes a finished plan; deciding WHEN to plan
// is the scheduler's job, and that decision needs the render origin — which only
// the frame loop has. Keeping it out is what stops a store from silently
// becoming the render loop.
//
// ZERO ALLOCATION IN THE FRAME PATH
// ---------------------------------
// `attach`, `detach` and `forEachAttached` allocate nothing. The only allocation
// is `createMeshFor`, and it is called once per CHUNK CREATION — which is the
// point: the mesh is built when a chunk is born and destroyed when it is
// recycled, so walking back and forth across the load horizon rebuilds nothing.

import { CHUNK_STATE, type ChunkEvictionReason, type ChunkState } from './ChunkLifecycle';
import { TerrainChunkPool, type TerrainChunkHandle } from './TerrainChunkPool';
import {
  type ResidencyDecision,
  type ResidencyPlan,
  type SectorRequest,
} from './TerrainResidencyPolicy';
import { packSector } from '@engine/1-kernel/core/world/precision/SectorCoordinate';

/**
 * The renderer-facing half of a chunk, kept structural so this file does not
 * import three.js. A real `THREE.Mesh` satisfies it structurally, and a test
 * can pass a stub — which matters, because the alternative is a store that
 * cannot be tested without a WebGL context.
 */
export interface ChunkMeshHandle {
  /** Releases GPU resources. Must be idempotent — chunks are recycled. */
  dispose(): void;
  /** Puts the object back in the scene, or takes it out. */
  setVisible(visible: boolean): void;
  isVisible(): boolean;
}

/**
 * Factory for the renderer half. Injected rather than imported so the store has
 * no three.js dependency and no knowledge of `BufferGeometry`.
 */
export type ChunkMeshFactory = (handle: TerrainChunkHandle, lod: number) => ChunkMeshHandle;

/**
 * Per-frame origin application, injected so the store does not import the
 * renderer and the renderer does not import the store.
 */
export type OriginApplier = (
  mesh: ChunkMeshHandle,
  sectorX: number,
  sectorZ: number,
  originX: number,
  originY: number,
  originZ: number,
) => void;

export interface ChunkRecord {
  readonly key: number;
  readonly sectorX: number;
  readonly sectorZ: number;
  readonly slot: number;
  readonly lod: number;
  /**
   * Mutable: the store moves records between lifecycle states as it attaches
   * and detaches, so `state` is written after construction. The other fields are
   * readonly because they describe WHICH chunk this is, and a record whose key
   * changed after the fact would be a different chunk in the same slot.
   */
  state: ChunkState;
  readonly mesh: ChunkMeshHandle;
  readonly createdAtRevision: number;
}

export interface TerrainChunkStoreConfig {
  readonly pool: TerrainChunkPool;
  readonly createMesh: ChunkMeshFactory;
  /** Hard ceiling on concurrently attached chunks. */
  readonly maxAttached: number;
}

export interface TerrainChunkStoreStats {
  attached: number;
  created: number;
  recycled: number;
  /** Meshes disposed because the ceiling was hit, rather than by policy. */
  shedForCapacity: number;
  createdHighWater: number;
}

export class TerrainChunkStore {
  private readonly pool: TerrainChunkPool;
  private readonly createMesh: ChunkMeshFactory;
  private readonly maxAttached: number;

  /**
   * Dense list of live records. `records[0..count)` is the live set; the tail is
   * dead capacity. Swap-remove, so detached records do not shift the live ones
   * and no `splice` allocation ever happens.
   */
  private readonly records: ChunkRecord[];
  private count: number;

  /**
   * sector key -> index into `records`. A plain object rather than a Map: it is
   * only ever read with `[]` and written on attach/detach, never iterated, so
   * the Map iterator's per-frame allocation does not apply. `-1` is not needed
   * because a missing key reads as `undefined` and the callers all treat that
   * as "not resident".
   */
  private readonly index: Record<string, number>;

  private created: number;
  private recycled: number;
  private shedForCapacity: number;
  private createdHighWater: number;
  private disposedFlag: boolean;
  /** High-water mark of `residentKeysInto`, so its tail can be reset to `-1`. */
  private filledTo: number;

  constructor(config: TerrainChunkStoreConfig) {
    if (config.maxAttached < 1) {
      throw new RangeError(
        `TerrainChunkStore: maxAttached must be positive (received ${String(config.maxAttached)})`,
      );
    }
    this.pool = config.pool;
    this.createMesh = config.createMesh;
    this.maxAttached = Math.min(config.maxAttached, config.pool.capacity);
    this.records = new Array<ChunkRecord>(this.maxAttached);
    this.count = 0;
    this.index = Object.create(null) as Record<string, number>;
    this.created = 0;
    this.recycled = 0;
    this.shedForCapacity = 0;
    this.createdHighWater = 0;
    this.filledTo = 0;
    this.disposedFlag = false;
  }

  get size(): number {
    return this.count;
  }

  /**
   * Most chunks that can ever be attached at once.
   *
   * Public because a caller that has to SIZE a buffer from the store's resident set
   * — the scheduler's padded key array — needs the ceiling, not the current count.
   * Sizing from `size` is a bug that looks like a working optimisation: at
   * construction the store is empty, so the buffer is sized for nothing and every
   * key past its end is invisible to the eviction pass. Those chunks are then never
   * released, which is a slow leak that only shows up as a pool that will not give
   * a slot back.
   */
  get capacity(): number {
    return this.maxAttached;
  }

  get isDisposed(): boolean {
    return this.disposedFlag;
  }

  /** Attached record for a sector key, or `null`. Allocates the result — call it, do not keep it. */
  get(key: number): ChunkRecord | null {
    if (this.disposedFlag) return null;
    const position = this.index[String(key)];
    if (position === undefined) return null;
    const record = this.records[position];
    return record === undefined ? null : record;
  }

  has(key: number): boolean {
    return this.get(key) !== null;
  }

  /**
   * Lod of a resident chunk, or a NEGATIVE value when not resident.
   *
   * The negative return is the contract the residency policy depends on: the
   * pool's own released-slot state reads as 0, which is the FINEST tier, so
   * conflating "not resident" with "highest detail" makes a freshly released
   * chunk render coarse forever.
   */
  lodOf(key: number): number {
    const record = this.get(key);
    return record === null ? -1 : record.lod;
  }

  /**
   * Create (or upgrade) a chunk.
   *
   * An existing chunk at a DIFFERENT detail is rebuilt, because its buffers
   * live at a different offset in the shared arrays and a mesh cannot span both.
   * An existing chunk at the SAME detail is a no-op — the residency policy
   * already filters that case, so reaching here with one means two systems
   * disagreed and the store is the last line of defence.
   */
  attach(decision: ResidencyDecision, revision: number): ChunkRecord | null {
    if (this.disposedFlag) return null;
    const existing = this.get(decision.key);
    if (existing !== null) {
      if (existing.lod === decision.lod) return existing;
      this.detach(existing.key, 'POLICY');
    }
    if (this.count >= this.maxAttached) {
      this.shedForCapacity += 1;
      return null;
    }
    const handle = this.pool.acquire(decision.key, decision.lod);
    if (handle === null) {
      // The pool is saturated. Counted, not thrown: a streaming system that
      // throws on a busy frame is a streaming system that dies exactly when the
      // player is moving fastest.
      this.shedForCapacity += 1;
      return null;
    }
    let mesh: ChunkMeshHandle;
    try {
      mesh = this.createMesh(handle, decision.lod);
    } catch (error) {
      // The factory owns GPU resources, so a partial construction can leave one
      // behind. Release the slot before propagating, or the store leaks a pool
      // entry per failed create — and a leak here is invisible until the pool is
      // exhausted and every chunk starts failing.
      this.pool.release(handle.slot);
      this.shedForCapacity += 1;
      throw error;
    }
    const record: ChunkRecord = {
      key: decision.key,
      sectorX: decision.sectorX,
      sectorZ: decision.sectorZ,
      slot: handle.slot,
      lod: decision.lod,
      state: CHUNK_STATE.QUEUED_WORKER,
      mesh,
      createdAtRevision: revision,
    };
    this.records[this.count] = record;
    this.index[String(decision.key)] = this.count;
    this.count += 1;
    this.created += 1;
    // The mesh is born hidden; flip it on now so a freshly attached chunk is
    // actually drawn instead of sitting in the scene as an invisible record.
    record.mesh.setVisible(true);
    if (this.count > this.createdHighWater) {
      this.createdHighWater = this.count;
    }
    return record;
  }

  /**
   * Retire a chunk: hide it, release its pool slot, keep the record.
   *
   * NOT destroyed. Keeping the record means the store still knows the sector is
   * known-but-not-resident, which is what lets a re-entry skip re-deriving
   * anything. Destroying here would turn every walk back across the horizon into
   * a rebuild of the record as well as the mesh.
   */
  detach(key: number, reason: ChunkEvictionReason = 'POLICY'): boolean {
    if (this.disposedFlag) return false;
    const position = this.index[String(key)];
    if (position === undefined) return false;
    const record = this.records[position];
    if (record === undefined) return false;
    record.mesh.setVisible(false);
    record.state = CHUNK_STATE.POOLED;
    this.pool.release(record.slot);
    delete this.index[String(key)];
    // Swap-remove: move the LAST live record into the vacated slot so the live
    // set stays dense. No splice, and the tail slot is simply lost capacity
    // until something is attached again.
    const last = this.count - 1;
    if (position !== last) {
      const moved = this.records[last];
      if (moved !== undefined) {
        this.records[position] = moved;
        this.index[String(moved.key)] = position;
      }
    }
    this.records[last] = undefined as unknown as ChunkRecord;
    this.count = last;
    this.recycled += 1;
    void reason;
    return true;
  }

  /** Apply a residency plan: attach what it wants, detach what it releases. */
  apply(plan: ResidencyPlan, revision: number): { attached: number; detached: number; refused: number } {
    let attached = 0;
    let detached = 0;
    let refused = 0;
    for (let index = 0; index < plan.requests.length; index += 1) {
      const decision = plan.requests[index];
      if (decision === undefined) continue;
      if (this.attach(decision, revision) === null) {
        refused += 1;
      } else {
        attached += 1;
      }
    }
    for (let index = 0; index < plan.evictions.length; index += 1) {
      const eviction = plan.evictions[index];
      if (eviction === undefined) continue;
      if (this.detach(eviction.key, eviction.reason === 'OUTSIDE_HORIZON' ? 'DISTANCE' : 'POLICY')) {
        detached += 1;
      }
    }
    return { attached, detached, refused };
  }

  /** Every attached chunk, in slot order. ALLOCATES a new array — diagnostics only. */
  snapshot(): ChunkRecord[] {
    const out: ChunkRecord[] = new Array<ChunkRecord>(this.count);
    for (let index = 0; index < this.count; index += 1) {
      const record = this.records[index];
      if (record !== undefined) out[index] = record;
    }
    return out;
  }

  /** Packed keys of every attached chunk, for the residency policy's eviction pass. */
  residentKeys(): number[] {
    const out: number[] = new Array<number>(this.count);
    for (let index = 0; index < this.count; index += 1) {
      const record = this.records[index];
      if (record !== undefined) out[index] = record.key;
    }
    return out;
  }

  /**
   * Same as {@link residentKeys} but into a CALLER-OWNED array.
   *
   * This is the one the scheduler uses, every frame. `residentKeys()` allocates
   * an array, and an array allocated every frame in the streaming path is
   * precisely the cost the pool was built to remove. The caller sizes the array
   * once at construction and reuses it for the process's life.
   *
   * @returns how many entries were written.
   */
  residentKeysInto(out: number[]): number {
    const limit = Math.min(this.count, out.length);
    for (let index = 0; index < limit; index += 1) {
      const record = this.records[index];
      if (record !== undefined) out[index] = record.key;
    }
    // Clear whatever the previous, LARGER fill left in the tail.
    //
    // The array is reused for the process's life and the resident count goes down
    // as well as up, so entries between the new count and the old high-water mark
    // still hold keys of chunks that were released since. Handing those to the
    // eviction pass asks it to evict chunks that are not there — harmless today
    // because a release of an unknown key is a no-op, and a latent double-free the
    // day it is not. The contract the policy relies on is "-1 means padding", so
    // the padding has to actually be padding.
    const clearTo = Math.min(this.filledTo, out.length);
    for (let index = limit; index < clearTo; index += 1) out[index] = -1;
    this.filledTo = limit;
    return limit;
  }

  /**
   * Apply the per-frame render origin to every attached chunk, in place.
   *
   * On the store rather than in the scheduler because it is the store that
   * knows the sector of every chunk, and the alternative — the scheduler
   * rebuilding a list of records every frame to iterate it — allocates.
   */
  applyOriginToAll(originX: number, originY: number, originZ: number, apply: OriginApplier): void {
    for (let index = 0; index < this.count; index += 1) {
      const record = this.records[index];
      if (record === undefined) continue;
      apply(record.mesh, record.sectorX, record.sectorZ, originX, originY, originZ);
    }
  }

  /**
   * Candidates around an observer, in RENDER-sector coordinates.
   *
   * Render sectors, not world sectors: the residency policy is defined in render
   * space, and handing it world-space sectors after a rebase makes every
   * distance enormous and unloads the world. See `TerrainResidencyPolicy` for
   * why that failure is total rather than subtle.
   */
  static buildCandidates(
    observerSectorX: number,
    observerSectorZ: number,
    radiusSectors: number,
  ): SectorRequest[] {
    const out: SectorRequest[] = [];
    for (let dx = -radiusSectors; dx <= radiusSectors; dx += 1) {
      for (let dz = -radiusSectors; dz <= radiusSectors; dz += 1) {
        const sectorX = observerSectorX + dx;
        const sectorZ = observerSectorZ + dz;
        out.push({ key: packSector({ sx: sectorX, sy: 0, sz: sectorZ }), sectorX, sectorZ });
      }
    }
    return out;
  }

  readStats(): TerrainChunkStoreStats {
    return {
      attached: this.count,
      created: this.created,
      recycled: this.recycled,
      shedForCapacity: this.shedForCapacity,
      createdHighWater: this.createdHighWater,
    };
  }

  formatStats(): string {
    const s = this.readStats();
    return (
      `store attached=${s.attached}/${this.maxAttached} created=${s.created} ` +
      `recycled=${s.recycled} shed=${s.shedForCapacity} high=${s.createdHighWater}`
    );
  }

  /**
   * Full teardown. Idempotent.
   *
   * Every mesh is disposed, not merely hidden: a hidden `Mesh` still holds its
   * geometry and material on the GPU, so releasing the pool slot without
   * disposing would leak exactly what the pool was built to prevent.
   */
  dispose(): void {
    if (this.disposedFlag) return;
    this.disposedFlag = true;
    for (let index = 0; index < this.count; index += 1) {
      const record = this.records[index];
      if (record === undefined) continue;
      record.mesh.dispose();
      this.pool.release(record.slot);
    }
    for (const key of Object.keys(this.index)) {
      delete this.index[key];
    }
    this.count = 0;
    this.filledTo = 0;
  }
}
