// File: test/render/CameraShots.test.ts
//
// GAMEPLAY CAMERA SHOTS — SAMPLING, TIMING AND CHANNEL OWNERSHIP
// =============================================================
// The three modules under test import NOTHING, which is the whole reason they are
// testable at all: no camera, no GL context, no state store, no clock. Everything
// here is arithmetic and bookkeeping, which is exactly the part that produces
// off-by-one errors and camera-pop bugs and has no type error to catch it.
//
// The cases that look excessive are excessive on purpose. Each of them is a bug this
// file's design admits, and each was found by writing the design down.

import { describe, expect, it } from 'vitest';
import {
  easeFactor,
  sampleShot,
  scaleSample,
  shotWeight,
  wrapTime,
  ZERO_VEC3,
  type CinematicShot,
  type ShotKeyframe,
} from '@engine/2-systems/camera/shots/CinematicShot';
import { ShotPlayer } from '@engine/2-systems/camera/shots/ShotPlayer';
import { CameraDirector, type CameraOffsetSink } from '@engine/2-systems/camera/shots/CameraDirector';

function shot(overrides: Partial<CinematicShot> = {}, keys: ShotKeyframe[] = []): CinematicShot {
  return {
    id: 'test.shot',
    durationSeconds: 4,
    loop: false,
    keys: keys.slice().sort((a, b) => a.at - b.at),
    ...overrides,
  };
}

const POS = (x: number, y = 0, z = 0) => ({ x, y, z });

/** Records every sink call, in order, so ownership can be asserted rather than assumed. */
class RecordingSink implements CameraOffsetSink {
  readonly calls: Array<{ op: string; channel: string; value: unknown }> = [];

  setPositionOffset(channel: string, value: { x: number; y: number; z: number }): void {
    this.calls.push({ op: 'setPosition', channel, value });
  }

  setRotationOffset(channel: string, value: { x: number; y: number; z: number }): void {
    this.calls.push({ op: 'setRotation', channel, value });
  }

  setFovOffset(channel: string, value: number): void {
    this.calls.push({ op: 'setFov', channel, value });
  }

  clearPositionOffset(channel: string): void {
    this.calls.push({ op: 'clearPosition', channel, value: null });
  }

  clearRotationOffset(channel: string): void {
    this.calls.push({ op: 'clearRotation', channel, value: null });
  }

  clearFovOffset(channel: string): void {
    this.calls.push({ op: 'clearFov', channel, value: null });
  }

  opsFor(channel: string): string[] {
    return this.calls.filter((call) => call.channel === channel).map((call) => call.op);
  }

  lastWrite(channel: string, op: string): unknown {
    const matches = this.calls.filter((call) => call.channel === channel && call.op === op);
    return matches.length === 0 ? undefined : matches[matches.length - 1]?.value;
  }
}

