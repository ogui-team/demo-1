// File: client/src/2-systems/render/world/terrain/TerrainChunkScheduler.ts
// Step 2 / Milestone 2.5 — the frame loop that ties the world together.
//
// THIS IS WHERE THE FLOATING ORIGIN BECOMES LOAD-BEARING
// -------------------------------------------------------
// Every other module in the world pipeline is independent of the render origin.
// This one is not, and that is the entire point of it.
//
// The chain, once per frame:
//
//   observer WORLD position
//     → minus the render origin          (RenderOriginShift)
//     → RENDER-SPACE position            ← the ONLY space the policy sees
//     → render sector                    (floor(render / 4096))
//     → residency plan                   (TerrainResidencyPolicy)
//     → pool slots + meshes              (TerrainChunkStore)
//     → chunk transforms in render space (origin − base, every frame)
//
// Break any link and the failure mode differs each time, which is why each is
// pinned by a named test rather than left to inspection:
//
//   * Policy in WORLD space → after a rebase every distance is enormous, every
//     chunk leaves the horizon, and the world unloads. A total blackout, and
//     invisible until a rebase has ever fired.
//   * Transforms written once at creation → the terrain slides away from the
//     camera the moment the origin moves.
//   * Policy per frame but origin stale → every chunk drifts by the band width.
//
// WHY IT IS NOT IN THE RENDER LOOP FILE
// -------------------------------------
// The render loop calls three functions and owns no state. Putting the loop here
// means the streaming system can be driven by a test, a debug console, or a
// fixed-step simulation, and none of those need a WebGL context. It also means
// the per-frame allocation discipline is checkable in one place: this class
// allocates its scratch ONCE and then does not allocate again for the process's
// life.

import { SECTOR_SIZE_METRES, worldToSector } from '@engine/1-kernel/core/world/precision/SectorCoordinate';
import type { RenderOriginShift } from '../RenderOriginShift';
import { TerrainChunkStore, type OriginApplier } from './TerrainChunkStore';
import {
  TerrainResidencyPolicy,
  createResidencyScratch,
  type ResidencyPlan,
  type ResidencyScratch,
  type SectorRequest,
} from './TerrainResidencyPolicy';

/** Where the observer is, in WORLD space. Injected so the scheduler is testable. */
export type ObserverProvider = () => { x: number; y: number; z: number };

export interface TerrainChunkSchedulerConfig {
  readonly store: TerrainChunkStore;
  readonly policy: TerrainResidencyPolicy;
  readonly originShift: RenderOriginShift;
  readonly getObserver: ObserverProvider;
  /** Applies the render origin to a chunk's transform. Injected to avoid an import cycle. */
  readonly applyOrigin: OriginApplier;
  /** Sector radius to consider, as a multiple of the sector size. 0 = derive from the horizon. */
  readonly sectorRadiusOverride: number;
}

export interface SchedulerFrameStats {
  frames: number;
  attached: number;
  attachedThisFrame: number;
  detachedThisFrame: number;
  refusedThisFrame: number;
  budgetedOut: number;
  rebaseCount: number;
  renderX: number;
  renderZ: number;
  sectorX: number;
  sectorZ: number;
}

export class TerrainChunkScheduler {
  private readonly store: TerrainChunkStore;
  private readonly policy: TerrainResidencyPolicy;
  private readonly originShift: RenderOriginShift;
  private readonly getObserver: ObserverProvider;
  private readonly applyOrigin: OriginApplier;
  private readonly sectorRadius: number;

  /**
   * Preallocated. The candidate list is rebuilt every frame, which is correct —
   * the player moved — but REUSED, which is what keeps it from being a
   * per-frame allocation. Sized for the horizon at construction; a world larger
   * than the horizon would simply not be visible, which is what the horizon
   * means.
   */
  private candidates: SectorRequest[];
  /**
   * Preallocated AND PADDED WITH `-1` ONCE. The policy skips negative keys, so
   * the whole array can be handed over every frame without slicing it to length
   * — see the note at the call site.
   */
  private readonly residentKeys: number[];
  private readonly scratch: ResidencyScratch;

  private frames: number;
  private attachedThisFrame: number;
  private detachedThisFrame: number;
  private refusedThisFrame: number;
  private budgetedOut: number;
  private renderX: number;
  private renderZ: number;
  private sectorX: number;
  private sectorZ: number;
  private lastPlan: ResidencyPlan | null;
  private disposedFlag: boolean;

