/**
 * Game-feel systems: bullet time, poise, terrain alignment, shockwaves, loot spill.
 *
 * These exist because none of the four systems could be type-checked when they were
 * written — the shell tool in that session executed nothing at all, so `tsc` and
 * `vitest` never ran. Everything asserted here is therefore asserted twice: once
 * as a claim in the source comment, and once as a number.
 *
 * WHAT IS DELIBERATELY NOT TESTED
 * -------------------------------
 * The GLSL. `PS1RenderingPipeline`'s composite shader is a template string and the
 * refraction is invisible to any assertion short of rendering a frame and reading
 * pixels back, which needs a real WebGL context this suite does not have. What IS
 * covered is the half that decides the numbers the shader consumes: the registry's
 * projection, its eviction, and its packing into the uniform arrays.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';

import {
  advanceBulletTime,
  BULLET_TIME_COOLDOWN_SECONDS,
  BULLET_TIME_HOLD_SCALE,
  BULLET_TIME_MIN_SCALE,
  getBulletTimeState,
  getVisualTimeScale,
  isBulletTimeActive,
  resetBulletTime,
  triggerBulletTime,
} from '@engine/2-systems/graphics/BulletTimeClock';

import {
  activeShockwaveCount,
  createShockwaveUniforms,
  getShockwaveDiagnostics,
  resetShockwaves,
  triggerExplosionShockwave,
  triggerShockwave,
  updateShockwaves,
  writeShockwaveUniforms,
} from '@engine/2-systems/render/ShockwaveRegistry';

import { PoiseStorage, FlinchTier } from '@engine/1-kernel/core/kernel/PoiseStorage';
import { composeAlignedOrientation } from '@engine/2-systems/graphics/TerrainAlignment';
import { LeanBank, MAX_LEAN_RADIANS } from '@engine/2-systems/gameplay/systems/feel/LeanBank';
import { isUnbreakable, poiseBudgetFor, poiseProfileFor, poiseProfiles } from '@engine/2-systems/gameplay/systems/feel/PoiseTaxonomy';

// ─── Bullet time ─────────────────────────────────────────────────────────────

describe('BulletTimeClock', () => {
  beforeEach(() => {
    resetBulletTime();
  });

  it('is a no-op until something triggers it', () => {
    expect(getVisualTimeScale()).toBe(1);
    expect(isBulletTimeActive()).toBe(false);

    advanceBulletTime(1 / 60);
    expect(getVisualTimeScale()).toBe(1);
  });

  it('drops straight to the hold scale and eases back to full over the ramp', () => {
    expect(triggerBulletTime()).toBe(true);
    // Instantaneous, not ramped IN: the blow lands and the world is already slow.
    expect(getVisualTimeScale()).toBeCloseTo(BULLET_TIME_HOLD_SCALE, 6);

    // A third of the way through an ease-out, more than a third of the distance
    // is already recovered. A linear ramp would be at exactly a third here, and
    // this is the assertion that distinguishes the two curves.
    advanceBulletTime(1.2 * 0.333);
    const early = getVisualTimeScale();
    expect(early).toBeGreaterThan(BULLET_TIME_HOLD_SCALE + (1 - BULLET_TIME_HOLD_SCALE) / 3);

    advanceBulletTime(1.2 * 0.667);
    expect(getVisualTimeScale()).toBeGreaterThan(early);

    advanceBulletTime(1.2);
    expect(getVisualTimeScale()).toBe(1);
    expect(isBulletTimeActive()).toBe(false);
  });

  it('clamps a requested hold scale instead of honouring a sub-legible one', () => {
    triggerBulletTime({ holdScale: 0.001 });
    expect(getVisualTimeScale()).toBe(BULLET_TIME_MIN_SCALE);
  });

  it('refuses a second trigger while a ramp is running', () => {
    expect(triggerBulletTime()).toBe(true);
    expect(triggerBulletTime()).toBe(false);
    // The refusal must not have restarted the ramp: the original hold stands.
    expect(getVisualTimeScale()).toBeCloseTo(BULLET_TIME_HOLD_SCALE, 6);
  });

  it('refuses a trigger during the cooldown, so a crit chain cannot chain', () => {
    triggerBulletTime();
    advanceBulletTime(1.2);
    expect(getVisualTimeScale()).toBe(1);
    expect(isBulletTimeActive()).toBe(false);

    // The world is back to normal but the cooldown has not expired.
    expect(triggerBulletTime()).toBe(false);

    advanceBulletTime(BULLET_TIME_COOLDOWN_SECONDS);
    expect(triggerBulletTime()).toBe(true);
  });

  it('counts triggers and reports the state it holds', () => {
    triggerBulletTime();
    const state = getBulletTimeState();
    expect(state.triggerCount).toBe(1);
    expect(state.active).toBe(true);
    expect(state.cooldownRemaining).toBeGreaterThan(0);
  });

  it('ignores a non-finite or negative frame delta rather than freezing', () => {
    triggerBulletTime();
    const before = getVisualTimeScale();

    advanceBulletTime(Number.NaN);
    advanceBulletTime(-1);
    advanceBulletTime(Number.POSITIVE_INFINITY);

    expect(getVisualTimeScale()).toBe(before);
    expect(isBulletTimeActive()).toBe(true);
  });

  it('returns to full speed on reset, which is what a mode change relies on', () => {
    triggerBulletTime();
    resetBulletTime();
    expect(getVisualTimeScale()).toBe(1);
    expect(getBulletTimeState().triggerCount).toBe(0);
  });
});

// ─── Poise ───────────────────────────────────────────────────────────────────

describe('PoiseStorage', () => {
  beforeEach(() => {
    // Nothing shared between cases: this is a per-test fresh store, cheap.
  });

  it('absorbs a hit that fits in the budget and reports it as absorbed', () => {
    const poise = new PoiseStorage(4);
    poise.setPoise(0, 100);

    expect(poise.applyDamagePoise(0, 12)).toBe('absorbed');
    expect(poise.currentPoise(0)).toBe(88);
    expect(poise.maxPoise(0)).toBe(100);
    expect(poise.absorbedTotal).toBe(1);
    expect(poise.breakTotal).toBe(0);
  });

  it('breaks when the budget runs out, refills it and arms the regen delay', () => {
    const poise = new PoiseStorage(4, { regenDelayTicks: 90, breakTier: FlinchTier.HardStumble });
    poise.setPoise(0, 100);

    poise.applyDamagePoise(0, 34);
    expect(poise.applyDamagePoise(0, 34)).toBe('absorbed');
    expect(poise.applyDamagePoise(0, 34)).toBe('broken');

    // Refilled, not zeroed: a broken entity is at full posture the instant after.
    expect(poise.currentPoise(0)).toBe(100);
    expect(poise.maxPoise(0)).toBe(100);
    expect(poise.regenTicksRemaining(0)).toBe(90);
    expect(poise.breakTotal).toBe(1);
  });

  it('holds the regen delay down and only then regenerates', () => {
    const poise = new PoiseStorage(4, { regenDelayTicks: 5, regenPerTick: 2 });
    // `tick()` walks only the live rows, so the count has to be told first — the
    // same precondition `SimulationKernel.tickOnce` meets every tick.
    poise.setActiveCount(4);
    poise.setPoise(0, 20);

    // Break FIRST, then spend some of the refilled budget. The order matters and
    // getting it wrong is invisible: a break refills to FULL, so a test that breaks
    // and then waits for regeneration is waiting for a budget that is already
    // whole — which is exactly what the first version of this test did.
    expect(poise.applyDamagePoise(0, 20)).toBe('broken');
    expect(poise.currentPoise(0)).toBe(20);
    expect(poise.applyDamagePoise(0, 10)).toBe('absorbed');
    expect(poise.currentPoise(0)).toBe(10);
    expect(poise.regenTicksRemaining(0)).toBe(5);

    // The delay runs down and holds the budget exactly where it is.
    for (let i = 0; i < 5; i++) poise.tick();
    expect(poise.regenTicksRemaining(0)).toBe(0);
    expect(poise.currentPoise(0)).toBe(10);

    // And only then does it come back.
    poise.tick();
    expect(poise.currentPoise(0)).toBe(12);
  });

  it('never regenerates past the maximum', () => {
    const poise = new PoiseStorage(4, { regenDelayTicks: 0, regenPerTick: 10 });
    poise.setActiveCount(4);
    poise.setPoise(0, 15);
    for (let i = 0; i < 50; i++) poise.tick();
    expect(poise.currentPoise(0)).toBe(15);
  });

  it('hands a raised flinch tier out exactly once', () => {
    const poise = new PoiseStorage(4, { breakTier: FlinchTier.Knockdown });
    poise.setPoise(0, 5);

    poise.applyDamagePoise(0, 5);
    expect(poise.consumeFlinchTier(0)).toBe(FlinchTier.Knockdown);
    // Latched instead of consumed would replay the knockdown every frame.
    expect(poise.consumeFlinchTier(0)).toBe(FlinchTier.None);
  });

  it('ignores poise damage entirely during super armour, and spends nothing', () => {
    const poise = new PoiseStorage(4);
    poise.setPoise(0, 100);
    poise.setSuperArmor(0, true);

    expect(poise.applyDamagePoise(0, 90)).toBe('ignored');
    expect(poise.currentPoise(0)).toBe(100);
    expect(poise.consumeFlinchTier(0)).toBe(FlinchTier.None);
    expect(poise.armoredHitTotal).toBe(1);

    poise.setSuperArmor(0, false);
    expect(poise.applyDamagePoise(0, 90)).toBe('absorbed');
    expect(poise.currentPoise(0)).toBe(10);
  });

  it('treats a zero budget as unbreakable, which is how a stance-less mob is expressed', () => {
    const poise = new PoiseStorage(4);
    poise.setPoise(0, 0);
    // Legal and meaningful: an unbreakable mob, not a one-poise mob. Clamping this
    // up to one would make every hit a break, which is the exact opposite.
    expect(poise.maxPoise(0)).toBe(0);
    expect(poise.applyDamagePoise(0, 999)).toBe('ignored');
    expect(poise.applyDamagePoise(0, 1)).toBe('ignored');
    expect(poise.breakTotal).toBe(0);
  });

  it('treats an entity that was never given a budget the same way', () => {
    const poise = new PoiseStorage(4);
    // `setPoise` deliberately never called.
    expect(poise.applyDamagePoise(0, 999)).toBe('ignored');
    expect(poise.breakTotal).toBe(0);
  });

  it('uses the per-entity break tier when one is configured', () => {
    const poise = new PoiseStorage(4, { breakTier: FlinchTier.HardStumble });
    poise.setPoise(0, 10, FlinchTier.Knockdown);
    poise.setPoise(1, 10);

    poise.applyDamagePoise(0, 10);
    poise.applyDamagePoise(1, 10);

    expect(poise.consumeFlinchTier(0)).toBe(FlinchTier.Knockdown);
    expect(poise.consumeFlinchTier(1)).toBe(FlinchTier.HardStumble);
    expect(poise.getBreakTier(0)).toBe(FlinchTier.Knockdown);
    expect(poise.getBreakTier(1)).toBe(FlinchTier.HardStumble);
  });

  it('restores the storage default for a None break tier rather than pinning it', () => {
    const poise = new PoiseStorage(4, { breakTier: FlinchTier.Knockdown });
    poise.setPoise(0, 10, FlinchTier.None);
    // A mob that can be interrupted but shows nothing would be indistinguishable
    // from one that cannot be interrupted at all.
    expect(poise.getBreakTier(0)).toBe(FlinchTier.Knockdown);
  });

  it('moves the budget with a dense swap and clears the vacated row', () => {
    const poise = new PoiseStorage(4);
    poise.setPoise(0, 40);
    poise.setSuperArmor(0, true);

    poise.swapDense(0, 2);
    expect(poise.maxPoise(2)).toBe(40);
    expect(poise.isSuperArmored(2)).toBe(true);
    expect(poise.maxPoise(0)).toBe(0);
    expect(poise.isSuperArmored(0)).toBe(false);
  });

  it('clears the tail when the active count shrinks', () => {
    const poise = new PoiseStorage(8);
    // The live count goes UP first: the tail sweep can only clear rows that were
    // live, because that is the only thing that tells it they are being vacated.
    poise.setActiveCount(8);
    poise.setPoise(6, 90);
    poise.setPoise(7, 90);
    poise.setActiveCount(6);

    // A mob inheriting a dead entity's row would spawn at full posture with
    // nothing having hit it — and, worse, already staggered.
    expect(poise.maxPoise(6)).toBe(0);
    expect(poise.maxPoise(7)).toBe(0);
  });

  it('rejects out-of-range indices rather than writing into the void', () => {
    const poise = new PoiseStorage(2);
    expect(poise.applyDamagePoise(-1, 10)).toBe('ignored');
    expect(poise.applyDamagePoise(2, 10)).toBe('ignored');
    expect(poise.consumeFlinchTier(99)).toBe(FlinchTier.None);
    expect(poise.currentPoise(-1)).toBe(0);
  });

  it('round-trips the budget through the packed 32-bit layout', () => {
    const poise = new PoiseStorage(2);
    poise.setPoise(0, 200);
    expect(poise.poiseFraction(0)).toBe(1);

    poise.applyDamagePoise(0, 50);
    expect(poise.currentPoise(0)).toBe(150);
    expect(poise.poiseFraction(0)).toBeCloseTo(0.75, 6);

    const packed = poise.getPoiseBuffer()[0];
    expect(packed & 0xff).toBe(150);
    expect((packed >>> 8) & 0xff).toBe(200);
  });
});

// ─── Terrain alignment ───────────────────────────────────────────────────────

describe('composeAlignedOrientation', () => {
  const up = new THREE.Vector3(0, 1, 0);

  it('is exactly the yaw rotation on flat ground, with no tilt arithmetic at all', () => {
    const out = new THREE.Quaternion();
    composeAlignedOrientation(out, 0.7, 10, -4, () => 3);
    // The exact yaw, so a mob on a floor does not pay for two quaternion
    // multiplies and does not drift a fraction of a degree per frame from repeated
    // normalise-and-round.
    const expected = new THREE.Quaternion().setFromAxisAngle(up, 0.7);
    expect(out.x).toBe(expected.x);
    expect(out.y).toBe(expected.y);
    expect(out.z).toBe(expected.z);
    expect(out.w).toBe(expected.w);
  });

  it('is the exact IDENTITY on flat ground with no yaw', () => {
    const out = new THREE.Quaternion();
    composeAlignedOrientation(out, 0, 10, -4, () => 3);
    expect(out.x).toBe(0);
    expect(out.y).toBe(0);
    expect(out.z).toBe(0);
    expect(out.w).toBe(1);
  });

  it('preserves the facing exactly when the ground is flat', () => {
    const out = new THREE.Quaternion();
    composeAlignedOrientation(out, 0.9, 0, 0, () => 0);
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(out);
    expect(forward.x).toBeCloseTo(Math.sin(0.9), 5);
    expect(forward.z).toBeCloseTo(Math.cos(0.9), 5);
  });

  it('tilts the body onto a slope', () => {
    const out = new THREE.Quaternion();
    // A ramp climbing along +x.
    composeAlignedOrientation(out, 0, 0, 0, (x) => x * 0.3);
    const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(out);
    expect(axis.x).toBeLessThan(0);
    expect(axis.y).toBeGreaterThan(0);
  });

  it('spins about the body up axis, not the world up axis', () => {
    const out = new THREE.Quaternion();
    const heightAt = (x: number) => x * 0.3;
    composeAlignedOrientation(out, 0, 0, 0, heightAt);
    composeAlignedOrientation(out, Math.PI / 2, 0, 0, heightAt);

    // With the tilt applied to a spun body, the up axis still leans downhill —
    // which is the whole reason for the composition order.
    const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(out);
    expect(axis.x).toBeLessThan(0);
    expect(axis.y).toBeGreaterThan(0);
  });

  it('clamps a cliff to the maximum tilt instead of laying the mob over', () => {
    const out = new THREE.Quaternion();
    composeAlignedOrientation(out, 0, 0, 0, () => 0);
    composeAlignedOrientation(out, 0, 0, 0, (x) => x * 50);

    const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(out);
    const tilt = Math.acos(Math.min(1, Math.max(-1, axis.y)));
    // 35 degrees, plus a rounding margin.
    expect(tilt).toBeLessThanOrEqual((35.5 * Math.PI) / 180);
  });

  it('falls back to pure yaw when the height function answers with NaN', () => {
    const out = new THREE.Quaternion();
    composeAlignedOrientation(out, 0.5, 0, 0, () => Number.NaN);
    const expected = new THREE.Quaternion().setFromAxisAngle(up, 0.5);
    expect(out.angleTo(expected)).toBeCloseTo(0, 6);
  });

  it('composes the lean INSIDE the alignment, and still applies it on flat ground', () => {
    const roll = 0.1;
    const out = new THREE.Quaternion();
    const flat = () => 0;
    composeAlignedOrientation(out, 0, 0, 0, flat, roll);

    const expected = new THREE.Quaternion()
      .setFromAxisAngle(up, 0)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll));
    expect(out.angleTo(expected)).toBeCloseTo(0, 6);

    // And on a slope the roll is still present rather than dropped by the tilt.
    const sloped = new THREE.Quaternion();
    composeAlignedOrientation(sloped, 0, 0, 0, (x) => x * 0.3, roll);
    expect(sloped.angleTo(expected)).toBeGreaterThan(0.05);
  });
});

// ─── Poise taxonomy ──────────────────────────────────────────────────────────

describe('poise taxonomy', () => {
  it('gives a brute far more budget than a husk, which is the point of the table', () => {
    const husk = poiseBudgetFor('husk');
    const brute = poiseBudgetFor('brute');
    expect(brute).toBeGreaterThan(husk * 2);
    // And a poot falls to a single heavy: two heavies is 68 against 24.
    expect(poiseBudgetFor('poot')).toBeLessThan(34);
  });

  it('refuses to stagger anything with no stance to break', () => {
    expect(poiseBudgetFor('flyingMask')).toBe(0);
    expect(isUnbreakable('flyingMask')).toBe(true);
    expect(isUnbreakable('husk')).toBe(false);
  });

  it('gives an unknown stance a generous budget, never zero', () => {
    // The guard against a content addition arriving without a stance: too much
    // poise is a temporary shrug, too little is an unkillable mob.
    expect(poiseBudgetFor('somethingNew')).toBeGreaterThan(0);
    expect(poiseBudgetFor(null)).toBeGreaterThan(0);
    expect(poiseBudgetFor(undefined)).toBeGreaterThan(0);
    expect(poiseBudgetFor('')).toBeGreaterThan(0);
  });

  it('drops a brute harder than a husk', () => {
    expect(poiseProfileFor('brute').breakTier).toBeGreaterThan(poiseProfileFor('husk').breakTier);
    expect(poiseProfileFor('brute').breakTier).toBe(FlinchTier.Knockdown);
  });

  it('uses numeric tier values that match the kernel enum', () => {
    // The taxonomy stores tiers as literals so the kernel stays a leaf module; this
    // is where a drift between the two would be caught.
    const profiles = poiseProfiles();
    for (const stance of Object.keys(profiles)) {
      expect(profiles[stance].breakTier).toBeGreaterThanOrEqual(0);
      expect(profiles[stance].breakTier).toBeLessThanOrEqual(FlinchTier.Knockdown);
    }
  });

  it('exposes a copy, so a caller cannot mutate the table', () => {
    const profiles = poiseProfiles();
    profiles.husk.maxPoise = 9999;
    expect(poiseBudgetFor('husk')).toBe(100);
  });
});

// ─── Lean bank ───────────────────────────────────────────────────────────────

describe('LeanBank', () => {
  /** Yaw that turns at `rate` rad/s, sampled at a fixed dt. */
  function turningYaw(rate: number, seconds: number, dt = 1 / 60): number[] {
    const frames = Math.round(seconds / dt);
    const out: number[] = [];
    for (let i = 0; i <= frames; i++) out.push(rate * dt * i);
    return out;
  }

  it('has no bank before it has seen two samples of a body', () => {
    const lean = new LeanBank();
    // One sample cannot yield a rate, so the body starts level rather than
    // inheriting whatever was in the slot before it.
    expect(lean.update('a', 1.2, 1 / 60)).toBe(0);
    expect(lean.bankOf('a')).toBe(0);
  });

  it('leans into a turn and settles at the ceiling, never past it', () => {
    const lean = new LeanBank();
    const yaw = turningYaw(4.5, 1);

    let bank = 0;
    for (let i = 0; i < yaw.length; i++) bank = lean.update('a', yaw[i], 1 / 60);

    expect(bank).toBeGreaterThan(MAX_LEAN_RADIANS * 0.7);
    expect(bank).toBeLessThanOrEqual(MAX_LEAN_RADIANS);
  });

  it('comes back to level when the turn stops', () => {
    const lean = new LeanBank();
    const yaw = turningYaw(4.5, 0.5);
    for (const y of yaw) lean.update('a', y, 1 / 60);

    // Yaw frozen, same spring, one second.
    for (let i = 0; i < 60; i++) lean.update('a', yaw[yaw.length - 1], 1 / 60);

    expect(Math.abs(lean.bankOf('a'))).toBeLessThan(MAX_LEAN_RADIANS * 0.2);
  });

  it('leans the other way for the opposite turn', () => {
    const left = new LeanBank();
    const right = new LeanBank();
    const l = turningYaw(4.5, 1);
    const r = turningYaw(-4.5, 1);
    let lb = 0;
    let rb = 0;
    for (let i = 0; i < l.length; i++) lb = left.update('a', l[i], 1 / 60);
    for (let i = 0; i < r.length; i++) rb = right.update('a', r[i], 1 / 60);

    expect(Math.sign(lb)).toBe(-Math.sign(rb));
  });

  it('flips the sign on request for a mesh that faces the other way', () => {
    const normal = new LeanBank();
    const inverted = new LeanBank({ invertSign: true });
    const yaw = turningYaw(4.5, 1);

    let a = 0;
    let b = 0;
    for (let i = 0; i < yaw.length; i++) {
      a = normal.update('a', yaw[i], 1 / 60);
      b = inverted.update('a', yaw[i], 1 / 60);
    }
    expect(b).toBeCloseTo(-a, 6);
  });

  it('does not slam to the ceiling on a teleport-sized yaw jump', () => {
    const lean = new LeanBank();
    lean.update('a', 0, 1 / 60);
    // A respawn or a corrected prediction arrives as a full π in one frame. Unwrapped
    // that reads as an enormous rate and pins the body at its lean limit.
    const bank = lean.update('a', Math.PI, 1 / 60);
    expect(bank).toBeLessThanOrEqual(MAX_LEAN_RADIANS);
  });

  it('holds its bank through a zero delta rather than resetting it', () => {
    const lean = new LeanBank();
    const yaw = turningYaw(4.5, 0.5);
    for (const y of yaw) lean.update('a', y, 1 / 60);
    const held = lean.bankOf('a');
    expect(lean.update('a', yaw[yaw.length - 1], 0)).toBe(held);
  });

  it('keeps bodies independent and forgets one on request', () => {
    const lean = new LeanBank();
    const yaw = turningYaw(4.5, 0.5);
    for (const y of yaw) {
      lean.update('a', y, 1 / 60);
      lean.update('b', 0, 1 / 60);
    }
    expect(lean.bankOf('b')).toBe(0);
    expect(lean.trackedCount).toBe(2);

    lean.forget('a');
    expect(lean.trackedCount).toBe(1);
    expect(lean.bankOf('a')).toBe(0);
  });

  it('exposes its keys so a caller can prune what it can no longer see', () => {
    const lean = new LeanBank();
    lean.update('a', 0, 1 / 60);
    lean.update('b', 0, 1 / 60);
    const keys = [...lean.keys()];
    expect(keys.sort()).toEqual(['a', 'b']);
  });

  it('leaves the aim direction untouched, which is the whole safety argument', () => {
    // The camera bank is a ROLL about the camera's own forward axis. That is not a
    // stylistic choice: the aim raycast is built from the camera through the centre
    // of the screen, so if the bank moved the forward axis the crosshair would stop
    // resolving to the world point the player is pointing at. With a roll it does
    // not — and this is that property, asserted rather than assumed.
    const forward = new THREE.Vector3(0, 0, -1);
    const base = new THREE.Euler(0.3, 1.1, 0, 'YXZ');

    for (const roll of [-MAX_LEAN_RADIANS, -0.05, 0.05, MAX_LEAN_RADIANS]) {
      const banked = new THREE.Euler(0.3, 1.1, roll, 'YXZ');
      const before = forward.clone().applyEuler(base);
      const after = forward.clone().applyEuler(banked);
      expect(after.angleTo(before)).toBeLessThan(1e-6);
    }
  });

  it('does move the horizon, or the bank would be invisible', () => {
    // The counterpart to the test above: aim invariance on its own would be
    // satisfied by a no-op. The UP vector has to actually tilt, or the player sees
    // nothing at all and the whole feature is invisible.
    const up = new THREE.Vector3(0, 1, 0);
    const level = up.clone().applyEuler(new THREE.Euler(0, 0, 0, 'YXZ'));
    const banked = up.clone().applyEuler(new THREE.Euler(0, 0, MAX_LEAN_RADIANS, 'YXZ'));
    expect(banked.angleTo(level)).toBeCloseTo(MAX_LEAN_RADIANS, 6);
  });
});

