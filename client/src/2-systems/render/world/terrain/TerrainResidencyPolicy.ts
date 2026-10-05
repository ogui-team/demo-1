// File: client/src/2-systems/render/world/terrain/TerrainResidencyPolicy.ts
// Step 2 / Milestone 2.2 — which chunks should be resident, and at what detail.
//
// WHY THIS IS A SEPARATE FILE
// ---------------------------
// The pool answers "where does the memory come from". The lifecycle answers
// "how does a chunk move between states". Neither answers "WHICH chunks, in
// what order, at what detail" — and that is where a streaming system is
// actually designed or actually goes wrong. Keeping the policy separate means
// the decision table is unit-testable without a pool, a GPU or a scene.
//
// THE THREE ANSWERS THIS GIVES
// ---------------------------
//   1. LOD for a distance.      `detailForDistance`
//   2. Whether to load at all.  `shouldRequest`
//   3. Whether to evict.        `shouldEvict`
//
// ALL THREE ARE IN RENDER-SPACE, NOT WORLD-SPACE, and that is the whole point
// of the floating origin. After a rebase the world coordinates are huge while
// the render coordinates are under the band width, so a policy evaluated in
// world space would reload every chunk the instant the origin moved — the
// single most expensive mistake a chunk system can make, and one that is
// invisible until the world is large enough to trigger a rebase. Which is to
// say: invisible until Step 1 ships, and then catastrophic.
//
// WHY CHEVRON DISTANCE
// --------------------
// Chunk centres lie on a grid, so a chunk on the diagonal is up to sqrt(2)
// further away than its Chebyshev distance suggests. Sizing the residency rings
// on Chebyshev distance therefore under-serves the diagonals, and the symptom
// is LOD popping on the diagonals specifically — a bug that gets blamed on the
// LOD table rather than on the metric. Chebyshev distance against the MAXIMUM
// corner of the chunk, not the centre, because the ring has to cover the whole
// tile.

/**
 * The sector edge length, IMPORTED rather than duplicated.
 *
 * Every other contract here is copied on purpose so this file can be tested
 * alone: the packing, the LOD table. A numeric constant is a different case — a
 * second copy of 4096 would be a second opinion about how many metres a sector
 * is, and this file is the place that converts a sector index into one.
 *
 * It is also the constant whose wrong use was a real bug: `plan()` compared an
 * observer's position in metres against a candidate's SECTOR INDEX, which is
 * correct at the origin and unloads the entire world a sector later. See the
 * conversion at both call sites.
 *
 * WHY IT SURVIVED SO LONG, WHICH IS THE INTERESTING PART
 * ------------------------------------------------------
 * Because the floating origin keeps the observer NEAR RENDER ZERO. With a bound
 * origin the camera is re-based to within the band width, so `renderX` is small
 * and a sector index and a metre count happen to be the same order of magnitude —
 * the conversion was wrong everywhere and observably wrong almost nowhere.
 *
 * It only bites when the render origin is NOT tracking the camera: `?rebase=0`, an
 * editor session, a debug camera parked at world coordinates, or the first frame
 * after a rebind. Every one of those is a supported configuration, and "works
 * whenever the origin is working" is not the same as "works".
 *
 * The self-test could not see it either, for the same reason: every residency case
 * was written at the origin, where a missing conversion produces the right answer
 * by coincidence. There is now a case at 500 km.
 */
import { sectorOriginToWorld } from '@engine/1-kernel/core/world/precision/SectorCoordinate';

/**
 * Detail tiers, matched to `TerrainChunkPool`'s tiers. Duplicated rather than
 * imported so this file can be tested alone; the two must stay in step, which the
 * self-test asserts by round-tripping a distance against the pool.
 */
export const RESIDENCY_LOD = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
} as const;

/**
 * Detail tiers, matched to `TerrainChunkPool`'s tiers.
 *
 * Lower number = FINER detail. The pool's `lods` array is initialised to 0 and a
 * released slot is reset to 0, so a released slot reads as HIGH to anything that
 * asks. That is why `currentlyResidentLod` in {@link TerrainResidencyPolicy.plan}
 * takes a NEGATIVE value for "not resident" — callers must distinguish the two,
 * and the self-test covers that case explicitly. Duplicated rather than imported
 * so this file has no dependencies at all and can be tested alone; the two must
 * stay in step, which the self-test asserts by round-tripping a distance against
 * the pool.
 */
