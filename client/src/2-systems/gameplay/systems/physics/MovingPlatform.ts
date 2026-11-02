/**
 * 2-systems/gameplay/systems/physics/MovingPlatform.ts
 * Moving platform that carries entities standing on it.
 *
 * Used by: Atmos Quake (q2_atmos_quake) — the shaking platform carries the player.
 *
 * A platform moves along a scripted path. Entities on it receive the platform's
 * delta as a carry velocity, so they move with it rather than sliding off.
 */

export interface MovingPlatformConfig {
  /** Platform position. */
  position: { x: number; y: number; z: number };
  /** Platform velocity, in m/s. */
  velocity: { x: number; y: number; z: number };
  /** Whether the platform carries entities on top. */
  carriesEntities: boolean;
}

export const DEFAULT_MOVING_PLATFORM_CONFIG: MovingPlatformConfig = {
  position: { x: 0, y: 0, z: 0 },
  velocity: { x: 0, y: 0, z: 0 },
  carriesEntities: true,
};

export interface MovingPlatformState {
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  /** Delta applied this frame — consumers add this to carried entities. */
  carryDelta: { x: number; y: number; z: number };
}

export class MovingPlatform {
  private readonly config: Required<MovingPlatformConfig>;
  private state: MovingPlatformState;

  constructor(config: MovingPlatformConfig = DEFAULT_MOVING_PLATFORM_CONFIG) {
    this.config = { ...DEFAULT_MOVING_PLATFORM_CONFIG, ...config };
    this.state = {
      position: { ...config.position },
      velocity: { ...config.velocity },
      carryDelta: { x: 0, y: 0, z: 0 },
    };
  }

  /** Advance one fixed dt step. Returns the carry delta for entities on top. */
  step(dt: number): MovingPlatformState {
    const s = this.state;
    s.position.x += s.velocity.x * dt;
    s.position.y += s.velocity.y * dt;
    s.position.z += s.velocity.z * dt;

    s.carryDelta.x = s.velocity.x * dt;
    s.carryDelta.y = s.velocity.y * dt;
    s.carryDelta.z = s.velocity.z * dt;

    return { ...this.state };
  }

  getState(): MovingPlatformState {
    return { ...this.state };
  }

  getPosition(): { x: number; y: number; z: number } {
    return { ...this.state.position };
  }

  getCarryDelta(): { x: number; y: number; z: number } {
    return { ...this.state.carryDelta };
  }

  setVelocity(velocity: { x: number; y: number; z: number }): void {
    this.state.velocity = { ...velocity };
  }

  reset(): void {
    this.state = {
      position: { ...this.config.position },
      velocity: { ...this.config.velocity },
      carryDelta: { x: 0, y: 0, z: 0 },
    };
  }
}
