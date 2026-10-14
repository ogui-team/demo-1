import * as THREE from 'three';

/**
 * DayNightCycle — a deterministic time-of-day driver for the world's lighting.
 *
 * WHY IT IS OPT-IN
 * ----------------
 * AGENTS.md forbids wall-clock / unseeded state on simulation paths, and the
 * engine replays off its own clock. A day/night cycle is a CLIENT visual, but it
 * is still driven here from the caller's elapsed time (the game clock), never
 * `Date.now()`, and it stays OFF by default — nothing changes until a world opts
 * in (e.g. `?daynight=1`) — so every existing level, test and replay is bit-for-bit
 * unaffected.
 *
 * WHY A PURE `sampleDayNight`
 * ---------------------------
 * The interesting part — "given a time of day, where is the sun and what colour is
 * everything" — is a pure function. It takes one number and returns one object,
 * allocates nothing, and can be unit-tested without a WebGL context, which is the
 * difference between a feature that is verified and a feature that is tuned by eye
 * in the browser. `applyDayNightToScene` is the thin, effectful half that pushes a
 * sample onto whatever lights/fog/sky the active scene already has.
 *
 * TIME OF DAY CONVENTIONS
 * -----------------------
 * `timeOfDay` is a fraction of one full cycle in `[0, 1)`:
 *   0.00 midnight  0.25 sunrise   0.50 noon   0.75 sunset   1.00 == midnight
 * This matches where the values read naturally (0 = start of day-night = midnight)
 * and makes the sun's elevation a single sinusoid: `sin(2π (t - 0.25))` is 0 at
 * sunrise/sunset, +1 at noon, and -1 at midnight, so the sign is day/night.
 */

/** A full day, in seconds, at speed 1.0. Four minutes: long enough to notice, short enough to see the whole arc. */
export const DAY_NIGHT_CYCLE_SECONDS = 240;

/** Two pi. */
const TAU = Math.PI * 2;

/** Peak sun elevation, degrees above the horizon at noon. Kept under 90 so the light never points straight down (a flat shadow). */
const MAX_ELEVATION_DEG = 72;
/** Compass azimuth at t=0 (midnight). Rotates a full 360 over the day. */
const BASE_AZIMUTH_DEG = 90;

/**
 * How far below the horizon, in degrees, the sun must be before the world is
 * fully night, and how far above before it is fully day. The sun brightens/dims
 * across this band around the horizon so dawn and dusk are gradients, not a
 * switch.
 */
const DAYLIGHT_BAND_DEG = 26;

export interface DayNightSample {
  /** Compass azimuth of the sun, degrees. */
  sunAzimuthDeg: number;
  /** Sun elevation, degrees. Negative means below the horizon (night). */
  sunElevationDeg: number;
  /** Hex colour of the directional (sun) light. */
  sunColor: number;
  /** Intensity of the sun. Zero once it is fully below the horizon. */
  sunIntensity: number;
  /** Hex colour of the ambient/hemisphere fill. */
  ambientColor: number;
  ambientIntensity: number;
  /** Sky dome top and horizon colours. */
  skyTop: number;
  skyHorizon: number;
  /** Fog colour and exponential density. */
  fogColor: number;
  fogDensity: number;
  /** 0 at full day, 1 at full night. Drives stars / night lights / pin-light aims. */
  nightFactor: number;
}

// Gradient anchors as plain hex. Lerped with a module scratch so sampling
// allocates nothing (see the GC notes elsewhere in AGENTS.md §3).
const C_SUN_NOON = 0xfff4e2;
const C_SUN_HORIZON = 0xff9340;
const C_AMBIENT_DAY = 0xc4d8ef;
const C_AMBIENT_NIGHT = 0x2b3550;
const C_SKY_TOP_DAY = 0x4f86c6;
const C_SKY_TOP_NIGHT = 0x0a1230;
const C_SKY_HORIZON_DAY = 0xcfe0f2;
const C_SKY_HORIZON_DUSK = 0xff9e5e;
const C_SKY_HORIZON_NIGHT = 0x151b30;

