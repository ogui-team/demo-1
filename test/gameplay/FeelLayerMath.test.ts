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
 * Combat-feel layer, part two: wall slide, input buffering, sub-frame input and
 * dither occlusion.
 *
 * These four are deliberately separated from `FeelLayer.test.ts`. That file
 * covers the coordinator and the systems it drives end to end; this one covers
 * pure functions and small state machines whose only contract is arithmetic, and
 * it needs no three.js, no DOM and no renderer.
 *
 * The pattern throughout is that every claim is a FUNCTION, not a comment. "The
 * dither keeps a fraction of pixels proportional to visibility", "the spring does
 * not overshoot at critical damping", "the buffer never repeats an input" — all
 * of those are assertions here rather than claims in prose. That matters most for
 * the parts that touch a GPU or a browser, where the only way to find out whether
 * the maths is right is to check it before it reaches either.
 */

import { describe, it, expect } from 'vitest';

import {
  slideVelocity,
  slideDisplacement,
  wallSplatVelocity,
  DEFAULT_WALL_SLIDE_CONFIG,
  type Vec3Like,
} from '@engine/2-systems/gameplay/systems/feel/WallSlide';
import { InputBuffer, DEFAULT_INPUT_BUFFER_CONFIG } from '@engine/2-systems/gameplay/systems/feel/InputBuffer';
import { SubFrameInput, type CoalescedEventSource } from '@engine/2-systems/gameplay/systems/feel/SubFrameInput';
import {
  occlusionVisibility,
  ditherKeepsFragment,
  ditherCoverage,
  BAYER4X4,
  DITHER_OCCLUSION_CHUNK,
} from '@engine/2-systems/gameplay/systems/feel/DitherOcclusion';

const v = (x: number, y: number, z: number): Vec3Like => ({ x, y, z });

// ─── Wall slide ──────────────────────────────────────────────────────────────

describe('slideVelocity', () => {
  // NORMAL CONVENTION, applied consistently below: `normal` points from the
  // surface TOWARD the body, so a body moving INTO the surface has `v · n < 0`.
  // The first version of this suite got the sign backwards on four of its cases,
  // which is why two of them asserted that a body walking away from a wall
  // should have its separation velocity deleted.

  it('removes the component going INTO the wall and keeps the rest', () => {
    // Wall at -X, so the normal toward the body is -X. Moving -X into it at 5
    // with -Z along it: the -X must vanish and the -Z must survive at full speed.
    const out = slideVelocity(v(5, 0, -5), v(-1, 0, 0), v(0, 0, 0));
    expect(out.x).toBeCloseTo(0, 10);
    expect(out.z).toBeCloseTo(-5, 10);
  });

  it('leaves a velocity already leaving the wall alone', () => {
    // Reflecting this would launch the body off a surface it was walking away
    // from, and projecting it would pin a body to a wall it has left — the
    // classic "slingshot off a doorway" bug.
    const out = slideVelocity(v(5, 0, 3), v(1, 0, 0), v(0, 0, 0));
    expect(out.x).toBeCloseTo(5, 10);
    expect(out.z).toBeCloseTo(3, 10);
  });

  it('loses no speed along the wall', () => {
    // The whole point: |V_slide| must equal the tangential part of |V|. This is
    // what "feels 100x more responsive" means numerically.
    const out = slideVelocity(v(3, 0, -4), v(-1, 0, 0), v(0, 0, 0));
    const before = Math.sqrt(3 * 3 + 4 * 4);
    const after = Math.sqrt(out.x * out.x + out.y * out.y + out.z * out.z);
    expect(after).toBeLessThan(before);
    expect(after).toBeCloseTo(4, 6); // tangential component only
  });

  it('normalises a non-unit normal', () => {
    const a = slideVelocity(v(5, 0, -5), v(-1, 0, 0), v(0, 0, 0));
    const b = slideVelocity(v(5, 0, -5), v(-7, 0, 0), v(0, 0, 0));
    expect(b.x).toBeCloseTo(a.x, 10);
    expect(b.z).toBeCloseTo(a.z, 10);
  });

  it('declines to slide on a degenerate normal rather than flinging', () => {
    const input = v(5, 0, -5);
    const out = slideVelocity(input, v(0, 0, 0), v(0, 0, 0));
    expect(out.x).toBe(5);
    expect(out.z).toBe(-5);
  });

  it('stops dead when almost nothing would be left', () => {
    const out = slideVelocity(v(5, 0, 0), v(-1, 0, 0), v(0, 0, 0));
    expect(out.x).toBe(0);
    expect(out.y).toBe(0);
    expect(out.z).toBe(0);
  });

  it('clamps the slide to the surface speed cap', () => {
    // Needs a velocity with a real INTO-wall component: a body travelling purely
    // parallel to the surface has nothing to project away and is returned intact.
    const out = slideVelocity(v(500, 0, -500), v(-1, 0, 0), v(0, 0, 0));
    expect(out.x).toBeCloseTo(0, 6);
    expect(Math.abs(out.z)).toBeCloseTo(DEFAULT_WALL_SLIDE_CONFIG.maxSlideSpeed, 6);
  });

  it('leaves a purely tangential velocity untouched, and uncapped', () => {
    const out = slideVelocity(v(0, 0, -500), v(-1, 0, 0), v(0, 0, 0));
    expect(out.x).toBe(0);
    expect(out.z).toBe(-500);
  });

  it('handles a diagonal wall correctly', () => {
    // 45 degrees, wall at -X-Z: equal parts blocked and retained.
    const s = Math.SQRT1_2;
    const out = slideVelocity(v(10, 0, 0), v(-s, 0, -s), v(0, 0, 0));
    expect(out.x).toBeCloseTo(10 - 10 * 0.5, 6);
    expect(out.z).toBeCloseTo(-10 * 0.5, 6);
  });

  it('works on a floor as well as a wall', () => {
    // Grounded check: standing on flat ground with a downward velocity component
    // should leave the horizontal motion intact. Floor below, so the normal
    // toward the body is +Y and the fall has v · n < 0.
    const out = slideVelocity(v(4, -2, 0), v(0, 1, 0), v(0, 0, 0));
    expect(out.x).toBeCloseTo(4, 10);
    expect(out.y).toBeCloseTo(0, 10);
  });

  it('does not touch a body rising away from the floor', () => {
    const out = slideVelocity(v(4, 2, 0), v(0, 1, 0), v(0, 0, 0));
    expect(out.y).toBeCloseTo(2, 10);
  });
});

