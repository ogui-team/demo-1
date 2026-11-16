/**
 * FrontierCrowdSystem — flat-array broadphase, crowd separation and flocking.
 *
 * THE PROBLEM
 * -----------
 * Aurelia Frontier keeps twelve persistent population zones alive at once. The
 * mobs are kernel-backed entities, and the existing broadphase (`SpatialGrid
 * System`) is a `Map<string, SpatialCell>` of `Set<string>` with a `THREE.Box3`
 * per cell — a debug/overlay structure, not a hot-path one. Every neighbour
 * query pays a string hash, a Set iteration, and a pointer chase per cell.
 *
 * The classic next step is an O(n²) all-pairs separation pass, which is worse:
 * a tight ring of mobs converging on the player is precisely the case where
 * all-pairs is most expensive and most needed.
 *
 * THE FIX
 * -------
 * A uniform hash grid over the actors near the authority origin, resolved as a
 * linked list of indices in a flat `Int32Array`. The grid is a fixed 33×33
 * window rather than world-sized, because the vision cap is already 24 m: the
 * hashed region only ever needs to cover the authoritative envelope, and a
 * 1024 m world-sized grid would spend its time in cold cache.
 *
 * FLOCKING
 * --------
 * Separation alone is half of boids: a pack that only pushes apart never
 * reads as a pack. Two more forces run in the same 3×3 walk, gated by
 * `FRONTIER_CROWD.flockRadiusMeters` (cohesion toward the neighbours'
 * centroid, alignment toward their average heading) and folded into the
 * separation sum BEFORE the relaxation and the step clamp — so the
 * NaN-impossibility and the hard per-frame cap apply to them unchanged.
 * The weights live in `FRONTIER_CROWD`; 0 turns a force off.
 *
 * WHY THE NaN IS STRUCTURALLY IMPOSSIBLE
 * --------------------------------------
 * The usual crowd solver accumulates a raw sum of unit-ish push vectors and
 * normalises it at the end: `v / |v|`. Two things break that, and both are
 * reachable in normal play:
 *
 *   1. A stacked spawn puts two actors at the identical position, so the sum
 *      can cancel to exactly zero and the divide yields NaN/Infinity.
 *   2. A dense ring sums to a very large vector, and scaling a position by
 *      that flings the mob through the terrain floor.
 *
 * So the per-pair weight is folded to `w = (1 - d/r) / d` and applied to the
 * un-normalised delta. There is no final normalisation step to divide by zero,
 * the coincident case is resolved on a deterministic axis instead of being
 * normalised, and the applied translation is hard-clamped per frame. The
 * failure is unreachable by construction rather than guarded against after the
 * fact.
 *
 * ZERO-ALLOCATION CONTRACT
 * -----------------------
 * The hot path allocates nothing. Every buffer is created once in the
 * constructor and reused:
 *
 *   posX/posY/posZ   Float32Array(MAX_ACTORS)   4 B × 256 × 3 = 3 072 B
 *   radii           Float32Array(MAX_ACTORS)   4 B × 256     = 1 024 B
 *   weights          Float32Array(MAX_ACTORS)   4 B × 256     = 1 024 B
 *   outX/outY/outZ   Float32Array(MAX_ACTORS)   4 B × 256 × 3 = 3 072 B
 *   headingX/Z       Float32Array(MAX_ACTORS)   4 B × 256 × 2 = 2 048 B
 *   cellX/cellZ     Int16Array(MAX_ACTORS)     2 B × 256 × 2 = 1 024 B
 *   cellHeads       Int32Array(GRID_CELLS)     4 B × 1089    = 4 356 B
 *   cellNext        Int32Array(MAX_ACTORS)     4 B × 256     = 1 024 B
 *   active          Uint8Array(MAX_ACTORS)     1 B × 256     =   256 B
 *
 * ~16.9 KB total, fixed for process lifetime. The only heap traffic is the
 * recycled `actorIds` string array at the ingest boundary — a string id cannot
 * live in a typed array, and the reference `FrontierVisibilitySystem` accepts
 * the same boundary cost. The per-frame loop itself is integer and float only.
 *
 * The grid is a flat index, NOT a `BigUint64Array`. Bit-packing into `bigint`
 * is a pessimisation in V8, not an optimisation: BigInt values are boxed heap
 * objects, so the bit-twiddling is done in managed code with an allocation per
 * access. Two `Uint32Array` writes are the same memory layout and stay in the
 * JIT's integer fast path.
 *
 * AUTHORITY BOUNDARY
 * ------------------
 * This system does NOT own collision. `CollisionAuthoritySystem` remains the
 * single source of truth for what a body may occupy; this only proposes a
 * non-penetrating translation and hands it to the runtime through a port. Two
 * collision authorities would be the same class of split-brain the frontier
 * terrain sampler was built to eliminate.
 */

import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';

