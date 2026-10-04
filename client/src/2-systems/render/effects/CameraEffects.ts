import * as THREE from 'three';
import { getCameraStateAdapter } from '../../camera/CameraStateAdapter';

/**
 * Camera Effects module
 * Subtle atmospheric sway, and optional FOV pulse.
 *
 * WHAT WAS REMOVED HERE, AND WHY
 * ------------------------------
 * This class used to add `Engine.random.next()` jitter to the camera every
 * frame (`jitterIntensity`, default 0.02). Two problems, both of which the
 * combat-feel work made obvious:
 *
 *  1. It was unrelated to gameplay. A light hit and a killing blow moved the
 *     camera identically, and the motion was uncorrelated frame to frame, so it
 *     read as a broken camera rather than as an impact.
 *  2. It called `Engine.random` without importing it, in a file whose only
 *     import was `three`. That is a `ReferenceError` waiting to happen; it has
 *     survived only because the dev bundler runs `transpileOnly` and never
 *     resolves globals. The correct import path is
 *     `@engine/0-foundation/foundation/EngineGlobals`.
 *
 * Impact shake now lives in `2-systems/gameplay/systems/feel/TraumaShake`, which
 * is trauma-driven, rolls instead of only translating, and is deterministic.
 * What remains here is the ambient sway, which is a different job: a slow
 * breathing motion that says "handheld" and should NOT react to combat.
 */

interface CameraEffectConfig {
  swaySpeed?: number;
  swayIntensity?: number;
  jitterIntensity?: number;
  enableFOVPulse?: boolean;
  fovPulseSpeed?: number;
  fovPulseAmount?: number;
}

export class CameraEffects {
  private swaySpeed: number;
  private swayIntensity: number;
  /**
   * @deprecated Retained so existing callers keep compiling. No longer applied:
   * per-frame random jitter was replaced by the trauma model in
   * `feel/TraumaShake`. Set this and nothing happens, by design.
   */
  private jitterIntensity: number;
  private enableFOVPulse: boolean;
  private fovPulseSpeed: number;
  private fovPulseAmount: number;
  private time: number = 0;
  private enabled: boolean = true;

  // Track the previously applied positional offset so we can remove it next frame.
  private _prevOffset: THREE.Vector3 = new THREE.Vector3();
  private readonly channelId = 'atmosphere-camera-effects';

  constructor(config: CameraEffectConfig = {}) {
    this.swaySpeed = config.swaySpeed || 0.7;
    this.swayIntensity = config.swayIntensity || 0.08;
    this.jitterIntensity = config.jitterIntensity || 0.02;
    this.enableFOVPulse = config.enableFOVPulse || false;
    this.fovPulseSpeed = config.fovPulseSpeed || 0.5;
    this.fovPulseAmount = config.fovPulseAmount || 2;
  }

  update(deltaTime: number): void {
    const cameraAdapter = getCameraStateAdapter();
    if (!cameraAdapter) return;

    this.time += deltaTime;

    if (!this.enabled) {
      this._prevOffset.set(0, 0, 0);
      cameraAdapter.clearPositionOffset(this.channelId);
      cameraAdapter.clearFovOffset(this.channelId);
      return;
    }

    // Ambient sway on X and Z. Deterministic (pure sine of accumulated time), so
    // it contributes nothing to replay divergence.
    const swayX = Math.sin(this.time * this.swaySpeed) * this.swayIntensity;
    const swayZ = Math.cos(this.time * this.swaySpeed * 0.7) * this.swayIntensity;

    this._prevOffset.set(swayX, 0, swayZ);
    cameraAdapter.setPositionOffset(this.channelId, this._prevOffset);

    // Optional FOV pulse
    if (this.enableFOVPulse) {
      const fovPulse = Math.sin(this.time * this.fovPulseSpeed) * this.fovPulseAmount;
      cameraAdapter.setFovOffset(this.channelId, fovPulse);
    } else {
      cameraAdapter.clearFovOffset(this.channelId);
    }
  }

  /** No-op kept for API compatibility. Base position is now implicit (controller-driven). */
  setBasePosition(_pos: THREE.Vector3): void { /* intentionally empty */ }

  setSwaySpeed(speed: number): void {
    this.swaySpeed = speed;
  }

  setSwayIntensity(intensity: number): void {
    this.swayIntensity = intensity;
  }

  /** @deprecated No-op. Impact jitter is handled by `feel/TraumaShake`. */
  setJitterIntensity(_intensity: number): void {
    this.jitterIntensity = 0;
  }

  setFOVPulseSpeed(speed: number): void {
    this.fovPulseSpeed = speed;
  }

  setFOVPulseAmount(amount: number): void {
    this.fovPulseAmount = amount;
  }

  enableFOVPulsing(enabled: boolean): void {
    this.enableFOVPulse = enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      const cameraAdapter = getCameraStateAdapter();
      this._prevOffset.set(0, 0, 0);
      cameraAdapter?.clearPositionOffset(this.channelId);
      cameraAdapter?.clearFovOffset(this.channelId);
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  destroy(): void {
    const cameraAdapter = getCameraStateAdapter();
    this._prevOffset.set(0, 0, 0);
    cameraAdapter?.clearPositionOffset(this.channelId);
    cameraAdapter?.clearFovOffset(this.channelId);
  }
}
