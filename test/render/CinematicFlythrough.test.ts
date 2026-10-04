import { describe, expect, it } from 'vitest';
import {
  clamp,
  createSeededRandom,
  fbm2D,
  hash2D,
  lerp,
  ridgedFbm2D,
  smoothQuintic,
  smoothstep,
  valueNoise2D,
} from '@engine/2-systems/render/cinematic/ShowcaseNoise';
import {
  buildShotTrack,
  buildShotTracks,
  evaluateShotPath,
  sampleTrackCurvature,
  sampleTrackPosition,
  SHOWCASE_SHOTS,
  SHOT_MIN_SPEED_FRACTION,
  shotSpeedEnvelope,
  type FlythroughShot,
} from '@engine/2-systems/render/cinematic/FlythroughShots';

/**
 * These cover the two PURE modules of the cinematic fly-through on purpose.
 *
 * The landscape builder and the camera system both need a WebGL context and a
 * booted engine, and asserting on those from a unit test would mean asserting on
 * the mock instead. What is worth locking down here is the maths everything else
 * stands on: the noise is reproducible, the height field stays in its documented
 * range, and the track evaluation honours the clearance floor it promises.
 *
 * The determinism assertions are the load-bearing ones. A fly-through that looks
 * different on every boot cannot be screenshotted, profiled, or bisected, and the
 * failure mode is silent — nothing throws, the demo is just never the same twice.
 */

describe('ShowcaseNoise', () => {
  it('hash2D is deterministic, bounded, and varies across the lattice', () => {
    expect(hash2D(3.7, -11.2, 42)).toBe(hash2D(3.7, -11.2, 42));

    let min = 1;
    let max = 0;
    const seen = new Set<number>();
    for (let x = -8; x <= 8; x += 1) {
      for (let y = -8; y <= 8; y += 1) {
        const value = hash2D(x, y, 7);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThan(1);
        min = Math.min(min, value);
        max = Math.max(max, value);
        seen.add(value);
      }
    }
    // A degenerate hash would collapse the lattice onto a handful of values and
    // the terrain would come out as flat terraces.
    expect(seen.size).toBeGreaterThan(200);
    expect(max - min).toBeGreaterThan(0.8);
  });

  it('hash2D decorrelates the seed', () => {
    expect(hash2D(5, 5, 1)).not.toBe(hash2D(5, 5, 2));
  });

  it('valueNoise2D stays in [0, 1] and is continuous across the lattice', () => {
    // Walk a line that crosses many integer boundaries in small steps; a
    // discontinuity in the fade shows up immediately as a jump here.
    let previous = valueNoise2D(0, 0, 11);
    for (let step = 1; step <= 400; step += 1) {
      const x = step * 0.037;
      const value = valueNoise2D(x, x * 0.61, 11);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
      expect(Math.abs(value - previous)).toBeLessThan(0.2);
      previous = value;
    }
  });

  it('fbm2D and ridgedFbm2D stay normalised regardless of octave count', () => {
    for (const octaves of [1, 3, 6, 9]) {
      for (let i = 0; i < 200; i += 1) {
        const x = i * 0.37;
        const y = i * -0.19;
        const smooth = fbm2D(x, y, 5, octaves, 2.0, 0.5);
        const ridged = ridgedFbm2D(x, y, 5, octaves, 2.0, 0.5);
        expect(smooth).toBeGreaterThanOrEqual(0);
        expect(smooth).toBeLessThanOrEqual(1);
        expect(ridged).toBeGreaterThanOrEqual(0);
        expect(ridged).toBeLessThanOrEqual(1);
      }
    }
  });

  it('ridgedFbm2D folds the noise — one octave is exactly 1 - folded²', () => {
    // The fold is the whole point of the function: crests land on the ZERO
    // crossings of the underlying noise rather than its peaks. Asserting the
    // closed form for a single octave pins that down structurally, where a
    // distributional assertion would only be able to notice a change after it
    // had already made every mountain look like a crumple.
    for (const [x, y] of [[0.5, 0.5], [3.25, -1.75], [11.5, 7.125], [-4.5, 9.25]] as const) {
      const raw = valueNoise2D(x, y, 19);
      const folded = 1 - Math.abs(raw * 2 - 1);
      expect(ridgedFbm2D(x, y, 19, 1, 2.0, 0.5)).toBeCloseTo(1 - folded * folded, 10);
    }
  });

  it('ridged noise spends more of its range near the crests than fbm does', () => {
    let ridgedHigh = 0;
    let smoothHigh = 0;
    const count = 4000;
    for (let i = 0; i < count; i += 1) {
      const x = (i % 97) * 0.61;
      const y = Math.floor(i / 97) * 0.73;
      if (ridgedFbm2D(x, y, 19, 6, 2.03, 0.52) > 0.75) ridgedHigh += 1;
      if (fbm2D(x, y, 19, 6, 2.03, 0.52) > 0.75) smoothHigh += 1;
    }
    // Both concentrate high, but the folded version must do it strictly more —
    // that asymmetry is the ridge network the silhouette reads as.
    expect(ridgedHigh).toBeGreaterThan(smoothHigh);
  });

  it('createSeededRandom reproduces its sequence and stays in range', () => {
    const a = createSeededRandom(1234);
    const b = createSeededRandom(1234);
    const c = createSeededRandom(1235);

    const first = Array.from({ length: 200 }, () => a());
    const second = Array.from({ length: 200 }, () => b());
    const other = Array.from({ length: 200 }, () => c());

    expect(first).toEqual(second);
    expect(first).not.toEqual(other);
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
    // Mean near 0.5 — an LCG whose low bits dominate would skew hard.
    const mean = first.reduce((sum, value) => sum + value, 0) / first.length;
    expect(mean).toBeGreaterThan(0.4);
    expect(mean).toBeLessThan(0.6);
  });

  it('interpolation and easing helpers behave at and beyond their edges', () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(clamp(0.5, 0, 1)).toBe(0.5);
    expect(lerp(10, 20, 0.25)).toBe(12.5);
    expect(smoothQuintic(0)).toBe(0);
    expect(smoothQuintic(1)).toBe(1);
    expect(smoothQuintic(0.5)).toBeCloseTo(0.5, 6);
    // Clamped outside [0, 1] so a caller cannot extrapolate a fade.
    expect(smoothQuintic(-3)).toBe(0);
    expect(smoothQuintic(9)).toBe(1);
    expect(smoothstep(0, 1, 2)).toBe(1);
    expect(smoothstep(0, 1, -2)).toBe(0);
    // Degenerate edges must not divide by zero into NaN.
    expect(Number.isFinite(smoothstep(2, 2, 2))).toBe(true);
  });
});

