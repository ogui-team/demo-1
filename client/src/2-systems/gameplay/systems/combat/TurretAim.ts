/**
 * 2-systems/gameplay/systems/combat/TurretAim.ts
 * Turret lead targeting — aims ahead of a moving target.
 *
 * Used by: Evil Empire (q3_evil_empire) — turret leads its target.
 *
 * Given turret position, target position and velocity, and projectile speed,
 * computes the aim point where the projectile will intercept the target.
 * Solves the quadratic interception equation.
 */

export interface TurretAimResult {
  /** Aim point in world space where the projectile should be fired. */
  aimPoint: { x: number; y: number; z: number };
  /** Time to impact in seconds. */
  timeToImpact: number;
  /** Whether a valid interception solution exists. */
  solvable: boolean;
}

export class TurretAim {
  /**
   * Compute the interception aim point for a projectile fired from turretPos
   * at speed projectileSpeed toward a target at targetPos moving at targetVel.
   * Assumes no gravity on the projectile.
   */
  solve(
    turretPos: { x: number; y: number; z: number },
    targetPos: { x: number; y: number; z: number },
    targetVel: { x: number; y: number; z: number },
    projectileSpeed: number,
  ): TurretAimResult {
    const tx = targetPos.x - turretPos.x;
    const ty = targetPos.y - turretPos.y;
    const tz = targetPos.z - turretPos.z;

    const a = targetVel.x * targetVel.x + targetVel.y * targetVel.y + targetVel.z * targetVel.z - projectileSpeed * projectileSpeed;
    const b = 2 * (tx * targetVel.x + ty * targetVel.y + tz * targetVel.z);
    const c = tx * tx + ty * ty + tz * tz;

    // Solve a*t^2 + b*t + c = 0
    if (Math.abs(a) < 1e-6) {
      if (Math.abs(b) < 1e-6) {
        return { aimPoint: { ...targetPos }, timeToImpact: 0, solvable: c < 1e-6 };
      }
      const t = -c / b;
      if (t < 0) return { aimPoint: { ...targetPos }, timeToImpact: 0, solvable: false };
      return {
        aimPoint: {
          x: targetPos.x + targetVel.x * t,
          y: targetPos.y + targetVel.y * t,
          z: targetPos.z + targetVel.z * t,
        },
        timeToImpact: t,
        solvable: true,
      };
    }

    const disc = b * b - 4 * a * c;
    if (disc < 0) return { aimPoint: { ...targetPos }, timeToImpact: 0, solvable: false };

    const sqrtDisc = Math.sqrt(disc);
    const t1 = (-b - sqrtDisc) / (2 * a);
    const t2 = (-b + sqrtDisc) / (2 * a);

    let t = -1;
    if (t1 >= 0) t = t1;
    if (t2 >= 0 && (t < 0 || t2 < t)) t = t2;

    if (t < 0) return { aimPoint: { ...targetPos }, timeToImpact: 0, solvable: false };

    return {
      aimPoint: {
        x: targetPos.x + targetVel.x * t,
        y: targetPos.y + targetVel.y * t,
        z: targetPos.z + targetVel.z * t,
      },
      timeToImpact: t,
      solvable: true,
    };
  }
}
