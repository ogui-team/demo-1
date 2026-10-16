// File: client/src/2-systems/render/cinematic/FlythroughShots.ts
//
// WHAT THIS IS
// ------------
// The shot list for the cinematic fly-through: six camera moves, each with its
// own path shape, speed, lens behaviour, and time of day. This file is PURE —
// no three.js, no engine, no DOM — so the path maths is unit-testable and, more
// importantly, so the same shot list can be evaluated against the generated
// showcase terrain AND against the real loaded world. Only the height sampler
// differs between those two stages.
//
// WHY PARAMETRIC PATHS INSTEAD OF HAND-PLACED WAYPOINTS
// ----------------------------------------------------
// A waypoint list is authored against one specific terrain. Change the noise
// seed and the camera flies into a hillside; the fix is to re-author the shot.
// A parametric orbit (start angle, sweep, radius profile, altitude profile)
// only needs the terrain to EXIST at a sane scale, and the terrain-following
// clamp in `buildShotTracks` does the rest. That is what lets the same six
// shots fly over the showcase landscape and over the loaded Aurelia world
// without either one being special-cased.
//
// ARC-LENGTH PARAMETERISATION
// ---------------------------
// A track is resampled into evenly spaced points and the camera advances by
// DISTANCE, not by `u`. Without that, "80 m/s" would mean 80 m per unit of
// `u` rather than 80 m per second, and a shot that sweeps a wide arc would
// visibly accelerate through its own corners — the exact artefact that makes a
// scripted camera read as "on rails".

import { clamp, lerp, smoothQuintic } from './ShowcaseNoise';

/** Anything that can answer "how high is the ground at (x, z)". */
export type HeightSampler = (x: number, z: number) => number;

/**
 * Per-shot lighting and atmosphere. Colours are `0xRRGGBB` integers because
 * that is what `THREE.Color.setHex` and the engine's fog setters take; keeping
 * them as numbers (rather than `THREE.Color` instances) is what lets this file
 * stay free of a three.js import.
 */
export interface FlythroughEnvironment {
  readonly sunAzimuthDegrees: number;
  readonly sunElevationDegrees: number;
  readonly sunColor: number;
  readonly sunIntensity: number;
  readonly ambientColor: number;
  readonly ambientIntensity: number;
  readonly fogColor: number;
  readonly fogDensity: number;
  readonly waterColor: number;
  /** Sky gradient, zenith → horizon. */
  readonly skyTop: number;
  readonly skyBottom: number;
}

/** A camera move. All distances in metres, all angles in radians. */
export interface FlythroughShot {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;

  /** Start azimuth around the landscape centre, in radians. */
  readonly angleStart: number;
  /** Signed sweep. Negative sweeps the other way round. */
  readonly angleSweep: number;
  readonly radiusStart: number;
  readonly radiusEnd: number;
  /** Radial undulation amplitude, metres. */
  readonly radiusWave: number;

  /** Height above the ground at the start / end of the shot, metres. */
  readonly altitudeStart: number;
  readonly altitudeEnd: number;
  /** Vertical undulation amplitude, metres. */
  readonly altitudeWave: number;
  readonly waveCycles: number;

  /** Cruise speed in m/s, before the accel/decel envelope and the user multiplier. */
  readonly baseSpeed: number;
  /** How far ahead along the path the camera looks, as a fraction of the track. */
  readonly lookAhead: number;
  /** Hard floor on clearance above the ground, metres. */
  readonly terrainClearance: number;
  /** Radians of bank per rad/s of heading change. */
  readonly rollGain: number;
  readonly maxRollRadians: number;

  readonly fovBase: number;
  /** Extra FOV at full speed. This is the "speed rush" — it reads as acceleration. */
  readonly fovSpeedBoost: number;
  readonly fovMin: number;
  readonly fovMax: number;

  readonly env: FlythroughEnvironment;
}

