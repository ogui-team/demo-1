// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * Combat-feel layer: determinism and contract tests.
 *
 * These are the tests the layer exists to make possible. Camera shake, hit
 * freeze and pitch jitter are the kind of effect that is normally only ever
 * verified by looking at the screen, which means "it feels wrong" is the only
 * bug report available and there is no way to tell a regression from a bad
 * frame. Every property asserted here is a property the code claims: pure
 * functions of their inputs, allocation-free per frame, and integrated by a
 * fixed dt rather than a clock.
 *
 * Nothing here imports three.js, touches the DOM, or needs a renderer. The
 * camera-facing systems take an adapter through their constructor precisely so
 * they can be tested against a recorder instead of a real camera.
 */

import { describe, it, expect } from 'vitest';

import { ImpactBus } from '@engine/2-systems/gameplay/systems/feel/ImpactBus';
import { ImpactKind, ticksForImpactKind } from '@engine/2-systems/gameplay/systems/feel/ImpactEvent';
import { hash32, hash32Pair, hashString, PerlinNoise } from '@engine/2-systems/gameplay/systems/feel/Deterministic';
import { HitstopStorage, MAX_HITSTOP_TICKS } from '@engine/1-kernel/core/kernel/HitstopStorage';
import { stepSpring1, stepSpring3, SpringFollow3, CRITICAL, settleTime } from '@engine/2-systems/gameplay/systems/feel/SpringDamper';
import { TraumaShake, TRAUMA_POSITION_CHANNEL, TRAUMA_ROTATION_CHANNEL } from '@engine/2-systems/gameplay/systems/feel/TraumaShake';import { FovImpulse, DEFAULT_FOV_IMPULSE_CONFIG } from '@engine/2-systems/gameplay/systems/feel/FovImpulse';
import { FeelCoordinator, FEEL_FIXED_STEP, MAX_FRAME_DT, SHAKE_BONUS_PER_EXTRA_TARGET } from '@engine/2-systems/gameplay/systems/feel/FeelCoordinator';
import { WeaponTrailBuffer } from '@engine/2-systems/gameplay/systems/feel/WeaponTrail';
import { HitFlash, hitFlashEnvelope } from '@engine/2-systems/gameplay/systems/feel/HitFlash';

// ─── Test doubles ─────────────────────────────────────────────────────────────

/**
 * Records what a camera-facing system writes, so the assertions can be about
 * VALUES instead of about pixels. Typed as `any` on purpose: the real
 * `CameraStateAdapter` drags three.js in, and the point of the constructor
 * port is that the feel systems do not need it.
 */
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

const fakeAdapter = () => new RecordingAdapter() as any;

// ─── Deterministic primitives ────────────────────────────────────────────────

describe('Deterministic hash', () => {
  it('is stable for the same input', () => {
    expect(hash32(12345)).toBe(hash32(12345));
    expect(hash32Pair(7, 11)).toBe(hash32Pair(7, 11));
    expect(hashString('entity_42')).toBe(hashString('entity_42'));
  });

  it('stays inside 32-bit unsigned range', () => {
    for (let i = 0; i < 500; i++) {
      const h = hash32Pair(i, i * 3);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(0xffffffff);
      expect(Number.isInteger(h)).toBe(true);
    }
  });

  it('actually spreads values instead of colliding', () => {
    // A hash that returned a constant would pass every determinism assertion
    // above, so it needs one test that would fail.
    const seen = new Set<number>();
    for (let i = 0; i < 1000; i++) seen.add(hash32Pair(i, 0));
    expect(seen.size).toBeGreaterThan(990);
  });

  it('differs for adjacent inputs', () => {
    expect(hash32Pair(1, 0)).not.toBe(hash32Pair(2, 0));
  });
});

describe('PerlinNoise', () => {
  it('is deterministic for a given seed', () => {
    const a = new PerlinNoise(0x5eed);
    const b = new PerlinNoise(0x5eed);
    for (let i = 0; i < 100; i++) {
      const x = i * 0.37;
      expect(a.noise3(x, x * 0.5, x * 0.25)).toBe(b.noise3(x, x * 0.5, x * 0.25));
    }
  });

  it('produces different fields for different seeds', () => {
    const a = new PerlinNoise(1);
    const b = new PerlinNoise(2);
    let differences = 0;
    for (let i = 0; i < 50; i++) {
      if (a.noise3(i * 0.31, 0, 0) !== b.noise3(i * 0.31, 0, 0)) differences++;
    }
    expect(differences).toBeGreaterThan(40);
  });

  it('stays inside a bounded range', () => {
    const n = new PerlinNoise(0x5eed);
    for (let i = 0; i < 2000; i++) {
      const v = n.noise3(i * 0.13, i * 0.29, i * 0.07);
      expect(v).toBeGreaterThanOrEqual(-1.0001);
      expect(v).toBeLessThanOrEqual(1.0001);
    }
  });

  it('fbm3 is bounded and deterministic', () => {
    const n = new PerlinNoise(7);
    for (let i = 0; i < 500; i++) {
      const v = n.fbm3(i * 0.11, i * 0.17, i * 0.23, 2);
      expect(v).toBeGreaterThanOrEqual(-1.0001);
      expect(v).toBeLessThanOrEqual(1.0001);
    }
  });

  it('returns exactly 0 at integer lattice points', () => {
    // Gradient noise interpolates to zero at the lattice, which is what keeps
    // the shake from having a constant bias in one direction.
    const n = new PerlinNoise(0x5eed);
    expect(n.noise3(3, 4, 5)).toBeCloseTo(0, 10);
  });
});

// ─── Impact bus ──────────────────────────────────────────────────────────────

function publishLight(bus: ImpactBus, tick: number, targetId: string): void {
  bus.setTick(tick);
  bus.publish(ImpactKind.Light, 'attacker', targetId, 'axe', 0, 0, 0, 1, 0, 1, 10, false, false);
}

describe('ImpactBus', () => {
  it('delivers impacts in publish order', () => {
    const bus = new ImpactBus(16);
    publishLight(bus, 1, 'a');
    publishLight(bus, 1, 'b');
    publishLight(bus, 1, 'c');

    const seen: string[] = [];
    bus.drain((impact) => { seen.push(impact.targetId); });

    expect(seen).toEqual(['a', 'b', 'c']);
  });

  it('stamps the tick it was given, not a clock', () => {
    const bus = new ImpactBus(8);
    bus.setTick(4242);
    bus.publish(ImpactKind.Crit, 'a', 't', 'w', 0, 0, 0, 0, 0, 0, 50, true, false);
    let tick = -1;
    bus.drain((impact) => { tick = impact.tick; });
    expect(tick).toBe(4242);
  });

  it('clears the queue after drain', () => {
    const bus = new ImpactBus(8);
    publishLight(bus, 1, 'a');
    let calls = 0;
    bus.drain(() => { calls++; });
    bus.drain(() => { calls++; });
    expect(calls).toBe(1);
    expect(bus.pendingCount).toBe(0);
  });

  it('overwrites the OLDEST impact on overflow, and counts the loss', () => {
    const bus = new ImpactBus(3);
    publishLight(bus, 1, 'a');
    publishLight(bus, 1, 'b');
    publishLight(bus, 1, 'c');
    publishLight(bus, 1, 'd');

    expect(bus.pendingCount).toBe(3);
    expect(bus.droppedCount).toBe(1);

    const seen: string[] = [];
    bus.drain((impact) => { seen.push(impact.targetId); });
    expect(seen).toEqual(['b', 'c', 'd']);
  });

  it('assigns strictly increasing sequence numbers', () => {
    const bus = new ImpactBus(8);
    publishLight(bus, 1, 'a');
    publishLight(bus, 1, 'b');
    const seqs: number[] = [];
    bus.drain((impact) => { seqs.push(impact.sequence); });
    expect(seqs[1]).toBeGreaterThan(seqs[0]);
  });

  it('does not visit a listener when nothing is pending', () => {
    const bus = new ImpactBus(8);
    let calls = 0;
    bus.drain(() => { calls++; });
    expect(calls).toBe(0);
  });
});

