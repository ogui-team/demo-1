/**
 * 2-systems/gameplay/systems/physics/InertialDrift.ts
 * Momentum-based drift with damping — velocity persists after input stops.
 *
 * Used by: Space Dreams (q2_space_dreams) — ship drift has real momentum.
 *
 * Unlike fixed-speed movement, input adds acceleration and velocity decays
 * through damping. The ship overshoots and drifts, which is the whole point.
 */

export interface InertialDriftConfig {
  /** Acceleration per unit of input, in m/s². */
  acceleration: number;
  /** Damping per second — velocity multiplies by exp(-damping * dt). */
  damping: number;
  /** Maximum speed, in m/s. */
  maxSpeed: number;
}

export const DEFAULT_INERTIAL_DRIFT_CONFIG: InertialDriftConfig = {
  acceleration: 12.0,
  damping: 2.5,
  maxSpeed: 8.0,
};

export interface InertialDriftState {
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
}

export class InertialDrift {
  private readonly config: Required<InertialDriftConfig>;
  private state: InertialDriftState;

  constructor(config: InertialDriftConfig = DEFAULT_INERTIAL_DRIFT_CONFIG) {
    this.config = { ...DEFAULT_INERTIAL_DRIFT_CONFIG, ...config };
    this.state = {
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
    };
  }

  /** Add input acceleration for this frame. ax/az are in [-1, 1]. */
  applyInput(ax: number, az: number, dt: number): void {
    const s = this.state;
    s.velocity.x += ax * this.config.acceleration * dt;
    s.velocity.z += az * this.config.acceleration * dt;
    this.clampSpeed();
  }

  /** Advance one fixed dt step. Apply damping then integrate position. */
  step(dt: number): void {
    const s = this.state;
    const dampingFactor = Math.exp(-this.config.damping * dt);

    s.velocity.x *= dampingFactor;
    s.velocity.y *= dampingFactor;
    s.velocity.z *= dampingFactor;

    s.position.x += s.velocity.x * dt;
    s.position.y += s.velocity.y * dt;
    s.position.z += s.velocity.z * dt;
  }

  getPosition(): { x: number; y: number; z: number } {
    return { ...this.state.position };
  }

  getVelocity(): { x: number; y: number; z: number } {
    return { ...this.state.velocity };
  }

  setPosition(position: { x: number; y: number; z: number }): void {
    this.state.position = { ...position };
  }

  setVelocity(velocity: { x: number; y: number; z: number }): void {
    this.state.velocity = { ...velocity };
    this.clampSpeed();
  }

  private clampSpeed(): void {
    const s = this.state;
    const speed = Math.hypot(s.velocity.x, s.velocity.y, s.velocity.z);
    if (speed > this.config.maxSpeed) {
      const scale = this.config.maxSpeed / speed;
      s.velocity.x *= scale;
      s.velocity.y *= scale;
      s.velocity.z *= scale;
    }
  }

  reset(): void {
    this.state = {
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
    };
  }
}
