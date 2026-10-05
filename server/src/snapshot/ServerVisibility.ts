/**
 * ServerVisibility — point 17 of `docs/SCALE_AUDIT_30_POINTS.md`.
 *
 * WHAT WAS WRONG
 * --------------
 * `SnapshotBroadcast.isEntityRelevantToPlayer` is a 3-D distance sphere, and
 * player entities bypass it entirely (`shouldInclude = isPlayerEntity || ...`).
 * So two players 70 m apart with the Crownspire keep between them replicated
 * position and health to each other, every tick. There was no server-side
 * line-of-sight test anywhere in `server/src` — the audit's grep for
 * `lineOfSight` / `isVisibleTo` / `shadowcast` returned nothing — so the only
 * thing standing between a client and a wallhack was the client's own
 * `FrontierVisibilitySystem`, which is a rendering and antisnipe aid and cannot
 * withhold a payload the server already sent.
 *
 * WHY THE GEOMETRY WAS ALREADY THERE
 * ----------------------------------
 * `MapCollisionLayout.boxes` for the frontier is `getAureliaStructureColliders()`
 * — the Crownspire keep, the town curtain walls, the Verdant Hollow palisade —
 * and its own docblock says it: *"For a RAYCAST the same error is harmless: a
 * wall that is 30 cm off still blocks a shot at a player standing behind it...
 * So the geometry earns its LOS value immediately and its movement authority
 * only once it has been verified."* The boxes are `blocksMovement: false`
 * because `resolveMovement` soft-locks a player standing inside one. This
 * feature consumes exactly the half that was already safe.
 *
 * WHY A LATCH AND NOT A STRAIGHT RAYCAST
 * --------------------------------------
 * Absence is not expressible in a snapshot. `ReplicationSystem.applySnapshots`
 * reaps every entity missing from the payload, so an entity filtered out for
 * one tick is DELETED on the client — and recreated when it comes back. Casting
 * raw per-tick visibility would make a player standing behind a pillar flicker
 * between present and deleted at 60 Hz, which is worse than the wallhack: it is
 * a visible artefact and it churns entity state.
 *
 * So occlusion starts a TIMER rather than a removal. A target stays replicated
 * for `graceMs` after it was last actually seen, then stops. That is the
 * behaviour players expect (you remember the enemy you just lost behind a rock),
 * and it is what makes the filter stable enough to ship.
 *
 * WHAT THIS DOES NOT DO
 * ---------------------
 * It does not hide mobs. The mob population travels on `FrontierPackSnapshot`,
 * a different channel with its own per-recipient router
 * (`PerPlayerPackSnapshotRouter`) and its own membership rules. Wiring occlusion
 * into that channel is a separate change because its delta baseline is per
 * recipient: hiding a mob whose `h` was already suppressed would leave that
 * recipient with a mob record at its default health.
 */

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/**
 * The one capability this module needs from the collision authority.
 *
 * Structural rather than a `CollisionAuthoritySystem` import so the test can
 * drive occlusion without building a map layout, and so a second implementation
 * (a nav-mesh walk, say) is a drop-in rather than a rewrite.
 */
export interface OcclusionRaycaster {
  raycast(
    origin: Vec3Like,
    direction: Vec3Like,
    maxDistance: number,
  ): { colliderId: string; distance: number } | null;
}

/**
 * Eye height above an entity's FEET.
 *
 * `CollisionAuthoritySystem.isPositionValid` takes `playerHalfHeight = 1`, so a
 * `position` on the wire is the feet, not the centre. Casting from `position`
 * itself would put the ray at ankle height, where a doorway's lintel and every
 * waist-high crate are irrelevant and a floor slab is not.
 */
export const DEFAULT_EYE_HEIGHT_METRES = 1.6;

/** Chest height of the TARGET. Below the eye so the test has a little downward slope. */
export const DEFAULT_TARGET_HEIGHT_METRES = 1.2;