// ─── Hitstop ─────────────────────────────────────────────────────────────────

describe('ticksForImpactKind', () => {
  it('maps the heavy tiers into the spec 3..6 frame window', () => {
    expect(ticksForImpactKind(ImpactKind.Heavy)).toBeGreaterThanOrEqual(3);
    expect(ticksForImpactKind(ImpactKind.Crit)).toBeGreaterThan(ticksForImpactKind(ImpactKind.Heavy));
    expect(ticksForImpactKind(ImpactKind.Finisher)).toBeLessThanOrEqual(6);
  });

  it('does not freeze on light hits', () => {
    expect(ticksForImpactKind(ImpactKind.Light)).toBe(0);
  });
});

describe('HitstopStorage', () => {
  it('freezes for exactly the requested number of ticks', () => {
    const s = new HitstopStorage(8);
    s.setActiveCount(8);
    s.requestFreeze(0, 3);
    expect(s.isFrozen(0)).toBe(true);
    expect(s.tick()).toBe(1);
    expect(s.remainingTicks(0)).toBe(2);
    s.tick();
    s.tick();
    expect(s.isFrozen(0)).toBe(false);
    expect(s.tick()).toBe(0);
  });

  it('takes the MAX of overlapping requests, never the sum', () => {
    // Summing is the failure mode: a crowd of chip hits would stun-lock the
    // whole screen for seconds.
    const s = new HitstopStorage(8);
    s.setActiveCount(8);
    s.requestFreeze(0, 3);
    s.requestFreeze(0, 1);
    s.requestFreeze(0, 2);
    expect(s.remainingTicks(0)).toBe(3);
  });

  it('clamps at MAX_HITSTOP_TICKS and records the saturation', () => {
    const s = new HitstopStorage(8);
    s.setActiveCount(8);
    s.requestFreeze(0, 500);
    expect(s.remainingTicks(0)).toBe(MAX_HITSTOP_TICKS);
    expect(s.saturationCount).toBe(1);
  });

  it('freezes only the entities that were hit', () => {
    const s = new HitstopStorage(8);
    s.setActiveCount(8);
    s.requestFreeze(2, 3);
    expect(s.isFrozen(2)).toBe(true);
    expect(s.isFrozen(3)).toBe(false);
    expect(s.frozenEntityCount).toBe(1);
  });

  it('ignores out-of-range and non-positive requests', () => {
    const s = new HitstopStorage(4);
    s.setActiveCount(4);
    s.requestFreeze(-1, 3);
    s.requestFreeze(99, 3);
    s.requestFreeze(0, 0);
    s.requestFreeze(0, -5);
    expect(s.frozenEntityCount).toBe(0);
  });

  it('rejects a non-positive capacity', () => {
    expect(() => new HitstopStorage(0)).toThrow();
    expect(() => new HitstopStorage(1.5)).toThrow();
  });

  it('only ticks the active range', () => {
    const s = new HitstopStorage(8);
    s.setActiveCount(2);
    s.requestFreeze(5, 3);
    expect(s.tick()).toBe(0);
    expect(s.isFrozen(5)).toBe(true);
  });

  /**
   * The regression this whole storage exists to prevent: a buffer that is not
   * swapped on destroy hands its state to whichever entity slides into the
   * vacated dense slot. The kernel calls this as `swapDense(movedFromDense,
   * vacatedDense)` — the state MOVES from `from` INTO `to`.
   */
  it('moves freeze state with its owner on swapDense', () => {
    const s = new HitstopStorage(8);
    s.setActiveCount(8);
    s.requestFreeze(7, 4);

    // Entity 3 dies and the entity in slot 7 slides down into the vacated 3.
    s.swapDense(7, 3);
    expect(s.remainingTicks(3)).toBe(4);
    expect(s.remainingTicks(7)).toBe(0);
  });

  it('clears the vacated row so the next spawn does not inherit the freeze', () => {
    // `PositionStorage.swapDense` intentionally leaves the source row dirty,
    // on the grounds that every writer overwrites it before it is read. That
    // does not hold for this buffer: `tick()` reads every active row once per
    // tick before anything writes it.
    const s = new HitstopStorage(8);
    s.setActiveCount(8);
    s.requestFreeze(7, 4);
    s.swapDense(7, 3);
    expect(s.remainingTicks(7)).toBe(0);
  });

  it('clears the tail when the last dense index is destroyed without a swap', () => {
    // `SimulationKernel.destroyEntity` early-returns when the destroyed entity
    // held the last dense index — no swap runs, so nothing else would ever
    // clear that row. The next spawn reuses the slot.
    const s = new HitstopStorage(8);
    s.setActiveCount(8);
    s.requestFreeze(7, 4);

    s.setActiveCount(7);
    expect(s.remainingTicks(7)).toBe(0);
    expect(s.frozenEntityCount).toBe(0);
  });

  it('ignores invalid swap arguments', () => {
    const s = new HitstopStorage(4);
    s.setActiveCount(4);
    s.requestFreeze(1, 3);
    s.swapDense(1, 1);
    s.swapDense(-1, 0);
    s.swapDense(0, 99);
    s.swapDense(1.5, 0);
    expect(s.remainingTicks(1)).toBe(3);
  });

  it('increments the generation per accepted freeze only', () => {
    const s = new HitstopStorage(4);
    s.setActiveCount(4);
    s.requestFreeze(0, 3);
    const first = s.generation(0);
    s.requestFreeze(0, 1);
    expect(s.generation(0)).toBe(first);
    s.requestFreeze(0, 5);
    expect(s.generation(0)).toBeGreaterThan(first);
  });
});

// ─── Spring ──────────────────────────────────────────────────────────────────

describe('stepSpring1', () => {
  const out = { x: 0, v: 0 };

  it('does not overshoot the target when critically damped', () => {
    // The spec labels the reference solver "critically damped" and then hands
    // it arbitrary damping. At zeta = 1 it must approach the target from one
    // side only; this is the assertion that pins that meaning down.
    let x = 0;
    let v = 0;
    let maxX = -Infinity;
    for (let i = 0; i < 600; i++) {
      stepSpring1(x, v, 10, CRITICAL, 12, 1 / 60, out);
      x = out.x;
      v = out.v;
      maxX = Math.max(maxX, x);
    }
    expect(maxX).toBeLessThanOrEqual(10.000001);
    expect(x).toBeCloseTo(10, 3);
  });

  it('DOES overshoot when underdamped, which is the distinction that matters', () => {
    let x = 0;
    let v = 0;
    let maxX = -Infinity;
    for (let i = 0; i < 600; i++) {
      stepSpring1(x, v, 10, 0.3, 12, 1 / 60, out);
      x = out.x;
      v = out.v;
      maxX = Math.max(maxX, x);
    }
    expect(maxX).toBeGreaterThan(10);
  });

  it('stays stable at a dt that would make explicit Euler explode', () => {
    let x = 0;
    let v = 0;
    for (let i = 0; i < 200; i++) {
      stepSpring1(x, v, 1, CRITICAL, 30, 0.5, out);
      x = out.x;
      v = out.v;
      expect(Number.isFinite(x)).toBe(true);
      expect(Math.abs(x)).toBeLessThan(1000);
    }
  });

  it('converges within the reported settle time', () => {
    const omega = 14;
    const seconds = settleTime(CRITICAL, omega, 0.01);
    let x = 0;
    let v = 0;
    const steps = Math.ceil(seconds * 60);
    for (let i = 0; i < steps; i++) {
      stepSpring1(x, v, 1, CRITICAL, omega, 1 / 60, out);
      x = out.x;
      v = out.v;
    }
    expect(Math.abs(x - 1)).toBeLessThan(0.02);
  });
});