/**
 * One shot baked into world space.
 *
 * `positions` holds `sampleCount` XYZ triples sampled at even `u` intervals —
 * NOT at even arc length. Even-`u` sampling plus an arc-length lookup table is
 * the cheaper of the two: the table is walked by index, and the terrain clamp
 * only has to run once per sample rather than once per query.
 */
export interface ShotTrack {
  readonly shot: FlythroughShot;
  readonly positions: Float32Array;
  readonly sampleCount: number;
  /** Cumulative distance at each sample, `sampleCount` entries, `arc[0] === 0`. */
  readonly arc: Float32Array;
  /** Total path length in metres. */
  readonly length: number;
  /** Floor the terrain clamp pushed the path up to, metres. */
  readonly maxClampMetres: number;
}

/** Number of samples per track. 256 over a ~4 km shot is ~16 m resolution. */
export const SHOT_SAMPLE_COUNT = 256;

// ─── Time-of-day presets ──────────────────────────────────────────────────
//
// FOG DENSITY IS WHAT HIDES THE EDGE OF THE WORLD, NOT THE FAR PLANE.
//
// The field is a finite mesh, so it has an edge, and the edge is terrain at the
// full rim height. When the draw distance was 5 km the edge sat at 6.1 km and was
// therefore beyond the clip plane — invisible, by accident. Raising the far plane
// to track the field size (2.4x) put the clip at 29.5 km, which is nowhere near
// hiding anything, and the world's silhouette appeared as a hard cut against the
// sky.
//
// The far plane cannot solve it: the shots orbit at a radius comparable to the
// field radius, so any clip plane far enough to matter is also far enough to
// expose the edge. Fog can. At density 0.0004 an object at 6 km is 99.7% fogged,
// which is total invisibility, while everything inside 2 km is still clear.
//
// So the densities below are chosen to SATURATE BEFORE THE FIELD EDGE, and they
// are the reason the horizon reads as haze rather than as a boundary. Raising the
// far plane again would undo that.

const GOLDEN_HOUR: FlythroughEnvironment = {
  sunAzimuthDegrees: 118,
  sunElevationDegrees: 14,
  sunColor: 0xffb066,
  sunIntensity: 1.6,
  ambientColor: 0x4a5a78,
  ambientIntensity: 0.55,
  fogColor: 0xd8a070,
  fogDensity: 0.00035,
  waterColor: 0x2f5f78,
  skyTop: 0x2f5f9e,
  skyBottom: 0xd8a070,
};

const DUSK: FlythroughEnvironment = {
  sunAzimuthDegrees: 96,
  sunElevationDegrees: 11,
  sunColor: 0xff7a4a,
  sunIntensity: 1.15,
  ambientColor: 0x2c3550,
  ambientIntensity: 0.5,
  fogColor: 0x6a4a66,
  fogDensity: 0.00048,
  waterColor: 0x24304a,
  skyTop: 0x1b2a55,
  skyBottom: 0x6a4a66,
};

/** Noon stays the clearest, and is the rung that shows the haze is deliberate. */
const HIGH_NOON: FlythroughEnvironment = {
  sunAzimuthDegrees: 200,
  sunElevationDegrees: 62,
  sunColor: 0xfff4de,
  sunIntensity: 1.9,
  ambientColor: 0x9fc0e8,
  ambientIntensity: 0.75,
  fogColor: 0xbcd6e8,
  fogDensity: 0.00026,
  waterColor: 0x2f7fa0,
  skyTop: 0x2f6fbf,
  skyBottom: 0xbcd6e8,
};

const EARLY_MORNING: FlythroughEnvironment = {
  sunAzimuthDegrees: 62,
  sunElevationDegrees: 26,
  sunColor: 0xffe0b0,
  sunIntensity: 1.65,
  ambientColor: 0x88a8cc,
  ambientIntensity: 0.62,
  fogColor: 0xc8d8e0,
  fogDensity: 0.00032,
  waterColor: 0x3a7d96,
  skyTop: 0x3572b8,
  skyBottom: 0xc8d8e0,
};