describe('shot sampling', () => {
  it('holds a channel the surrounding keyframes do not mention', () => {
    // The bug this whole design exists to avoid: bracketing by KEYFRAME instead of
    // by channel snaps position to whatever the neighbouring key says, so a shot
    // that only animates FOV would fling the camera somewhere nobody authored.
    const subject = shot({}, [
      { at: 0, positionOffset: POS(4) },
      { at: 2, fovOffset: -8 },
      { at: 4, positionOffset: POS(8) },
    ]);

    const atFovKey = sampleShot(subject, 2);
    expect(atFovKey.fovOffset).toBe(-8);
    // Position must be the INTERPOLATED value between the two position keys, not
    // zero and not a jump.
    expect(atFovKey.positionOffset).toEqual(POS(6));
  });

  it('lands exactly on a keyframe at its own time', () => {
    // `<=` and not `<`. With `<`, every keyframe is sampled one frame early, which
    // reads as a shot that is consistently slightly ahead of its own timings.
    const subject = shot({}, [
      { at: 0, positionOffset: POS(0) },
      { at: 1, positionOffset: POS(10) },
      { at: 2, positionOffset: POS(20) },
    ]);
    expect(sampleShot(subject, 1).positionOffset).toEqual(POS(10));
    expect(sampleShot(subject, 2).positionOffset).toEqual(POS(20));
  });

  it('holds the earliest value before the first key that names a channel', () => {
    const subject = shot({}, [
      { at: 1, fovOffset: -10 },
      { at: 3, fovOffset: -20 },
    ]);
    // Inventing a ramp from zero here would be motion nobody authored.
    expect(sampleShot(subject, 0).fovOffset).toBe(-10);
    expect(sampleShot(subject, 0.5).fovOffset).toBe(-10);
  });

  it('holds the last value past the end of a non-looping shot', () => {
    const subject = shot({}, [{ at: 0, positionOffset: POS(3) }]);
    expect(sampleShot(subject, 99).positionOffset).toEqual(POS(3));
  });

  it('samples an empty shot as neutral rather than NaN', () => {
    const sample = sampleShot(shot({}, []), 1);
    expect(sample.positionOffset).toEqual(ZERO_VEC3);
    expect(sample.rotationOffset).toEqual(ZERO_VEC3);
    expect(sample.fovOffset).toBe(0);
  });

  it('wraps a looping shot and holds a non-looping one past its end', () => {
    const keys = [{ at: 0, positionOffset: POS(0) }, { at: 2, positionOffset: POS(2) }];

    // `durationSeconds: 2` IS THE POINT OF WRITING IT, and it was the bug in this case:
    // the helper defaults it to 4, so with the default a "2 s loop" is really a 4 s loop
    // and t = 3 lands past the last key — where holding the final value is correct, and
    // the test fails while the code is right. A wrap is only observable at a time that
    // wraps INTO the authored range, so the duration has to be the one the keys describe.
    const looped = shot({ loop: true, durationSeconds: 2 }, keys);
    // t = 3 on a 2 s loop is t = 1, which is mid-move — the only value a wrap can
    // have that is actually observable in a position sample.
    expect(sampleShot(looped, 3).positionOffset).toEqual(sampleShot(looped, 1).positionOffset);
    expect(sampleShot(looped, 3).positionOffset).toEqual(POS(1));

    const once = shot({ loop: false, durationSeconds: 2 }, keys);
    // A non-looping shot is NOT wrapped. `sampleShot` clamps rather than wrapping,
    // so a finished dialogue shot holds its final framing instead of snapping back
    // to the establishing pose.
    expect(sampleShot(once, 3).positionOffset).toEqual(POS(2));
  });

  it('snaps once per cycle when a looping shot does not close its own loop', () => {
    // NOT a bug in the sampler — it holds the last authored value, which is the only
    // reading that does not invent motion nobody authored. It is a trap for whoever
    // writes the next looping shot, which is why it is pinned here.
    //
    // A loop is SEAMLESS when the value at the wrap equals the value just before it, and
    // the only way to arrange that is for the first and last key to hold the same value.
    // On a login screen or a dialogue loop that reads as the camera glitching once a
    // cycle, and it is invisible in any test that only samples inside the authored range.
    //
    // THE FIX IS IN THE SHOT, not the sampler. Asserted here by contrast: same shape, one
    // closed and one not, and the difference is the jump across the wrap.
    const jumpAcrossWrap = (subject: CinematicShot): number => {
      const justBefore = sampleShot(subject, subject.durationSeconds - 0.001).positionOffset.x;
      const atWrap = sampleShot(subject, subject.durationSeconds).positionOffset.x;
      return Math.abs(justBefore - atWrap);
    };

    // Keys describe 0..2 but the shot lasts 4 s: the camera holds the final pose for two
    // seconds, then jumps back to the opening pose on the wrap.
    const open = shot({ loop: true, durationSeconds: 4 }, [
      { at: 0, positionOffset: POS(0) },
      { at: 2, positionOffset: POS(2) },
    ]);
    // The un-authored tail is held, not interpolated — nothing moves between 2 and 4.
    expect(sampleShot(open, 3).positionOffset).toEqual(POS(2));
    // And the wrap is a 2-unit discontinuity, in a single frame.
    expect(jumpAcrossWrap(open)).toBeCloseTo(2, 3);

    // Closed: first and last key agree, so the wrap lands on the value already being held.
    const closed = shot({ loop: true, durationSeconds: 4 }, [
      { at: 0, positionOffset: POS(0) },
      { at: 4, positionOffset: POS(0) },
    ]);
    expect(jumpAcrossWrap(closed)).toBeLessThan(0.01);
  });

  it('keeps two keys at the same time deterministic', () => {
    const subject = shot({}, [
      { at: 1, positionOffset: POS(1) },
      { at: 1, positionOffset: POS(9) },
    ]);
    // Not interpolable. Taking the later one is what a list sorted by `at` implies.
    expect(sampleShot(subject, 1).positionOffset).toEqual(POS(9));
  });
});