describe('stepSpring3', () => {
  it('moves all three axes independently', () => {
    const state = new Float32Array([0, 0, 0]);
    const vel = new Float32Array(3);
    const target = new Float32Array([1, 2, 3]);
    for (let i = 0; i < 600; i++) stepSpring3(state, vel, target, CRITICAL, 12, 1 / 60);
    expect(state[0]).toBeCloseTo(1, 3);
    expect(state[1]).toBeCloseTo(2, 3);
    expect(state[2]).toBeCloseTo(3, 3);
  });
});

describe('SpringFollow3', () => {
  it('converges on a static target', () => {
    const s = new SpringFollow3({ x: 0, y: 0, z: 0 });
    s.setTarget(5, 0, 0);
    for (let i = 0; i < 600; i++) s.update(1 / 60, 0, 0, 0);
    expect(s.x).toBeCloseTo(5, 2);
  });

  it('cancels the spring lag instead of adding a constant offset', () => {
    // A constant look-ahead is the trap here: it over-corrects above a
    // threshold speed and leaves the camera FURTHER behind than a spring with
    // no anticipation at all. The lead has to equal the lag it compensates.
    const leading = new SpringFollow3({ x: 0, y: 0, z: 0 }, 14, CRITICAL, 1.2);
    const plain = new SpringFollow3({ x: 0, y: 0, z: 0 }, 14, CRITICAL, 0);
    leading.snapTo(0, 0, 0);
    plain.snapTo(0, 0, 0);

    for (let i = 0; i < 300; i++) {
      const x = i * 0.05;
      leading.setTarget(x, 0, 0);
      plain.setTarget(x, 0, 0);
      leading.update(1 / 60, 3, 0, 0);
      plain.update(1 / 60, 3, 0, 0);
    }

    const leadError = Math.abs(leading.x - leading.target[0]);
    const plainError = Math.abs(plain.x - plain.target[0]);

    // The un-anticipated spring lags by 2*v/omega ≈ 0.43 m. A correct lead
    // removes essentially all of it; a saturated constant would have made this
    // roughly 0.77 m — worse than nothing.
    expect(plainError).toBeGreaterThan(0.3);
    expect(leadError).toBeLessThan(plainError * 0.2);
  });

  it('drops the lead to zero when the target stops', () => {
    const s = new SpringFollow3({ x: 0, y: 0, z: 0 }, 14, CRITICAL, 1.2);
    for (let i = 0; i < 200; i++) {
      s.setTarget(i * 0.05, 0, 0);
      s.update(1 / 60, 3, 0, 0);
    }
    const moving = s.targetVelocity[0];
    expect(moving).toBeGreaterThan(2.5);

    for (let i = 0; i < 300; i++) {
      s.setTarget(10, 0, 0);
      s.update(1 / 60, 0, 0, 0);
    }
    expect(s.targetVelocity[0]).toBeLessThan(0.05);
    expect(s.x).toBeCloseTo(10, 2);
  });

  it('still caps the lead when the target is faster than the cap allows', () => {
    // 60 m/s would predict a 8.6 m lead; the cap must hold it at 1.2 m, which
    // degrades to partial anticipation rather than to a runaway offset.
    const s = new SpringFollow3({ x: 0, y: 0, z: 0 }, 14, CRITICAL, 1.2);
    s.snapTo(0, 0, 0);
    for (let i = 0; i < 300; i++) {
      s.setTarget(i * 1.0, 0, 0);
      s.update(1 / 60, 60, 0, 0);
    }
    expect(s.targetVelocity[0]).toBeGreaterThan(50);
    // Still converges, just not perfectly — the cap is doing the bounding.
    expect(s.x).toBeGreaterThan(0);
  });

  it('retracts the lead immediately on a direction reversal', () => {
    const s = new SpringFollow3({ x: 0, y: 0, z: 0 }, 14, CRITICAL, 1.2);
    for (let i = 0; i < 120; i++) {
      s.setTarget(10, 0, 0);
      s.update(1 / 60, 8, 0, 0);
    }
    const before = s.x;
    // Velocity flips sign. The look-ahead term must flip with it on the very
    // next step, not after the camera body has caught up.
    s.update(1 / 60, -8, 0, 0, 1);
    expect(s.targetVelocity[0]).toBeLessThan(0);
    expect(s.x).toBeGreaterThan(before - 0.5);
  });

  it('snapTo leaves no residual velocity', () => {
    const s = new SpringFollow3({ x: 0, y: 0, z: 0 });
    for (let i = 0; i < 60; i++) s.update(1 / 60, 5, 0, 0);
    s.snapTo(1, 2, 3);
    expect(s.x).toBe(1);
    expect(s.speed).toBe(0);
  });
});

// ─── Trauma shake ────────────────────────────────────────────────────────────