const BLUE_HOUR: FlythroughEnvironment = {
  sunAzimuthDegrees: 250,
  sunElevationDegrees: 12,
  sunColor: 0x8fa6d8,
  sunIntensity: 0.95,
  ambientColor: 0x36406a,
  ambientIntensity: 0.62,
  fogColor: 0x46527a,
  fogDensity: 0.00044,
  waterColor: 0x1d2440,
  skyTop: 0x101a3a,
  skyBottom: 0x46527a,
};

const NIGHT: FlythroughEnvironment = {
  sunAzimuthDegrees: 285,
  sunElevationDegrees: 30,
  sunColor: 0x9fb4e8,
  sunIntensity: 0.7,
  ambientColor: 0x1e2440,
  ambientIntensity: 0.5,
  fogColor: 0x101828,
  fogDensity: 0.0006,
  waterColor: 0x0d1526,
  skyTop: 0x05070f,
  skyBottom: 0x101828,
};

/** Full daylight override: high sun, bright sky, low fog. */
export const DAY: FlythroughEnvironment = {
  sunAzimuthDegrees: 180,
  sunElevationDegrees: 62,
  sunColor: 0xfff4de,
  sunIntensity: 1.9,
  ambientColor: 0x9fc0e8,
  ambientIntensity: 0.75,
  fogColor: 0xbcd6e8,
  fogDensity: 0.00026,
  waterColor: 0x2f7fa0,
  skyTop: 0x2f6fbf,
  skyBottom: 0xbcd6e8,
};

// ─── The shot list ───────────────────────────────────────────────────────

/**
 * Six shots, ordered so consecutive cuts also change the LIGHT. A fly-through
 * that stays in one lighting condition for two shots reads as one long shot and
 * loses the "tech demo reel" rhythm entirely.
 */
