/**
 * 2-systems/gameplay/systems/physics/Buoyancy.ts
 * Buoyant upward force on objects in a fluid volume.
 *
 * Used by: Bubblegum Rosie (q2_bubblegum_rosie) — bubbles rise under buoyancy.
 *
 * Applies a constant upward acceleration while the object is submerged. The
 * submerged state is supplied by the caller (the game knows its water level).
 * Pure integrator — no clock, no randomness, no allocation.
 */

export interface BuoyancyConfig {
  /** Upward acceleration in m/s² while submerged. */
  buoyancy: number;
  /** Downward gravity in m/s². */
  gravity: number;
  /** Fluid surface Y. Objects below this are submerged. */
  surfaceY: number;
}

export const DEFAULT_BUOYANCY_CONFIG: BuoyancyConfig = {
  buoyancy: 4.0,
  gravity: 9.81,
  surfaceY: 0,
};

export interface BuoyancyState {
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
}

export class Buoyancy {
  private readonly config: Required<BuoyancyConfig>;
  private state: BuoyancyState;

  constructor(config: BuoyancyConfig = DEFAULT_BUOYANCY_CONFIG) {
    this.config = { ...DEFAULT_BUOYANCY_CONFIG, ...config };
    this.state = {
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
    };
  }

  setPosition(position: { x: number; y: number; z: number }): void {
    this.state.position = { ...position };
  }

  setVelocity(velocity: { x: number; y: number; z: number }): void {
    this.state.velocity = { ...velocity };
  }

  /** Advance one fixed dt step. Applies buoyancy when below surface. */
  step(dt: number): void {
    const s = this.state;
    const cfg = this.config;

    const submerged = s.position.y < cfg.surfaceY;
    const ay = submerged ? cfg.buoyancy - cfg.gravity : -cfg.gravity;

    s.velocity.y += ay * dt;
    s.position.y += s.velocity.y * dt;

    // Clamp to surface — an object that pops out stops being buoyed.
    if (s.position.y > cfg.surfaceY && !submerged) {
      s.position.y = cfg.surfaceY;
      s.velocity.y = 0;
    }
  }

  getPosition(): { x: number; y: number; z: number } {
    return { ...this.state.position };
  }

  getVelocity(): { x: number; y: number; z: number } {
    return { ...this.state.velocity };
  }

  isSubmerged(): boolean {
    return this.state.position.y < this.config.surfaceY;
  }

  reset(): void {
    this.state = {
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
    };
  }
}