// ─── Shockwaves ──────────────────────────────────────────────────────────────

describe('ShockwaveRegistry', () => {
  function makeCamera(): THREE.PerspectiveCamera {
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    return camera;
  }

  beforeEach(() => {
    resetShockwaves();
  });

  it('starts empty and does nothing until triggered', () => {
    expect(activeShockwaveCount()).toBe(0);
    updateShockwaves(1 / 60);
    expect(activeShockwaveCount()).toBe(0);
  });

  it('projects a wave in front of the camera to a positive screen radius', () => {
    const camera = makeCamera();
    triggerShockwave(0, 0, 0, { radius: 2, maxRadius: 8, lifetime: 1 });

    const uniforms = createShockwaveUniforms();
    writeShockwaveUniforms(uniforms, camera);

    expect(uniforms.uShockwaveCount.value).toBe(1);
    const centers = uniforms.uShockwaves.value as Float32Array;
    // Dead ahead, so the centre of the screen.
    expect(centers[0]).toBeCloseTo(0.5, 3);
    expect(centers[1]).toBeCloseTo(0.5, 3);
    expect(centers[2]).toBeGreaterThan(0);
    expect(centers[3]).toBeGreaterThan(0);
  });

  it('scales the screen radius with the world radius', () => {
    const camera = makeCamera();
    triggerShockwave(0, 0, 0, { radius: 1, maxRadius: 2, lifetime: 10 });
    const uniforms = createShockwaveUniforms();
    writeShockwaveUniforms(uniforms, camera);
    const small = (uniforms.uShockwaves.value as Float32Array)[2];

    resetShockwaves();
    triggerShockwave(0, 0, 0, { radius: 10, maxRadius: 20, lifetime: 10 });
    writeShockwaveUniforms(uniforms, camera);
    const large = (uniforms.uShockwaves.value as Float32Array)[2];

    expect(large).toBeGreaterThan(small * 5);
  });

  it('skips a wave behind the camera rather than mirroring it across the screen', () => {
    const camera = makeCamera();
    triggerShockwave(0, 0, 40, { radius: 1, maxRadius: 2, lifetime: 10 });
    const uniforms = createShockwaveUniforms();
    writeShockwaveUniforms(uniforms, camera);
    // A negative clip w would divide to the opposite side of the viewport.
    expect(uniforms.uShockwaveCount.value).toBe(0);
  });

  it('packs the live waves into consecutive slots', () => {
    const camera = makeCamera();
    triggerShockwave(0, 0, 0, { lifetime: 10 });
    triggerShockwave(1, 0, 0, { lifetime: 10 });
    triggerShockwave(2, 0, 0, { lifetime: 10 });

    const uniforms = createShockwaveUniforms();
    writeShockwaveUniforms(uniforms, camera);
    expect(uniforms.uShockwaveCount.value).toBe(3);
  });

  it('expands the front over its lifetime and retires it at the end', () => {
    const camera = makeCamera();
    triggerShockwave(0, 0, 0, { radius: 1, maxRadius: 11, lifetime: 1 });
    const uniforms = createShockwaveUniforms();

    writeShockwaveUniforms(uniforms, camera);
    const start = (uniforms.uShockwaves.value as Float32Array)[2];

    updateShockwaves(0.5);
    writeShockwaveUniforms(uniforms, camera);
    const middle = (uniforms.uShockwaves.value as Float32Array)[2];
    expect(middle).toBeGreaterThan(start);
    // The envelope is decaying even as the radius grows.
    expect((uniforms.uShockwaves.value as Float32Array)[3]).toBeLessThan(1);

    updateShockwaves(0.5);
    expect(activeShockwaveCount()).toBe(0);
  });

  it('evicts rather than dropping, when the ring is full', () => {
    for (let i = 0; i < 8; i++) triggerShockwave(0, 0, i, { lifetime: 10 });
    expect(activeShockwaveCount()).toBe(8);

    expect(triggerShockwave(0, 0, 99, { lifetime: 10 })).toBeGreaterThanOrEqual(0);
    // Still eight: the ninth steals a slot instead of vanishing, because the
    // newest wave is the one the player is looking at.
    expect(activeShockwaveCount()).toBe(8);
    expect(getShockwaveDiagnostics().evicted).toBe(1);
  });

  it('refuses a non-finite trigger position', () => {
    expect(triggerShockwave(Number.NaN, 0, 0)).toBe(-1);
    expect(activeShockwaveCount()).toBe(0);
  });

  it('scales an explosion wave with its radius, and stays inside its own front', () => {
    const camera = makeCamera();
    const uniforms = createShockwaveUniforms();

    // One metre. Read the amplitude back out of the uniform the shader consumes,
    // rather than reaching into private state or comparing cumulative counters
    // across a reset — both of which compare the wrong numbers.
    triggerExplosionShockwave(0, 0, 0, 1);
    writeShockwaveUniforms(uniforms, camera);
    const smallParams = (uniforms.uShockwaveParams.value as Float32Array)[1];
    const smallRadius = (uniforms.uShockwaves.value as Float32Array)[2];

    resetShockwaves();
    triggerExplosionShockwave(0, 0, 0, 12);
    writeShockwaveUniforms(uniforms, camera);
    const largeParams = (uniforms.uShockwaveParams.value as Float32Array)[1];
    const largeRadius = (uniforms.uShockwaves.value as Float32Array)[2];

    // A bigger blast displaces the image further…
    expect(largeParams).toBeGreaterThan(smallParams);
    // …but never as far as its own radius, or the wave would fold the image back
    // over itself.
    expect(largeParams).toBeLessThan(largeRadius);
    expect(smallParams).toBeLessThan(smallRadius);
  });
});