export const SHOWCASE_SHOTS: readonly FlythroughShot[] = [
  {
    id: 'ridge-run',
    title: 'RIDGE RUN',
    subtitle: 'High pass over the outer rim at 95 m/s',
    angleStart: 0.35,
    angleSweep: 1.45,
    radiusStart: 2050,
    radiusEnd: 1150,
    radiusWave: 90,
    altitudeStart: 215,
    altitudeEnd: 130,
    altitudeWave: 45,
    waveCycles: 2,
    baseSpeed: 95,
    lookAhead: 0.035,
    terrainClearance: 70,
    rollGain: 0.5,
    maxRollRadians: 0.38,
    fovBase: 70,
    fovSpeedBoost: 18,
    fovMin: 62,
    fovMax: 96,
    env: GOLDEN_HOUR,
  },
  {
    id: 'valley-descent',
    title: 'VALLEY DESCENT',
    subtitle: 'Spiralling down into the basin, lens widening',
    angleStart: 2.1,
    angleSweep: -2.25,
    radiusStart: 900,
    radiusEnd: 320,
    radiusWave: 60,
    altitudeStart: 420,
    altitudeEnd: 45,
    altitudeWave: 30,
    waveCycles: 3,
    baseSpeed: 74,
    lookAhead: 0.05,
    terrainClearance: 45,
    rollGain: 0.62,
    maxRollRadians: 0.46,
    fovBase: 66,
    fovSpeedBoost: 26,
    fovMin: 60,
    fovMax: 100,
    env: DUSK,
  },
  {
    id: 'lake-skim',
    title: 'LAKE SKIM',
    subtitle: 'Eight metres above the water, maximum roll',
    angleStart: 4.6,
    angleSweep: 2.65,
    radiusStart: 210,
    radiusEnd: 560,
    radiusWave: 45,
    altitudeStart: 12,
    altitudeEnd: 26,
    altitudeWave: 6,
    waveCycles: 4,
    baseSpeed: 62,
    lookAhead: 0.028,
    terrainClearance: 9,
    rollGain: 0.85,
    maxRollRadians: 0.55,
    fovBase: 78,
    fovSpeedBoost: 16,
    fovMin: 70,
    fovMax: 98,
    env: HIGH_NOON,
  },
  {
    id: 'canyon-run',
    title: 'CANYON RUN',
    subtitle: 'Tight radius, hard banking, morning haze',
    angleStart: 1.15,
    angleSweep: -3.4,
    radiusStart: 430,
    radiusEnd: 300,
    radiusWave: 110,
    altitudeStart: 55,
    altitudeEnd: 38,
    altitudeWave: 18,
    waveCycles: 5,
    baseSpeed: 88,
    lookAhead: 0.032,
    terrainClearance: 26,
    rollGain: 0.95,
    maxRollRadians: 0.6,
    fovBase: 72,
    fovSpeedBoost: 22,
    fovMin: 64,
    fovMax: 100,
    env: EARLY_MORNING,
  },
  {
    id: 'mountain-pass',
    title: 'MOUNTAIN PASS',
    subtitle: 'Climbing back out through the far ridge',
    angleStart: 5.4,
    angleSweep: 1.6,
    radiusStart: 1450,
    radiusEnd: 620,
    radiusWave: 130,
    altitudeStart: 90,
    altitudeEnd: 330,
    altitudeWave: 55,
    waveCycles: 2,
    baseSpeed: 68,
    lookAhead: 0.045,
    terrainClearance: 55,
    rollGain: 0.55,
    maxRollRadians: 0.42,
    fovBase: 68,
    fovSpeedBoost: 20,
    fovMin: 62,
    fovMax: 96,
    env: BLUE_HOUR,
  },
  {
    id: 'orbit-reveal',
    title: 'ORBIT REVEAL',
    subtitle: 'Slow high orbit, night, heaviest fog',
    angleStart: 3.3,
    angleSweep: 1.25,
    radiusStart: 2000,
    radiusEnd: 1500,
    radiusWave: 70,
    altitudeStart: 460,
    altitudeEnd: 205,
    altitudeWave: 70,
    waveCycles: 1,
    baseSpeed: 76,
    lookAhead: 0.02,
    terrainClearance: 110,
    rollGain: 0.35,
    maxRollRadians: 0.3,
    fovBase: 62,
    fovSpeedBoost: 14,
    fovMin: 56,
    fovMax: 88,
    env: NIGHT,
  },
];

// ─── Path evaluation ─────────────────────────────────────────────────────

/**
 * Evaluate the raw parametric path into `out` (XYZ). No terrain awareness.
 *
 * The altitude is `altitudeStart + t*(altitudeEnd - altitudeStart)` where `t` is
 * the SHAPE-eased progress, not the raw `u`. Easing the shape (rather than the
 * speed) is what gives each shot its own acceleration character while keeping
 * `baseSpeed` meaningful as a cruise figure: the speed envelope below only
 * ramps the first and last 12% of the shot for the cut.
 */
export function evaluateShotPath(shot: FlythroughShot, u: number, out: { x: number; y: number; z: number }): void {
  const clampedU = clamp(u, 0, 1);
  const t = smoothQuintic(clampedU);
  const theta = shot.angleStart + shot.angleSweep * t;
  const radius = lerp(shot.radiusStart, shot.radiusEnd, clampedU)
    + shot.radiusWave * Math.sin(clampedU * Math.PI * 2 * shot.waveCycles);
  const altitude = lerp(shot.altitudeStart, shot.altitudeEnd, t)
    + shot.altitudeWave * Math.sin(clampedU * Math.PI * 2 * shot.waveCycles + 0.7);

  out.x = Math.cos(theta) * radius;
  out.z = Math.sin(theta) * radius;
  // Filled in by the caller from the height sampler; this is the offset above
  // ground, kept separate so the clamp can be applied after the fact.
  out.y = altitude;
}