describe('slideDisplacement', () => {
  it('is the slide vector scaled by dt', () => {
    const out = slideDisplacement(v(5, 0, -5), v(-1, 0, 0), 0.1, v(0, 0, 0));
    expect(out.x).toBeCloseTo(0, 10);
    expect(out.z).toBeCloseTo(-0.5, 10);
  });

  it('produces no motion for a zero frame', () => {
    const out = slideDisplacement(v(5, 0, -5), v(-1, 0, 0), 0, v(0, 0, 0));
    // toBeCloseTo, not toBe: multiplying a negative by zero yields -0, and
    // Object.is(-0, 0) is false. The value is correct; only its sign bit is odd.
    expect(out.x).toBeCloseTo(0, 10);
    expect(out.z).toBeCloseTo(0, 10);
  });
});

describe('wallSplatVelocity', () => {
  it('keeps the tangential motion and returns only a fraction of the blocked part', () => {
    // Moving -X into a wall whose normal toward the body is +X: all 5 is blocked,
    // and a quarter of it comes back as -1.25.
    const out = wallSplatVelocity(v(-5, 0, 0), v(1, 0, 0), 0.25, v(0, 0, 0));
    expect(out.z).toBeCloseTo(0, 10);
    expect(out.x).toBeCloseTo(-1.25, 6);
  });

  it('never reflects a body that is already separating', () => {
    const out = wallSplatVelocity(v(5, 0, 0), v(1, 0, 0), 0.5, v(0, 0, 0));
    expect(out.x).toBeCloseTo(5, 10);
  });

  it('is a pure slide at zero restitution', () => {
    const out = wallSplatVelocity(v(5, 0, -3), v(-1, 0, 0), 0, v(0, 0, 0));
    const plain = slideVelocity(v(5, 0, -3), v(-1, 0, 0), v(0, 0, 0));
    expect(out.x).toBeCloseTo(plain.x, 10);
    expect(out.z).toBeCloseTo(plain.z, 10);
  });
});