// Module scratch, reused across every sample — never handed out.
const _a = new THREE.Color();
const _b = new THREE.Color();
const _c = new THREE.Color();

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Two hex colours, lerped by t without allocating. Reads `colorB` first, so it can alias `colorA`. */
function mixHex(colorA: number, colorB: number, t: number): number {
  _a.setHex(colorA);
  _b.setHex(colorB);
  _c.copy(_a).lerp(_b, clamp01(t));
  return _c.getHex();
}

/**
 * Sample the world lighting for a time of day. Pure and deterministic: the same
 * `timeOfDay` always yields the same sample, and it allocates nothing.
 */
export function sampleDayNight(timeOfDay: number): DayNightSample {
  // euclideanModulo keeps any input (including negatives and > 1) in [0, 1), so a
  // caller passing a raw accumulator cannot produce a sun that points the wrong way.
  const t = THREE.MathUtils.euclideanModulo(timeOfDay, 1);

  const sunElevationDeg = MAX_ELEVATION_DEG * Math.sin(TAU * (t - 0.25));
  // 1 when the sun is well above the horizon, 0 when well below; the daylight
  // band around the horizon is a gradient. This is the master day/night dial.
  const dayFactor = clamp01((sunElevationDeg + DAYLIGHT_BAND_DEG) / (2 * DAYLIGHT_BAND_DEG));
  const nightFactor = 1 - dayFactor;
  // Warmth peaks when the sun sits on the horizon (sunrise/sunset), zero at noon
  // and at midnight — the colour of sky when the sun grazes it.
  const horizonWarm = clamp01(1 - Math.abs(sunElevationDeg) / 24);

  const sunAzimuthDeg = THREE.MathUtils.euclideanModulo(BASE_AZIMUTH_DEG + t * 360, 360);

  // Sun: bright white at noon, warm at the horizon, gone below it.
  const sunColor = mixHex(C_SUN_HORIZON, C_SUN_NOON, 1 - horizonWarm);
  const sunIntensity = 3.4 * clamp01(sunElevationDeg / 34);

  // Ambient/hemisphere fill: cool and dim at night, bright and slightly warm by day.
  const ambientColor = mixHex(C_AMBIENT_NIGHT, C_AMBIENT_DAY, dayFactor);
  const ambientIntensity = lerp(0.34, 0.95, dayFactor);

  // Sky: top is the deep dome colour, horizon blends day <-> dusk-warm <-> night.
  const skyTop = mixHex(C_SKY_TOP_NIGHT, C_SKY_TOP_DAY, dayFactor);
  const skyHorizon = mixHex(
    mixHex(C_SKY_HORIZON_NIGHT, C_SKY_HORIZON_DUSK, dayFactor * 4 > 1 ? 1 : dayFactor * 4),
    C_SKY_HORIZON_DAY,
    dayFactor,
  );
  const fogColor = skyHorizon;
  // Night air is a touch thicker; the density stays small enough to never hide the world.
  const fogDensity = lerp(0.011, 0.006, dayFactor);

  return {
    sunAzimuthDeg,
    sunElevationDeg,
    sunColor,
    sunIntensity,
    ambientColor,
    ambientIntensity,
    skyTop,
    skyHorizon,
    fogColor,
    fogDensity,
    nightFactor,
  };
}

/**
 * Elapsed seconds -> time-of-day fraction, for a cycle of `cycleSeconds` that
 * starts at `startFraction` of the day. Pure; the caller feeds it the ENGINE clock
 * so replays stay deterministic.
 */
export function computeTimeOfDay(elapsedSeconds: number, cycleSeconds = DAY_NIGHT_CYCLE_SECONDS, startFraction = 0): number {
  if (!(cycleSeconds > 0)) return THREE.MathUtils.euclideanModulo(startFraction, 1);
  return THREE.MathUtils.euclideanModulo(startFraction + elapsedSeconds / cycleSeconds, 1);
}

/** What `applyDayNightToScene` touched, so a caller can log/inspect without traversing again. */
export interface AppliedDayNightTargets {
  sun: THREE.DirectionalLight | null;
  ambient: THREE.AmbientLight | null;
  changedBackground: boolean;
  changedFog: boolean;
}

