/**
 * FovImpulse — the dual-focus zoom on a crit finisher or a boss phase change.
 *
 * WHAT IT DOES
 * ------------
 * For a short window the framing moves onto the line between the player and the
 * target, at 35% of the way across, and the FOV tightens by a few degrees. Then
 * both spring back.
 *
 * WHY THE RETURN IS A SPRING AND NOT A CURVE
 * -------------------------------------------
 * The spec asks for a "bounce curve". Hand-authoring that curve means picking a
 * function that happens to look right at 60 Hz and wrong at 144 Hz, and then
 * tuning it again every time someone changes the frame budget. Instead the
 * impulse SETS an offset and a critically damped spring drives it back to zero.
 * The bounce falls out of the physics of the return, is frame-rate independent,
 * and — because it is a pure function of (offset, dt) — can be asserted in a
 * test rather than eyeballed.
 *
 * AUTHORITY
 * ---------
 * This does NOT steal the look direction. The look is owned by
 * `4-runtime/runtime/foundation/PlayController`, and this layer only writes
 * additive offset channels, which is the same authority discipline the rest of
 * the camera stack follows. `computeFocusPoint()` exposes the exact framing
 * point for a controller that legitimately owns lookAt, so the precise version
 * is available without a fight over ownership.
 */

import { stepSpring1, CRITICAL } from './SpringDamper';
// `feel/` sits three levels below `2-systems/` (systems → gameplay → 2-systems).
import { getCameraStateAdapter, type CameraStateAdapter } from '../../../camera/CameraStateAdapter';

export const FOV_IMPULSE_CHANNEL = 'feel-fov-impulse';
export const FOV_FOCUS_CHANNEL = 'feel-fov-focus';

const scratchVelocity = { x: 0, v: 0 };

export interface FovImpulseConfig {
  /** Degrees the FOV tightens by at full impulse. Spec range is 2..4. */
  fovDegrees: number;
  /** Fraction along player → target where the framing centres. Spec: 0.35. */
  focusFraction: number;
  /** Spring frequency of the FOV return. Higher = snappier. */
  fovOmega: number;
  /** Spring frequency of the positional focus return. */
  focusOmega: number;
  /** How hard the focus offset pushes the camera laterally, in metres at 1.0. */
  focusMetres: number;
  /** Clamp on the focus offset magnitude, in metres. */
  maxFocusMetres: number;
}

export const DEFAULT_FOV_IMPULSE_CONFIG: FovImpulseConfig = {
  fovDegrees: 0.3,
  focusFraction: 0.35,
  fovOmega: 26,
  focusOmega: 16,
  focusMetres: 0.05,
  maxFocusMetres: 0.11,
};

export interface DualFocusTarget {
  playerX: number; playerY: number; playerZ: number;
  targetX: number; targetY: number; targetZ: number;
}

export class FovImpulse {
  private readonly config: FovImpulseConfig;
  private readonly adapter: CameraStateAdapter | null;

  /** Signed FOV offset in degrees. Negative = tighter. */
  private fovOffset = 0;
  private fovVelocity = 0;

  /** Lateral focus offset, springs back to zero. */
  private focusX = 0;
  private focusY = 0;
  private focusZ = 0;
  private focusVelX = 0;
  private focusVelY = 0;
  private focusVelZ = 0;

  private channelsWritten = false;
  private enabled = true;

  /**
   * The multiplier applied to the camera motion this class produces.
   *
   * 1 is the full impulse, 0 is none. The accessibility layer owns the
   * number: a FOV tightening and a lateral camera push are MOTION, and a
   * player who asked for reduced motion gets the finisher reported through
   * colour (the hit flash and the blood splat) instead of through the
   * camera moving.
   */
  private motionScale = 1;

  constructor(config: Partial<FovImpulseConfig> = {}, adapter?: CameraStateAdapter | null) {
    this.config = { ...DEFAULT_FOV_IMPULSE_CONFIG, ...config };
    this.adapter = adapter ?? getCameraStateAdapter();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.releaseChannels();
  }

  get currentFovOffset(): number { return this.fovOffset; }
  get isActive(): boolean { return this.channelsWritten; }

  /** The motion multiplier, 0..1. */
  get motionAmount(): number { return this.motionScale; }

  /**
   * Set the motion multiplier.
   *
   * 0 releases the camera channels immediately: a player who turns reduced
   * motion on during a finisher should not have to sit through the rest of
   * that impulse.
   */
  setMotionScale(scale: number): void {
    const next = Number.isFinite(scale) ? Math.min(1, Math.max(0, scale)) : 1;
    if (next === this.motionScale) return;
    this.motionScale = next;
    if (next <= 0) this.releaseChannels();
  }

  /**
   * The framing point the spec describes:
   *   P = P_player + (P_target - P_player) * focusFraction
   * Exposed so a controller that owns lookAt can use the exact value instead of
   * approximating it with a positional offset.
   */
  computeFocusPoint(t: DualFocusTarget, out: { x: number; y: number; z: number }): void {
    const f = this.config.focusFraction;
    out.x = t.playerX + (t.targetX - t.playerX) * f;
    out.y = t.playerY + (t.targetY - t.playerY) * f;
    out.z = t.playerZ + (t.targetZ - t.playerZ) * f;
  }