describe('TraumaShake', () => {
  it('is deterministic for the same impact sequence', () => {
    const run = () => {
      const adapter = fakeAdapter();
      const shake = new TraumaShake({}, adapter);
      shake.onImpactMagnitude(0.8);
      for (let i = 0; i < 20; i++) shake.update(1 / 60);
      return adapter.rotations.get(TRAUMA_ROTATION_CHANNEL);
    };
    expect(run()).toEqual(run());
  });

  it('accumulates trauma but clamps at 1', () => {
    const shake = new TraumaShake({}, fakeAdapter());
    for (let i = 0; i < 50; i++) shake.onImpactMagnitude(0.9);
    expect(shake.traumaLevel).toBeLessThanOrEqual(1);
    expect(shake.traumaLevel).toBeGreaterThan(0.9);
  });

  it('applies trauma SQUARED, so light hits are disproportionately subtle', () => {
    const adapter = fakeAdapter();
    const shake = new TraumaShake({}, adapter);
    shake.onImpactMagnitude(0.2);
    shake.update(1 / 60);
    const lightRoll = Math.abs((adapter.rotations.get(TRAUMA_ROTATION_CHANNEL)?.z) ?? 0);
    expect(lightRoll).toBeGreaterThan(0);

    const heavyAdapter = fakeAdapter();
    const heavy = new TraumaShake({}, heavyAdapter);
    heavy.onImpactMagnitude(1.0);
    heavy.update(1 / 60);
    const heavyRoll = Math.abs((heavyAdapter.rotations.get(TRAUMA_ROTATION_CHANNEL)?.z) ?? 0);

    // Five times the trauma must produce markedly more than five times the
    // motion, because the response is quadratic.
    expect(heavyRoll).toBeGreaterThan(lightRoll * 5);
  });

  it('keeps roll under the 1.5 degree cap at full trauma', () => {
    const adapter = fakeAdapter();
    const shake = new TraumaShake({}, adapter);
    shake.onImpactMagnitude(1);
    let peak = 0;
    for (let i = 0; i < 30; i++) {
      shake.update(1 / 60);
      peak = Math.max(peak, Math.abs(adapter.rotations.get(TRAUMA_ROTATION_CHANNEL)?.z ?? 0));
    }
    expect(peak).toBeLessThanOrEqual(1.5 * Math.PI / 180 + 1e-6);
  });

  it('puts more perceptual energy into roll than into translation', () => {
    // Metres and radians are not comparable, so a raw magnitude comparison is
    // meaningless — and it is exactly why the raw GAINS are not in an 80/20
    // ratio even though the perceptual weight is. What makes roll dominant is
    // that 1.5 degrees reads at any range, while 6 mm of camera translation
    // does not. So both are converted to the one unit the eye actually receives:
    // angular displacement at a reference combat distance.
    //
    // Compared as RMS over a window rather than as single peaks: the spec talks
    // about where the FORCE goes, which is an energy question, and single-sample
    // noise peaks are too sparse to compare reliably.
    const REFERENCE_DISTANCE = 5; // metres
    const adapter = fakeAdapter();
    const shake = new TraumaShake({}, adapter);

    let rollEnergy = 0;
    let posEnergy = 0;
    let samples = 0;

    for (let i = 0; i < 120; i++) {
      // Re-trigger so trauma does not decay to nothing and the window samples
      // the shake across its full dynamic range.
      if (i % 20 === 0) shake.onImpactMagnitude(0.8);
      shake.update(1 / 60);

      const roll = adapter.rotations.get(TRAUMA_ROTATION_CHANNEL)?.z ?? 0;
      const p = adapter.positions.get(TRAUMA_POSITION_CHANNEL);
      const metres = Math.max(Math.abs(p?.x ?? 0), Math.abs(p?.y ?? 0));
      const angular = Math.atan(metres / REFERENCE_DISTANCE);

      rollEnergy += roll * roll;
      posEnergy += angular * angular;
      samples++;
    }

    const rmsRoll = Math.sqrt(rollEnergy / samples);
    const rmsPos = Math.sqrt(posEnergy / samples);
    expect(rmsRoll).toBeGreaterThan(rmsPos);
  });

  it('decays to zero and releases both channels', () => {
    const adapter = fakeAdapter();
    const shake = new TraumaShake({}, adapter);
    shake.onImpactMagnitude(1);
    shake.update(1 / 60);
    expect(adapter.positions.has(TRAUMA_POSITION_CHANNEL)).toBe(true);

    for (let i = 0; i < 300; i++) shake.update(1 / 60);
    expect(shake.traumaLevel).toBe(0);
    expect(shake.isActive).toBe(false);
    expect(adapter.positions.has(TRAUMA_POSITION_CHANNEL)).toBe(false);
    expect(adapter.rotations.has(TRAUMA_ROTATION_CHANNEL)).toBe(false);
  });

  it('ignores zero, negative and non-finite magnitudes', () => {
    const shake = new TraumaShake({}, fakeAdapter());
    shake.onImpactMagnitude(0);
    shake.onImpactMagnitude(-1);
    shake.onImpactMagnitude(NaN);
    expect(shake.traumaLevel).toBe(0);
  });

  it('releases channels on destroy', () => {
    const adapter = fakeAdapter();
    const shake = new TraumaShake({}, adapter);
    shake.onImpactMagnitude(1);
    shake.update(1 / 60);
    shake.destroy();
    expect(adapter.positions.has(TRAUMA_POSITION_CHANNEL)).toBe(false);
    expect(adapter.rotations.has(TRAUMA_ROTATION_CHANNEL)).toBe(false);
  });

  it('writes nothing while disabled', () => {
    const adapter = fakeAdapter();
    const shake = new TraumaShake({}, adapter);
    shake.setEnabled(false);
    shake.onImpactMagnitude(1);
    shake.update(1 / 60);
    expect(shake.traumaLevel).toBe(0);
    expect(adapter.positions.has(TRAUMA_POSITION_CHANNEL)).toBe(false);
  });
});

// ─── FOV impulse ─────────────────────────────────────────────────────────────

describe('FovImpulse', () => {
  const target = {
    playerX: 0, playerY: 0, playerZ: 0,
    targetX: 10, targetY: 0, targetZ: 0,
  };

  it('places the focus point 35% along player → target', () => {
    const impulse = new FovImpulse({}, fakeAdapter());
    const out = { x: 0, y: 0, z: 0 };
    impulse.computeFocusPoint(target, out);
    expect(out.x).toBeCloseTo(10 * DEFAULT_FOV_IMPULSE_CONFIG.focusFraction, 6);
  });

  it('tightens the FOV on trigger and returns it to zero', () => {
    const adapter = fakeAdapter();
    const impulse = new FovImpulse({}, adapter);
    impulse.trigger(target, 1);
    impulse.update(1 / 60);
    const firstFov = [...adapter.fovs.values()][0];
    expect(firstFov).toBeLessThan(0);

    for (let i = 0; i < 600; i++) impulse.update(1 / 60);
    expect(impulse.currentFovOffset).toBe(0);
    expect(impulse.isActive).toBe(false);
    expect(adapter.fovs.size).toBe(0);
  });

  it('scales with intensity but never inverts past the clamp', () => {
    const weak = new FovImpulse({}, fakeAdapter());
    weak.trigger(target, 0.2);
    weak.update(1 / 60);

    const wild = new FovImpulse({}, fakeAdapter());
    wild.trigger(target, 999);
    wild.update(1 / 60);

    expect(Math.abs(wild.currentFovOffset)).toBeGreaterThan(Math.abs(weak.currentFovOffset));
    expect(Math.abs(wild.currentFovOffset)).toBeLessThanOrEqual(
      DEFAULT_FOV_IMPULSE_CONFIG.fovDegrees + 1e-6,
    );
  });

  it('never pushes the focus offset past the metre cap', () => {
    const adapter = fakeAdapter();
    const impulse = new FovImpulse({}, adapter);
    impulse.trigger(target, 1);
    for (let i = 0; i < 10; i++) {
      impulse.update(1 / 60);
      const p = [...adapter.positions.values()][0];
      if (p) {
        expect(Math.abs(p.x)).toBeLessThanOrEqual(DEFAULT_FOV_IMPULSE_CONFIG.maxFocusMetres + 1e-6);
        expect(Math.abs(p.z)).toBeLessThanOrEqual(DEFAULT_FOV_IMPULSE_CONFIG.maxFocusMetres + 1e-6);
      }
    }
  });

  it('is a no-op when disabled', () => {
    const adapter = fakeAdapter();
    const impulse = new FovImpulse({}, adapter);
    impulse.setEnabled(false);
    impulse.trigger(target, 1);
    impulse.update(1 / 60);
    expect(impulse.isActive).toBe(false);
  });
});

// ─── Coordinator ─────────────────────────────────────────────────────────────

describe('FeelCoordinator.classify', () => {
  it('ranks a kill above a crit above a heavy hit', () => {
    const kill = FeelCoordinator.classify(10, true, true);
    const crit = FeelCoordinator.classify(10, true, false);
    const heavy = FeelCoordinator.classify(80, false, false);
    const light = FeelCoordinator.classify(5, false, false);
    expect(kill).toBeGreaterThan(crit);
    expect(crit).toBeGreaterThan(heavy);
    expect(heavy).toBeGreaterThan(light);
  });

  it('treats a small crit as a crit, not as chip damage', () => {
    expect(FeelCoordinator.classify(1, true, false)).toBe(ImpactKind.Crit);
  });
});