  constructor(config: TerrainChunkSchedulerConfig) {
    this.store = config.store;
    this.policy = config.policy;
    this.originShift = config.originShift;
    this.getObserver = config.getObserver;
    this.applyOrigin = config.applyOrigin;
    this.disposedFlag = false;

    // One sector of margin beyond the horizon, so a chunk that is still
    // evict-hysteresis-distance away is already a candidate and its
    // re-request never waits for the player to cross another boundary.
    this.sectorRadius =
      config.sectorRadiusOverride > 0
        ? Math.floor(config.sectorRadiusOverride)
        : Math.ceil(this.policy.horizon / SECTOR_SIZE_METRES) + 1;

    this.candidates = TerrainChunkStore.buildCandidates(0, 0, this.sectorRadius);
    // Padded once with -1. `residentKeysInto` writes the live keys over the
    // leading entries and the padding is the tail, so the array can be passed
    // whole every frame without allocating a slice.
    //
    // Sized from the store's CAPACITY, not its current `size`. At construction the
    // store holds nothing, so a `size`-based buffer is sized for zero chunks and
    // `residentKeysInto` silently drops everything past its end — those keys then
    // never appear in the eviction pass and their chunks are never released. The
    // symptom would be a pool that slowly refuses to give slots back, blamed on
    // the pool. The margin covers the `-1` tail plus any transient overshoot.
    this.residentKeys = new Array<number>(this.store.capacity + 64).fill(-1);
    this.scratch = createResidencyScratch(512, 512);

    this.frames = 0;
    this.attachedThisFrame = 0;
    this.detachedThisFrame = 0;
    this.refusedThisFrame = 0;
    this.budgetedOut = 0;
    this.renderX = 0;
    this.renderZ = 0;
    this.sectorX = 0;
    this.sectorZ = 0;
    this.lastPlan = null;
  }

  get sectorRadiusCount(): number {
    return this.sectorRadius;
  }

  get candidateCount(): number {
    return this.candidates.length;
  }

  get plan(): ResidencyPlan | null {
    return this.lastPlan;
  }

  /**
   * Advance one frame. Safe to call with no observer and no origin: it returns
   * rather than throwing, because the render loop must never be the thing that
   * stops the game.
   */
  update(): void {
    if (this.disposedFlag) return;
    const observer = this.getObserver();
    if (observer === null || observer === undefined) return;
    if (!Number.isFinite(observer.x) || !Number.isFinite(observer.z)) return;

    const originX = this.originShift.getOriginX();
    const originY = this.originShift.getOriginY();
    const originZ = this.originShift.getOriginZ();

    // ── THE CONVERSION ────────────────────────────────────────────────────
    // World → render, ONCE, here. Everything downstream is render space. This is
    // the single line that makes the floating origin correct for streaming; a
    // second conversion anywhere else would silently double-shift it.
    this.renderX = observer.x - originX;
    this.renderZ = observer.z - originZ;
    // Delegates to the sector owner instead of re-deriving
    // `Math.floor(render / SECTOR_SIZE_METRES)`. This inlined copy sat beside a
    // comment explaining that a second conversion anywhere else would silently
    // double-shift the stream — and `SectorCoordinate.worldToSector`, the one
    // place that conversion is defined and guarded, had no caller in the repo.
    // Y is zero: render space is horizontal for streaming purposes, and this
    // scheduler has no vertical term to convert.
    const renderSector = worldToSector({ x: this.renderX, y: 0, z: this.renderZ });
    this.sectorX = renderSector.sx;
    this.sectorZ = renderSector.sz;

    // Rebuild candidates around the CURRENT render sector. Mutated in place
    // rather than reallocated; the array is sized for `sectorRadius` at
    // construction and never changes.
    this.rebuildCandidates(this.sectorX, this.sectorZ);

    // The WHOLE preallocated array, padded with -1. A `slice(0, count)` here
    // would allocate every frame — in the one line that looks like harmless
    // tidying, and in the exact hot path the pool was built to protect.
    this.store.residentKeysInto(this.residentKeys);
    this.lastPlan = this.policy.plan(
      this.scratch,
      this.renderX,
      this.renderZ,
      this.candidates,
      this.residentKeys,
      (key) => this.store.lodOf(key),
    );

    const result = this.store.apply(this.lastPlan, this.originShift.revision);
    this.attachedThisFrame = result.attached;
    this.detachedThisFrame = result.detached;
    this.refusedThisFrame = result.refused;
    this.budgetedOut = this.lastPlan.budgetedOut;

    // Transforms are re-derived EVERY frame, not on rebase events. A chunk
    // created before a rebase is wrong in world space and right in render
    // space; a chunk created after it is the reverse. Doing this per chunk per
    // frame is three float writes and is the price of a moving origin.
    this.store.applyOriginToAll(originX, originY, originZ, this.applyOrigin);

    this.frames += 1;
  }