describe('easing', () => {
  it('pins every curve at both ends', () => {
    for (const curve of ['linear', 'easeIn', 'easeOut', 'easeInOut', 'smoothstep'] as const) {
      expect(easeFactor(curve, 0)).toBe(0);
      expect(easeFactor(curve, 1)).toBe(1);
    }
  });

  it('is symmetric about the midpoint only for the symmetric curves', () => {
    // NOT a blanket midpoint assertion. `easeIn` and `easeOut` are the two curves
    // that deliberately are not — they are the "leave fast" and "arrive slow"
    // halves — so a test claiming every curve is 0.5 at the middle is a test that
    // would have failed to notice a real change to them.
    expect(easeFactor('linear', 0.5)).toBeCloseTo(0.5, 6);
    expect(easeFactor('easeInOut', 0.5)).toBeCloseTo(0.5, 6);
    expect(easeFactor('smoothstep', 0.5)).toBeCloseTo(0.5, 6);
    expect(easeFactor('easeIn', 0.5)).toBeCloseTo(0.25, 6);
    expect(easeFactor('easeOut', 0.5)).toBeCloseTo(0.75, 6);
  });

  it('rises monotonically, so a camera move never reverses', () => {
    for (const curve of ['linear', 'easeIn', 'easeOut', 'easeInOut', 'smoothstep'] as const) {
      let previous = -1;
      for (let step = 0; step <= 20; step += 1) {
        const value = easeFactor(curve, step / 20);
        expect(value).toBeGreaterThanOrEqual(previous);
        previous = value;
      }
    }
  });

  it('clamps outside 0..1 instead of extrapolating', () => {
    expect(easeFactor('easeIn', -4)).toBe(0);
    expect(easeFactor('easeIn', 4)).toBe(1);
  });
});

describe('blend weight', () => {
  it('is zero at both ends and one in the middle', () => {
    expect(shotWeight(0, 4, 1)).toBe(0);
    expect(shotWeight(4, 4, 1)).toBe(0);
    expect(shotWeight(2, 4, 1)).toBe(1);
  });

  it('rises across the first half of the requested blend', () => {
    const edge = 0.5;
    expect(shotWeight(0.1, 4, 1)).toBeGreaterThan(0);
    expect(shotWeight(0.1, 4, 1)).toBeLessThan(1);
    expect(shotWeight(edge, 4, 1)).toBe(1);
  });

  it('is 1 with no blend requested', () => {
    expect(shotWeight(1, 4, 0)).toBe(1);
  });

  it('peaks at 1 in the middle even when the blend exceeds the shot', () => {
    // The clamp exists so the two ramps cannot overlap and produce a dip in the
    // middle. It does NOT make the weight 1 everywhere: with a blend longer than the
    // shot there is no full-strength region at all, only a single moment at the top.
    // Asserting "1" here would be asserting a behaviour nobody wants.
    expect(shotWeight(2, 4, 400)).toBe(1);
    expect(shotWeight(1, 4, 400)).toBeLessThan(1);
    expect(shotWeight(0, 4, 400)).toBe(0);
  });
});

describe('scaleSample', () => {
  it('collapses to neutral at weight 0 and passes through at 1', () => {
    const sample = { positionOffset: POS(5, 6, 7), rotationOffset: POS(0.1, 0.2, 0.3), fovOffset: -8 };
    // `toEqual` distinguishes `-0` from `+0`, which is why this case exists at all:
    // a negative FOV offset times weight 0 is `-0`, which used to survive into the
    // adapter and out into anything comparing with `Object.is`.
    expect(scaleSample(sample, 0)).toEqual({
      positionOffset: ZERO_VEC3,
      rotationOffset: ZERO_VEC3,
      fovOffset: 0,
    });
    // And explicitly: no signed zero anywhere in the neutral sample.
    const neutral = scaleSample(sample, 0);
    for (const value of [
      neutral.positionOffset.x,
      neutral.positionOffset.y,
      neutral.positionOffset.z,
      neutral.rotationOffset.x,
      neutral.rotationOffset.y,
      neutral.rotationOffset.z,
      neutral.fovOffset,
    ]) {
      expect(Object.is(value, -0)).toBe(false);
    }
    expect(scaleSample(sample, 1)).toBe(sample);
  });
});