describe('FeelCoordinator', () => {
  function makeCoordinator() {
    const adapter = fakeAdapter();
    const hitstop = new HitstopStorage(16);
    hitstop.setActiveCount(16);
    const coordinator = new FeelCoordinator({
      hitstop,
      cameraAdapter: adapter,
      // Attacker 0, target 1; anything else is not resident.
      resolveDenseIndex: (id) => (id === 'player' ? 0 : id === 'mob' ? 1 : -1),
    });
    return { coordinator, hitstop, adapter };
  }

  it('freezes both attacker and target on a crit', () => {
    const { coordinator, hitstop } = makeCoordinator();
    coordinator.publishImpact(
      ImpactKind.Crit, 'player', 'mob', 'axe',
      0, 0, 0, 1, 0, 1, 80, true, false,
    );
    coordinator.update(1 / 60);
    expect(hitstop.isFrozen(0)).toBe(true);
    expect(hitstop.isFrozen(1)).toBe(true);
  });

  it('does not freeze on a light hit', () => {
    const { coordinator, hitstop } = makeCoordinator();
    coordinator.publishImpact(
      ImpactKind.Light, 'player', 'mob', 'dagger',
      0, 0, 0, 1, 0, 1, 4, false, false,
    );
    coordinator.update(1 / 60);
    expect(hitstop.frozenEntityCount).toBe(0);
  });

  it('counts hits it could not resolve instead of silently skipping them', () => {
    const coordinator = new FeelCoordinator({
      hitstop: new HitstopStorage(8),
      cameraAdapter: fakeAdapter(),
      resolveDenseIndex: () => -1,
    });
    coordinator.publishImpact(
      ImpactKind.Crit, 'ghost', 'ghost2', 'axe',
      0, 0, 0, 1, 0, 1, 80, true, false,
    );
    coordinator.update(1 / 60);
    expect(coordinator.unresolvedFreezeCount).toBe(2);
  });

  /**
   * The shotgun regression. A spread weapon fires many pellets, each its own
   * `applyDamage` call and therefore its own impact. Adding trauma per impact
   * made one trigger pull slam the model to its ceiling.
   */
  it('does not accumulate shake per pellet', () => {
    const singleC = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    const spreadC = new FeelCoordinator({ cameraAdapter: fakeAdapter() });

    singleC.publishImpact(ImpactKind.Heavy, 'player', 'mob', 'pistol', 0, 0, 0, 2, 0, 0, 12, false, false);
    for (let i = 0; i < 12; i++) {
      spreadC.publishImpact(ImpactKind.Heavy, 'player', 'mob', 'shotgun', 0, 0, 0, 2, 0, 0, 12, false, false);
    }

    singleC.update(1 / 60);
    spreadC.update(1 / 60);

    // Twelve pellets into ONE mob are one action, so this must equal a
    // single hit of the same per-pellet damage — not twelve times it.
    expect(spreadC.traumaShake.traumaLevel).toBeCloseTo(singleC.traumaShake.traumaLevel, 6);
  });

  it('takes the PEAK impact of the tick, not the sum', () => {
    const c = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    c.publishImpact(ImpactKind.Light, 'player', 'a', 'w', 0, 0, 0, 1, 0, 0, 4, false, false);
    c.publishImpact(ImpactKind.Finisher, 'player', 'b', 'w', 0, 0, 0, 1, 0, 0, 400, true, true);
    c.publishImpact(ImpactKind.Light, 'player', 'c', 'w', 0, 0, 0, 1, 0, 0, 4, false, false);
    c.update(1 / 60);

    // Gain-independent: the same finisher alone must shake (nearly) the same as the finisher
    // buried in two chip hits. A summing model would read ~3x the lone hit; the peak model
    // reads the lone hit plus the small capped multi-target bonus — never the sum.
    //
    // The 1.5x bound is arithmetic, not feel: peak gives exactly the target bonus
    // (1 + 2×0.08 = 1.16x the lone hit), while summing the three magnitudes gives
    // (0.26 + 1 + 0.26) × 1.16 / 1 ≈ 1.76x. A summing regression lands at 1.76 and
    // fails the 1.5 ceiling; the peak model lands at 1.16 and passes it.
    //
    // (Deliberately not asserted against `magnitudeForDamage(400) * 0.85`: that pins the
    // absolute trauma gain, which is a feel tuning, not the peak-not-sum property. The gain
    // lives in `DEFAULT_TRAUMA_CONFIG` and is eyeballed, not tested here.)
    const lone = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    lone.publishImpact(ImpactKind.Finisher, 'player', 'b', 'w', 0, 0, 0, 1, 0, 0, 400, true, true);
    lone.update(1 / 60);

    expect(c.traumaShake.traumaLevel).toBeGreaterThan(lone.traumaShake.traumaLevel);
    expect(c.traumaShake.traumaLevel).toBeLessThan(lone.traumaShake.traumaLevel * 1.5);
    expect(c.traumaShake.traumaLevel).toBeLessThanOrEqual(1);
  });

  it('rewards hitting several targets, but only a little and only up to a cap', () => {
    const traumaFor = (targets: number) => {
      const c = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
      for (let i = 0; i < targets; i++) {
        c.publishImpact(ImpactKind.Heavy, 'player', `mob${i}`, 'w', 0, 0, 0, 2, 0, 0, 12, false, false);
      }
      c.update(1 / 60);
      return c.traumaShake.traumaLevel;
    };
    const one = traumaFor(1);
    const three = traumaFor(3);
    const many = traumaFor(12);

    expect(three).toBeGreaterThan(one);
    // The bonus is capped, so 12 targets must not scale linearly past 3.
    expect(many).toBeLessThan(one * (1 + SHAKE_BONUS_PER_EXTRA_TARGET * 11));
    expect(many).toBeLessThanOrEqual(1);
  });

  it('resets the per-tick shake state so damage cannot leak across ticks', () => {
    const c = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    c.publishImpact(ImpactKind.Heavy, 'player', 'mob', 'w', 0, 0, 0, 2, 0, 0, 50, false, false);
    c.update(1 / 60);
    const afterFirst = c.traumaShake.traumaLevel;

    // An empty tick must add nothing at all, not re-apply the previous peak.
    c.update(1 / 60);
    expect(c.traumaShake.traumaLevel).toBeLessThan(afterFirst);
  });

  it('routes the shake sink into the trauma model', () => {
    const { coordinator } = makeCoordinator();
    coordinator.shakeSink(0.5);
    expect(coordinator.traumaShake.traumaLevel).toBeGreaterThan(0);
  });

  it('fires the FOV impulse only on a finisher', () => {
    const { coordinator, adapter } = makeCoordinator();
    coordinator.publishImpact(
      ImpactKind.Crit, 'player', 'mob', 'axe',
      0, 0, 0, 10, 0, 0, 80, true, false,
    );
    coordinator.update(1 / 60);
    expect(adapter.fovs.size).toBe(0);

    coordinator.publishImpact(
      ImpactKind.Finisher, 'player', 'mob', 'axe',
      0, 0, 0, 10, 0, 0, 200, true, true,
    );
    coordinator.update(1 / 60);
    expect(adapter.fovs.size).toBe(1);
  });

  it('advances the tick so impacts are stamped monotonically', () => {
    const { coordinator } = makeCoordinator();
    const before = coordinator.currentTick;
    coordinator.update(1 / 60);
    expect(coordinator.currentTick).toBe(before + 1);
  });

  it('drains the queue so impacts are not replayed next frame', () => {
    const { coordinator } = makeCoordinator();
    coordinator.publishImpact(
      ImpactKind.Heavy, 'player', 'mob', 'axe',
      0, 0, 0, 1, 0, 1, 60, false, false,
    );
    coordinator.update(1 / 60);
    expect(coordinator.impactsDrained).toBe(1);
    coordinator.update(1 / 60);
    expect(coordinator.impactsDrained).toBe(0);
  });

  it('drops everything on disable and stops consuming the bus', () => {
    const { coordinator, adapter } = makeCoordinator();
    coordinator.shakeSink(1);
    coordinator.update(1 / 60);
    expect(adapter.positions.size).toBeGreaterThan(0);

    coordinator.setEnabled(false);
    expect(adapter.positions.size).toBe(0);
    coordinator.publishImpact(
      ImpactKind.Finisher, 'player', 'mob', 'axe',
      0, 0, 0, 1, 0, 1, 200, true, true,
    );
    coordinator.update(1 / 60);
    expect(adapter.fovs.size).toBe(0);
  });

  it('is safe with no camera and no audio engine at all', () => {
    const coordinator = new FeelCoordinator({
      hitstop: new HitstopStorage(8),
      cameraAdapter: null,
      audioEngine: null,
      resolveDenseIndex: () => 0,
    });
    coordinator.shakeSink(1);
    coordinator.publishImpact(
      ImpactKind.Finisher, 'player', 'mob', 'axe',
      0, 0, 0, 1, 0, 1, 200, true, true,
    );
    for (let i = 0; i < 30; i++) coordinator.update(1 / 60);
    expect(() => coordinator.destroy()).not.toThrow();
  });

  /**
   * The coordinator takes ELAPSED time, not a fixed step, so that a caller
   * holding a variable frame delta cannot make the shake frame-rate dependent.
   * The accumulator is what makes the step SEQUENCE identical across frame
   * rates — without it, a 144 Hz caller would run 144 trauma updates a second
   * against a 60 Hz caller's 60, and the two would not agree.
   */
  it('runs the same number of fixed steps for the same elapsed time', () => {
    // Over one second, a 144 Hz caller and a 60 Hz caller must agree on how many
    // fixed steps ran. Compared with a tolerance of one because the accumulator
    // carries a float remainder, and 144 repeated additions of 1/144 do not sum
    // to exactly 1.0 — that drift is a property of the arithmetic, not a defect,
    // and asserting exact equality here would make the test flaky.
    const at144 = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    const at60 = new FeelCoordinator({ cameraAdapter: fakeAdapter() });

    for (let i = 0; i < 144; i++) at144.update(1 / 144);
    for (let i = 0; i < 60; i++) at60.update(1 / 60);

    expect(Math.abs(at144.currentTick - at60.currentTick)).toBeLessThanOrEqual(1);
    expect(at60.currentTick).toBeGreaterThanOrEqual(59);
    expect(at60.currentTick).toBeLessThanOrEqual(60);
  });

  it('carries the partial step instead of dropping it', () => {
    // One 60 Hz step is 16.667 ms, so four 240 Hz frames fill exactly one step.
    // Without a carry, the second block of four frames would floor to zero on
    // its own and the two blocks would total 1 step instead of 2.
    const c = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    for (let i = 0; i < 4; i++) c.update(1 / 240);
    expect(c.currentTick).toBe(1);
    for (let i = 0; i < 4; i++) c.update(1 / 240);
    expect(c.currentTick).toBe(2);
  });

  it('clamps a stalled frame instead of catching up in a burst', () => {
    // A 2 s hitch must not run 120 steps in one frame and freeze the next one.
    const c = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    c.update(2);
    expect(c.currentTick).toBe(Math.floor(MAX_FRAME_DT / FEEL_FIXED_STEP));
    expect(c.currentTick).toBeLessThan(20);
  });

  it('ignores a non-finite or non-positive delta', () => {
    const c = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    c.update(NaN);
    c.update(0);
    c.update(-1);
    c.update(Infinity);
    expect(c.currentTick).toBe(0);
  });

  it('shakes on ANY impact reaching the bus, whatever the damage', () => {
    // The regression this pins: the shake used to be reachable only through the
    // `shakeSink` handshake, which only the ability system's impact VFX called.
    // A weapon hit never reached it, so the most common hit in the game had no
    // camera response. Publishing into the bus is now sufficient on its own.
    const adapter = fakeAdapter();
    const c = new FeelCoordinator({ cameraAdapter: adapter });

    c.publishImpact(ImpactKind.Light, 'player', 'mob', 'pistol', 0, 0, 0, 2, 0, 0, 9, false, false);
    c.update(1 / 60);
    expect(adapter.positions.has(TRAUMA_POSITION_CHANNEL)).toBe(true);
    expect(adapter.rotations.has(TRAUMA_ROTATION_CHANNEL)).toBe(true);
  });

  it('shakes harder for more damage, sub-linearly', () => {
    const shakeFor = (damage: number) => {
      const adapter = fakeAdapter();
      const c = new FeelCoordinator({ cameraAdapter: adapter });
      c.publishImpact(ImpactKind.Heavy, 'player', 'mob', 'w', 0, 0, 0, 2, 0, 0, damage, false, false);
      c.update(1 / 60);
      return c.traumaShake.traumaLevel;
    };
    const small = shakeFor(10);
    const large = shakeFor(40);
    expect(large).toBeGreaterThan(small);
    // Four times the damage must NOT be four times the shake.
    expect(large).toBeLessThan(small * 4);
  });

  it('maps damage to magnitude on a square-root curve, clamped at 1', () => {
    expect(TraumaShake.magnitudeForDamage(0)).toBe(0);
    expect(TraumaShake.magnitudeForDamage(-5)).toBe(0);
    expect(TraumaShake.magnitudeForDamage(NaN)).toBe(0);
    expect(TraumaShake.magnitudeForDamage(TraumaShake.REFERENCE_DAMAGE)).toBeCloseTo(1, 6);
    expect(TraumaShake.magnitudeForDamage(TraumaShake.REFERENCE_DAMAGE / 4)).toBeCloseTo(0.5, 6);
    expect(TraumaShake.magnitudeForDamage(100000)).toBe(1);
  });

  it('does not shake for damage that dealt nothing', () => {
    const adapter = fakeAdapter();
    const c = new FeelCoordinator({ cameraAdapter: adapter });
    c.publishImpact(ImpactKind.Light, 'player', 'mob', 'w', 0, 0, 0, 2, 0, 0, 0, false, false);
    c.update(1 / 60);
    expect(c.traumaShake.traumaLevel).toBe(0);
    expect(adapter.positions.has(TRAUMA_POSITION_CHANNEL)).toBe(false);
  });

  it('binds audio late via a provider, and stops asking once it succeeds', () => {
    // The engine is built behind a user-gesture unlock, so a one-shot bind from
    // Phase 3 attaches nothing and fails silently. The provider is polled instead.
    const duck = () => {};
    const injectTransient = () => {};
    let calls = 0;

    const c = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    expect(c.isAudioAttached).toBe(false);

    c.setAudioProvider(() => {
      calls++;
      return null; // not built yet
    });
    c.update(1 / 60);
    c.update(1 / 60);
    expect(calls).toBe(2);
    expect(c.isAudioAttached).toBe(false);

    c.setAudioProvider(() => ({ duck, injectTransient }));
    c.update(1 / 60);
    expect(c.isAudioAttached).toBe(true);

    // Polled until first success, then dropped — an expensive provider must not
    // be called for the rest of the session.
    c.update(1 / 60);
    expect(c.isAudioAttached).toBe(true);
  });

  it('clears the provider when audio is attached directly', () => {
    const c = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    c.setAudioProvider(() => null);
    c.attachAudio({ duck: () => {}, injectTransient: () => {} });
    expect(c.isAudioAttached).toBe(true);
  });

  it('reports whether the freeze storage is attached', () => {    const c = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    expect(c.isHitstopAttached).toBe(false);
    c.attachHitstop(new HitstopStorage(8), () => 0);
    expect(c.isHitstopAttached).toBe(true);
    c.attachHitstop(null, null);
    expect(c.isHitstopAttached).toBe(false);
  });

  it('starts freezing as soon as the storage is attached late', () => {
    // The kernel is not guaranteed to exist at gameplay-bootstrap time, so the
    // binding is allowed to arrive afterwards. Until then an unresolved hit must
    // NOT be counted, or "not wired yet" is indistinguishable from "broken".
    const hitstop = new HitstopStorage(8);
    hitstop.setActiveCount(8);
    const c = new FeelCoordinator({ cameraAdapter: fakeAdapter() });

    c.publishImpact(ImpactKind.Crit, 'player', 'mob', 'axe', 0, 0, 0, 1, 0, 1, 80, true, false);
    c.update(1 / 60);
    expect(c.unresolvedFreezeCount).toBe(0);
    expect(hitstop.frozenEntityCount).toBe(0);

    c.attachHitstop(hitstop, (id) => (id === 'player' ? 0 : id === 'mob' ? 1 : -1));
    c.publishImpact(ImpactKind.Crit, 'player', 'mob', 'axe', 0, 0, 0, 1, 0, 1, 80, true, false);
    c.update(1 / 60);
    expect(hitstop.isFrozen(0)).toBe(true);
    expect(hitstop.isFrozen(1)).toBe(true);
  });
});