import { FRONTIER_CROWD } from './FrontierContracts';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/**
 * Internal, mutable twin of the public audit record.
 *
 * `FrontierBroadphaseAudit` is `readonly` so the admin panel can render it
 * without being able to alter it, but `auditBroadphaseChains()` has to fill the
 * record in while it walks the linked lists. A read-only type makes those
 * assignments illegal. The mapped form keeps the twin in sync automatically —
 * adding a field to the interface cannot half-apply here.
 */
type MutableBroadphaseAudit = {
  -readonly [K in keyof FrontierBroadphaseAudit]: FrontierBroadphaseAudit[K];
};

// ─────────────────────────────────────────────────────────────────────────────
// Runtime surface (structural: 2-systems never imports 3-network or 4-runtime)
// ─────────────────────────────────────────────────────────────────────────────

/** One actor to separate. Pushed per frame, then flattened into the SoA. */
export interface FrontierCrowdActor {
  readonly entityId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  /**
   * How hard this actor pushes its neighbours, relative to a neutral 1.0.
   *
   * See `FRONTIER_PACK.separationWeight`. An actor's own deflection from a
   * neighbour is divided by its own weight, so a high-weight actor is barely
   * pushed while a low-weight one is shoved aside by the same contact.
   */
  readonly separationWeight?: number;
  /**
   * Facing direction (XZ plane), as a unit vector. Used for alignment
   * (boids). If not provided, the actor's heading is assumed to be the
   * direction of its last movement, or (1, 0) if unknown.
   */
  readonly headingX?: number;
  readonly headingZ?: number;
}

export interface FrontierCrowdSystemConfig {
  /**
   * The authority origin — normally the local player. The grid window is
   * relative to it, so it must be a getter: the local entity is destroyed and
   * recreated on every respawn and a captured reference would go stale.
   */
  getOrigin: () => { x: number; y: number; z: number } | null;
  /**
   * Applies a resolved translation. A port rather than a direct entity write
   * so this system never reaches for the entity manager, and so it stays
   * testable without an engine.
   */
  setPositionWriter: ((entityId: string, x: number, y: number, z: number) => void) | null;
  /**
   * Optional observer for the resolved CROWD DELTA — separation plus the
   * flocking forces — as distinct from the absolute position the writer
   * above receives.
   *
   * This is the port the runtime actually uses. The dummies are moved by a
   * pipeline (AIControllerComponent → movement → CollisionAuthoritySystem) that
   * this system deliberately does not bypass: writing an absolute position here
   * would move a mob straight through static geometry, because nothing between
   * this call and the transform would run the collision authority. Handing the
   * consumer a delta lets it be folded into that pipeline as a steering nudge
   * where the collision step still runs afterwards.
   */
  onResolved?: ((entityId: string, deltaX: number, deltaY: number, deltaZ: number) => void) | null;
  enableLogging?: boolean;
}

/** Result of `auditBroadphaseChains()`. */
export interface FrontierBroadphaseAudit {
  /** Buckets inspected. Constant — the whole grid is walked. */
  readonly cellsScanned: number;
  /** Total actor indices reachable across all chains. */
  readonly totalLinks: number;
  /** Longest single chain, in links. */
  readonly longestChain: number;
  /** False if any chain stopped for a reason other than the -1 sentinel. */
  readonly terminatedAtSentinel: boolean;
  /** True if any actor index was reachable twice within one chain. */
  readonly cycleDetected: boolean;
  /** True if any link pointed outside the actor array. */
  readonly outOfRangeLink: boolean;
}

/** Result of `getBufferFingerprint()`. */
export interface FrontierCrowdBufferFingerprint {
  readonly posX: ArrayBuffer;
  readonly posY: ArrayBuffer;
  readonly posZ: ArrayBuffer;
  readonly radii: ArrayBuffer;
  readonly outX: ArrayBuffer;
  readonly outY: ArrayBuffer;
  readonly outZ: ArrayBuffer;
  readonly cellHeads: ArrayBuffer;
  readonly cellNext: ArrayBuffer;
  readonly totalBytes: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Sizing
// ─────────────────────────────────────────────────────────────────────────────

const SYSTEM_ID = 'frontier.crowd';

/**
 * Actor capacity. Tied to `FRONTIER_PACK.maxMobs` so a full pack population
 * can be solved in one frame rather than silently truncating at 256.
 *
 * Cost at this size: ~80 KB of fixed buffers, and the per-frame `cellHeads`
 * clear is unchanged (the grid is 33×33 regardless). The grid half-span is
 * 32 m, so this budget is only reachable by genuinely dense crowds — and a
 * crowd that packs 2048 bodies into a handful of cells degrades toward the
 * all-pairs cost by geometry, not by a missing optimisation. The pack leash
 * is what keeps real populations spread across cells.
 */
const MAX_ACTORS = 2048;

const GRID_HALF_CELLS = FRONTIER_CROWD.gridHalfCells;
const GRID_WIDTH = GRID_HALF_CELLS * 2 + 1;
const GRID_CELLS = GRID_WIDTH * GRID_WIDTH;

/** Sentinel for "empty bucket" / "no actor". Int32Array can hold -1 safely. */
const NO_INDEX = -1;

export class FrontierCrowdSystem {
  private getOrigin: () => { x: number; y: number; z: number } | null;
  private setPositionWriter: ((entityId: string, x: number, y: number, z: number) => void) | null;
  private onResolved: ((entityId: string, deltaX: number, deltaY: number, deltaZ: number) => void) | null;
  private readonly log: boolean;

