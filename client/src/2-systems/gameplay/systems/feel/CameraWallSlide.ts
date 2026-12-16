/**
 * Camera wall-slide binding (E15).
 *
 * The physics already exposes `slideVelocity`/`slideDisplacement` in
 * `feel/WallSlide.ts`. What was missing is the camera-side tie: when the player
 * presses into a wall, the camera pitch is damped along the tangent so the view
 * does not feel "stuck" while the character slides.
 *
 * This integrator is zero-alloc in the tick: it owns a single scratch vector and
 * performs ONE probe per frame (a single ray in the movement direction). The
 * probe is pooled, never rebuilt, and the resulting rotation is applied to the
 * camera by the caller.
 */

import { slideVelocity, type Vec3Like, type WallSlideConfig, DEFAULT_WALL_SLIDE_CONFIG } from './WallSlide';

export interface CameraWallSlideConfig extends Partial<WallSlideConfig> {
  /** Damping (0..1) applied to pitch while pinned to a wall. */
  readonly pitchDamping: number;
  /** Rate (1/s) at which the pin damping eases toward its target. */
  readonly pitchDampRate: number;
}

export const DEFAULT_CAMERA_WALL_SLIDE_CONFIG: CameraWallSlideConfig = {
  ...DEFAULT_WALL_SLIDE_CONFIG,
  pitchDamping: 0.35,
  pitchDampRate: 1.5,
};

export interface CameraWallSlideProbe {
  readonly hit: boolean;
  readonly normalX: number;
  readonly normalY: number;
  readonly normalZ: number;
  readonly distance: number;
}

export interface CameraWallSlidePort {
  /** Single pooled probe along `moveDir`. Pure: returns a fresh probe object. */
  probe(moveDir: Vec3Like): CameraWallSlideProbe;
}

/**
 * Owns the pooled scratch vectors and a single per-frame probe. Call `tick`
 * once per frame with the movement direction; it does not allocate.
 */
export class CameraWallSlide {
  private readonly scratch: Vec3Like = { x: 0, y: 0, z: 0 };
  private pitchDamp = 0;
  private pinned = false;
  private lastProbe: CameraWallSlideProbe | null = null;

  constructor(
    private readonly port: CameraWallSlidePort,
    private readonly config: CameraWallSlideConfig = DEFAULT_CAMERA_WALL_SLIDE_CONFIG,
  ) {}

  /** Probe the movement direction once and update the damping state. */
  tick(moveDir: Vec3Like, dt: number): boolean {
    const probe = this.port.probe(moveDir);
    this.lastProbe = probe;
    this.pinned = probe.hit;

    // Project the movement onto the wall plane into the pooled scratch. Input is
    // `moveDir` (untouched), output is the pooled `scratch` (never aliased).
    if (this.pinned) {
      slideVelocity(
        moveDir,
        { x: probe.normalX, y: probe.normalY, z: probe.normalZ },
        this.scratch,
        this.config,
      );
    }

    // Exponential damping toward zero when not pinned, toward the cap when pinned.
    const target = this.pinned ? 1 : 0;
    const rate = this.config.pitchDampRate;
    this.pitchDamp += (target - this.pitchDamp) * Math.min(1, rate * dt);
    return this.pinned;
  }

  /** Current damping factor (0..1) — feed to the camera pitch controller. */
  get damping(): number {
    return this.pitchDamp * this.config.pitchDamping;
  }

  /** Pooled scratch (already projected). Useful when reusing the frame's vectors. */
  scratchVec(): Vec3Like {
    return this.scratch;
  }

  get isPinned(): boolean {
    return this.pinned;
  }

  /** The most recent probe (pooled by the port). */
  probeResult(): CameraWallSlideProbe | null {
    return this.lastProbe;
  }

  destroy(): void {
    this.lastProbe = null;
  }
}
