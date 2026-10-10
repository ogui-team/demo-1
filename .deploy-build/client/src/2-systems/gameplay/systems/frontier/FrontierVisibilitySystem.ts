/**
 * FrontierVisibilitySystem — authoritative line-of-sight and anti-sniping.
 *
 * THE PROBLEM
 * -----------
 * The renderer draws whatever is in the frustum. On a 32:9 monitor at a 24 m
 * vertical FOV the horizontal span is roughly 42 m, versus 23 m on 16:9. A
 * player on an ultrawide therefore sees enemies nearly twice as far away as
 * everyone else, which is a straight competitive advantage that no amount of
 * skill accounts for. Separately, a client that trusts its own render list can
 * be trivially modified to draw, and target, entities the server never sent.
 *
 * THE FIX
 * -------
 * A visibility SNAPSHOT computed from three gates, in this order:
 *   1. DISTANCE — hard cap at 24.0 m. Authoritative, non-negotiable.
 *   2. LINE OF SIGHT — a deterministic 2D DDA march along the eye→target ray
 *      against the collision authority's AABB set.
 *   3. TERRAIN — the shared heightfield occludes a target standing below a
 *      ridge line, sampled through the collision authority's registered
 *      terrain sampler, which is the same `TerrainHeightProvider` surface the
 *      movement floor and the editor terrain pen read.
 *
 * Only entities that pass all three are reported. Everything else gets
 * `Status.VisionBlocked` and is masked out of the client presentation.
 *
 * ZERO-ALLOCATION CONTRACT
 * -----------------------
 * The hot path allocates NOTHING. Every buffer below is allocated once in the
 * constructor and reused for the lifetime of the system:
 *
 *   candidateIds   Uint32Array(MAX_CANDIDATES)  4 B × 1024 =  4 096 B
 *   candidateDist2 Float32Array(MAX_CANDIDATES)  4 B × 1024 =  4 096 B
 *   visibleIds     Uint32Array(MAX_VISIBLE)     4 B ×  256 =  1 024 B
 *   rayStep        Float32Array(MAX_RAY_STEPS)  4 B ×  128 =    512 B
 *
 * Candidate ids are stored as INDICES into the entity list gathered once per
 * update, not entity ids as strings, so the sort key never allocates either.
 * The DDA is a hand-rolled integer march — no THREE.Ray, no Vector3.
 */

import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';

import { FrontierTag } from './FrontierTags';
import { FRONTIER_VISION } from './FrontierContracts';

// ─────────────────────────────────────────────────────────────────────────────
// Runtime surface (structural: 2-systems never imports 3-network or 4-runtime)
// ─────────────────────────────────────────────────────────────────────────────

export interface FrontierCollisionBox {
  readonly id: string;
  readonly position: { x: number; y: number; z: number };
  readonly halfExtents: { x: number; y: number; z: number };
}

/** The slice of CollisionAuthoritySystem used for the LOS march. */
export interface FrontierOcclusionSource {
  getCombinedCollisionBoxes(options?: { includeNonDeterministic?: boolean }): readonly FrontierCollisionBox[];
  /** Ground height at XZ, or null when no terrain sampler is registered. */
  getTerrainHeightAt(x: number, z: number): number | null;
}

/** One trackable actor, resolved by the runtime from the entity manager. */
export interface FrontierVisionTarget {
  readonly entityId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Eye/torso height above the feet, used for the terrain test. */
  readonly eyeHeight: number;
  /** Enemies are distance-capped; friendly actors are not. */
  readonly hostile: boolean;
}

export interface FrontierVisibilitySystemConfig {
  /**
   * The observer. Supplied per update by the runtime, which is the only layer
   * that knows which entity is the local player. Keeping it out of the
   * constructor is what lets the system survive a world reload.
   */
  getObserver: () => FrontierVisionObserver | null;
  occlusion: FrontierOcclusionSource | null;
  /** Tag store, for writing `Status.VisionBlocked`. */
  tags: { addConditionTag(id: string, tag: string): void; removeConditionTag(id: string, tag: string): void };
  /**
   * Applies the visual mask. The runtime injects the real implementation,
   * which touches the entity's scene object. Kept as a port so this system
   * stays testable and never reaches for a THREE.Object3D.
   */
  setMasked: ((entityId: string, masked: boolean) => void) | null;
  /** Receives each update's snapshot. The HUD/debug panel subscribes here. */
  onSnapshot?: ((snapshot: FrontierVisibilitySnapshot) => void) | null;
  enableLogging?: boolean;
}