describe('wrapTime', () => {
  it('never returns a negative time and survives a zero duration', () => {
    expect(wrapTime(-1, 4)).toBe(3);
    expect(wrapTime(9, 4)).toBe(1);
    expect(wrapTime(3, 0)).toBe(0);
  });
});

describe('ShotPlayer', () => {
  const twoSeconds = shot({ durationSeconds: 2 }, [{ at: 0, positionOffset: POS(0) }, { at: 2, positionOffset: POS(2) }]);

  it('advances only on a positive delta', () => {
    const player = new ShotPlayer(twoSeconds);
    player.advance(0.5);
    expect(player.timeSeconds).toBeCloseTo(0.5, 9);
    // A negative delta means the caller's clock is wrong. Treating it as "no time
    // passed" hides that until the shot plays backwards.
    player.advance(-10);
    expect(player.timeSeconds).toBeCloseTo(0.5, 9);
  });

  it('finishes once at the end of a non-looping shot and fires onFinish', () => {
    let finishes = 0;
    const player = new ShotPlayer(twoSeconds, { onFinish: () => { finishes += 1; } });
    player.advance(1.5);
    expect(player.isFinished).toBe(false);
    player.advance(1);
    expect(player.isFinished).toBe(true);
    expect(player.timeSeconds).toBe(2);
    expect(finishes).toBe(1);
    // Further frames must not re-fire: a shot that is still being ticked after it
    // ended is a shot that never lets go of the camera.
    player.advance(1);
    expect(finishes).toBe(1);
  });

  it('does not fire onFinish when a seek crosses the end', () => {
    let finishes = 0;
    const player = new ShotPlayer(twoSeconds, { onFinish: () => { finishes += 1; } });
    player.seek(99);
    // A scrubber that fires "finished" every time the handle passes the end cannot
    // be used to preview a shot.
    expect(finishes).toBe(0);
    expect(player.isFinished).toBe(false);
  });

  it('wraps a loop instead of accumulating drift', () => {
    const looping = shot({ durationSeconds: 2, loop: true }, [{ at: 0, fovOffset: -8 }]);
    const player = new ShotPlayer(looping);
    // 30 fps for 10 s: if the wrap were `if (t >= d) t -= d` the error would
    // accumulate visibly, which on a login screen is the one thing unforgivable.
    for (let frame = 0; frame < 300; frame += 1) player.advance(1 / 30);
    expect(player.timeSeconds).toBeGreaterThanOrEqual(0);
    expect(player.timeSeconds).toBeLessThan(2);
    expect(player.isFinished).toBe(false);
  });

  it('reports a blend-weighted sample, not the raw one', () => {
    // The first keyframe is NON-ZERO on purpose: a shot whose key at t=0 is already
    // zero cannot tell a weighted sample from an unweighted one.
    const subject = shot({ durationSeconds: 2 }, [{ at: 0, positionOffset: POS(5) }]);
    const raw = new ShotPlayer(subject, { blendSeconds: 0 });
    raw.seek(0);
    expect(raw.sample().positionOffset).toEqual(POS(5));

    const blended = new ShotPlayer(subject, { blendSeconds: 2 });
    blended.seek(0);
    // Weight 0 at t = 0: the shot contributes NOTHING on its first frame, which is
    // what stops a cut from snapping the camera to its opening pose.
    expect(blended.sample().positionOffset).toEqual(ZERO_VEC3);

    blended.seek(1);
    expect(blended.sample().positionOffset).toEqual(POS(5));
  });
});

