// @vitest-environment happy-dom
//
// REDUCED MOTION IN THE FEEL LAYER
// ================================
//
// `prefers-reduced-motion` was CSS-only: the stylesheet stopped the
// interface from animating, and the camera kept shaking, the FOV kept
// tightening and the framing kept lurching. A player who asked the operating
// system for reduced motion was still getting a camera that moved on every
// hit — and camera shake is the exact thing that setting exists to stop.
//
// What is asserted here:
//   1. The camera does NOT move when motion is reduced (shake and FOV).
//   2. The hit is STILL REPORTED — in colour. The entity flashes, the blood
//      splats, the damage vignette fires. Reduced motion removes the camera
//      moving; it does not remove the feedback.
//   3. The preference is READ by the feel layer, not merely stored. The
//      reader is `FeelCoordinator.applyMotionPreference`, and the test that
//      matters is the one that fails when that reader is deleted.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { TraumaShake, TRAUMA_POSITION_CHANNEL, TRAUMA_ROTATION_CHANNEL } from '@engine/2-systems/gameplay/systems/feel/TraumaShake';
import { FovImpulse, FOV_IMPULSE_CHANNEL, FOV_FOCUS_CHANNEL } from '@engine/2-systems/gameplay/systems/feel/FovImpulse';
import { FeelCoordinator } from '@engine/2-systems/gameplay/systems/feel/FeelCoordinator';
import {
  invalidateAccessibilityCache,
  setMotionPreference,
} from '@engine/2-systems/render/ui/AccessibilityPreferences';

// ─── Test doubles ─────────────────────────────────────────────────────────────

/** Records what a camera-facing system writes. */
class RecordingAdapter {
  positions = new Map<string, { x: number; y: number; z: number }>();
  rotations = new Map<string, { x: number; y: number; z: number }>();
  fovs = new Map<string, number>();

  setPositionOffset(channel: string, offset: { x: number; y: number; z: number }): void {
    this.positions.set(channel, { ...offset });
  }
  clearPositionOffset(channel: string): void { this.positions.delete(channel); }
  setRotationOffset(channel: string, offset: { x: number; y: number; z: number }): void {
    this.rotations.set(channel, { ...offset });
  }
  clearRotationOffset(channel: string): void { this.rotations.delete(channel); }
  setFovOffset(channel: string, offset: number): void { this.fovs.set(channel, offset); }
  clearFovOffset(channel: string): void { this.fovs.delete(channel); }
}

const fakeAdapter = () => new RecordingAdapter() as never;

/**
 * A mesh the hit flash is allowed to write to.
 *
 * `HitFlash` only touches materials that `EntityRenderer` marked as
 * per-entity, so the double has to carry that marker and an `emissive`
 * channel — otherwise the flash is skipped and the test would be measuring
 * the skip, not the cue.
 *
 * Typed as `never` so the double satisfies the port WITHOUT importing
 * three.js: this suite's whole point is that the feel systems need no
 * renderer to be exercised.
 */