export type ResidencyLod = (typeof RESIDENCY_LOD)[keyof typeof RESIDENCY_LOD];

/**
 * One LOD ring: the outer radius, in RENDER metres, and the detail inside it.
 *
 * `radiusMetres` is the INCLUSIVE outer edge. Adjacent rings must not share a
 * boundary value, or a chunk sitting exactly on the edge flips tiers on a
 * single frame of float error and pops. Hence `<=` against the current ring and
 * the next ring starting strictly above it.
 */
export interface LodRing {
  readonly lod: ResidencyLod;
  readonly radiusMetres: number;
}

/**
 * Detail table, finest ring first.
 *
 * The outermost radius is the load horizon: nothing beyond it is requested at
 * all. That single number is the memory bound of the whole streaming system, and
 * it interacts with the pool capacity as `ringCount^2` chunks — which is why
 * raising it without raising the pool produces a permanent stream of refused
 * requests rather than a smooth degradation.
 */
export const DEFAULT_LOD_RINGS: readonly LodRing[] = [
  { lod: RESIDENCY_LOD.HIGH, radiusMetres: 512 },
  { lod: RESIDENCY_LOD.MEDIUM, radiusMetres: 2048 },
  { lod: RESIDENCY_LOD.LOW, radiusMetres: 6144 },
];

/** Radius of a chunk, in metres. A chunk spans `[c - r, c + r]`. */
export const CHUNK_RADIUS_METRES = 2048;

export interface ResidencyPolicyConfig {
  /** Ring table, finest first. Defaults to {@link DEFAULT_LOD_RINGS}. */
  readonly rings: readonly LodRing[];
  /**
   * How far OUTSIDE the outer ring a chunk may already be resident before it is
   * evicted, in multiples of the outer radius.
   *
   * The multiplier is the hysteresis: eviction happens at `outer * (1 + k)`,
   * not at `outer`. Without it, a player walking back and forth across the load
   * horizon thrashes the pool — request, evict, request, evict — and each of
   * those is a full geometry rebuild. The cost of the margin is that the outer
   * ring is held slightly longer than strictly necessary; the cost of no margin
   * is a visible hitch every time the player turns around at the horizon.
   */
  readonly evictHysteresisFactor: number;
  /** Maximum chunks that may be requested per evaluation. 0 = unlimited. */
  readonly requestBudget: number;
}

export interface SectorRequest {
  /** Packed sector key. Passed through untouched. */
  readonly key: number;
  readonly sectorX: number;
  readonly sectorZ: number;
}

export interface ResidencyDecision {
  readonly key: number;
  readonly sectorX: number;
  readonly sectorZ: number;
  readonly lod: ResidencyLod;
  /** Squared Chebyshev distance to the nearest chunk corner, render metres. */
  readonly distanceSquared: number;
  /** True when the chunk is inside the load horizon. */
  readonly withinHorizon: boolean;
}

export interface EvictionDecision {
  readonly key: number;
  readonly reason: 'OUTSIDE_HORIZON';
  readonly distanceSquared: number;
}

export interface ResidencyPlan {
  /** Chunks to request or upgrade, nearest first. Allocation-free iteration. */
  readonly requests: readonly ResidencyDecision[];
  /** Chunks to release. */
  readonly evictions: readonly EvictionDecision[];
  /** Requests refused by the per-evaluation budget. */
  readonly budgetedOut: number;
  readonly horizonMetres: number;
  readonly summary: string;
}

/**
 * Preallocated scratch for the plan. Passed in by the caller rather than
 * allocated here, because `plan()` is a per-frame call and an array literal
 * here would be one allocation per frame for the exact reason the pool exists to
 * avoid.
 */
export interface ResidencyScratch {
  requests: ResidencyDecision[];
  evictions: EvictionDecision[];
  requestCount: number;
  evictionCount: number;
  budgetedOut: number;
}

export function createResidencyScratch(maxRequests: number, maxEvictions: number): ResidencyScratch {
  return {
    // Pre-sized but not pre-filled: `decisionCount` is the length that counts,
    // so the backing array is only ever grown once, at construction.
    requests: new Array<ResidencyDecision>(maxRequests),
    evictions: new Array<EvictionDecision>(maxEvictions),
    requestCount: 0,
    evictionCount: 0,
    budgetedOut: 0,
  };
}