/**
 * Bake one shot into world space against a height field.
 *
 * The terrain clamp is the reason this function exists rather than a plain
 * sampler: the path is a smooth analytic curve, the terrain is not, and the two
 * cross each other. `terrainClearance` is a hard floor — the camera is lifted
 * above the ground if and only if the curve would otherwise put it below.
 *
 * Lifting rather than redirecting is deliberate. Redirecting the horizontal
 * position would make the camera wander off its authored orbit to dodge a
 * single ridge, and the shot would stop being the shot anybody designed. A
 * vertical lift reads as the camera "pulling up over the hill", which is what a
 * real camera operator would do anyway.
 *
 * `maxClampMetres` is reported so the HUD can show that a shot is being pushed
 * around by the terrain — if a shot is being clamped constantly, that is a
 * terrain-scale problem the demo is entitled to report rather than hide.
 */
export function buildShotTrack(
  shot: FlythroughShot,
  heightAt: HeightSampler,
  sampleCount: number = SHOT_SAMPLE_COUNT,
  radiusScale = 1,
  altitudeScale = 1,
  waterLevel = Number.NEGATIVE_INFINITY,
): ShotTrack {
  const count = Math.max(2, Math.floor(sampleCount));
  const positions = new Float32Array(count * 3);
  const arc = new Float32Array(count);
  const scratch = { x: 0, y: 0, z: 0 };
  let maxClamp = 0;

  for (let index = 0; index < count; index += 1) {
    const u = index / (count - 1);
    evaluateShotPath(shot, u, scratch);

    const x = scratch.x * radiusScale;
    const z = scratch.z * radiusScale;
    const wanted = scratch.y * altitudeScale;
    const ground = heightAt(x, z);
    const floor = Math.max(ground + shot.terrainClearance * altitudeScale, waterLevel + 6);
    const y = Math.max(ground + wanted, floor);
    const clampedBy = y - (ground + wanted);
    if (clampedBy > maxClamp) maxClamp = clampedBy;

    const offset = index * 3;
    positions[offset] = x;
    positions[offset + 1] = y;
    positions[offset + 2] = z;
  }

  let total = 0;
  for (let index = 1; index < count; index += 1) {
    const ax = positions[(index - 1) * 3];
    const ay = positions[(index - 1) * 3 + 1];
    const az = positions[(index - 1) * 3 + 2];
    const bx = positions[index * 3];
    const by = positions[index * 3 + 1];
    const bz = positions[index * 3 + 2];
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    total += Math.sqrt(dx * dx + dy * dy + dz * dz);
    arc[index] = total;
  }

  return { shot, positions, sampleCount: count, arc, length: total, maxClampMetres: maxClamp };
}

/** Bake a whole shot list. See {@link buildShotTrack} for the scale arguments. */
export function buildShotTracks(
  shots: readonly FlythroughShot[],
  heightAt: HeightSampler,
  sampleCount: number = SHOT_SAMPLE_COUNT,
  radiusScale = 1,
  altitudeScale = 1,
  waterLevel = Number.NEGATIVE_INFINITY,
): ShotTrack[] {
  return shots.map((shot) => buildShotTrack(shot, heightAt, sampleCount, radiusScale, altitudeScale, waterLevel));
}

/**
 * Write the track position at normalised arc distance `u` into `out`.
 *
 * `u` is a fraction of the TOTAL LENGTH, not of the sample index — that is the
 * whole point of the arc table. Walking the table instead of lerping between
 * raw samples is what makes the camera advance at a constant speed through a
 * corner where the raw samples bunch up.
 */
