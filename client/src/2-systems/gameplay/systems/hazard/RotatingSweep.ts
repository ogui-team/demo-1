/**
 * 2-systems/gameplay/systems/hazard/RotatingSweep.ts
 * Rotating sweep hazard — a beam that sweeps an arena.
 *
 * Used by: Laser League (q3_laser_league) — rotating lasers are reachable hazards.
 *
 * A beam rotates around a centre point at a constant angular speed. Given a
 * position, reports whether it is inside the beam's sweep at the current time.
 */

export interface RotatingSweepConfig {
  /** Centre of rotation. */
  centre: { x: number; z: number };
  /** Beam length, in metres. */
  length: number;
  /** Beam width, in metres. */
  width: number;
  /** Angular speed, in radians per second. */
  angularSpeed: number;
  /** Starting angle, in radians. */
  startAngle: number;
}

export const DEFAULT_ROTATING_SWEEP_CONFIG: RotatingSweepConfig = {
  centre: { x: 0, z: 0 },
  length: 5,
  width: 0.3,
  angularSpeed: 2,
  startAngle: 0,
};

export interface RotatingSweepResult {
  /** Whether the point is inside the beam. */
  hit: boolean;
  /** Current beam angle, in radians. */
  angle: number;
}

export class RotatingSweep {
  private readonly config: Required<RotatingSweepConfig>;
  private angle: number;

  constructor(config: RotatingSweepConfig = DEFAULT_ROTATING_SWEEP_CONFIG) {
    this.config = { ...DEFAULT_ROTATING_SWEEP_CONFIG, ...config };
    this.angle = config.startAngle;
  }

  /** Advance one fixed dt step. */
  advance(dt: number): void {
    this.angle += this.config.angularSpeed * dt;
  }

  /** Test whether a point is inside the beam at the current angle. */
  test(point: { x: number; z: number }): RotatingSweepResult {
    const cfg = this.config;
    const dx = point.x - cfg.centre.x;
    const dz = point.z - cfg.centre.z;
    const dist = Math.hypot(dx, dz);

    if (dist > cfg.length) return { hit: false, angle: this.angle };

    const pointAngle = Math.atan2(dz, dx);
    let angleDiff = pointAngle - this.angle;
    while (angleDiff < -Math.PI) angleDiff += 2 * Math.PI;
    while (angleDiff > Math.PI) angleDiff -= 2 * Math.PI;

    const hit = Math.abs(angleDiff) <= cfg.width / 2;
    return { hit, angle: this.angle };
  }

  getAngle(): number {
    return this.angle;
  }

  reset(): void {
    this.angle = this.config.startAngle;
  }
}