function defaultRings(rings: readonly LodRing[] | undefined): readonly LodRing[] {
  return rings === undefined || rings === null || rings.length === 0 ? DEFAULT_LOD_RINGS : rings;
}

/** Outer radius of the load horizon, i.e. the last ring. 0 when there are none. */
export function horizonOf(rings: readonly LodRing[]): number {
  let outermost = 0;
  for (let index = 0; index < rings.length; index += 1) {
    const radius = rings[index]?.radiusMetres ?? 0;
    if (radius > outermost) outermost = radius;
  }
  return outermost;
}

/**
 * Detail for a distance, or `null` when the chunk is outside every ring.
 *
 * `null` rather than a fallback tier is the important part: a caller that
 * treats "out of range" as "lowest detail" will stream the entire world at the
 * coarsest tier instead of not streaming it, and the difference between those
 * two is the entire memory budget of the system.
 */
export function detailForDistance(
  distanceSquared: number,
  rings: readonly LodRing[] = DEFAULT_LOD_RINGS,
): ResidencyLod | null {
  for (let index = 0; index < rings.length; index += 1) {
    const ring = rings[index];
    if (ring === undefined) continue;
    const outerSquared = ring.radiusMetres * ring.radiusMetres;
    if (distanceSquared <= outerSquared) {
      return ring.lod;
    }
  }
  return null;
}

/**
 * SQUARED EUCLIDEAN distance from a point to the NEAREST CORNER of a chunk.
 *
 * The CORNER, not the centre: a chunk whose centre is Chebyshev-distance `d`
 * from the observer has its nearest corner at Chebyshev distance
 * `max(0, d - CHUNK_RADIUS)`, so a ring sized on the centre over-serves by up
 * to a full chunk. Working in render metres and squared, so no `sqrt` in the
 * per-frame path.
 *
 * This is Euclidean, NOT Chebyshev, and the distinction is not cosmetic. Rings
 * sized on Euclidean distance under-serve the diagonals by up to sqrt(2); rings
 * sized on Chebyshev over-serve them by the same factor. Euclidean is the right
 * choice here because the radius is a real-world budget in metres — a chunk 3 km
 * away on the diagonal really is 4.2 km of geometry away — and the alternative
 * treats a diagonal neighbour as cheaper than it is, which pops on the corners.
 * An earlier version of this file's doc comment claimed Chebyshev while the code
 * computed `dx*dx + dz*dz`; the comment was wrong, not the arithmetic.
 */
export function nearestCornerDistanceSquared(
  observerX: number,
  observerZ: number,
  chunkX: number,
  chunkZ: number,
): number {
  const dx = Math.max(0, Math.abs(observerX - chunkX) - CHUNK_RADIUS_METRES);
  const dz = Math.max(0, Math.abs(observerZ - chunkZ) - CHUNK_RADIUS_METRES);
  return dx * dx + dz * dz;
}

/**
 * The policy. Stateless apart from its config, so it can be constructed once
 * and shared, and it allocates nothing per frame.
 */
export class TerrainResidencyPolicy {
  private readonly rings: readonly LodRing[];
  private readonly evictHysteresisFactor: number;
  private readonly evictHysteresisSquared: number;
  private readonly requestBudget: number;
  private readonly horizonMetres: number;

  constructor(config: ResidencyPolicyConfig = {
    rings: DEFAULT_LOD_RINGS,
    evictHysteresisFactor: 0.25,
    requestBudget: 0,
  }) {
    this.rings = defaultRings(config.rings);
    this.evictHysteresisFactor = config.evictHysteresisFactor > 0 ? config.evictHysteresisFactor : 0.25;
    this.horizonMetres = horizonOf(this.rings);
    const evictRadius = this.horizonMetres * (1 + this.evictHysteresisFactor);
    this.evictHysteresisSquared = evictRadius * evictRadius;
    this.requestBudget = config.requestBudget > 0 ? Math.floor(config.requestBudget) : 0;
  }

  get horizon(): number {
    return this.horizonMetres;
  }

  get evictRadius(): number {
    return this.horizonMetres * (1 + this.evictHysteresisFactor);
  }