/**
 * Stop the ray this far short of the target's centre.
 *
 * Without it, a player standing inside a doorway (their capsule overlapping the
 * frame, or a wall transcribed a few centimetres wide) blocks a ray aimed at
 * their own chest, and a player who is plainly visible is filtered out.
 */
export const DEFAULT_TARGET_PADDING_METRES = 0.75;

/**
 * Below this separation, occlusion is not consulted.
 *
 * Two entities closer than this are inside each other's personal space; the
 * geometry between them is a modelling artefact, not a wall. It also keeps the
 * common case (players standing next to each other) off the raycast path.
 */
export const DEFAULT_MIN_OCCLUDED_DISTANCE_METRES = 2.0;

export interface VisibilityProbeOptions {
  raycaster: OcclusionRaycaster;
  eyeHeight?: number;
  targetHeight?: number;
  targetPadding?: number;
  minOccludedDistance?: number;
}

export interface VisibilityProbeDiagnostics {
  probes: number;
  clear: number;
  blocked: number;
  /** Probes that returned "clear" because the two points were too close to test. */
  skippedTooClose: number;
}

/**
 * Reused ray endpoints. `hasLineOfSight` runs per viewer/target pair per tick;
 * two fresh `Vec3Like` objects per call is pure garbage at 60 Hz.
 */
const scratchOrigin: Vec3Like = { x: 0, y: 0, z: 0 };
const scratchDirection: Vec3Like = { x: 0, y: 0, z: 0 };

export class VisibilityProbe {
  private readonly raycaster: OcclusionRaycaster;
  private readonly eyeHeight: number;
  private readonly targetHeight: number;
  private readonly targetPadding: number;
  private readonly minOccludedDistance: number;

  private probeCount = 0;
  private clearCount = 0;
  private blockedCount = 0;
  private tooCloseCount = 0;

  constructor(options: VisibilityProbeOptions) {
    this.raycaster = options.raycaster;
    this.eyeHeight = options.eyeHeight ?? DEFAULT_EYE_HEIGHT_METRES;
    this.targetHeight = options.targetHeight ?? DEFAULT_TARGET_HEIGHT_METRES;
    this.targetPadding = options.targetPadding ?? DEFAULT_TARGET_PADDING_METRES;
    this.minOccludedDistance = options.minOccludedDistance ?? DEFAULT_MIN_OCCLUDED_DISTANCE_METRES;
  }

  /**
   * Can `viewer` see `target`?
   *
   * Returns TRUE when there is no geometry in the way — including on a map whose
   * collision layout is empty, which is the correct answer there and the reason
   * this needs no map-specific branch. A map with no walls has no wallhack.
   */
  hasLineOfSight(viewer: Vec3Like, target: Vec3Like): boolean {
    const dx = target.x - viewer.x;
    const dy = (target.y + this.targetHeight) - (viewer.y + this.eyeHeight);
    const dz = target.z - viewer.z;
    const distanceSquared = dx * dx + dy * dy + dz * dz;

    this.probeCount += 1;

    if (distanceSquared <= this.minOccludedDistance * this.minOccludedDistance) {
      this.tooCloseCount += 1;
      this.clearCount += 1;
      return true;
    }

    const distance = Math.sqrt(distanceSquared);
    // `CollisionAuthoritySystem.rayIntersectsAabb` returns `t` in units of the
    // direction vector's length, so an un-normalised direction silently changes
    // what `maxDistance` means. Normalise, then shorten by the target padding.
    const inverse = 1 / distance;
    scratchOrigin.x = viewer.x;
    scratchOrigin.y = viewer.y + this.eyeHeight;
    scratchOrigin.z = viewer.z;
    scratchDirection.x = dx * inverse;
    scratchDirection.y = dy * inverse;
    scratchDirection.z = dz * inverse;

    const reach = Math.max(0, distance - this.targetPadding);
    const hit = this.raycaster.raycast(scratchOrigin, scratchDirection, reach);

    if (hit === null) {
      this.clearCount += 1;
      return true;
    }
    this.blockedCount += 1;
    return false;
  }

