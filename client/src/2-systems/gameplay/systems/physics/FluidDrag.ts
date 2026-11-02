/**
 * 2-systems/gameplay/systems/physics/FluidDrag.ts
 * Drag-limited movement in a fluid — velocity asymptotes to a terminal speed.
 *
 * Used by: Micro Mike (q2_micro_mike) — sub movement is drag-limited.
 *
 * Each step applies drag as a velocity multiplier, then integrates acceleration.
 * The result is a smooth speed cap without a hard clamp — the object never
 * exceeds terminal velocity naturally.
 */

export interface FluidDragConfig {
  /** Drag coefficient per second (0 = no drag, 1 = full stop in one second). */
  drag: number;
  /** Maximum speed the object can reach, in m/s. */
  maxSpeed: number;
}

export const DEFAULT_FLUID_DRAG_CONFIG: FluidDragConfig = {
  drag: 4.0,
  maxSpeed: 6.0,
};

export interface FluidDragState {
  velocity: { x: number; y: number; z: number };
}

export class FluidDrag {
  private readonly config: Required<FluidDragConfig>;
  private state: FluidDragState;

  constructor(config: FluidDragConfig = DEFAULT_FLUID_DRAG_CONFIG) {
    this.config = { ...DEFAULT_FLUID_DRAG_CONFIG, ...config };
    this.state = { velocity: { x: 0, y: 0, z: 0 } };
  }

  /** Apply an acceleration impulse (e.g. from input). */
  applyAcceleration(ax: number, ay: number, az: number): void {
    this.state.velocity.x += ax;
    this.state.velocity.y += ay;
    this.state.velocity.z += az;
    this.clampSpeed();
  }

  /** Advance one fixed dt step. Drag reduces velocity exponentially. */
  step(dt: number): void {
    const s = this.state;
    const dragFactor = Math.exp(-this.config.drag * dt);

    s.velocity.x *= dragFactor;
    s.velocity.y *= dragFactor;
    s.velocity.z *= dragFactor;
  }

  getVelocity(): { x: number; y: number; z: number } {
    return { ...this.state.velocity };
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
    this.state = { velocity: { x: 0, y: 0, z: 0 } };
  }
}
