/**
 * 2-systems/gameplay/systems/targeting/LockOnSelector.ts
 * Cone-based proximity lock-on — nearest target inside a cone.
 *
 * Used by: Jupiter Scope (q1_jupiter_scope) — scope locks nearest planet in cone.
 *
 * Given a list of candidate positions, a viewer position and facing direction,
 * returns the nearest candidate inside the lock-on cone. Uses dot product for
 * cone test and squared distance for nearest comparison (no sqrt).
 */

export interface LockOnSelectorConfig {
  /** Cone half-angle in radians. Default is 45 degrees. */
  coneHalfAngle: number;
  /** Maximum lock-on distance, in metres. */
  maxDistance: number;
}

export const DEFAULT_LOCK_ON_SELECTOR_CONFIG: LockOnSelectorConfig = {
  coneHalfAngle: Math.PI / 4,
  maxDistance: 10,
};

export interface LockOnResult {
  /** Index of the locked target in the candidates array, or -1 if none. */
  targetIndex: number;
  /** Distance to the locked target. */
  distance: number;
}

export class LockOnSelector {
  private readonly config: Required<LockOnSelectorConfig>;

  constructor(config: LockOnSelectorConfig = DEFAULT_LOCK_ON_SELECTOR_CONFIG) {
    this.config = { ...DEFAULT_LOCK_ON_SELECTOR_CONFIG, ...config };
  }

  /**
   * Select the nearest target inside the lock-on cone.
   * @param candidates Array of candidate positions.
   * @param viewerPos Viewer position.
   * @param viewerDir Viewer forward direction (normalized).
   */
  select(
    candidates: { x: number; y: number; z: number }[],
    viewerPos: { x: number; y: number; z: number },
    viewerDir: { x: number; y: number; z: number },
  ): LockOnResult {
    const maxDistSq = this.config.maxDistance * this.config.maxDistance;
    const cosCone = Math.cos(this.config.coneHalfAngle);

    let bestIndex = -1;
    let bestDistSq = maxDistSq;

    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const dx = c.x - viewerPos.x;
      const dy = c.y - viewerPos.y;
      const dz = c.z - viewerPos.z;
      const distSq = dx * dx + dy * dy + dz * dz;

      if (distSq > maxDistSq) continue;

      const dist = Math.sqrt(distSq);
      const dot = (dx * viewerDir.x + dy * viewerDir.y + dz * viewerDir.z) / dist;

      if (dot < cosCone) continue;

      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestIndex = i;
      }
    }

    return {
      targetIndex: bestIndex,
      distance: bestIndex >= 0 ? Math.sqrt(bestDistSq) : 0,
    };
  }
}