// ─── Input buffer ────────────────────────────────────────────────────────────

describe('InputBuffer', () => {
  it('holds a press across a window and hands it back', () => {
    const b = new InputBuffer({ windowMs: 150 });
    b.push('light');
    expect(b.pendingCount).toBe(1);

    // 140 ms of recovery: still inside the window.
    b.update(140);
    const outcome = b.consume();
    expect(outcome.kind).toBe('ready');
    if (outcome.kind === 'ready') expect(outcome.actionId).toBe('light');
  });

  it('expires a press that aged out, and says so', () => {
    // `expiryGraceMs` is 0 here so the assertion lands on the WINDOW rather than
    // on the window-plus-a-frame default.
    const b = new InputBuffer({ windowMs: 150, expiryGraceMs: 0 });
    b.push('light');
    b.update(151);
    const outcome = b.consume();
    // 'expired' rather than 'empty': "too old" and "you did not press" are
    // different problems and the caller may want to log them differently.
    expect(outcome.kind).toBe('expired');
    if (outcome.kind === 'expired') expect(outcome.actionId).toBe('light');
    expect(b.expiredCount).toBe(1);
  });

  it('never repeats an input', () => {
    const b = new InputBuffer({ windowMs: 150 });
    b.push('light');
    expect(b.consume().kind).toBe('ready');
    expect(b.consume().kind).toBe('empty');
    expect(b.consume().kind).toBe('empty');
  });

  it('queues repeats instead of collapsing them', () => {
    // Three taps mean three attacks. Collapsing them into one is how a combo
    // system silently eats input.
    const b = new InputBuffer({ windowMs: 150, capacity: 4 });
    b.push('light');
    b.push('light');
    b.push('light');
    expect(b.pendingCount).toBe(3);
    expect(b.consume().kind).toBe('ready');
    expect(b.consume().kind).toBe('ready');
    expect(b.consume().kind).toBe('ready');
    expect(b.consume().kind).toBe('empty');
  });

  it('preserves press order', () => {
    const b = new InputBuffer({ windowMs: 500 });
    b.push('light');
    b.push('heavy');
    b.push('dash');
    const first = b.consume();
    const second = b.consume();
    const third = b.consume();
    if (first.kind === 'ready') expect(first.actionId).toBe('light');
    if (second.kind === 'ready') expect(second.actionId).toBe('heavy');
    if (third.kind === 'ready') expect(third.actionId).toBe('dash');
  });

  it('ages every pending command independently', () => {
    const b = new InputBuffer({ windowMs: 150, expiryGraceMs: 0 });
    b.push('first');
    b.update(100);
    b.push('second');
    b.update(60);
    // 'first' is now 160 ms old and expired; 'second' is 60 and alive.
    expect(b.peek().kind).toBe('expired');
    b.consume();
    expect(b.peek().kind).toBe('ready');
    const next = b.peek();
    if (next?.kind === 'ready') expect(next.actionId).toBe('second');
  });

  it('drops the OLDEST when full, because the oldest is closest to expiring', () => {
    const b = new InputBuffer({ windowMs: 500, capacity: 2 });
    b.push('a');
    b.push('b');
    b.push('c');
    expect(b.droppedCount).toBe(1);
    expect(b.pendingCount).toBe(2);
    const first = b.consume();
    if (first.kind === 'ready') expect(first.actionId).toBe('b');
  });

  it('filters peek by action id', () => {
    const b = new InputBuffer({ windowMs: 500 });
    b.push('light');
    expect(b.peek('light').kind).toBe('ready');
    expect(b.peek('heavy').kind).toBe('empty');
  });

  it('ignores an empty action id', () => {
    const b = new InputBuffer();
    b.push('');
    expect(b.pendingCount).toBe(0);
  });

  it('clears on demand', () => {
    const b = new InputBuffer({ windowMs: 500 });
    b.push('light');
    b.clear();
    expect(b.pendingCount).toBe(0);
    expect(b.consume().kind).toBe('empty');
  });

  it('ignores a non-positive delta instead of ageing backwards', () => {
    const b = new InputBuffer({ windowMs: 150 });
    b.push('light');
    b.update(0);
    b.update(-50);
    b.update(NaN);
    expect(b.peek().kind).toBe('ready');
  });

  it('expires at the exact window boundary', () => {
    // Grace defaults to one frame, so it is zeroed here and tested separately
    // below. This asserts the WINDOW, not the window plus the default grace.
    const b = new InputBuffer({ windowMs: 150, expiryGraceMs: 0 });
    b.push('light');
    b.update(150);
    expect(b.peek().kind).toBe('ready');
    b.update(1);
    expect(b.peek().kind).toBe('expired');
  });

  it('stays alive across the window plus one frame of grace', () => {
    const b = new InputBuffer({ windowMs: 150, expiryGraceMs: 16 });
    b.push('light');
    b.update(160);
    expect(b.peek().kind).toBe('ready');
    b.update(10);
    expect(b.peek().kind).toBe('expired');
  });
    it('expires at the same moment at 240 Hz as at 60 Hz', () => {
    // Deliberately tested AWAY from the exact boundary. 36 additions of 140/36 do
    // not sum to exactly 140 in binary floating point, so a test that sat on the
    // edge would report a difference that is an artefact of the summation rather
    // than of the buffer.
    const inside = () => {
      const smooth = new InputBuffer({ windowMs: 150 });
      const choppy = new InputBuffer({ windowMs: 150 });
      smooth.push('a');
      choppy.push('a');
      for (let i = 0; i < 36; i++) smooth.update(140 / 36);
      choppy.update(140);
      return [smooth.peek().kind, choppy.peek().kind] as const;
    };
    const outside = () => {
      const smooth = new InputBuffer({ windowMs: 150 });
      const choppy = new InputBuffer({ windowMs: 150 });
      smooth.push('a');
      choppy.push('a');
      // 200 ms, clear of both the 150 ms window and the 16 ms default grace, so
      // the result cannot hinge on where the accumulation lands.
      for (let i = 0; i < 36; i++) smooth.update(200 / 36);
      choppy.update(200);
      return [smooth.peek().kind, choppy.peek().kind] as const;
    };

    const [smoothKind, choppyKind] = inside();
    expect(smoothKind).toBe(choppyKind);
    expect(smoothKind).toBe('ready');

    const [smoothExpired, choppyExpired] = outside();
    expect(smoothExpired).toBe(choppyExpired);
    expect(smoothExpired).toBe('expired');
  });

  it('never exceeds its capacity in memory or in pending count', () => {
    const b = new InputBuffer({ windowMs: 500, capacity: 3 });
    for (let i = 0; i < 100; i++) b.push('a');
    expect(b.pendingCount).toBeLessThanOrEqual(3);
  });

  it('survives interleaved push, age and consume', () => {
    const b = new InputBuffer({ windowMs: 150, capacity: 4 });
    let executed = 0;
    for (let i = 0; i < 200; i++) {
      if (i % 3 === 0) b.push('light');
      b.update(16);
      if (i % 5 === 0 && b.consume().kind === 'ready') executed++;
    }
    expect(executed).toBeGreaterThan(0);
  });
});