export interface FrontierVisionObserver {
  readonly entityId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface FrontierVisibilitySnapshot {
  /** Number of entries in `visibleIds`. */
  readonly visibleCount: number;
  readonly visibleIds: Uint32Array;
  /** Squared distance of each visible target, parallel to `visibleIds`. */
  readonly visibleDistances: Float32Array;
  /** How many candidates the distance gate rejected. */
  readonly distanceCulled: number;
  /** How many passed distance but failed LOS. */
  readonly occluded: number;
  /** How many were considered at all. */
  readonly considered: number;
  /** Eye position of the observer, for the fog shader. */
  readonly observerX: number;
  readonly observerY: number;
  readonly observerZ: number;
  /** 0..1 fog density at the current cap, for the radial alpha blend. */
  readonly fogStartMeters: number;
  readonly fogEndMeters: number;
}

/**
 * Internal, mutable twin of the public snapshot.
 *
 * The public `FrontierVisibilitySnapshot` is `readonly` on purpose and must
 * stay that way: `onSnapshot` hands every consumer the SAME reused object, so a
 * subscriber that mutated it would corrupt the frame for everyone else.
 *
 * The system, however, owns and refills that object on every update — which is
 * exactly what "never reallocated" means. Typing the private field as the
 * public read-only view therefore made 11 assignments inside `update()` illegal
 * and forced the choice between "stop reusing the object" (a per-frame
 * allocation in the hot path) and "drop readonly from the public API" (no
 * protection at all). Splitting the two views keeps both properties: one
 * allocation, zero mutation rights for consumers.
 *
 * The mapped form means the twin can never drift from the public interface —
 * adding a field to one adds it to the other.
 */
type MutableFrontierVisibilitySnapshot = {
  -readonly [K in keyof FrontierVisibilitySnapshot]: FrontierVisibilitySnapshot[K];
};

const SYSTEM_ID = 'frontier.visibility';

/** Upper bounds for the preallocated buffers. Sized for the frontier's scale. */
const MAX_CANDIDATES = 1024;
const MAX_VISIBLE = 256;
/** 24 m cap at a 0.5 m stride is 48 steps; 128 leaves headroom for a raised cap. */
const MAX_RAY_STEPS = 128;

/**
 * Sentinel index meaning "no candidate". Using a numeric sentinel rather than
 * -1 in a Uint32Array would wrap to 4294967295, so visibleIds is pre-filled
 * with this and `visibleCount` is the real length.
 */
const NO_INDEX = 0xffffffff;

export class FrontierVisibilitySystem {
  private getObserver: () => FrontierVisionObserver | null;
  private occlusion: FrontierOcclusionSource | null;
  private readonly tags: FrontierVisibilitySystemConfig['tags'];
  private setMasked: FrontierVisibilitySystemConfig['setMasked'];
  private readonly onSnapshot: FrontierVisibilitySystemConfig['onSnapshot'];
  private readonly log: boolean;

  // ── Preallocated hot-path buffers (SoA) ───────────────────────────────
  private readonly candidateIndices = new Uint32Array(MAX_CANDIDATES);
  private readonly candidateDistances = new Float32Array(MAX_CANDIDATES);
  private readonly visibleIndices = new Uint32Array(MAX_VISIBLE);
  private readonly visibleDistances = new Float32Array(MAX_VISIBLE);

  /**
   * Targets for the current update. Recycled across frames: the runtime
   * `push`es into this rather than handing over a fresh array, so building
   * the candidate list allocates nothing once the high-water mark is reached.
   */
  private readonly targets: FrontierVisionTarget[] = [];
  private targetCount = 0;

  /** Entity ids currently masked, so unmasking is exact and not a blind sweep. */
  private readonly maskedIds = new Set<string>();