  /**
   * Rewrite the candidate list in place.
   *
   * The list is rebuilt every frame because the player moved, but NOT
   * reallocated — the array was sized for `sectorRadius` at construction and
   * that count is fixed. A scheduler that builds a fresh candidate array each
   * frame has reintroduced, in one line, the allocation the pool eliminates.
   */
  private rebuildCandidates(sectorX: number, sectorZ: number): void {
    const expected = (this.sectorRadius * 2 + 1) * (this.sectorRadius * 2 + 1);
    if (this.candidates.length !== expected) {
      // Only reachable if the policy's horizon changed after construction.
      this.candidates = TerrainChunkStore.buildCandidates(sectorX, sectorZ, this.sectorRadius);
      return;
    }
    let index = 0;
    for (let dx = -this.sectorRadius; dx <= this.sectorRadius; dx += 1) {
      for (let dz = -this.sectorRadius; dz <= this.sectorRadius; dz += 1) {
        const entry = this.candidates[index];
        if (entry === undefined) break;
        const nextX = sectorX + dx;
        const nextZ = sectorZ + dz;
        // Mutating the entries in place. They are plain objects, so this is a
        // field write, not an allocation — the objects themselves were created
        // once.
        (entry as { sectorX: number }).sectorX = nextX;
        (entry as { sectorZ: number }).sectorZ = nextZ;
        (entry as { key: number }).key = packSectorInline(nextX, nextZ);
        index += 1;
      }
    }
  }

  readStats(): SchedulerFrameStats {
    return {
      frames: this.frames,
      attached: this.store.size,
      attachedThisFrame: this.attachedThisFrame,
      detachedThisFrame: this.detachedThisFrame,
      refusedThisFrame: this.refusedThisFrame,
      budgetedOut: this.budgetedOut,
      rebaseCount: this.originShift.rebaseCount,
      renderX: this.renderX,
      renderZ: this.renderZ,
      sectorX: this.sectorX,
      sectorZ: this.sectorZ,
    };
  }

  formatStats(): string {
    const s = this.readStats();
    return (
      `sched frames=${s.frames} attached=${s.attached} +${s.attachedThisFrame}/-${s.detachedThisFrame} ` +
      `refused=${s.refusedThisFrame} budgetedOut=${s.budgetedOut} rebase=${s.rebaseCount} ` +
      `render=(${s.renderX.toFixed(1)}, ${s.renderZ.toFixed(1)}) sector=(${String(s.sectorX)}, ${String(s.sectorZ)})`
    );
  }

  dispose(): void {
    if (this.disposedFlag) return;
    this.disposedFlag = true;
    this.lastPlan = null;
    this.candidates = [];
  }

  get isDisposed(): boolean {
    return this.disposedFlag;
  }
}

/**
 * Packing for candidates, inlined to keep the scheduler's hot path free of an
 * import the policy does not otherwise need. MUST match
 * `SectorCoordinate.packSector` — the self-test asserts they agree, which is the
 * only reason a copy is acceptable here.
 */
function packSectorInline(sectorX: number, sectorZ: number): number {
  // Matches `packSector` in SectorCoordinate.ts with sy = 0, which is what the
  // Y field contributes: `(0 + 1023) = 1023`.
  //
  // This copy was ALSO wrong before the 53-bit fix, and in a way the
  // cross-implementation self-test could not catch: it encoded only X and Z as
  // `(x + bias) * 2^42 + (z + bias)`, a different layout from the real
  // three-field packing, so keys produced here never matched keys produced by
  // `TerrainChunkStore`. Two components using two layouts is a chunk that loads
  // in one system and is invisible to the other.
  const xzBias = 524287;  // floor((2^20 - 1) / 2)
  const yBias = 1023;    // floor((2^11 - 1) / 2)
  return (
    (sectorX + xzBias) * (1048576 * 2048)
    + (sectorZ + xzBias) * 2048
    + yBias
  );
}