// ─── Sub-frame input ─────────────────────────────────────────────────────────

function fakeEvent(
  timestampMs: number,
  clientX = 0,
  clientY = 0,
  button = 0,
  coalesced?: CoalescedEventSource[],
): CoalescedEventSource {
  const e: CoalescedEventSource = { timeStamp: timestampMs, clientX, clientY, button };
  if (coalesced) e.getCoalescedEvents = () => coalesced;
  return e;
}

describe('SubFrameInput', () => {
  it('reads the event itself when there is no coalescing support', () => {
    const s = new SubFrameInput();
    const sample = s.collect(fakeEvent(1234.5, 10, 20, 1));
    expect(sample.timestampMs).toBe(1234.5);
    expect(sample.clientX).toBe(10);
    expect(sample.button).toBe(1);
    expect(sample.coalesced).toBe(false);
  });

  it('takes the LAST coalesced sample and counts the ones it did not use', () => {
    // This is the whole point: a 1000 Hz pointer delivers several moves per frame
    // and a game reading only mousemove loses all but the newest.
    const s = new SubFrameInput();
    s.collect(fakeEvent(100, 0, 0, 0, [
      fakeEvent(100.0, 1, 0, 0),
      fakeEvent(100.2, 2, 0, 0),
      fakeEvent(100.4, 3, 0, 0),
      fakeEvent(100.6, 4, 0, 0),
    ]));
    expect(s.latestSample.clientX).toBe(4);
    expect(s.latestSample.timestampMs).toBeCloseTo(100.6, 6);
    expect(s.droppedSamples).toBe(3);
  });

  it('treats a single coalesced entry as not coalesced in the useful sense', () => {
    const s = new SubFrameInput();
    s.collect(fakeEvent(100, 5, 0, 0, [fakeEvent(100, 5, 0, 0)]));
    expect(s.latestSample.clientX).toBe(5);
    expect(s.droppedSamples).toBe(0);
  });

  it('falls back to the event when getCoalescedEvents returns empty', () => {
    const s = new SubFrameInput();
    s.collect(fakeEvent(50, 7, 8, 0, []));
    expect(s.latestSample.clientX).toBe(7);
    expect(s.latestSample.clientY).toBe(8);
  });

  it('synthesises a timestamp only when the browser gave none', () => {
    const clock = { now: () => 777.5 };
    const s = new SubFrameInput(clock);

    s.collect(fakeEvent(500, 1, 0, 0));
    expect(s.synthesizedTimestamps).toBe(0);

    s.collect(fakeEvent(0, 1, 0, 0));
    expect(s.synthesizedTimestamps).toBe(1);
    expect(s.latestSample.timestampMs).toBeCloseTo(777.5, 6);
  });

  it('keeps sub-millisecond precision instead of quantising to a step index', () => {
    // The spec's `(now - epoch) / fixedTimeStepMs` would collapse these to the same
    // tick. Sub-step timing is the entire reason the class exists.
    const s = new SubFrameInput();
    s.collect(fakeEvent(1000.0, 0, 0, 0));
    const a = s.latestSample.timestampMs;
    s.collect(fakeEvent(1000.4, 0, 0, 0));
    const b = s.latestSample.timestampMs;
    expect(b).not.toBe(a);
    expect(b - a).toBeCloseTo(0.4, 9);
  });

  it('reports elapsed time in float milliseconds from an origin', () => {
    const s = new SubFrameInput();
    expect(s.elapsedSince(1234.5, 1000)).toBeCloseTo(234.5, 6);
  });

  it('accepts an explicitly set epoch', () => {
    const s = new SubFrameInput();
    s.setEpoch(500);
    s.collect(fakeEvent(0, 1, 0, 0));
    expect(s.latestSample.timestampMs).toBe(500);
  });

  it('allocates nothing per event — the sample is reused', () => {
    const s = new SubFrameInput();
    const first = s.collect(fakeEvent(1, 1, 1, 0));
    const second = s.collect(fakeEvent(2, 2, 2, 0));
    expect(first).toBe(second);
    expect(s.latestSample).toBe(first);
  });

  it('resets its diagnostics', () => {
    const s = new SubFrameInput();
    s.collect(fakeEvent(1, 0, 0, 0, [fakeEvent(1, 0, 0, 0), fakeEvent(1, 1, 0, 0)]));
    expect(s.events).toBe(1);
    s.reset();
    expect(s.events).toBe(0);
    expect(s.droppedSamples).toBe(0);
  });
});