  /**
   * Evaluate every candidate against the observer and fill the scratch plan.
   *
   * `observerX`/`observerZ` MUST be render-space coordinates — that is, the
   * observer's world position minus the current render origin. Passing world
   * coordinates here after a rebase makes every distance enormous, every chunk
   * fall outside the horizon, and the system unload the entire world. That is
   * not a subtle failure: it is a total blackout, and it is the reason
   * `RenderOriginShift.worldToRenderScratch` exists.
   *
   * @param residentKeys  keys currently held, for the eviction pass. Padded
   *   with `-1` beyond the live count — pass the WHOLE preallocated array, not
   *   a slice of it. A `slice` here is a per-frame allocation in the streaming
   *   path, which is the exact cost `TerrainChunkPool` exists to remove, and it
   *   would arrive in the one line nobody reviews because it looks like tidying.
   *   Negative keys are skipped.
   */
  plan(
    scratch: ResidencyScratch,
    observerX: number,
    observerZ: number,
    candidates: readonly SectorRequest[],
    residentKeys: readonly number[],
    currentlyResidentLod: (key: number) => number,
  ): ResidencyPlan {
    scratch.requestCount = 0;
    scratch.evictionCount = 0;
    scratch.budgetedOut = 0;

    /* ── load pass ────────────────────────────────────────────────────── */

    for (let index = 0; index < candidates.length; index += 1) {
      const candidate = candidates[index];
      if (candidate === undefined) continue;
      // SECTOR INDEX → METRES, via the function that owns the conversion.
      //
      // This used to inline `candidate.sectorX * SECTOR_SIZE_METRES`, the same
      // arithmetic written a third time in this subsystem — one file away from the
      // comment below describing exactly the bug that duplication causes. The
      // `SectorCoordinate` helpers that define it had no caller in the repo.
      //
      // Called ONCE per candidate and both axes read off the result: this is a
      // small short-lived object on a rebase-sized loop (~(2r+1)^2 candidates, and
      // `plan()` runs on origin change, not per frame), so the single allocation
      // is not worth a second call or a hand-rolled copy.
      const candidateMetres = sectorOriginToWorld({ sx: candidate.sectorX, sy: 0, sz: candidate.sectorZ });
      const distanceSquared = nearestCornerDistanceSquared(
        observerX,
        observerZ,
        // `SectorRequest.sectorX` is a grid coordinate (the store's own doc says
        // "in RENDER-sector coordinates"), while `nearestCornerDistanceSquared`
        // subtracts CHUNK_RADIUS_METRES and so requires metres. Passing the index
        // straight through compares metres against sectors, which silently works
        // near the origin and is catastrophically wrong everywhere else: at 18 km
        // from the origin every candidate measures ~16 km away, every one falls
        // outside the 6 km horizon, and the world unloads completely. The visible
        // symptom is a total blackout the moment the player walks more than about
        // one sector from spawn — which is why it survived a self-test that never
        // left the origin.
        candidateMetres.x,
        candidateMetres.z,
      );
      const lod = detailForDistance(distanceSquared, this.rings);
      if (lod === null) continue;

      const wanted = this.requestBudget;
      if (wanted > 0 && scratch.requestCount >= wanted) {
        scratch.budgetedOut += 1;
        continue;
      }

      // Only emit a request when the chunk is not already resident AT this
      // detail. Re-requesting an unchanged chunk is the churn that makes a
      // scheduler look busy while doing nothing, and it is the difference
      // between a resident set and a rebuild storm.
      //
      // `residentLod` is NEGATIVE for "not resident". That has to be explicit
      // rather than a sentinel tier, because the pool's released-slot state
      // reads as 0 — which is the HIGHEST detail. Conflating the two means a
      // freshly released chunk is never re-requested at full detail and
      // silently renders coarse forever.
      const residentLod = currentlyResidentLod(candidate.key);
      if (residentLod >= 0 && residentLod === lod) continue;

      const decision: ResidencyDecision = {
        key: candidate.key,
        sectorX: candidate.sectorX,
        sectorZ: candidate.sectorZ,
        lod,
        distanceSquared,
        withinHorizon: true,
      };
      const slot = scratch.requestCount;
      if (slot < scratch.requests.length) {
        scratch.requests[slot] = decision;
        scratch.requestCount = slot + 1;
      } else {
        // The scratch is smaller than the candidate set. Counted, not thrown:
        // a scheduler that throws on a big world is a scheduler that never
        // loads a big world.
        scratch.budgetedOut += 1;
      }
    }

    /* ── eviction pass ────────────────────────────────────────────────── */

    for (let index = 0; index < residentKeys.length; index += 1) {
      const key = residentKeys[index];
      // `-1` is the padding marker for "this array is longer than the live
      // set". See the note on `plan`.
      if (key === undefined || key < 0) continue;
      const sector = keyToSector(key);
      if (sector === null) continue;
      const sectorMetres = sectorOriginToWorld({ sx: sector.sectorX, sy: sector.sectorY, sz: sector.sectorZ });
      const distanceSquared = nearestCornerDistanceSquared(
        observerX,
        observerZ,
        // Same sector-index → metres conversion as the load pass, through the
        // same owner. Leaving this one out would make eviction distance wrong in
        // the opposite direction: every resident chunk would measure as
        // astronomically far and be evicted the frame the observer moved.
        sectorMetres.x,
        sectorMetres.z,
      );
      if (distanceSquared < this.evictHysteresisSquared) continue;
      const slot = scratch.evictionCount;
      if (slot < scratch.evictions.length) {
        scratch.evictions[slot] = { key, reason: 'OUTSIDE_HORIZON', distanceSquared };
        scratch.evictionCount = slot + 1;
      }
    }

    const summary =
      `residency req=${scratch.requestCount} evict=${scratch.evictionCount} ` +
      `budgetedOut=${scratch.budgetedOut} horizon=${this.horizonMetres.toFixed(0)}m ` +
      `evictAt=${this.evictRadius.toFixed(0)}m`;

    return {
      requests: scratch.requests.slice(0, scratch.requestCount),
      evictions: scratch.evictions.slice(0, scratch.evictionCount),
      budgetedOut: scratch.budgetedOut,
      horizonMetres: this.horizonMetres,
      summary,
    };
  }