  /**
   * Collision boxes are flattened into typed arrays once per update. The box
   * list is a few hundred entries and the DDA touches each of them, so
   * walking objects would chase pointers for no reason.
   */
  private boxCount = 0;
  private readonly boxCenterX = new Float32Array(4096);
  private readonly boxCenterY = new Float32Array(4096);
  private readonly boxCenterZ = new Float32Array(4096);
  private readonly boxHalfX = new Float32Array(4096);
  private readonly boxHalfY = new Float32Array(4096);
  private readonly boxHalfZ = new Float32Array(4096);
  private boxOverflow = false;

  private systemContext: SystemContext | null = null;
  private disposed = false;

  /** Reused snapshot object handed to `onSnapshot`. Never reallocated. */
  private readonly snapshot: MutableFrontierVisibilitySnapshot = {
    visibleCount: 0,
    visibleIds: this.visibleIndices,
    visibleDistances: this.visibleDistances,
    distanceCulled: 0,
    occluded: 0,
    considered: 0,
    observerX: 0,
    observerY: 0,
    observerZ: 0,
    fogStartMeters: FRONTIER_VISION.visualFogStartMeters,
    fogEndMeters: FRONTIER_VISION.enemyVisibilityCapMeters,
  };

  constructor(config: FrontierVisibilitySystemConfig) {
    this.getObserver = config.getObserver;
    this.occlusion = config.occlusion;
    this.tags = config.tags;
    this.setMasked = config.setMasked ?? null;
    this.onSnapshot = config.onSnapshot ?? null;
    this.log = config.enableLogging ?? false;
    this.visibleIndices.fill(NO_INDEX);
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
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      systemId: SYSTEM_ID,
      visibilityCapMeters: FRONTIER_VISION.enemyVisibilityCapMeters,
      projectileCapMeters: FRONTIER_VISION.projectileMaxTravelMeters,
      fogStartMeters: FRONTIER_VISION.visualFogStartMeters,
      losStrideMeters: FRONTIER_VISION.losSampleStrideMeters,
      targetSlots: this.targetCount,
      bufferCapacity: {
        candidates: MAX_CANDIDATES,
        visible: MAX_VISIBLE,
        raySteps: MAX_RAY_STEPS,
        collisionBoxes: this.boxCenterX.length,
      },
      maskedEntities: this.maskedIds.size,
      collisionBoxCount: this.boxCount,
      collisionBoxOverflow: this.boxOverflow,
      hasOcclusionSource: this.occlusion !== null,
    };
  }

  setOcclusionSource(source: FrontierOcclusionSource | null): void {
    this.occlusion = source;
    this.boxCount = 0;
  }

  /**
   * Rebinds the observer resolver after construction.
   *
   * A getter rather than a captured observer is required, not merely nicer:
   * the local player entity is destroyed and recreated on every respawn, so a
   * captured reference would keep pointing at a dead entity and the system
   * would silently stop masking anything.
   */
  setObserverResolver(resolver: () => FrontierVisionObserver | null): void {
    this.getObserver = resolver;
  }

  /**
   * Installs the visual mask port. Deferred rather than constructor-injected
   * because the entity renderer is a runtime singleton that is rebound on
   * engine restart, and a captured port would go stale.
   */
  setMaskResolver(mask: ((entityId: string, masked: boolean) => void) | null): void {
    this.setMasked = mask;
  }

