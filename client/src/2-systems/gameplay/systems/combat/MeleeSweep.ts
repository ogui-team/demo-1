/**
 * 2-systems/gameplay/systems/combat/MeleeSweep.ts
 * Swept arc melee hit detection over a swing window.
 *
 * Used by: Slashers (q3_slashers) — the sword is a swept arc, not a static box.
 *
 * Given a swing angle range and a radius, tests whether a target point lies
 * within the swept sector at any point during the swing. Returns the fraction
 * of the swing at which contact first occurs.
 */

export interface MeleeSweepConfig {
  /** Swing arc in radians (e.g. PI for a 180° swing). */
  arcRadians: number;
  /** Reach of the weapon, in metres. */
  reach: number;
}

export const DEFAULT_MELEE_SWEEP_CONFIG: MeleeSweepConfig = {
  arcRadians: Math.PI,
  reach: 1.5,
};

export interface MeleeSweepResult {
  /** Whether the target was hit during the swing. */
  hit: boolean;
  /** Swing fraction [0,1] at which contact first occurs. */
  contactFraction: number;
  /** Direction from wielder to target at contact. */
  hitDirection: { x: number; y: number; z: number };
}

export class MeleeSweep {
  private readonly config: Required<MeleeSweepConfig>;

  constructor(config: MeleeSweepConfig = DEFAULT_MELEE_SWEEP_CONFIG) {
    this.config = { ...DEFAULT_MELEE_SWEEP_CONFIG, ...config };
  }

  /**
   * Test whether a target at `targetPos` is hit by a swing starting at
   * `startAngle` and sweeping through `arcRadians`. The wielder is at
   * `wielderPos` facing `facingAngle` (yaw around Y).
   */
  test(
    wielderPos: { x: number; y: number; z: number },
    facingAngle: number,
    targetPos: { x: number; y: number; z: number },
  ): MeleeSweepResult {
    const reach = this.config.reach;
    const arc = this.config.arcRadians;

    const dx = targetPos.x - wielderPos.x;
    const dz = targetPos.z - wielderPos.z;
    const dist = Math.hypot(dx, dz);

    if (dist > reach || dist === 0) {
      return { hit: false, contactFraction: 0, hitDirection: { x: 0, y: 0, z: 0 } };
    }

    const targetAngle = Math.atan2(dz, dx);
    const halfArc = arc / 2;
    const startAngle = facingAngle - halfArc;

    // Normalize the angular difference to [-PI, PI].
    let diff = targetAngle - startAngle;
    while (diff < -Math.PI) diff += 2 * Math.PI;
    while (diff > Math.PI) diff -= 2 * Math.PI;

    const contactFraction = diff / arc;
    const hit = contactFraction >= 0 && contactFraction <= 1;

    const dirLen = dist || 1;
    return {
      hit,
      contactFraction: Math.max(0, Math.min(1, contactFraction)),
      hitDirection: { x: dx / dirLen, y: 0, z: dz / dirLen },
    };
  }
}