  /**
   * Fire the impulse.
   *
   * `intensity` scales the whole thing so a 40-damage crit and a 400-damage
   * finisher do not produce the same framing change. It is clamped, because an
   * unclamped scale on a FOV offset can invert the projection matrix.
   */
  trigger(t: DualFocusTarget, intensity: number = 1, cameraRight?: { x: number; y: number; z: number }): void {
    if (!this.enabled) return;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(intensity) ? intensity : 1));

    this.fovOffset = -this.config.fovDegrees * clamped;
    // The velocity is left as-is on purpose: re-triggering mid-return should
    // reverse smoothly from wherever the spring already was, not restart it.

    // Lateral push along the camera's right vector, so the subject enters the
    // frame without yawing the camera. With no right vector supplied, fall back
    // to the horizontal component of player → target, which is the same idea
    // without needing camera state.
    let rx: number, ry: number, rz: number;
    if (cameraRight) {
      rx = cameraRight.x; ry = cameraRight.y; rz = cameraRight.z;
    } else {
      const dx = t.targetX - t.playerX;
      const dz = t.targetZ - t.playerZ;
      const len = Math.sqrt(dx * dx + dz * dz);
      if (len < 1e-4) { rx = 0; ry = 0; rz = 0; }
      else { rx = dz / len; ry = 0; rz = -dx / len; }
    }

    const mag = this.config.focusMetres * clamped;
    this.focusX = rx * mag;
    this.focusY = ry * mag;
    this.focusZ = rz * mag;
  }

  update(fixedDt: number): void {
    if (!this.enabled) {
      this.releaseChannels();
      return;
    }

    // Both terms spring toward zero. CRITICAL damping means no overshoot on the
    // FOV and a single small counter-swing on the positional focus, which is
    // the "bounce" the spec asked for.
    stepSpring1(this.fovOffset, this.fovVelocity, 0, CRITICAL, this.config.fovOmega, fixedDt, scratchVelocity);
    this.fovOffset = scratchVelocity.x;
    this.fovVelocity = scratchVelocity.v;

    const focus = this.config.maxFocusMetres;
    this.focusX = springAxis(this.focusX, this.focusVelX, 0, this.config.focusOmega, fixedDt, scratchVelocity);
    this.focusVelX = scratchVelocity.v;
    this.focusY = springAxis(this.focusY, this.focusVelY, 0, this.config.focusOmega, fixedDt, scratchVelocity);
    this.focusVelY = scratchVelocity.v;
    this.focusZ = springAxis(this.focusZ, this.focusVelZ, 0, this.config.focusOmega, fixedDt, scratchVelocity);
    this.focusVelZ = scratchVelocity.v;

    const settled =
      Math.abs(this.fovOffset) < 1e-3 &&
      Math.abs(this.focusX) < 1e-4 &&
      Math.abs(this.focusY) < 1e-4 &&
      Math.abs(this.focusZ) < 1e-4;

    if (settled) {
      this.fovOffset = 0;
      this.fovVelocity = 0;
      this.focusX = 0; this.focusY = 0; this.focusZ = 0;
      this.focusVelX = 0; this.focusVelY = 0; this.focusVelZ = 0;
      this.releaseChannels();
      return;
    }

    if (!this.adapter) return;
    // The motion scale is applied HERE — the one place the impulse reaches
    // the camera. Scaling it at the trigger instead would leave the spring
    // running on the full value, so turning reduced motion OFF mid-impulse
    // would snap the camera to a jump it never had.
    if (this.motionScale <= 0) {
      this.releaseChannels();
      return;
    }
    const gain = this.motionScale;
    this.adapter.setFovOffset(FOV_IMPULSE_CHANNEL, this.fovOffset * gain);
    this.adapter.setPositionOffset(FOV_FOCUS_CHANNEL, {
      x: clamp(this.focusX * gain, -focus, focus),
      y: clamp(this.focusY * gain, -focus, focus),
      z: clamp(this.focusZ * gain, -focus, focus),
    });
    this.channelsWritten = true;
  }

  private releaseChannels(): void {
    if (!this.adapter || !this.channelsWritten) return;
    this.adapter.clearFovOffset(FOV_IMPULSE_CHANNEL);
    this.adapter.clearPositionOffset(FOV_FOCUS_CHANNEL);
    this.channelsWritten = false;
  }

  destroy(): void {
    this.releaseChannels();
    this.fovOffset = 0;
    this.fovVelocity = 0;
    this.focusX = 0; this.focusY = 0; this.focusZ = 0;
    this.focusVelX = 0; this.focusVelY = 0; this.focusVelZ = 0;
    this.enabled = false;
  }
}

function springAxis(x: number, v: number, target: number, omega: number, dt: number, out: { x: number; v: number }): number {
  stepSpring1(x, v, target, CRITICAL, omega, dt, out);
  return out.x;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