// ─── Hit flash ───────────────────────────────────────────────────────────────

describe('hitFlashEnvelope', () => {
  it('attacks instantly and decays linearly to zero', () => {
    expect(hitFlashEnvelope(0, 0.08, 3)).toBe(3);
    expect(hitFlashEnvelope(0.04, 0.08, 3)).toBeCloseTo(1.5, 6);
    expect(hitFlashEnvelope(0.079, 0.08, 3)).toBeGreaterThan(0);
    expect(hitFlashEnvelope(0.08, 0.08, 3)).toBe(0);
  });

  it('is zero outside the window and for a non-positive duration', () => {
    expect(hitFlashEnvelope(-1, 0.08, 3)).toBe(0);
    expect(hitFlashEnvelope(0.2, 0.08, 3)).toBe(0);
    expect(hitFlashEnvelope(0.04, 0, 3)).toBe(0);
    expect(hitFlashEnvelope(0.04, -1, 3)).toBe(0);
  });

  it('never goes negative', () => {
    for (let i = 0; i < 20; i++) {
      expect(hitFlashEnvelope(i * 0.01, 0.08, 5)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('HitFlash', () => {
  /**
   * A stand-in material that records what was written, marked as per-entity.
   *
   * Built with assignments rather than an object literal plus an `as any` cast:
   * the literal form (shorthand methods returning nested object literals, then a
   * trailing cast) failed to parse, and a test file that will not load tells you
   * nothing about the code it was written to check.
   */
  function makeMaterial(intensity: number, emissiveHex: number, owned: boolean): any {
    const emissive: any = {
      r: ((emissiveHex >> 16) & 0xff) / 255,
      g: ((emissiveHex >> 8) & 0xff) / 255,
      b: (emissiveHex & 0xff) / 255,
    };
    emissive.copy = (o: any) => {
      emissive.r = o.r;
      emissive.g = o.g;
      emissive.b = o.b;
      return emissive;
    };
    emissive.clone = () => ({
      r: emissive.r,
      g: emissive.g,
      b: emissive.b,
      copy: emissive.copy,
    });

    const material: any = {
      emissive,
      emissiveIntensity: intensity,
      userData: owned ? { perEntityMaterial: true } : {},
    };
    material.clone = () => makeMaterial(intensity, emissiveHex, owned);
    return material;
  }

  function makePort(material: any) {
    return { resolve: (id: string) => ({ traverse: (cb: (o: any) => void) => cb({ material }) } as any) };
  }

  it('writes the peak intensity immediately', () => {
    const material = makeMaterial(0, 0x000000, true);
    const flash = new HitFlash(makePort(material));
    flash.flash('mob');
    expect(material.emissiveIntensity).toBeGreaterThan(1);
    expect(flash.activeCount).toBe(1);
  });

  it('restores the exact previous values when it expires', () => {
    const material = makeMaterial(0.35, 0x112233, true);
    const baseEmissive = { ...material.emissive };
    const flash = new HitFlash(makePort(material), { duration: 0.08 });
    flash.flash('mob');
    expect(material.emissiveIntensity).toBeGreaterThan(1);
    for (let i = 0; i < 10; i++) flash.update(1 / 60);
    // Restoring precisely matters: reconstructing a plausible default would leave
    // every entity that ever got hit permanently off its component value.
    expect(material.emissiveIntensity).toBe(0.35);
    expect({ ...material.emissive }).toEqual(baseEmissive);
    expect(flash.activeCount).toBe(0);
  });

  it('clones a shared material on first flash (copy-on-write) and leaves the original untouched', () => {
    const material = makeMaterial(1, 0, false);
    const flash = new HitFlash(makePort(material));
    flash.flash('mob');
    // Flashing a GltfModelCache material directly would light up every mob of
    // that kind; the system clones it first so the flash lands on this entity
    // alone and the shared original is never written to.
    expect(material.emissiveIntensity).toBe(1);
    expect(flash.activeCount).toBe(1);
    expect(flash.skippedSharedMaterials).toBe(0);
  });

  it('re-flash holds the entity lit instead of strobing it back to zero', () => {
    const material = makeMaterial(0, 0, true);
    const flash = new HitFlash(makePort(material), { duration: 0.2 });
    flash.flash('mob', 1);
    flash.update(0.1);
    const mid = material.emissiveIntensity;
    expect(mid).toBeGreaterThan(0);
    flash.flash('mob', 1);
    expect(material.emissiveIntensity).toBeGreaterThan(mid);
    expect(flash.activeCount).toBe(1);
  });

  it('scales the peak with the supplied multiplier', () => {
    const a = makeMaterial(0, 0, true);
    const b = makeMaterial(0, 0, true);
    new HitFlash(makePort(a)).flash('m', 1);
    new HitFlash(makePort(b)).flash('m', 0.25);
    expect(b.emissiveIntensity).toBeLessThan(a.emissiveIntensity);
  });

  it('ignores a non-positive or non-finite scale', () => {
    const material = makeMaterial(0.5, 0, true);
    const flash = new HitFlash(makePort(material));
    flash.flash('m', 0);
    flash.flash('m', -1);
    flash.flash('m', NaN);
    expect(flash.activeCount).toBe(0);
    expect(material.emissiveIntensity).toBe(0.5);
  });

  it('is a no-op while disabled, and restores on disable', () => {
    const material = makeMaterial(0.5, 0x000000, true);
    const flash = new HitFlash(makePort(material));
    flash.setEnabled(false);
    flash.flash('m');
    expect(flash.activeCount).toBe(0);

    flash.setEnabled(true);
    flash.flash('m');
    expect(flash.activeCount).toBe(1);
    flash.setEnabled(false);
    expect(flash.activeCount).toBe(0);
    expect(material.emissiveIntensity).toBe(0.5);
  });

  it('survives an unresolvable entity', () => {
    const flash = new HitFlash({ resolve: () => null });
    expect(() => flash.flash('ghost')).not.toThrow();
    expect(flash.activeCount).toBe(0);
  });

  it('flashes only once per entity per tick when a shotgun lands many pellets', () => {
    const material = makeMaterial(0, 0, true);
    const port = makePort(material);
    const c = new FeelCoordinator({ cameraAdapter: fakeAdapter(), hitFlashPort: port });

    for (let i = 0; i < 12; i++) {
      c.publishImpact(ImpactKind.Heavy, 'player', 'mob', 'shotgun', 0, 0, 0, 2, 0, 0, 12, false, false);
    }
    c.update(1 / 60);

    expect(c.hitFlash?.firedCount).toBe(1);
    expect(c.hitFlash?.activeCount).toBe(1);
  });

  it('flashes the entity without a mesh port doing nothing', () => {
    const c = new FeelCoordinator({ cameraAdapter: fakeAdapter() });
    expect(c.isFlashAttached).toBe(false);
    c.publishImpact(ImpactKind.Heavy, 'player', 'mob', 'w', 0, 0, 0, 2, 0, 0, 12, false, false);
    expect(() => c.update(1 / 60)).not.toThrow();
  });
});

// ─── Weapon trail ────────────────────────────────────────────────────────────

describe('WeaponTrailBuffer', () => {
  const seg = { tipX: 0, tipY: 0, tipZ: 0, baseX: 0, baseY: 0, baseZ: 0, age: 0 };

  it('clamps to a usable segment count', () => {
    // A zero or negative count would produce an empty index buffer and a mesh
    // that silently draws nothing.
    expect(new WeaponTrailBuffer({ segments: 0 }).segments).toBe(2);
    expect(new WeaponTrailBuffer({ segments: -5 }).segments).toBe(2);
    expect(new WeaponTrailBuffer({ segments: 1 }).segments).toBe(2);
    expect(new WeaponTrailBuffer({ segments: NaN }).segments).toBe(64);
    expect(new WeaponTrailBuffer({ segments: 32 }).segments).toBe(32);
  });

  it('reads newest-first from the head', () => {
    const b = new WeaponTrailBuffer({ segments: 8 });
    b.push(0, 0, 0, 0, 0, 0);
    b.push(1, 1, 1, 1, 1, 1);
    b.push(2, 2, 2, 2, 2, 2);

    expect(b.readFromHead(0, seg)).toBe(true);
    expect(seg.tipX).toBe(2);
    b.readFromHead(1, seg);
    expect(seg.tipX).toBe(1);
    b.readFromHead(2, seg);
    expect(seg.tipX).toBe(0);
  });

  it('refuses reads past what has been pushed', () => {
    const b = new WeaponTrailBuffer({ segments: 8 });
    expect(b.readFromHead(0, seg)).toBe(false);
    b.push(0, 0, 0, 0, 0, 0);
    expect(b.readFromHead(0, seg)).toBe(true);
    expect(b.readFromHead(1, seg)).toBe(false);
    expect(b.readFromHead(-1, seg)).toBe(false);
  });

  it('wraps the ring without losing the newest segment', () => {
    // 20 pushes into a 4-slot ring: the four most recent must be readable, in
    // order, and the oldest must have been dropped rather than left to
    // overwrite something current.
    const b = new WeaponTrailBuffer({ segments: 4 });
    for (let i = 0; i < 20; i++) b.push(i, i, i, i, i, i);
    expect(b.segmentCount).toBe(4);
    b.readFromHead(0, seg);
    expect(seg.tipX).toBe(19);
    b.readFromHead(3, seg);
    expect(seg.tipX).toBe(16);
  });

  it('never grows its vertex budget', () => {
    const b = new WeaponTrailBuffer({ segments: 8 });
    const before = b.vertexCount;
    for (let i = 0; i < 500; i++) b.push(i, 0, 0, i, 0, 0);
    expect(b.vertexCount).toBe(before);
    expect(b.segmentCount).toBe(8);
  });

  it('fades exponentially and reaches exactly zero at the lifetime', () => {
    const b = new WeaponTrailBuffer({ segments: 8, lifetime: 0.2, headAlpha: 1 });
    expect(b.alphaForAge(0)).toBeCloseTo(1, 6);
    expect(b.alphaForAge(0.1)).toBeCloseTo(0.25, 6);
    expect(b.alphaForAge(0.2)).toBe(0);
    expect(b.alphaForAge(-1)).toBe(0);
    expect(b.alphaForAge(99)).toBe(0);
  });

  it('keeps pushing down the alpha curve rather than falling linearly', () => {
    // The linear-ramp failure mode is a hard leading edge; this pins the shape.
    const b = new WeaponTrailBuffer({ segments: 8, lifetime: 1, headAlpha: 1 });
    const at25 = b.alphaForAge(0.25);
    const at50 = b.alphaForAge(0.5);
    expect(at25).toBeGreaterThan(at50 * 2);
  });

  it('shrinks the visible range as the ribbon ages out', () => {
    const b = new WeaponTrailBuffer({ segments: 16, lifetime: 0.2 });
    for (let i = 0; i < 10; i++) b.push(i, 0, 0, i, 0, 0);
    expect(b.visibleSegments()).toBe(9);
    b.update(0.1);
    expect(b.visibleSegments()).toBe(9);
    b.update(0.11);
    expect(b.visibleSegments()).toBe(0);
  });

  it('reports not-alive once every segment has expired', () => {
    const b = new WeaponTrailBuffer({ segments: 8, lifetime: 0.1 });
    expect(b.isAlive).toBe(false);
    b.push(0, 0, 0, 0, 0, 0);
    b.push(1, 0, 0, 1, 0, 0);
    expect(b.isAlive).toBe(true);
    b.update(0.5);
    expect(b.isAlive).toBe(false);
  });

  it('draws nothing for a single segment, because a ribbon needs two', () => {
    const b = new WeaponTrailBuffer({ segments: 8 });
    b.push(0, 0, 0, 0, 0, 0);
    expect(b.visibleSegments()).toBe(0);
  });

  it('clears to nothing, so a stow cannot leave a streak across the world', () => {
    const b = new WeaponTrailBuffer({ segments: 8 });
    for (let i = 0; i < 8; i++) b.push(i, i, i, i, i, i);
    expect(b.isAlive).toBe(true);
    b.clear();
    expect(b.isAlive).toBe(false);
    expect(b.segmentCount).toBe(0);
    expect(b.visibleSegments()).toBe(0);
    expect(b.readFromHead(0, seg)).toBe(false);
  });

  it('ages segments independently of push order', () => {
    const b = new WeaponTrailBuffer({ segments: 4, lifetime: 1 });
    b.push(0, 0, 0, 0, 0, 0);
    b.update(0.5);
    b.push(1, 0, 0, 1, 0, 0);
    b.update(0.25);
    b.readFromHead(0, seg);
    expect(seg.age).toBeCloseTo(0.25, 6);
    b.readFromHead(1, seg);
    expect(seg.age).toBeCloseTo(0.75, 6);
  });
});