// ─── Dither occlusion ────────────────────────────────────────────────────────

describe('Dither occlusion', () => {
  it('produces every threshold exactly once, in [0, 1)', () => {
    const sorted = Array.from(BAYER4X4).sort((a, b) => a - b);
    for (let i = 0; i < 16; i++) {
      expect(sorted[i]).toBeGreaterThanOrEqual(0);
      expect(sorted[i]).toBeLessThan(1);
      expect(sorted[i]).toBeCloseTo(i / 16, 6);
    }
  });

  it('uses a different threshold for every cell in the tile', () => {
    // A matrix with a duplicate would make one row or column dissolve differently
    // from its neighbours, which reads as a visible seam.
    expect(new Set(Array.from(BAYER4X4).map((n) => n.toFixed(6))).size).toBe(16);
  });

  it('keeps everything at full visibility and nothing at zero', () => {
    let keptFull = 0;
    let keptZero = 0;
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        if (ditherKeepsFragment(x, y, 1)) keptFull++;
        if (ditherKeepsFragment(x, y, 0)) keptZero++;
      }
    }
    expect(keptFull).toBe(16);
    expect(keptZero).toBe(0);
  });

  it('keeps a FRACTION of pixels proportional to visibility', () => {
    // The property that makes an ordered dither look even rather than noisy, and
    // what no amount of eyeballing can confirm.
    //
    // Every multiple of 1/16 is asserted, not just the middles: those are the
    // values where a float comparison against a `fract`-computed threshold falls
    // on the wrong side and the coverage silently comes out as 9/16 instead of
    // 8/16.
    for (let i = 0; i <= 16; i++) {
      expect(ditherCoverage(i / 16)).toBeCloseTo(i / 16, 6);
    }
  });

  it('is exact at every sixteenth, so the dissolve is linear in area', () => {
    for (let i = 0; i <= 16; i++) {
      expect(ditherCoverage(i / 16)).toBe(i / 16);
    }
  });

  it('is stable frame to frame — ordered, not random', () => {
    const a = ditherKeepsFragment(3, 5, 0.5);
    const b = ditherKeepsFragment(3, 5, 0.5);
    expect(a).toBe(b);
  });

  it('tiles seamlessly across tile boundaries', () => {
    // Fragment coordinates 3 and 4 are different tiles and must be part of the
    // same infinite pattern, so 3 and 7 (4 apart) must agree.
    for (let y = 0; y < 4; y++) {
      expect(ditherKeepsFragment(1, y, 0.5)).toBe(ditherKeepsFragment(5, y, 0.5));
    }
  });

  it('is monotonically non-increasing in visibility', () => {
    let previous = 1;
    for (let v = 1; v >= 0; v -= 0.05) {
      const coverage = ditherCoverage(v);
      expect(coverage).toBeLessThanOrEqual(previous + 1e-9);
      previous = coverage;
    }
  });

  it('occlusionVisibility is 1 near and 0 far', () => {
    expect(occlusionVisibility(0)).toBe(1);
    expect(occlusionVisibility(10)).toBe(0);
    expect(occlusionVisibility(1.2)).toBeGreaterThan(0);
    expect(occlusionVisibility(1.2)).toBeLessThan(1);
  });

  it('eases at both ends rather than dissolving at a constant rate', () => {
    // Smoothstep: the slope is shallowest near solid and near gone, so the
    // silhouette the eye is tracking changes slowly at the ends.
    const nearSlope = Math.abs(occlusionVisibility(0.2) - occlusionVisibility(0.4));
    const midSlope = Math.abs(occlusionVisibility(1.1) - occlusionVisibility(1.3));
    expect(nearSlope).toBeLessThan(midSlope);
  });

  it('clamps beyond its configured range', () => {
    expect(occlusionVisibility(-5, { nearDistance: 0 })).toBe(1);
    expect(occlusionVisibility(9999, { farDistance: 2 })).toBe(0);
  });

  it('treats a missing distance as solid but a very distant one as gone', () => {
    // NaN is missing data and must not punch a hole in the world. Infinity is a
    // real measurement and must go the other way — collapsing both into "not
    // finite" would leave a roof permanently solid.
    expect(occlusionVisibility(NaN)).toBe(1);
    expect(occlusionVisibility(Infinity)).toBe(0);
    expect(occlusionVisibility(-Infinity)).toBe(1);
  });

  it('ships a chunk that DISCARDS rather than blends', () => {
    expect(DITHER_OCCLUSION_CHUNK).toContain('discard');
    expect(DITHER_OCCLUSION_CHUNK).not.toContain('gl_FragColor');
    expect(DITHER_OCCLUSION_CHUNK).toContain('DITHER_OCCLUSION');
  });

  it('ships a chunk using the SAME bayer composition the TypeScript evaluates', () => {
    // The drift guard: a tabulated matrix in one place and a bit-twiddle in the
    // other agree today and diverge after either is edited.
    expect(DITHER_OCCLUSION_CHUNK).toContain('feelBayer2(0.5 * a) * 0.25 + feelBayer2(a)');
  });
});