  getDiagnostics(): VisibilityProbeDiagnostics {
    return {
      probes: this.probeCount,
      clear: this.clearCount,
      blocked: this.blockedCount,
      skippedTooClose: this.tooCloseCount,
    };
  }

  resetDiagnostics(): void {
    this.probeCount = 0;
    this.clearCount = 0;
    this.blockedCount = 0;
    this.tooCloseCount = 0;
  }
}

/**
 * How long a target stays replicated after it was last genuinely seen.
 *
 * 1500 ms is a gameplay number, not a measured one: long enough that walking
 * past a pillar does not strobe the target, short enough that it is not a
 * standing cheat. Raise it and the wallhack window grows with it.
 */
export const DEFAULT_VISIBILITY_GRACE_MS = 1500;

export interface VisibilityMemoryDiagnostics {
  trackedPairs: number;
  grantedByGrace: number;
  grantedByLineOfSight: number;
  denied: number;
}

/**
 * Per-viewer memory of what was last actually visible.
 *
 * Two nested maps rather than one map keyed by a joined string: the pair is
 * looked up once per target per tick, and building a key for it would allocate a
 * string at 60 Hz per pair. The inner map is pruned on read, so a viewer who
 * walks past a hundred targets does not accumulate a hundred entries forever.
 */
export class VisibilityMemory {
  private readonly byViewer = new Map<string, Map<string, number>>();
  private readonly graceMs: number;

  private graceGrants = 0;
  private sightGrants = 0;
  private denials = 0;

  constructor(graceMs: number = DEFAULT_VISIBILITY_GRACE_MS) {
    this.graceMs = graceMs;
  }

  /**
   * Record one observation and answer whether the target belongs in this
   * viewer's payload.
   *
   * MUST be called on every pair every tick, including the visible ones — the
   * `lastSeenMs` refresh is the whole mechanism, and a caller that only invokes
   * it when it expects a denial would expire every target at once.
   */
  isRevealed(viewerId: string, targetId: string, hasLineOfSight: boolean, nowMs: number): boolean {
    if (hasLineOfSight) {
      const viewer = this.byViewer.get(viewerId);
      if (viewer) {
        viewer.set(targetId, nowMs);
      } else {
        const fresh = new Map<string, number>();
        fresh.set(targetId, nowMs);
        this.byViewer.set(viewerId, fresh);
      }
      this.sightGrants += 1;
      return true;
    }

    const viewer = this.byViewer.get(viewerId);
    const lastSeen = viewer?.get(targetId);
    // No memory of this target at all: it has never been visible to this
    // viewer, so there is nothing to keep alive.
    if (lastSeen === undefined) {
      this.denials += 1;
      return false;
    }

    if (nowMs - lastSeen < this.graceMs) {
      this.graceGrants += 1;
      return true;
    }

    // Expired. Drop it now rather than waiting for the next prune, so the map
    // shrinks when a player stops being relevant instead of when they disconnect.
    viewer!.delete(targetId);
    this.denials += 1;
    return false;
  }

  /** Drop every pair remembered for one viewer. Call on disconnect. */
  forgetViewer(viewerId: string): void {
    this.byViewer.delete(viewerId);
  }

  clear(): void {
    this.byViewer.clear();
    this.graceGrants = 0;
    this.sightGrants = 0;
    this.denials = 0;
  }

  getDiagnostics(): VisibilityMemoryDiagnostics {
    let trackedPairs = 0;
    for (const viewer of this.byViewer.values()) {
      trackedPairs += viewer.size;
    }
    return {
      trackedPairs,
      grantedByGrace: this.graceGrants,
      grantedByLineOfSight: this.sightGrants,
      denied: this.denials,
    };
  }
}