describe('CameraDirector channel ownership', () => {
  const keys = [{ at: 0, positionOffset: POS(2) }, { at: 4, positionOffset: POS(6) }];

  it('names the channel after the shot and writes all three channels every frame', () => {
    const sink = new RecordingSink();
    const director = new CameraDirector(sink);
    expect(director.play(shot({ id: 'dialogue.talk' }, keys))).toBe(true);
    expect(director.activeChannels()).toEqual(['dialogue.talk']);

    director.advance(2);
    const ops = sink.opsFor('dialogue.talk');
    // The adapter re-applies only when a setter is called, so a director that wrote
    // on change alone would freeze the camera mid-blend.
    expect(ops).toEqual(['setPosition', 'setRotation', 'setFov']);
  });

  it('clears every channel it wrote when a shot stops', () => {
    const sink = new RecordingSink();
    const director = new CameraDirector(sink);
    director.play(shot({ id: 'login.vista', loop: true }, keys));
    director.advance(1);
    director.stop('login.vista');

    const tail = sink.calls.slice(-3).map((call) => call.op);
    // All THREE, always — clearing only the ones a shot happened to touch would need
    // per-shot bookkeeping, and getting it wrong leaves a camera rolled 8° forever.
    expect(tail).toEqual(['clearPosition', 'clearRotation', 'clearFov']);
    expect(director.activeChannels()).toEqual([]);
  });

  it('clears the channel when a shot finishes on its own', () => {
    const sink = new RecordingSink();
    const director = new CameraDirector(sink);
    director.play(shot({ id: 'dialogue.short', durationSeconds: 1, loop: false }, keys), { blendSeconds: 0 });
    director.advance(1.5);
    expect(director.activeChannels()).toEqual([]);
    // The TAIL, not "contains". A shot that ends mid-`advance()` clears its channel
    // from inside `player.advance()`, so anything the director wrote afterwards
    // would re-dirty it — and `contains` would still have passed, because the clears
    // are there, earlier in the list. The order is the whole assertion.
    expect(sink.calls.slice(-3).map((call) => call.op)).toEqual([
      'clearPosition',
      'clearRotation',
      'clearFov',
    ]);
  });

  it('clears the channel even when the caller supplies its own onFinish', () => {
    // The trap: `onFinish ?? stop` let a caller silently take over the cleanup, and
    // the symptom is a camera left displaced with no obvious owner.
    const sink = new RecordingSink();
    const director = new CameraDirector(sink);
    let notified = 0;
    director.play(
      shot({ id: 'dialogue.callback', durationSeconds: 1, loop: false }, keys),
      { blendSeconds: 0, onFinish: () => { notified += 1; } },
    );
    director.advance(2);
    expect(notified).toBe(1);
    expect(sink.calls.slice(-3).map((call) => call.op)).toEqual([
      'clearPosition',
      'clearRotation',
      'clearFov',
    ]);
    expect(director.activeChannels()).toEqual([]);
  });

  it('refuses a second shot on an occupied channel instead of fighting over it', () => {
    const sink = new RecordingSink();
    const director = new CameraDirector(sink);
    director.play(shot({ id: 'a' }, keys), { channel: 'shared' });
    expect(director.play(shot({ id: 'b' }, keys), { channel: 'shared' })).toBe(false);
    expect(director.playerFor('shared')?.id).toBe('a');
  });

  it('replaces a shot that restarts on its own channel', () => {
    const sink = new RecordingSink();
    const director = new CameraDirector(sink);
    director.play(shot({ id: 'a' }, keys), { channel: 'shared' });
    expect(director.play(shot({ id: 'a' }, keys), { channel: 'shared' })).toBe(true);
    expect(director.activeChannels()).toEqual(['shared']);
  });

  it('releases a channel without stopping the player, so a shot can resume', () => {
    const sink = new RecordingSink();
    const director = new CameraDirector(sink);
    director.play(shot({ id: 'interruptible' }, keys));
    director.advance(1);
    director.release('interruptible');
    expect(sink.opsFor('interruptible')).toContain('clearFov');
    // Still playing — the shot resumes where it was rather than starting over.
    expect(director.activeChannels()).toEqual(['interruptible']);
  });

  it('stopAll leaves nothing behind', () => {
    const sink = new RecordingSink();
    const director = new CameraDirector(sink);
    director.play(shot({ id: 'a' }, keys));
    director.play(shot({ id: 'b' }, keys));
    director.advance(0.5);
    director.stopAll();
    expect(director.activeChannels()).toEqual([]);
    expect(sink.calls.filter((call) => call.op.startsWith('clear')).length).toBe(6);
  });

  it('keeps two channels independent, so framing and shake compose', () => {
    const sink = new RecordingSink();
    const director = new CameraDirector(sink);
    director.play(shot({ id: 'dialogue' }, keys), { channel: 'framing' });
    director.play(shot({ id: 'shockwave', durationSeconds: 1 }, [{ at: 0, rotationOffset: POS(0, 0, 0.05) }]), {
      channel: 'shake',
    });
    director.advance(0.2);
    expect(director.activeChannels().sort()).toEqual(['framing', 'shake']);
    expect(sink.opsFor('framing')).toContain('setFov');
    expect(sink.opsFor('shake')).toContain('setRotation');
    director.stop('framing');
    expect(director.activeChannels()).toEqual(['shake']);
  });
});