/**
 * 2-systems/gameplay/systems/physics/BallisticArc.ts
 * Ballistic projectile motion under gravity — integrated, not hand-authored.
 *
 * Used by: Alfredo (q1_alfredo) — tossed pasta follows integrated gravity.
 *
 * The arc is a pure kinematic integrator: given an initial velocity and a
 * gravity vector, it advances position and velocity by fixed dt. No randomness,
 * no clock, no allocation — deterministic for replays.
 */

export interface BallisticArcConfig {
  /** Gravity vector in m/s². Default is down at 9.81. */
  gravity: { x: number; y: number; z: number };
}

export const DEFAULT_BALLISTIC_CONFIG: BallisticArcConfig = {
  gravity: { x: 0, y: -9.81, z: 0 },
};

export interface BallisticArcState {
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
}

export class BallisticArc {
  private readonly config: Required<BallisticArcConfig>;
  private state: BallisticArcState;

  constructor(config: BallisticArcConfig = DEFAULT_BALLISTIC_CONFIG) {
    this.config = { ...DEFAULT_BALLISTIC_CONFIG, ...config };
    this.state = {
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
    };
  }

  /** Launch from a position with an initial velocity. */
  launch(position: { x: number; y: number; z: number }, velocity: { x: number; y: number; z: number }): void {
    this.state.position = { ...position };
    this.state.velocity = { ...velocity };
  }

  /** Advance one fixed dt step. Returns true while the projectile is alive (y >= 0). */
  step(dt: number): boolean {
    const s = this.state;
    const g = this.config.gravity;

    // Semi-implicit Euler: velocity first, then position.
    s.velocity.x += g.x * dt;
    s.velocity.y += g.y * dt;
    s.velocity.z += g.z * dt;

    s.position.x += s.velocity.x * dt;
    s.position.y += s.velocity.y * dt;
    s.position.z += s.velocity.z * dt;

    return s.position.y >= 0;
  }

  getPosition(): { x: number; y: number; z: number } {
    return { ...this.state.position };
  }

  getVelocity(): { x: number; y: number; z: number } {
    return { ...this.state.velocity };
  }

  reset(): void {
    this.state = {
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
    };
  }
}
