/**
 * 2-systems/gameplay/systems/physics/CollisionResponse.ts
 * Collision response: push back instead of scoring on contact.
 *
 * Used by: Non-Human (q3_non_human) — walls push back instead of scoring.
 *
 * Given two overlapping AABBs, computes the minimum translation vector (MTV)
 * to separate them and returns the resolution offset for the moving body.
 */

export interface CollisionResponseResult {
  /** Offset to apply to the moving body to resolve the overlap. */
  offset: { x: number; y: number; z: number };
  /** Normal of the surface that was hit (pointing out of the static body). */
  normal: { x: number; y: number; z: number };
  /** Depth of the overlap. */
  depth: number;
}

export interface AABB {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}

export class CollisionResponse {
  /**
   * Resolve a collision between a moving AABB and a static AABB.
   * Returns null if there is no overlap.
   */
  resolve(moving: AABB, staticAABB: AABB): CollisionResponseResult | null {
    const overlapX = Math.min(moving.max.x, staticAABB.max.x) - Math.max(moving.min.x, staticAABB.min.x);
    const overlapY = Math.min(moving.max.y, staticAABB.max.y) - Math.max(moving.min.y, staticAABB.min.y);
    const overlapZ = Math.min(moving.max.z, staticAABB.max.z) - Math.max(moving.min.z, staticAABB.min.z);

    if (overlapX <= 0 || overlapY <= 0 || overlapZ <= 0) return null;

    // Find the axis of minimum overlap — that's the separation axis.
    let axis: 'x' | 'y' | 'z';
    let depth: number;
    if (overlapX <= overlapY && overlapX <= overlapZ) {
      axis = 'x';
      depth = overlapX;
    } else if (overlapY <= overlapZ) {
      axis = 'y';
      depth = overlapY;
    } else {
      axis = 'z';
      depth = overlapZ;
    }

    const offset = { x: 0, y: 0, z: 0 };
    const normal = { x: 0, y: 0, z: 0 };

    const movingCenter = {
      x: (moving.min.x + moving.max.x) / 2,
      y: (moving.min.y + moving.max.y) / 2,
      z: (moving.min.z + moving.max.z) / 2,
    };
    const staticCenter = {
      x: (staticAABB.min.x + staticAABB.max.x) / 2,
      y: (staticAABB.min.y + staticAABB.max.y) / 2,
      z: (staticAABB.min.z + staticAABB.max.z) / 2,
    };

    if (axis === 'x') {
      const sign = movingCenter.x < staticCenter.x ? -1 : 1;
      offset.x = -sign * depth;
      normal.x = sign;
    } else if (axis === 'y') {
      const sign = movingCenter.y < staticCenter.y ? -1 : 1;
      offset.y = -sign * depth;
      normal.y = sign;
    } else {
      const sign = movingCenter.z < staticCenter.z ? -1 : 1;
      offset.z = -sign * depth;
      normal.z = sign;
    }

    return { offset, normal, depth };
  }
}