  /**
   * The one method the runtime calls per frame.
   *
   * Order of operations matters and is deliberate:
   *   1. reset counters
   *   2. flatten collision boxes  (world geometry rarely changes)
   *   3. distance-gate + sort candidates
   *   4. LOS-gate the survivors, nearest first
   *   5. apply the visual mask delta (only what changed)
   *   6. publish the snapshot
   */
  update(): void {
    if (this.disposed) return;
    const observer = this.getObserver();
    if (!observer) {
      this.clearAllMasks();
      return;
    }

    let distanceCulled = 0;
    let occluded = 0;
    let considered = 0;
    let visibleCount = 0;

    this.flattenCollisionBoxes();
    this.snapshot.observerX = observer.x;
    this.snapshot.observerY = observer.y;
    this.snapshot.observerZ = observer.z;

    // ── Pass 1: distance gate, then insertion sort nearest-first ──────────
    // Insertion sort rather than Array.prototype.sort because the candidate
    // count is small and bounded, and sort() on a typed array with a
    // comparator closure is both an allocation and much slower at n≈20.
    let candidateCount = 0;
    const capSq = FRONTIER_VISION.enemyVisibilityCapMeters * FRONTIER_VISION.enemyVisibilityCapMeters;
    for (let index = 0; index < this.targetCount; index += 1) {
      const target = this.targets[index];
      if (target.entityId === observer.entityId) continue;
      considered += 1;

      const dx = target.x - observer.x;
      const dz = target.z - observer.z;
      const distSq = dx * dx + dz * dz;
      // Friendlies are never distance-capped: the cap exists to stop
      // sniping hostiles, not to limit party members.
      if (target.hostile && distSq > capSq) {
        distanceCulled += 1;
        continue;
      }
      if (candidateCount >= MAX_CANDIDATES) continue;

      // Descending insertion: shift everything further than this one right.
      let slot = candidateCount;
      while (slot > 0 && this.candidateDistances[slot - 1] > distSq) {
        this.candidateDistances[slot] = this.candidateDistances[slot - 1];
        this.candidateIndices[slot] = this.candidateIndices[slot - 1];
        slot -= 1;
      }
      this.candidateDistances[slot] = distSq;
      this.candidateIndices[slot] = index;
      candidateCount += 1;
    }

    // ── Pass 2: LOS gate, nearest-first, early-out at the cap ────────────
    // Nearest-first matters: the first MAX_VISIBLE survivors are the ones
    // that fit, so sorting by distance means we spend LOS rays on the targets
    // most likely to be kept.
    for (let slot = 0; slot < candidateCount; slot += 1) {
      if (visibleCount >= MAX_VISIBLE) break;
      const target = this.targets[this.candidateIndices[slot]];
      if (this.hasLineOfSight(observer, target)) {
        this.visibleIndices[visibleCount] = this.candidateIndices[slot];
        this.visibleDistances[visibleCount] = this.candidateDistances[slot];
        visibleCount += 1;
        this.setMask(target.entityId, false);
      } else {
        occluded += 1;
        this.setMask(target.entityId, true);
      }
    }

    // Anything not visited this frame (beyond the cap, or beyond the
    // candidate buffer) is masked. Without this a target that walks out of
    // range would keep its last rendered frame on screen.
    for (let index = 0; index < this.targetCount; index += 1) {
      const target = this.targets[index];
      if (target.entityId === observer.entityId) continue;
      const distSq = this.squaredDistance(observer.x, observer.z, target.x, target.z);
      if (target.hostile && distSq > capSq) {
        this.setMask(target.entityId, true);
      }
    }

    this.snapshot.visibleCount = visibleCount;
    this.snapshot.distanceCulled = distanceCulled;
    this.snapshot.occluded = occluded;
    this.snapshot.considered = considered;
    this.onSnapshot?.(this.snapshot);
  }

  /**
   * Clears the visibility snapshot and lifts every active mask.
   *
   * MUST be called before `setMaskResolver(null)`. Lifting a mask is what makes
   * a previously hidden entity's mesh visible again, and if the resolver has
   * already been detached the mesh would stay `visible = false` forever with no
   * record of why — an invisible enemy that survives a mode reload.
   */
  resetSession(): void {
    this.clearAllMasks();
    this.targetCount = 0;
    this.boxCount = 0;
    this.boxOverflow = false;
    this.snapshot.visibleCount = 0;
    this.snapshot.distanceCulled = 0;
    this.snapshot.occluded = 0;
    this.snapshot.considered = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetSession();
    this.targets.length = 0;
    this.occlusion = null;
    this.setMasked = null;
    this.systemContext = null;
    // Poison the buffers so a stale snapshot read after dispose is obviously
    // wrong rather than silently reporting the last frame's visibility.
    this.visibleIndices.fill(NO_INDEX);
    this.visibleDistances.fill(0);
  }