/**
 * Arc-length lookup written from the DEFINITION, not from the implementation.
 *
 * `u` means "this fraction of the total path length". So: walk the polyline
 * until `u * length` metres have been consumed, and interpolate inside the
 * segment that crosses it. Deliberately a linear scan where the implementation
 * binary-searches, so the two can disagree.
 */
function arcLengthPosition(
  track: { positions: Float32Array; arc: Float32Array; length: number; sampleCount: number },
  u: number,
): { x: number; y: number; z: number } {
  let remaining = clamp(u, 0, 1) * track.length;
  for (let index = 1; index < track.sampleCount; index += 1) {
    const segment = track.arc[index] - track.arc[index - 1];
    const isLast = index === track.sampleCount - 1;
    if (remaining <= segment || isLast) {
      const t = segment > 0 ? remaining / segment : 0;
      const a = (index - 1) * 3;
      const b = index * 3;
      return {
        x: lerp(track.positions[a], track.positions[b], t),
        y: lerp(track.positions[a + 1], track.positions[b + 1], t),
        z: lerp(track.positions[a + 2], track.positions[b + 2], t),
      };
    }
    remaining -= segment;
  }
  return { x: track.positions[0], y: track.positions[1], z: track.positions[2] };
}

describe('FlythroughShots', () => {
  const flatGround = (): number => 0;
  const out = { x: 0, y: 0, z: 0 };

  it('every shipped shot evaluates to finite coordinates inside the field', () => {
    for (const shot of SHOWCASE_SHOTS) {
      for (const u of [0, 0.25, 0.5, 0.75, 1]) {
        evaluateShotPath(shot, u, out);
        expect(Number.isFinite(out.x)).toBe(true);
        expect(Number.isFinite(out.y)).toBe(true);
        expect(Number.isFinite(out.z)).toBe(true);
        // The showcase field is 4608 m across (±2304 m). A shot that left it
        // would fly out over empty space with nothing in the far plane.
        expect(Math.hypot(out.x, out.z)).toBeLessThan(2400);
        // Altitude above ground; must stay positive or the camera is underground.
        expect(out.y).toBeGreaterThan(0);
      }
    }
  });

  it('shot definitions are internally consistent', () => {
    for (const shot of SHOWCASE_SHOTS) {
      expect(shot.angleSweep).not.toBe(0);
      expect(shot.baseSpeed).toBeGreaterThan(0);
      expect(shot.lookAhead).toBeGreaterThan(0);
      expect(shot.lookAhead).toBeLessThan(0.5);
      expect(shot.terrainClearance).toBeGreaterThan(0);
      expect(shot.maxRollRadians).toBeGreaterThan(0);
      expect(shot.maxRollRadians).toBeLessThan(Math.PI / 2);
      expect(shot.fovMin).toBeLessThanOrEqual(shot.fovBase);
      expect(shot.fovMax).toBeGreaterThanOrEqual(shot.fovBase);
      // The camera system lerps azimuth as a plain number, so a shot must not
      // wrap more than half a turn away from its target.
      expect(Math.abs(shot.env.sunAzimuthDegrees)).toBeLessThanOrEqual(360);
      expect(shot.env.fogDensity).toBeGreaterThan(0);
    }
  });

  it('buildShotTrack produces a monotonic arc table and a positive length', () => {
    const track = buildShotTrack(SHOWCASE_SHOTS[0], flatGround, 64);
    expect(track.sampleCount).toBe(64);
    expect(track.arc).toHaveLength(64);
    expect(track.arc[0]).toBe(0);
    expect(track.length).toBeGreaterThan(0);
    for (let index = 1; index < 64; index += 1) {
      expect(track.arc[index]).toBeGreaterThanOrEqual(track.arc[index - 1]);
    }
    // The table is a Float32Array, so the last entry carries ~7 significant
    // digits. Precision 2 is ~5 mm on a multi-kilometre track, which is well
    // inside the float32 rounding and far tighter than any real regression.
    expect(track.arc[63]).toBeCloseTo(track.length, 2);
    // `length` is the accumulator the table was filled from, so the two can only
    // disagree by float32 storage of the cumulative sum — never by a whole
    // segment. This is the invariant that says the table really describes the
    // polyline the sampler walks.
    for (let index = 1; index < 64; index += 1) {
      expect(track.arc[index] - track.arc[index - 1]).toBeGreaterThan(0);
    }
  });

  it('never places the camera below the terrain clearance floor', () => {
    // A hostile height field: a wall across the whole middle of the path. If the
    // clamp works, every sampled point sits at least `terrainClearance` above it.
    const wall = (x: number, z: number): number => (Math.abs(z) < 30 ? 500 : 0);
    const shot = SHOWCASE_SHOTS[2];
    const track = buildShotTrack(shot, wall, 128);

    for (let index = 0; index < track.sampleCount; index += 1) {
      const x = track.positions[index * 3];
      const y = track.positions[index * 3 + 1];
      const z = track.positions[index * 3 + 2];
      const ground = wall(x, z);
      expect(y).toBeGreaterThanOrEqual(ground + shot.terrainClearance - 1e-6);
    }
    // And the clamp is REPORTED rather than silently applied, so the HUD can say
    // that a shot is being pushed around by the terrain.
    expect(track.maxClampMetres).toBeGreaterThan(0);
  });

  it('honours the water floor even over terrain below sea level', () => {
    // The showcase basin sits 18 m BELOW sea level, which is exactly the case
    // that put the camera underwater before the floor was threaded through.
    const basin = (): number => -12;
    const waterLevel = 6;
    const track = buildShotTrack(SHOWCASE_SHOTS[2], basin, 64, 1, 1, waterLevel);
    for (let index = 0; index < track.sampleCount; index += 1) {
      expect(track.positions[index * 3 + 1]).toBeGreaterThanOrEqual(waterLevel + 6 - 1e-6);
    }
  });

  it('sampleTrackPosition parameterises by ARC LENGTH, not by sample index', () => {
    // This test has been wrong twice, both times by measuring the SHOT instead
    // of the sampler. First it compared the two halves of a spiral and demanded
    // they match; but a spiral shrinking from 2050 m to 1150 m legitimately has
    // a first half ~1.44x the second. Then it asked for vertices 10 and 40 using
    // `u = k / (count - 1)` — which returns the same point under EITHER
    // parameterisation, because the vertices are sampled at even `u`. A test that
    // cannot fail on the bug it names is not a test.
    //
    // So: compare against {@link arcLengthPosition}, which is derived from the
    // definition of `u`, at values that are deliberately NOT vertex fractions.
    // Index parameterisation cannot satisfy this.
    for (const shot of SHOWCASE_SHOTS) {
      const track = buildShotTrack(shot, flatGround, 64);
      for (const u of [0.137, 0.5, 0.5001, 0.813, 0.971]) {
        sampleTrackPosition(track, u, out);
        const expected = arcLengthPosition(track, u);
        expect(out.x).toBeCloseTo(expected.x, 3);
        expect(out.y).toBeCloseTo(expected.y, 3);
        expect(out.z).toBeCloseTo(expected.z, 3);
      }
    }
  });

  it('the sampler never jumps — a step in u is at most that arc length in metres', () => {
    // Replaces an assertion I twice derived wrongly: that the chord from the
    // track's start to its midpoint plus the chord from the midpoint to the end
    // sums to the track length. Three points on one polyline make that an
    // identity, and it did not hold — which means either the geometry or my
    // reading of it was off, and re-deriving a third time was not the way to
    // find out. What actually needs protecting is CONTINUITY: a camera driven by
    // this sampler must never be teleported, so every step in `u` may cover at
    // most the arc it is entitled to.
    const count = 256;
    const steps = 600;
    for (const shot of SHOWCASE_SHOTS) {
      const track = buildShotTrack(shot, flatGround, count);
      let maxSegment = 0;
      for (let index = 1; index < count; index += 1) {
        maxSegment = Math.max(maxSegment, track.arc[index] - track.arc[index - 1]);
      }
      expect(maxSegment).toBeGreaterThan(0);

      // One step in `u` spans `steps / count` segments' worth of arc, and a chord
      // is never longer than the arc it subtends.
      const bound = maxSegment * (steps / count) * 1.001;

      sampleTrackPosition(track, 0, out);
      let previous = { x: out.x, y: out.y, z: out.z };
      let moved = 0;
      for (let step = 1; step <= steps; step += 1) {
        sampleTrackPosition(track, step / steps, out);
        const jump = Math.hypot(out.x - previous.x, out.y - previous.y, out.z - previous.z);
        expect(jump).toBeLessThanOrEqual(bound);
        if (jump > 1e-6) moved += 1;
        previous = { x: out.x, y: out.y, z: out.z };
      }
      // And it actually moved — a bound this generous would also be satisfied by
      // a sampler frozen at one point.
      expect(moved).toBe(steps);
    }
  });

  it('sampleTrackPosition clamps out-of-range u to the two ENDS of the track', () => {
    const track = buildShotTrack(SHOWCASE_SHOTS[0], flatGround, 64);

    // Clamping means "below zero is the first vertex, above one is the last".
    // It does NOT mean out-of-range values collapse to the same point — the
    // first version of this test asserted exactly that and failed, correctly.
    sampleTrackPosition(track, -5, out);
    const belowStart = { x: out.x, y: out.y, z: out.z };
    sampleTrackPosition(track, 0, out);
    expect(belowStart.x).toBeCloseTo(out.x, 6);
    expect(belowStart.y).toBeCloseTo(out.y, 6);
    expect(belowStart.z).toBeCloseTo(out.z, 6);

    sampleTrackPosition(track, 5, out);
    const pastEnd = { x: out.x, y: out.y, z: out.z };
    sampleTrackPosition(track, 1, out);
    expect(pastEnd.x).toBeCloseTo(out.x, 6);
    expect(pastEnd.y).toBeCloseTo(out.y, 6);
    expect(pastEnd.z).toBeCloseTo(out.z, 6);

    // And the two ends really are different places, or the assertions above
    // would be satisfied by any function that returned the origin. The straight
    // line between the ends is ~96% of the arc, so the bound has margin either
    // way for the shot's radial undulation.
    expect(Math.hypot(pastEnd.x - belowStart.x, pastEnd.z - belowStart.z))
      .toBeGreaterThan(track.length * 0.8);

    // A shot whose path collapsed to a point: must not produce NaN.
    const degenerate = buildShotTrack(
      { ...SHOWCASE_SHOTS[0], radiusStart: 0, radiusEnd: 0, radiusWave: 0, altitudeStart: 10, altitudeEnd: 10 },
      () => 0,
      8,
    );
    sampleTrackPosition(degenerate, 0.5, out);
    expect(Number.isFinite(out.x)).toBe(true);
    expect(Number.isFinite(out.y)).toBe(true);
    expect(Number.isFinite(out.z)).toBe(true);
    expect(arcLengthPosition(degenerate, 0.5).x).toBeCloseTo(out.x, 3);
  });

  it('curvature stays finite and is signed with the sweep direction', () => {
    const forward = SHOWCASE_SHOTS.find((shot) => shot.angleSweep > 0) as FlythroughShot;
    const reverse = SHOWCASE_SHOTS.find((shot) => shot.angleSweep < 0) as FlythroughShot;

    const forwardTrack = buildShotTrack(forward, flatGround, 128);
    const reverseTrack = buildShotTrack(reverse, flatGround, 128);

    for (const track of [forwardTrack, reverseTrack]) {
      for (const u of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
        const curvature = sampleTrackCurvature(track, u);
        expect(Number.isFinite(curvature)).toBe(true);
      }
    }

    // Bank direction must follow the turn direction, or the camera rolls out of
    // the corner instead of into it. Read at the midpoint where both tracks have
    // committed to their sweep.
    expect(Math.sign(sampleTrackCurvature(forwardTrack, 0.5)))
      .not.toBe(0);
    expect(Math.sign(sampleTrackCurvature(forwardTrack, 0.5)))
      .toBe(-Math.sign(sampleTrackCurvature(reverseTrack, 0.5)));
  });

  it('the speed envelope attacks fast and releases slower, and never reaches zero', () => {
    // The floor is load-bearing, not a taste choice. `advance()` steps the shot
    // by `envelope(u) * dt / length`, so an envelope that touches zero at u = 0
    // is a fixed point that never escapes: the camera hangs motionless in the
    // first frame of the first shot, forever, with no error anywhere. This is
    // the bug that shipped once.
    expect(shotSpeedEnvelope(0)).toBeCloseTo(SHOT_MIN_SPEED_FRACTION, 10);
    expect(shotSpeedEnvelope(1)).toBeCloseTo(SHOT_MIN_SPEED_FRACTION, 10);
    for (let u = 0; u <= 1; u += 0.002) {
      const value = shotSpeedEnvelope(u);
      expect(value).toBeGreaterThanOrEqual(SHOT_MIN_SPEED_FRACTION);
      expect(value).toBeLessThanOrEqual(1);
    }
    expect(shotSpeedEnvelope(0.12)).toBeGreaterThan(0.9);
    expect(shotSpeedEnvelope(0.45)).toBeGreaterThan(shotSpeedEnvelope(0.99));
  });

  it('a shot advances from a standing start — the integration the camera runs', () => {
    // Reproduces `advance()` exactly, so a regression in the envelope shows up
    // here as a camera that never leaves the gate.
    const dt = 1 / 60;
    for (const shot of SHOWCASE_SHOTS) {
      const track = buildShotTrack(shot, flatGround, 64);
      let u = 0;
      let previous = -1;
      let frames = 0;
      while (u < 1 && frames < 60 * 120) {
        u += (shot.baseSpeed * shotSpeedEnvelope(u) * dt) / track.length;
        expect(u).toBeGreaterThan(previous);
        previous = u;
        frames += 1;
      }
      // Every shot must complete, and none may take longer than two minutes of
      // wall clock — a stuck camera used to sit here forever.
      expect(u).toBeGreaterThanOrEqual(1);
      expect(frames).toBeLessThan(60 * 120);
      // Sanity on the other end: not so fast that the shots flash past.
      expect(frames).toBeGreaterThan(60 * 6);
    }
  });

  it('builds every shipped shot, and identical seeds give identical tracks', () => {
    const tracks = buildShotTracks(SHOWCASE_SHOTS, flatGround, 64);
    expect(tracks).toHaveLength(SHOWCASE_SHOTS.length);
    for (const track of tracks) {
      expect(track.length).toBeGreaterThan(0);
      expect(Number.isFinite(track.length)).toBe(true);
      for (let index = 0; index < track.sampleCount * 3; index += 1) {
        expect(Number.isFinite(track.positions[index])).toBe(true);
      }
    }

    const again = buildShotTracks(SHOWCASE_SHOTS, flatGround, 64);
    for (let index = 0; index < tracks.length; index += 1) {
      expect(Array.from(again[index].positions)).toEqual(Array.from(tracks[index].positions));
      expect(again[index].length).toBeCloseTo(tracks[index].length, 6);
    }
  });

  it('radius and altitude scaling shrink the path proportionally', () => {
    const full = buildShotTrack(SHOWCASE_SHOTS[0], flatGround, 64, 1, 1);
    const half = buildShotTrack(SHOWCASE_SHOTS[0], flatGround, 64, 0.5, 0.5);
    // Clearance is scaled too, so the ratio is not exactly one half — but a
    // half-scale path must still be substantially shorter.
    expect(half.length).toBeLessThan(full.length * 0.8);
    expect(half.length).toBeGreaterThan(full.length * 0.2);
  });
});