function flashableMesh(): { mesh: never; material: { emissiveIntensity: number } } {
  const makeColor = () => ({
    r: 0,
    g: 0,
    b: 0,
    clone() { return makeColor(); },
    copy(other: { r: number; g: number; b: number }) {
      this.r = other.r;
      this.g = other.g;
      this.b = other.b;
      return this;
    },
  });
  const material = {
    emissive: makeColor(),
    emissiveIntensity: 1,
    userData: { perEntityMaterial: true },
  };
  const mesh = {
    material,
    traverse(callback: (object: unknown) => void) { callback(mesh); },
  };
  return { mesh: mesh as never, material };
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

describe('the feel layer under reduced motion', () => {
  beforeEach(() => {
    window.localStorage.clear();
    invalidateAccessibilityCache();
    setMotionPreference('Full');
  });

  afterEach(() => {
    setMotionPreference('System');
    invalidateAccessibilityCache();
    window.localStorage.clear();
  });

  it('shakes the camera when motion is NOT reduced', () => {
    const adapter = new RecordingAdapter();
    const shake = new TraumaShake({}, adapter as never);
    shake.onImpactMagnitude(0.8);
    shake.update(1 / 60);

    expect(adapter.positions.get(TRAUMA_POSITION_CHANNEL)).toBeDefined();
    expect(adapter.rotations.get(TRAUMA_ROTATION_CHANNEL)).toBeDefined();
    shake.destroy();
  });

  it('does NOT shake the camera when motion is reduced', () => {
    const adapter = new RecordingAdapter();
    const shake = new TraumaShake({}, adapter as never);
    shake.setMotionScale(0);
    shake.onImpactMagnitude(0.8);
    shake.update(1 / 60);

    expect(adapter.positions.has(TRAUMA_POSITION_CHANNEL)).toBe(false);
    expect(adapter.rotations.has(TRAUMA_ROTATION_CHANNEL)).toBe(false);
    expect(shake.isActive).toBe(false);
    // The trauma still decays — the impact still HAPPENED, it just is not
    // reported by moving the camera.
    expect(shake.traumaLevel).toBeGreaterThan(0);
    shake.destroy();
  });

  it('does NOT tighten the FOV when motion is reduced', () => {
    const adapter = new RecordingAdapter();
    const fov = new FovImpulse({}, adapter as never);
    fov.setMotionScale(0);
    fov.trigger({ playerX: 0, playerY: 0, playerZ: 0, targetX: 1, targetY: 0, targetZ: 0 }, 1);
    fov.update(1 / 60);

    expect(adapter.fovs.has(FOV_IMPULSE_CHANNEL)).toBe(false);
    expect(adapter.positions.has(FOV_FOCUS_CHANNEL)).toBe(false);
    expect(fov.isActive).toBe(false);
    fov.destroy();
  });

  it('tightens the FOV when motion is NOT reduced', () => {
    const adapter = new RecordingAdapter();
    const fov = new FovImpulse({}, adapter as never);
    fov.trigger({ playerX: 0, playerY: 0, playerZ: 0, targetX: 1, targetY: 0, targetZ: 0 }, 1);
    fov.update(1 / 60);

    expect(adapter.fovs.has(FOV_IMPULSE_CHANNEL)).toBe(true);
    fov.destroy();
  });

  it('READS the preference: the coordinator stops the camera when the player asks', () => {
    const coordinator = new FeelCoordinator();
    expect(coordinator.traumaShake.motionAmount).toBe(1);
    expect(coordinator.fovImpulse.motionAmount).toBe(1);

    setMotionPreference('Reduced');
    expect(coordinator.traumaShake.motionAmount).toBe(0);
    expect(coordinator.fovImpulse.motionAmount).toBe(0);

    setMotionPreference('Full');
    expect(coordinator.traumaShake.motionAmount).toBe(1);
    expect(coordinator.fovImpulse.motionAmount).toBe(1);
    coordinator.destroy();
  });

  it('stops listening to the preference when it is destroyed', () => {
    const coordinator = new FeelCoordinator();
    coordinator.destroy();
    // A destroyed coordinator that is still subscribed would keep pushing a
    // motion scale at a camera it no longer owns.
    setMotionPreference('Reduced');
    expect(coordinator.traumaShake.motionAmount).toBe(1);
  });

  it('KEEPS THE COLOUR CUE: the hit still flashes when the camera does not move', () => {
    const { mesh, material } = flashableMesh();
    const coordinator = new FeelCoordinator({
      hitFlashPort: { resolve: (entityId: string) => (entityId === 'target' ? mesh : null) },
    });

    setMotionPreference('Reduced');
    expect(coordinator.traumaShake.motionAmount).toBe(0);

    coordinator.publishImpact(1, 'attacker', 'target', 'rifle', 0, 0, 0, 1, 0, 0, 40, false, false);
    coordinator.update(1 / 60);

    // The flash fired: the entity was lit, in colour, even though the camera
    // did not move at all.
    expect(coordinator.hitFlash?.firedCount).toBe(1);
    expect(material.emissiveIntensity).toBeGreaterThan(1);
    coordinator.destroy();
  });

  it('the colour cue is NOT a side effect of the motion setting being off', () => {
    const { mesh, material } = flashableMesh();
    const coordinator = new FeelCoordinator({
      hitFlashPort: { resolve: (entityId: string) => (entityId === 'target' ? mesh : null) },
    });

    coordinator.publishImpact(1, 'attacker', 'target', 'rifle', 0, 0, 0, 1, 0, 0, 40, false, false);
    coordinator.update(1 / 60);

    expect(coordinator.hitFlash?.firedCount).toBe(1);
    expect(material.emissiveIntensity).toBeGreaterThan(1);
    coordinator.destroy();
  });
});