  // ── Preallocated hot-path buffers (SoA) ───────────────────────────────
  private readonly posX = new Float32Array(MAX_ACTORS);
  private readonly posY = new Float32Array(MAX_ACTORS);
  private readonly posZ = new Float32Array(MAX_ACTORS);
  private readonly radii = new Float32Array(MAX_ACTORS);
  /** Per-actor push authority. 1.0 is neutral; see FRONTIER_PACK. */
  private readonly weights = new Float32Array(MAX_ACTORS);
  private readonly outX = new Float32Array(MAX_ACTORS);
  private readonly outY = new Float32Array(MAX_ACTORS);
  private readonly outZ = new Float32Array(MAX_ACTORS);
  /** Facing direction (XZ plane), unit vector. Used for alignment (boids). */
  private readonly headingX = new Float32Array(MAX_ACTORS);
  private readonly headingZ = new Float32Array(MAX_ACTORS);
  private readonly cellX = new Int16Array(MAX_ACTORS);
  private readonly cellZ = new Int16Array(MAX_ACTORS);
  private readonly active = new Uint8Array(MAX_ACTORS);

  /** Linked-list buckets. cellHeads[c] is an actor index, cellNext chains it. */
  private readonly cellHeads = new Int32Array(GRID_CELLS);
  private readonly cellNext = new Int32Array(MAX_ACTORS);
  /** Scratch bitmap for `auditBroadphaseChains`. Not touched by the solve. */
  private readonly chainVisited = new Uint8Array(MAX_ACTORS);

  /** Grid origin of the last `update()`. Needed to resolve world → cell. */
  private originX = 0;
  private originZ = 0;

  /** Recycled across frames; the runtime pushes into this, never a fresh array. */
  private readonly actorIds: string[] = [];

  private actorCount = 0;
  private systemContext: SystemContext | null = null;
  private disposed = false;

  // ── Diagnostics (reset each update; read by the admin panel) ──────────
  private statActive = 0;
  private statPairs = 0;
  private statMoved = 0;
  private statOverflow = 0;
  private statRejectedNonFinite = 0;
  private statDroppedOutside = 0;

  constructor(config: FrontierCrowdSystemConfig) {
    this.getOrigin = config.getOrigin;
    this.setPositionWriter = config.setPositionWriter ?? null;
    this.onResolved = config.onResolved ?? null;
    this.log = config.enableLogging ?? false;
    this.cellHeads.fill(NO_INDEX);
  }