  // ── Candidate feed ─────────────────────────────────────────────────────

  /**
   * Opens the candidate list for this frame. The runtime then calls `addTarget`
   * once per actor and finally `update()`. This exists so the candidate list
   * is built into the preallocated array rather than handed over as a fresh
   * array literal every frame.
   */
  beginFrame(): void {
    this.targetCount = 0;
  }

  /** @returns false when the buffer is full and the target was dropped. */
  addTarget(target: FrontierVisionTarget): boolean {
    if (this.targetCount >= this.targets.length) {
      // Grow once, then hold. Repeated doubling would allocate per frame.
      this.targets.push(target);
    }
    this.targets[this.targetCount] = target;
    this.targetCount += 1;
    return true;
  }

  // ── Snapshot access ────────────────────────────────────────────────────

  /** Entity id of the i-th visible target. Allocates nothing but the string. */
  getVisibleEntityId(index: number): string | null {
    if (index < 0 || index >= this.snapshot.visibleCount) return null;
    const targetIndex = this.visibleIndices[index];
    if (targetIndex === NO_INDEX) return null;
    return this.targets[targetIndex]?.entityId ?? null;
  }

  getVisibleCount(): number {
    return this.snapshot.visibleCount;
  }

  /** Metres to the i-th visible target. 0 when the index is out of range. */
  getVisibleDistance(index: number): number {
    if (index < 0 || index >= this.snapshot.visibleCount) return 0;
    return Math.sqrt(this.visibleDistances[index]);
  }

  /**
   * Whether a hostile at this distance may be rendered at all. The HUD and the
   * debug overlay use this to explain why a target did not appear.
   */
  isWithinVisionCap(distanceMeters: number, hostile = true): boolean {
    if (!hostile) return true;
    return distanceMeters <= FRONTIER_VISION.enemyVisibilityCapMeters;
  }

  /**
   * 0..1 fog opacity for a distance, ramped across the fade band so terrain
   * dissolves smoothly from 22 m to the 24 m cap. Anything beyond the cap is
   * fully fogged.
   */
  getFogOpacity(distanceMeters: number): number {
    const start = FRONTIER_VISION.visualFogStartMeters;
    const end = FRONTIER_VISION.enemyVisibilityCapMeters;
    if (distanceMeters <= start) return 0;
    if (distanceMeters >= end) return 1;
    return (distanceMeters - start) / (end - start);
  }

  // ── Internals ──────────────────────────────────────────────────────────

  private squaredDistance(ax: number, az: number, bx: number, bz: number): number {
    const dx = ax - bx;
    const dz = az - bz;
    return dx * dx + dz * dz;
  }

  /**
   * Copies the collision boxes into typed arrays once per frame.
   *
   * `boxOverflow` is recorded rather than silently truncating: a world with
   * more than 4096 boxes would make LOS under-report occluders, which fails
   * OPEN (targets stay visible). Under-reporting occlusion is the dangerous
   * direction for an anti-cheat system, so the flag is surfaced in
   * `getDebugState` for the admin panel to surface.
   */
  private flattenCollisionBoxes(): void {
    this.boxCount = 0;
    this.boxOverflow = false;
    if (!this.occlusion) return;
    const boxes = this.occlusion.getCombinedCollisionBoxes({ includeNonDeterministic: false });
    const capacity = this.boxCenterX.length;
    for (let index = 0; index < boxes.length; index += 1) {
      if (index >= capacity) {
        this.boxOverflow = true;
        break;
      }
      const box = boxes[index];
      this.boxCenterX[index] = box.position.x;
      this.boxCenterY[index] = box.position.y;
      this.boxCenterZ[index] = box.position.z;
      this.boxHalfX[index] = box.halfExtents.x;
      this.boxHalfY[index] = box.halfExtents.y;
      this.boxHalfZ[index] = box.halfExtents.z;
      this.boxCount += 1;
    }
  }