export function sampleTrackPosition(track: ShotTrack, u: number, out: { x: number; y: number; z: number }): void {
  const count = track.sampleCount;
  if (track.length <= 0) {
    out.x = track.positions[0];
    out.y = track.positions[1];
    out.z = track.positions[2];
    return;
  }

  const target = clamp(u, 0, 1) * track.length;
  // Binary search the arc table. 256 entries is 8 comparisons — cheaper than
  // the linear scan would be for the back half of every track, and it keeps the
  // cost flat if the sample count is ever raised for a longer shot.
  let low = 0;
  let high = count - 1;
  while (low < high - 1) {
    const mid = (low + high) >>> 1;
    if (track.arc[mid] <= target) low = mid;
    else high = mid;
  }

  const arcLow = track.arc[low];
  const arcHigh = track.arc[high];
  const span = arcHigh - arcLow;
  const t = span > 1e-6 ? (target - arcLow) / span : 0;

  const a = low * 3;
  const b = high * 3;
  out.x = lerp(track.positions[a], track.positions[b], t);
  out.y = lerp(track.positions[a + 1], track.positions[b + 1], t);
  out.z = lerp(track.positions[a + 2], track.positions[b + 2], t);
}

/**
 * Speed floor as a fraction of `baseSpeed`.
 *
 * NOT COSMETIC — the envelope's attack ramp used to start at exactly zero, and
 * `advance()` derives the step from the envelope evaluated AT the current
 * progress. At `u = 0` that is zero, so the progress never left zero, so the
 * envelope stayed at zero: the camera sat motionless in the first frame of the
 * first shot forever, and nothing threw. A feed-forward controller needs a
 * non-zero gain at its own fixed point; the floor is that gain.
 *
 * It is also what a camera operator would do. A cut lands while the camera is
 * still moving, not from a standstill.
 */
export const SHOT_MIN_SPEED_FRACTION = 0.18;

/**
 * Speed envelope across a shot, in `[0, 1]` of `baseSpeed`, floored at
 * {@link SHOT_MIN_SPEED_FRACTION}.
 *
 * Ramps in over the first 12% and eases out over the last 18%. The asymmetry is
 * intentional: a cut wants a fast start, and it wants the camera to still be
 * moving as it reaches the end of the shot so the next shot does not begin from
 * a standstill.
 */
export function shotSpeedEnvelope(u: number): number {
  const attack = smoothQuintic(u / 0.12);
  const release = 1 - smoothQuintic((u - 0.82) / 0.18);
  const shaped = clamp(attack * release, 0, 1);
  return clamp(
    SHOT_MIN_SPEED_FRACTION + (1 - SHOT_MIN_SPEED_FRACTION) * shaped,
    SHOT_MIN_SPEED_FRACTION,
    1,
  );
}

/**
 * Signed heading change rate along a track, in radians per second at unit speed.
 *
 * Used for the bank angle. Computing it from the PATH rather than from the
 * frame-to-frame camera delta is what makes the roll reproducible: the same shot
 * banks the same amount on a 30 fps machine as on a 144 fps one, because the
 * caller scales this by the shot's own speed rather than by real elapsed time.
 */
export function sampleTrackCurvature(track: ShotTrack, u: number): number {
  const ahead = { x: 0, y: 0, z: 0 };
  const behind = { x: 0, y: 0, z: 0 };
  const span = 0.02;
  sampleTrackPosition(track, u + span, ahead);
  sampleTrackPosition(track, u - span, behind);

  const dx = ahead.x - behind.x;
  const dz = ahead.z - behind.z;
  const chord = Math.sqrt(dx * dx + dz * dz);
  if (chord < 1e-4) return 0;

  const aheadAngle = Math.atan2(ahead.z, ahead.x);
  const behindAngle = Math.atan2(behind.z, behind.x);
  // Shortest signed angular difference — the wrap at ±π would otherwise inject a
  // full turn of bogus roll exactly where the camera crosses the ±x axis.
  let delta = aheadAngle - behindAngle;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;

  // Chord length approximates arc length for small spans, which is all this is.
  return (delta / chord) * track.length;
}