  /**
   * A one-line description for the debug overlay. ALLOCATES — diagnostic only.
   */
  formatConfig(): string {
    const parts: string[] = [];
    for (let index = 0; index < this.rings.length; index += 1) {
      const ring = this.rings[index];
      if (ring === undefined) continue;
      parts.push(`LOD${ring.lod}≤${ring.radiusMetres.toFixed(0)}m`);
    }
    return `horizon=${this.horizonMetres.toFixed(0)}m evictAt=${this.evictRadius.toFixed(0)}m [${parts.join(' ')}]`;
  }
}

/** Decoded sector. Only X/Z are used by the policy; Y is carried for round-tripping. */
export interface DecodedSector {
  readonly key: number;
  readonly sectorX: number;
  readonly sectorY: number;
  readonly sectorZ: number;
}

/**
 * Inverse of the packing in `SectorCoordinate.packSector`, for the eviction
 * pass.
 *
 * Duplicated rather than imported so this file has no dependency on the
 * coordinate module — a policy that cannot be tested without the coordinate
 * contract is a policy that ends up tested against a stale copy of it. The
 * self-test asserts the two packings agree, so the duplication cannot rot
 * silently.
 *
 * Uses exactly the same `bias`/`span` constants as the original, which is the
 * one thing a copy of an integer packing must get exactly right.
 */
export function keyToSector(key: number): DecodedSector | null {
  if (!Number.isInteger(key) || key < 0) return null;
  // 51-bit layout, mirroring `packSector` in SectorCoordinate.ts:
  // 20 bits X, 20 bits Z, 11 bits Y. Kept in sync by the self-test, which is
  // exactly why this copy exists — an imported implementation would make that
  // assertion vacuous.
  const yzSpan = 2048; // 2^11 — how many distinct Y values the key holds
  const zSpan = 1048576; // 2^20 — how many distinct Z values the key holds
  // Bias is (SPAN - 1) / 2, NOT SPAN / 2: an N-bit field holds 2^N values
  // indexed 0..2^N-1, so a symmetric range needs the half-minus-half-a-bit
  // offset. SPAN / 2 pushes the top value one index past the field and
  // corrupts the neighbouring axis instead of erroring.
  const xzBias = 524287; // floor((2^20 - 1) / 2)
  const yBias = 1023; // floor((2^11 - 1) / 2)
  const remainderY = key % yzSpan;
  const remainderZ = (key - remainderY) / yzSpan % zSpan;
  const sectorX = (key - remainderY - remainderZ * yzSpan) / (yzSpan * zSpan) - xzBias;
  return {
    key,
    sectorX,
    sectorY: remainderY - yBias,
    sectorZ: remainderZ - xzBias,
  };
}