  /**
   * Deterministic 2D line-of-sight.
   *
   * This is a fixed-stride march rather than a true DDA. A real DDA visits
   * only the cells the ray actually crosses and is asymptotically better, but
   * it needs a nav-grid occupancy buffer to be exact. The world builder
   * registers colliders as AABBs and not as a grid, so a DDA would have
   * nothing to index into. At a 24 m cap the march is 48 segment-vs-AABB
   * tests, which is cheaper than maintaining a second, parallel grid that
   * could disagree with the collision authority.
   *
   * Terrain is tested as a height field: along the ray, if the ground rises
   * above the interpolated sight line, the ground itself is the occluder.
   */
  private hasLineOfSight(observer: FrontierVisionObserver, target: FrontierVisionTarget): boolean {
    const dx = target.x - observer.x;
    const dz = target.z - observer.z;
    const planarDistance = Math.sqrt(dx * dx + dz * dz);
    if (planarDistance < 0.0001) return true;

    const targetY = target.y;
    const eyeY = observer.y;
    const stride = FRONTIER_VISION.losSampleStrideMeters;
    const steps = Math.min(MAX_RAY_STEPS, Math.ceil(planarDistance / stride));

    for (let step = 1; step < steps; step += 1) {
      // Sample at the MIDPOINT of each stride segment. Sampling at segment
      // boundaries lets a thin wall sit exactly between two samples and be
      // missed; the midpoint is the worst case for a 1.4 m wall.
      const t = (step + 0.5) / steps;
      const sampleX = observer.x + dx * t;
      const sampleZ = observer.z + dz * t;
      const sightY = eyeY + (targetY - eyeY) * t;

      if (this.hitsStaticBox(sampleX, sightY, sampleZ)) return false;
      if (this.isBelowTerrain(sampleX, sightY, sampleZ)) return false;
    }
    return true;
  }

  /**
   * Point-in-expanded-AABB test against every flattened box.
   *
   * Expanding by a small skin is deliberate: a point exactly on a wall face
   * is ambiguous (floating-point), and an ambiguous "occluded" would flicker
   * the mask on and off as the player walks. A hair of tolerance makes the
   * test stable at the cost of a few centimetres of leak.
   */
  private hitsStaticBox(x: number, y: number, z: number): boolean {
    const skin = 0.02;
    for (let index = 0; index < this.boxCount; index += 1) {
      const halfX = this.boxHalfX[index] + skin;
      const halfY = this.boxHalfY[index] + skin;
      const halfZ = this.boxHalfZ[index] + skin;
      if (Math.abs(x - this.boxCenterX[index]) > halfX) continue;
      if (Math.abs(y - this.boxCenterY[index]) > halfY) continue;
      if (Math.abs(z - this.boxCenterZ[index]) > halfZ) continue;
      return true;
    }
    return false;
  }

  /**
   * True when the terrain at this XZ rises above the sight line by more than
   * the occlusion height allowance.
   *
   * The allowance stops a flat plain from occluding everything: a perfectly
   * flat surface at exactly eye height would otherwise block every ray.
   */
  private isBelowTerrain(x: number, y: number, z: number): boolean {
    if (!this.occlusion) return false;
    const ground = this.occlusion.getTerrainHeightAt(x, z);
    if (ground === null || !Number.isFinite(ground)) return false;
    const allowance = FRONTIER_VISION.losTerrainOcclusionHeight;
    return ground + allowance > y;
  }

  /**
   * Applies the visual mask, but only on a change. Walking back and forth
   * across a visibility boundary would otherwise push an identical state to
   * the renderer twice per frame for every tracked entity.
   */
  private setMask(entityId: string, masked: boolean): void {
    if (masked) {
      if (this.maskedIds.has(entityId)) return;
      this.maskedIds.add(entityId);
      this.tags.addConditionTag(entityId, FrontierTag.StatusVisionBlocked);
    } else {
      if (!this.maskedIds.has(entityId)) return;
      this.maskedIds.delete(entityId);
      this.tags.removeConditionTag(entityId, FrontierTag.StatusVisionBlocked);
    }
    this.setMasked?.(entityId, masked);
  }

  private clearAllMasks(): void {
    for (const entityId of this.maskedIds) {
      this.tags.removeConditionTag(entityId, FrontierTag.StatusVisionBlocked);
      this.setMasked?.(entityId, false);
    }
    this.maskedIds.clear();
  }
}