  // ── Engine plumbing ────────────────────────────────────────────────────

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      // Pure integer/float arithmetic over fixed inputs. No RNG, no clock.
      // Coincident actors use an index-derived axis, never a random one, so two
      // peers feeding identical inputs get byte-identical output.
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      systemId: SYSTEM_ID,
      actorCount: this.actorCount,
      activeInGrid: this.statActive,
      pairTests: this.statPairs,
      actorsMoved: this.statMoved,
      capacityOverflow: this.statOverflow,
      rejectedNonFinite: this.statRejectedNonFinite,
      droppedOutsideGrid: this.statDroppedOutside,
      grid: {
        width: GRID_WIDTH,
        cells: GRID_CELLS,
        cellSizeMeters: FRONTIER_CROWD.cellSizeMeters,
        halfSpanMeters: GRID_HALF_CELLS * FRONTIER_CROWD.cellSizeMeters,
      },
      budgets: {
        relaxation: FRONTIER_CROWD.relaxation,
        maxSeparationMeters: FRONTIER_CROWD.maxSeparationMeters,
        verticalSeparationScale: FRONTIER_CROWD.verticalSeparationScale,
        dropOutsideMeters: FRONTIER_CROWD.dropOutsideMeters,
        cohesionWeight: FRONTIER_CROWD.cohesionWeight,
        alignmentWeight: FRONTIER_CROWD.alignmentWeight,
        flockRadiusMeters: FRONTIER_CROWD.flockRadiusMeters,
      },
      bufferBytes: MAX_ACTORS * (4 * 10 + 2 * 2 + 1) + GRID_CELLS * 4,
      hasPositionWriter: this.setPositionWriter !== null,
    };
  }

  setOriginResolver(resolver: () => { x: number; y: number; z: number } | null): void {
    this.getOrigin = resolver;
  }

  setPositionResolver(writer: ((entityId: string, x: number, y: number, z: number) => void) | null): void {
    this.setPositionWriter = writer;
  }

  setResolutionObserver(
    observer: ((entityId: string, deltaX: number, deltaY: number, deltaZ: number) => void) | null,
  ): void {
    this.onResolved = observer;
  }

  /**
   * Integrity audit of the broadphase linked lists.
   *
   * A cycle in `cellNext` is the one failure in this system that does not
   * degrade — it hangs the frame, because `solve()` walks every chain with a
   * `while (other !== NO_INDEX)` and has no step budget. This walks the same
   * structure from outside, with a budget, and reports what it found, so a
   * hang can be diagnosed after the fact instead of only being guessed at.
   *
   * Diagnostics surface, not a test hook: it reads state and mutates nothing
   * except its own scratch bitmap, and the solve path has no branch on it.
   */
  auditBroadphaseChains(): FrontierBroadphaseAudit {
    // Built into a MUTABLE twin and returned as the read-only view.
    // `FrontierBroadphaseAudit` is `readonly` because the admin panel renders
    // the result and must not be able to alter it; this method however has to
    // fill the record in as it walks, which a read-only type forbids. The
    // mapped form keeps the two in sync automatically, so adding a field to
    // the interface cannot half-apply here.
    //
    // This is a cold path (diagnostics, called from the admin panel, not from
    // `solve()`), so the per-call object literal stays as-is; the zero-
    // allocation contract applies to the solve path, not to this audit.
    const audit: MutableBroadphaseAudit = {
      cellsScanned: GRID_CELLS,
      totalLinks: 0,
      longestChain: 0,
      terminatedAtSentinel: true,
      cycleDetected: false,
      outOfRangeLink: false,
    };

    this.chainVisited.fill(0);

    for (let cell = 0; cell < GRID_CELLS; cell += 1) {
      let cursor = this.cellHeads[cell];
      if (cursor === NO_INDEX) continue;

      let steps = 0;
      let chainLength = 0;
      while (cursor !== NO_INDEX) {
        if (cursor < 0 || cursor >= MAX_ACTORS) {
          // A link pointing outside the actor array would read undefined from
          // a typed array and poison the next index with NaN.
          audit.outOfRangeLink = true;
          audit.terminatedAtSentinel = false;
          break;
        }
        if (this.chainVisited[cursor] === 1) {
          // Second visit to the same actor index inside one chain: a cycle.
          audit.cycleDetected = true;
          audit.terminatedAtSentinel = false;
          break;
        }
        this.chainVisited[cursor] = 1;
        chainLength += 1;
        steps += 1;

        // Hard budget. A healthy chain can never exceed the actor count, so
        // exceeding it is itself proof of a cycle even if the visited bitmap
        // above somehow missed it.
        if (steps > MAX_ACTORS) {
          audit.cycleDetected = true;
          audit.terminatedAtSentinel = false;
          break;
        }
        cursor = this.cellNext[cursor];
      }

      audit.totalLinks += chainLength;
      if (chainLength > audit.longestChain) audit.longestChain = chainLength;
    }

    return audit;
  }

  /**
   * Identity fingerprint of the preallocated backing stores.
   *
   * The zero-allocation claim is only meaningful if it can be checked, and
   * "the numbers look the same" does not prove it — a fresh buffer of the same
   * size would report the same byte count. Returning the `ArrayBuffer`
   * references lets a caller hold them and assert `===` identity across a run.
   */
  getBufferFingerprint(): FrontierCrowdBufferFingerprint {
    return {
      // Intentionally the same ArrayBuffer objects every call, never copies.
      posX: this.posX.buffer as ArrayBuffer,
      posY: this.posY.buffer as ArrayBuffer,
      posZ: this.posZ.buffer as ArrayBuffer,
      radii: this.radii.buffer as ArrayBuffer,
      outX: this.outX.buffer as ArrayBuffer,
      outY: this.outY.buffer as ArrayBuffer,
      outZ: this.outZ.buffer as ArrayBuffer,
      cellHeads: this.cellHeads.buffer as ArrayBuffer,
      cellNext: this.cellNext.buffer as ArrayBuffer,
      totalBytes: this.getDebugState().bufferBytes as number,
    };
  }

  /**
   * Collects actors in the 3×3 cell neighbourhood of a world point.
   *
   * This is the aggro-diffusion lookup: given the impact point, find nearby
   * mobs that are allowed to be woken. The predicate is a bitmask test against
   * a caller-owned `Uint8Array`, not a callback, so the call allocates nothing
   * and cannot capture.
   *
   * Requires a completed `update()`: the grid is rebuilt there, and this reads
   * it as-is.
   *
   * @returns how many indices were written to `out`, at most `maxCount`.
   */
  collectNeighbours(
    x: number,
    z: number,
    perActorFlag: Uint8Array,
    requiredFlag: number,
    out: Int32Array,
    maxCount: number,
  ): number {
    if (maxCount <= 0 || out.length === 0) return 0;
    const invCell = 1 / FRONTIER_CROWD.cellSizeMeters;

    let cx = (((x - this.originX) * invCell) | 0) + GRID_HALF_CELLS;
    let cz = (((z - this.originZ) * invCell) | 0) + GRID_HALF_CELLS;
    if (cx < 0) cx = 0;
    else if (cx >= GRID_WIDTH) cx = GRID_WIDTH - 1;
    if (cz < 0) cz = 0;
    else if (cz >= GRID_WIDTH) cz = GRID_WIDTH - 1;

    const minX = cx > 0 ? cx - 1 : 0;
    const maxX = cx < GRID_WIDTH - 1 ? cx + 1 : GRID_WIDTH - 1;
    const minZ = cz > 0 ? cz - 1 : 0;
    const maxZ = cz < GRID_WIDTH - 1 ? cz + 1 : GRID_WIDTH - 1;

    let found = 0;
    for (let gz = minZ; gz <= maxZ; gz += 1) {
      for (let gx = minX; gx <= maxX; gx += 1) {
        let cursor = this.cellHeads[gx + gz * GRID_WIDTH];
        while (cursor !== NO_INDEX) {
          // `cursor` is bounds-checked here rather than trusted: a corrupted
          // chain would otherwise index `perActorFlag` out of range and return
          // undefined, and `undefined & flag` silently evaluates to 0 — which
          // would quietly drop every wake rather than crash.
          if (cursor >= 0 && cursor < MAX_ACTORS && (perActorFlag[cursor] & requiredFlag) !== 0) {
            out[found] = cursor;
            found += 1;
            if (found >= maxCount) return found;
          }
          cursor = this.cellNext[cursor];
        }
      }
    }
    return found;
  }

  /**
   * The entity id staged at a crowd index by `pushActor`.
   *
   * Returns null for an out-of-range index rather than `undefined`, so a caller
   * cannot mistake a bad index for a missing id.
   */
  getActorIdAt(index: number): string | null {
    if (index < 0 || index >= this.actorCount) return null;
    return this.actorIds[index] ?? null;
  }

  /**
   * The resolved separation delta for an actor, on the X axis, in meters.
   *
   * Returns 0 for an out-of-range or inactive index rather than throwing or
   * returning undefined, so a caller can add it unconditionally. Two scalar
   * getters instead of one object so the hot path never allocates a result.
   */
  getResolvedDeltaX(index: number): number {
    if (index < 0 || index >= this.actorCount || this.active[index] === 0) return 0;
    return this.outX[index];
  }

  /** Z-axis counterpart of {@link getResolvedDeltaX}. */
  getResolvedDeltaZ(index: number): number {
    if (index < 0 || index >= this.actorCount || this.active[index] === 0) return 0;
    return this.outZ[index];
  }

  dispose(): void {
    this.disposed = true;
    this.actorIds.length = 0;
    this.actorCount = 0;
    this.setPositionWriter = null;
  }

  // ── Per-frame ingest ───────────────────────────────────────────────────

  /**
   * Clears the actor list. The runtime must call this before pushing, so a
   * frame that aborts early cannot leave last frame's actors in the buffer.
   */
  beginFrame(): void {
    this.actorCount = 0;
  }

  /**
   * Stages one actor. Deliberately does no validation beyond the capacity
   * check — the non-finite rejection happens once, in `update`, where the
   * counters live.
   *
   * @returns the crowd index written, or -1 when the buffer is full.
   */
  pushActor(actor: FrontierCrowdActor): number {
    if (this.actorCount >= MAX_ACTORS) {
      this.statOverflow += 1;
      return -1;
    }
    if (this.actorIds.length <= this.actorCount) this.actorIds.push(actor.entityId);
    else this.actorIds[this.actorCount] = actor.entityId;

    const index = this.actorCount;
    this.posX[index] = actor.x;
    this.posY[index] = actor.y;
    this.posZ[index] = actor.z;
    this.radii[index] = actor.radius;
    // Clamped to a positive floor: the solve divides by this actor's weight, so
    // a zero would reintroduce exactly the divide-by-zero the folded weight was
    // introduced to remove.
    const weight = actor.separationWeight ?? 1;
    this.weights[index] = Number.isFinite(weight) && weight > 0 ? weight : 1;
    // Store heading for alignment (boids). Default to (1, 0) if not provided.
    this.headingX[index] = Number.isFinite(actor.headingX ?? NaN) ? actor.headingX! : 1;
    this.headingZ[index] = Number.isFinite(actor.headingZ ?? NaN) ? actor.headingZ! : 0;
    this.actorCount += 1;
    /**
     * The crowd index this actor was just written to. Lets a caller that owns
     * the push order (the pack system) map a mob slot back to a grid index
     * without a reverse-lookup table.
     */
    return index;
  }

  // ── The solve ──────────────────────────────────────────────────────────

  /**
   * The one method the runtime calls per frame.
   *
   * Call order per frame is `beginFrame()` → N × `pushActor()` → `update()` →
   * `apply()`. Actors are written straight into the SoA by `pushActor`, so
   * there is no separate flatten pass to fall out of sync.
   *
   * Order inside `update` is deliberate:
   *   1. reset counters + resolve origin  (early-out if the world is not ready)
   *   2. validate + assign cells          (reject non-finite before they reach
   *                                       a cell index)
   *   3. rebuild the grid                 (clear, then hash — no stale heads)
   *   4. solve per actor                  (3×3 neighbourhood walk)
   *   5. clamp, then `apply()` emits      (hard step clamp before any write)
   */
  update(): void {
    if (this.disposed) return;

    this.statPairs = 0;
    this.statMoved = 0;
    this.statActive = 0;
    this.statOverflow = 0;
    this.statRejectedNonFinite = 0;
    this.statDroppedOutside = 0;

    const origin = this.getOrigin();
    if (!origin) return;
    // A NaN authority position would make every relative coordinate NaN, and
    // NaN fails the comparisons below in a way that silently empties the grid
    // instead of reporting a problem.
    if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y) || !Number.isFinite(origin.z)) {
      this.statRejectedNonFinite += 1;
      return;
    }

    this.validateAndMark(origin.x, origin.z);
    // Retained so `collectNeighbours` can convert a world impact point back to
    // a cell without re-reading the (possibly moved) player position.
    this.originX = origin.x;
    this.originZ = origin.z;
    this.rebuildGrid();
    this.solve();
  }

  /**
   * Drops actors that cannot participate: non-finite positions (a NaN from a
   * bad pathfinding step would otherwise poison the cell index arithmetic) and
   * anything outside the hashed window.
   *
   * Out-of-range actors are DROPPED, not clamped to the border cell. Clamping
   * funnels every distant actor into one bucket, and that bucket then has to be
   * walked in full by every query near the edge — silently reintroducing the
   * O(n²) the grid exists to prevent.
   */
  private validateAndMark(originX: number, originZ: number): void {
    const cellSize = FRONTIER_CROWD.cellSizeMeters;
    const invCell = 1 / cellSize;
    const dropLimit = FRONTIER_CROWD.dropOutsideMeters;

    for (let index = 0; index < this.actorCount; index += 1) {
      const x = this.posX[index];
      const y = this.posY[index];
      const z = this.posZ[index];

      // NaN fails every comparison, so this rejects NaN and ±Infinity alike.
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        this.active[index] = 0;
        this.statRejectedNonFinite += 1;
        continue;
      }
      // A non-positive radius would make the contact test vacuous and every
      // pair a non-contact; reject rather than divide by it.
      if (!Number.isFinite(this.radii[index]) || this.radii[index] <= 0) {
        this.active[index] = 0;
        this.statRejectedNonFinite += 1;
        continue;
      }

      const relX = x - originX;
      const relZ = z - originZ;
      if (relX * relX + relZ * relZ > dropLimit * dropLimit) {
        this.active[index] = 0;
        this.statDroppedOutside += 1;
        continue;
      }

      // Inside the drop limit, so this clamps instead of wrapping. A negative
      // index on a typed array reads `undefined` and writes are silently
      // dropped — the classic way a hash grid "works" while returning garbage.
      let cx = ((relX * invCell) | 0) + GRID_HALF_CELLS;
      let cz = ((relZ * invCell) | 0) + GRID_HALF_CELLS;
      if (cx < 0) cx = 0;
      else if (cx >= GRID_WIDTH) cx = GRID_WIDTH - 1;
      if (cz < 0) cz = 0;
      else if (cz >= GRID_WIDTH) cz = GRID_WIDTH - 1;

      this.cellX[index] = cx;
      this.cellZ[index] = cz;
      this.active[index] = 1;
    }
  }

  /**
   * Rebuilds every bucket from scratch.
   *
   * `fill()` over 1089 ints is a memset — cheaper than tracking which cells
   * were touched last frame, and immune to the stale-head bug where a cell
   * nobody wrote this frame still returns a chain into a freed slot.
   */
  private rebuildGrid(): void {
    this.cellHeads.fill(NO_INDEX);

    let activeCount = 0;
    for (let index = 0; index < this.actorCount; index += 1) {
      if (this.active[index] === 0) continue;
      const bucket = this.cellX[index] + this.cellZ[index] * GRID_WIDTH;
      this.cellNext[index] = this.cellHeads[bucket];
      this.cellHeads[bucket] = index;
      activeCount += 1;
    }
    this.statActive = activeCount;
  }

  /**
   * Per-actor separation over the 3×3 cell neighbourhood.
   *
   * Reads the grid but never writes to it, so the solve is order-independent
   * and two peers with the same actor set produce the same result regardless
   * of iteration order.
   */
  private solve(): void {
    const contactScale = FRONTIER_CROWD.contactScale;
    const separationDeadzone = FRONTIER_CROWD.separationDeadzone;
    const relaxation = FRONTIER_CROWD.relaxation;
    const verticalScale = FRONTIER_CROWD.verticalSeparationScale;
    const coincidentSq = FRONTIER_CROWD.coincidentEpsilonSq;
    const maxStep = FRONTIER_CROWD.maxSeparationMeters;
    const maxStepSq = maxStep * maxStep;
    const cohesionWeight = FRONTIER_CROWD.cohesionWeight;
    const alignmentWeight = FRONTIER_CROWD.alignmentWeight;
    const flockRadiusSq =
      FRONTIER_CROWD.flockRadiusMeters * FRONTIER_CROWD.flockRadiusMeters;

    for (let index = 0; index < this.actorCount; index += 1) {
      if (this.active[index] === 0) continue;

      const ax = this.posX[index];
      const ay = this.posY[index];
      const az = this.posZ[index];
      const ar = this.radii[index] * contactScale;
      // Inverse of this actor's own push authority, hoisted out of the
      // neighbour loop. Dividing the incoming force by it is what makes a heavy
      // actor hard to deflect and a light one easy to shove.
      const invSelfWeight = 1 / this.weights[index];

      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      let contacts = 0;

      // Flocking accumulators. Cohesion sums neighbour POSITIONS (the
      // centroid is the sum over the count) and alignment sums neighbour
      // HEADINGS (the average heading is the sum over the count). Both are
      // folded into the separation sum after the walk, so they share the
      // relaxation, the hard step clamp and the finite check — one clamped
      // output channel, no second scaling path to keep honest.
      let flockSumX = 0;
      let flockSumZ = 0;
      let headingSumX = 0;
      let headingSumZ = 0;
      let flockNeighbours = 0;

      const baseX = this.cellX[index];
      const baseZ = this.cellZ[index];
      const minX = baseX > 0 ? baseX - 1 : 0;
      const maxX = baseX < GRID_WIDTH - 1 ? baseX + 1 : GRID_WIDTH - 1;
      const minZ = baseZ > 0 ? baseZ - 1 : 0;
      const maxZ = baseZ < GRID_WIDTH - 1 ? baseZ + 1 : GRID_WIDTH - 1;

      for (let cz = minZ; cz <= maxZ; cz += 1) {
        for (let cx = minX; cx <= maxX; cx += 1) {
          let other = this.cellHeads[cx + cz * GRID_WIDTH];
          while (other !== NO_INDEX) {
            if (other !== index) {
              const dx = ax - this.posX[other];
              const dy = ay - this.posY[other];
              const dz = az - this.posZ[other];
              const distSq = dx * dx + dy * dy + dz * dz;

              // Flocking perception gate. A neighbour inside the perception
              // radius counts for cohesion and alignment whether or not it is
              // in contact: a mob sticks to and steers with the crowd around
              // it, not only with the bodies it touches. The radius is capped
              // at one cell size (see FRONTIER_CROWD.flockRadiusMeters), so
              // the 3×3 walk cannot miss a pair inside it.
              if (distSq < flockRadiusSq) {
                flockNeighbours += 1;
                flockSumX += this.posX[other];
                flockSumZ += this.posZ[other];
                headingSumX += this.headingX[other];
                headingSumZ += this.headingZ[other];
              }

              const sumR = ar + this.radii[other] * contactScale;
              // Deadzone, applied as a shrink of the contact radius rather than
              // a second band. One comparison instead of two, and it means the
              // force is exactly zero until bodies genuinely interpenetrate.
              //
              // Without it a standing mob still drifts: with any crowd nearby
              // it sits a hair inside contact, exchanges a microscopic force
              // every sweep, and never settles — the ice-slide.
              const contactR = sumR * separationDeadzone;
              if (distSq < contactR * contactR) {
                contacts += 1;
                this.statPairs += 1;
                if (distSq > coincidentSq) {
                  // Fold the normalisation into the weight: w = (1 - d/r)/d.
                  // There is deliberately no separate unit-vector step, so no
                  // sum here can be divided by to produce NaN.
                  const dist = Math.sqrt(distSq);
                  // `* invSelfWeight` is the asymmetry: the neighbour's push
                  // is discounted by how heavy THIS actor is, so a CHASING mob
                  // (weight 1.0) is barely deflected by a PASSIVE_WANDER one
                  // (0.2), while that sleeper is shoved hard in return.
                  const weight = ((1 - dist / sumR) / dist) * this.weights[other] * invSelfWeight;
                  sumX += dx * weight;
                  sumY += dy * weight * verticalScale;
                  sumZ += dz * weight;
                } else {
                  // Coincident: a stacked spawn. The summed vector cancels to
                  // zero here, which is exactly the case a `v / |v|` solver
                  // divides by zero on. Resolve on a deterministic axis
                  // derived from the index pair instead — no RNG, so a
                  // desynchronised peer still agrees.
                  const slot = coincidentAxis(index, other);
                  const push = this.weights[other] * invSelfWeight;
                  if (slot === 0) {
                    sumX += push;
                  } else if (slot === 1) {
                    sumX -= push;
                  } else if (slot === 2) {
                    sumZ += push;
                  } else if (slot === 3) {
                    sumZ -= push;
                  } else if (slot === 4) {
                    sumY += push * verticalScale;
                  } else {
                    sumY -= push * verticalScale;
                  }
                }
              }
            }
            other = this.cellNext[other];
          }
        }
      }

      // The early-out needs BOTH gates now: an actor with no contact
      // but neighbours inside the perception radius still has a
      // flocking step to take.
      if (contacts === 0 && flockNeighbours === 0) {
        this.outX[index] = 0;
        this.outY[index] = 0;
        this.outZ[index] = 0;
        continue;
      }

      // Flocking. Cohesion steers toward the neighbours' centroid,
      // alignment toward their average heading. Both are folded into
      // the same pre-relaxation sum the separation force uses, so the
      // relaxation, the hard step clamp and the finite check apply to
      // them unchanged. `flockNeighbours` is at least 1 inside this
      // gate, so the two divisions cannot produce NaN — the same
      // no-normalisation property the separation sum was built to
      // guarantee.
      if (flockNeighbours > 0) {
        if (cohesionWeight > 0) {
          sumX += (flockSumX / flockNeighbours - ax) * cohesionWeight;
          sumZ += (flockSumZ / flockNeighbours - az) * cohesionWeight;
        }
        if (alignmentWeight > 0) {
          sumX +=
            (headingSumX / flockNeighbours - this.headingX[index])
            * alignmentWeight;
          sumZ +=
            (headingSumZ / flockNeighbours - this.headingZ[index])
            * alignmentWeight;
        }
      }

      let stepX = sumX * relaxation;
      let stepY = sumY * relaxation;
      let stepZ = sumZ * relaxation;

      // Hard clamp on the applied translation. This is the guard that makes
      // the dense-ring fling unreachable: a ring can sum to any magnitude at
      // all, and the actor still moves at most maxStep this frame.
      const stepSq = stepX * stepX + stepY * stepY + stepZ * stepZ;
      if (stepSq > maxStepSq) {
        const scale = maxStep / Math.sqrt(stepSq);
        stepX *= scale;
        stepY *= scale;
        stepZ *= scale;
      }

      // Final finite assertion on the value about to be written into a
      // transform. Cheap, and it is the last line before a NaN would become
      // an unrecoverable position in the authority.
      if (!Number.isFinite(stepX) || !Number.isFinite(stepY) || !Number.isFinite(stepZ)) {
        this.outX[index] = 0;
        this.outY[index] = 0;
        this.outZ[index] = 0;
        this.statRejectedNonFinite += 1;
        continue;
      }

      this.outX[index] = stepX;
      this.outY[index] = stepY;
      this.outZ[index] = stepZ;
      this.statMoved += 1;
    }
  }

  /**
   * Emits the resolved translations. Separate from `update()` so the runtime
   * can solve several sub-steps and apply once, and so the solve stays pure.
   *
   * The resolution observer fires for every non-zero delta, independently of
   * whether a position writer is installed. A consumer using only the observer
   * gets a steering nudge and keeps sole authority over where the body ends up;
   * a consumer that also installs a writer gets the absolute position.
   */
  apply(): void {
    const writer = this.setPositionWriter;
    const observer = this.onResolved;

    for (let index = 0; index < this.actorCount; index += 1) {
      if (this.active[index] === 0) continue;
      const stepX = this.outX[index];
      const stepY = this.outY[index];
      const stepZ = this.outZ[index];
      if (stepX === 0 && stepY === 0 && stepZ === 0) continue;

      const entityId = this.actorIds[index];
      observer?.(entityId, stepX, stepY, stepZ);
      writer?.(entityId, this.posX[index] + stepX, this.posY[index] + stepY, this.posZ[index] + stepZ);
    }

    if (this.log && this.statMoved > 0) {
      getEngineLogger().debug('FrontierCrowd', `${this.statMoved}/${this.statActive} moved, ${this.statPairs} contacts`, );
    }
  }
}

/**
 * Deterministic axis slot in [0, 6) for a coincident pair.
 *
 * The property that actually matters here is DETERMINISM, not symmetry: the
 * same two indices always yield the same slot, with no RNG and no clock, so a
 * peer replaying the same actor set resolves a stacked spawn identically. That
 * is what keeps the crowd solver inside the `deterministic: true` contract.
 *
 * Because the two actors mix their indices with different constants, they
 * usually land on different slots and push apart. They are not *guaranteed* to
 * differ — a collision is possible, and would have both actors push the same
 * way for one frame. That is benign rather than a divergence: the outcome is
 * still identical on every peer, and the per-frame step clamp bounds it.
 *
 * 73856093 and 19349663 are the standard Knuth multiplicative constants. They
 * only need to spread small dense integer pairs, not be collision-resistant.
 */
function coincidentAxis(a: number, b: number): number {
  // Parenthesis matters: `%` binds tighter than `>>>`, so an unbracketed
  // `hash >>> 0 % 6` is `hash >>> 0` and always yields slot 0.
  return ((Math.imul(a + 1, 73856093) ^ Math.imul(b + 1, 19349663)) >>> 0) % 6;
}
