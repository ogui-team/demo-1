/**
 * 2-systems/gameplay/systems/physics/ElasticBounce.ts
 * Elastic deflection off a surface normal — restitution-based bounce.
 *
 * Used by: Fuzz Power (q3_fuzz_power) — obstacles deflect the ball elastically.
 *
 * Given an incoming velocity and a surface normal, reflects the velocity across
 * the normal and scales by restitution. A restitution of 1 is a perfect bounce;
 * 0 absorbs all energy.
 */

export interface ElasticBounceConfig {
  /** Restitution coefficient: 1 = perfect bounce, 0 = no bounce. */
  restitution: number;
  /** Minimum speed below which the object stops bouncing. */
  bounceThreshold: number;
}

export const DEFAULT_ELASTIC_BOUNCE_CONFIG: ElasticBounceConfig = {
  restitution: 0.7,
  bounceThreshold: 0.5,
};

export class ElasticBounce {
  private readonly config: Required<ElasticBounceConfig>;

  constructor(config: ElasticBounceConfig = DEFAULT_ELASTIC_BOUNCE_CONFIG) {
    this.config = { ...DEFAULT_ELASTIC_BOUNCE_CONFIG, ...config };
  }

  /**
   * Reflect velocity across a surface normal and apply restitution.
   * Returns the post-bounce velocity.
   */
  bounce(
    velocity: { x: number; y: number; z: number },
    normal: { x: number; y: number; z: number },
  ): { x: number; y: number; z: number } {
    const v = velocity;
    const n = normal;

    // v' = v - 2 * (v · n) * n
    const dot = v.x * n.x + v.y * n.y + v.z * n.z;
    const reflected = {
      x: v.x - 2 * dot * n.x,
      y: v.y - 2 * dot * n.y,
      z: v.z - 2 * dot * n.z,
    };

    const speed = Math.hypot(reflected.x, reflected.y, reflected.z);
    if (speed < this.config.bounceThreshold) {
      return { x: 0, y: 0, z: 0 };
    }

    const r = this.config.restitution;
    return {
      x: reflected.x * r,
      y: reflected.y * r,
      z: reflected.z * r,
    };
  }
}