/**
 * Push a sample onto whatever the active scene already has: its dominant
 * directional light (the sun), its ambient light, `scene.background` and
 * `scene.fog`. It MUTATES the existing objects — it does not create lights, a
 * camera or a renderer — so it composes with an authored rig instead of stacking
 * a second one (the stacked-darkness bug in `Lights.ts`).
 *
 * The sun is re-positioned from the sample's azimuth/elevation around the given
 * `anchor` (usually the camera/player), matching how `Lights.updateGlobalSunlight`
 * keeps the sun centred on the player so the shadow volume follows.
 */
export function applyDayNightToScene(
  scene: THREE.Scene,
  sample: DayNightSample,
  anchor: THREE.Vector3 | null = null,
  sunDistance = 60,
): AppliedDayNightTargets {
  const result: AppliedDayNightTargets = { sun: null, ambient: null, changedBackground: false, changedFog: false };
  if (!scene) return result;

  let sun: THREE.DirectionalLight | null = null;
  let ambient: THREE.AmbientLight | null = null;
  // Dominant directional = highest intensity; the fallback rig and an authored
  // level sun both qualify, and this picks the one actually lighting the scene.
  let bestSunIntensity = -1;
  scene.traverse((object) => {
    const light = object as THREE.Light;
    if (light.isLight !== true) return;
    if ((object as THREE.DirectionalLight).isDirectionalLight === true) {
      const d = object as THREE.DirectionalLight;
      if (!sun || d.intensity > bestSunIntensity) {
        sun = d;
        bestSunIntensity = d.intensity;
      }
      return;
    }
    if ((object as THREE.AmbientLight).isAmbientLight === true) {
      const a = object as THREE.AmbientLight;
      // Brightest ambient wins, same rule as the sun.
      if (!ambient || a.intensity > ambient.intensity) ambient = a;
    }
  });
  const sunLight = sun as THREE.DirectionalLight | null;
  const ambientLight = ambient as THREE.AmbientLight | null;
  result.sun = sunLight;
  result.ambient = ambientLight;

  if (sunLight) {
    sunLight.color.setHex(sample.sunColor);
    sunLight.intensity = sample.sunIntensity;
    // Drive the sun only while it is above the horizon; below it, leave the last
    // position so it does not visibly snap — its intensity is already 0, so it
    // contributes nothing. This avoids a "sun jumps across the sky at midnight".
    if (sample.sunElevationDeg > 0) {
      const azimuth = THREE.MathUtils.degToRad(sample.sunAzimuthDeg);
      const elevation = THREE.MathUtils.degToRad(sample.sunElevationDeg);
      const horizontal = Math.cos(elevation) * sunDistance;
      const bx = anchor ? anchor.x : 0;
      const by = anchor ? anchor.y : 0;
      const bz = anchor ? anchor.z : 0;
      sunLight.position.set(
        bx + Math.sin(azimuth) * horizontal,
        by + Math.sin(elevation) * sunDistance,
        bz + Math.cos(azimuth) * horizontal,
      );
      if (sunLight.target) {
        sunLight.target.position.set(bx, by, bz);
        sunLight.target.updateMatrixWorld();
      }
    }
  }

  if (ambientLight) {
    ambientLight.color.setHex(sample.ambientColor);
    ambientLight.intensity = sample.ambientIntensity;
  }

  const background = scene.background;
  if (background && (background as THREE.Color).isColor === true) {
    // Use the horizon colour: it is what the eye reads as "the sky", and it keeps
    // the sky/sun stops matching the doctrine's "horizon stop == fog colour".
    (background as THREE.Color).setHex(sample.skyHorizon);
    result.changedBackground = true;
  }

  const fog = scene.fog;
  if (fog && (fog as THREE.FogExp2).isFogExp2 === true) {
    (fog as THREE.FogExp2).color.setHex(sample.fogColor);
    (fog as THREE.FogExp2).density = sample.fogDensity;
    result.changedFog = true;
  }

  return result;
}
