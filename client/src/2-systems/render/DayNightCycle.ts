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
 * in (e.g. `?daynight=1` or `?sky=1`) — so every existing level, test and replay
 * is bit-for-bit unaffected.
 *
 * WHY A PURE `sampleDayNight`
 * ---------------------------
 * The interesting part — "given a time of day, where is the sun and what colour is
 * everything" — is a pure function. It takes one number and returns one object,
 * allocates nothing (module scratch, no per-call objects), and can be unit-tested
 * without a WebGL context. `applyDayNightToScene` is the thin, effectful half that
 * pushes a sample onto whatever lights/fog/sky the active scene already has.
 *
 * TIME OF DAY CONVENTIONS
 * -----------------------
 * `timeOfDay` is a fraction of one full cycle in `[0, 1)`:
 *   0.00 midnight  0.25 sunrise   0.50 noon   0.75 sunset   1.00 == midnight
 * The sun's elevation is therefore a single sinusoid: `sin(2π (t - 0.25))` is 0 at
 * sunrise/sunset, +1 at noon, -1 at midnight, so its sign IS day/night.
 *
 * THE ONE TANDEM
 * ==============
 * `computeSunMoonDirections(t)` is the SINGLE source of the sun and moon
 * directions — the sky dome, the world directional light and the cloud lighting
 * all read it, and nothing re-derives an angle anywhere else.
 *
 * `sampleNightHorizonColors` is the SINGLE night sky colour: the sky dome's horizon
 * stop, `scene.background`, `scene.fog` and half the ambient fill are all one
 * value, so they cannot disagree. The night used to be three separate blues
 * (`0x151b30` horizon, `0x2b3550` ambient, and a fog colour of its own) and the
 * result was the "blue distance haze": far hills faded into a colour that no part
 * of the sky ever painted. It is now near-black with ONE narrow warm band at
 * moonrise.
 */

export interface DayNightSample {
  /** Fraction of day 0..1 (sun 0 -> midnight, 0.5 -> noon); sunrise ~0.25. */
  timeOfDay: number;
  /** Compass azimuth of the sun, degrees. Rotates a full 360 over the day. */
  sunAzimuthDeg: number;
  /** Sun elevation, degrees. Negative means below the horizon (night). */
  sunElevationDeg: number;
  /** Moon phase fraction 0..1 (0 = new, 0.5 = full). */
  moonPhase: number;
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

// Gradient anchors as plain hex. Lerped with a module scratch so sampling
// allocates nothing (see the GC notes elsewhere in AGENTS.md §3).
const C_SUN_NOON = 0xfff4e2;
const C_SUN_HORIZON = 0xff9340;
const C_AMBIENT_DAY = 0xc4d8ef;
/** Ground bounce colour for the hemisphere fill — the one cool colour that is NOT the sky. */
const C_AMBIENT_NIGHT = 0x0a0e16;
const C_SKY_TOP_DAY = 0x4f86c6;
const C_SKY_TOP_NIGHT = 0x01020a;
const C_SKY_HORIZON_DAY = 0xcfe0f2;
const C_SKY_HORIZON_DUSK = 0xff9e5e;
// Near-black, NOT blue-grey. This one value is the horizon stop of the dome, the
// clear colour, the fog colour and half the ambient fill — the blue distance haze
// existed because each of those three used to carry its own blue.
const C_SKY_HORIZON_NIGHT = 0x04060c;
/**
 * The one warm colour in the whole night: the horizon band while the moon is RISING
 * within {@link MOONRISE_BAND_DEG} of the horizon. Warm from a low moon reads as
 * atmospheric depth — the light travels through more air. Warm from a high moon,
 * or from a moon that has already set, is a colour with no source.
 */
export const C_MOONRISE_HORIZON = 0x2e1d14;

/** Half-width of the moonrise warm band, in degrees of lunar elevation. */
export const MOONRISE_BAND_DEG = 18;

/**
 * `FogExp2` density at each end of the day/night ramp. NIGHT IS DENSER: 0.014
 * against 0.006 puts 2% transmittance at ~141 m by night against ~330 m by day
 * (`FogExp2` attenuates by `exp(-(d·rho)²)`, so `d = sqrt(-ln 0.02)/rho`). The
 * far hills therefore leave the frame at night instead of hanging in a haze, and
 * every pixel of them is fill-rate the engine no longer pays. The night end used
 * to be 0.011 — thinner than the day end, which is exactly backwards: the denser
 * night fog is a read AND a budget.
 */
export const FOG_DENSITY_NIGHT = 0.014;
export const FOG_DENSITY_DAY = 0.006;

/**
 * Transmittance at the visibility cutoff: how much of the original colour
 * survives at exactly `visibilityMeters`. 0.02 means the far edge of the
 * visibility range is 98% fog, which reads as "fully occluded".
 *
 * SINGLE SOURCE OF TRUTH for the metres -> FogExp2 density conversion. It lives
 * here, below every consumer, because both the frontier's environment controller
 * and the sky tandem need it; the 4-runtime controller re-exports it rather than
 * keeping a second copy.
 */
export const TRANSMITTANCE_AT_CUTOFF = 0.02;

/**
 * Convert a target visibility distance into a `FogExp2` density.
 *
 * `FogExp2` attenuates by `exp(-(distance * density)^2)`. Setting the
 * transmittance at `visibilityMeters` to a small constant and solving for density
 * gives a slider whose unit is metres, which is the only way "I want to see 50m"
 * can be expressed unambiguously.
 *
 * THE SQUARE ROOT, WHICH WAS MISSING
 * ----------------------------------
 * T = exp(-(V·rho)²), so `(V·rho)² = -ln T`, so `V·rho = sqrt(-ln T)`, so
 * `rho = sqrt(-ln T) / V`.
 *
 * The first version returned `-ln(T) / V` — the numerator without the root. That
 * is a factor of `sqrt(-ln 0.02)` = 1.978 too dense at every setting, and because
 * it is a constant factor the slider still LOOKED plausible: it moved the fog, in
 * the right direction, by the wrong amount. At the old default of 120 m it
 * produced a 10% transmittance at 46 m rather than 92 m.
 *
 * The docblock now states the model AND the algebra correctly. The frontier's
 * environment controller used to state the model correctly and solve it wrongly,
 * which is why reading the comment did not catch it.
 */
export function visibilityToFogDensity(visibilityMeters: number): number {
  const v = Math.max(1, visibilityMeters);
  return Math.sqrt(-Math.log(TRANSMITTANCE_AT_CUTOFF)) / v;
}

// Module scratch, reused across every sample — never handed out.
const _a = new THREE.Color();
const _b = new THREE.Color();
const _c = new THREE.Color();

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Smooth Hermite ramp between two edges, safe when the edges coincide. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  const t = clamp01(Math.abs(span) < 1e-9 ? (x < edge0 ? 0 : 1) : (x - edge0) / span);
  return t * t * (3 - 2 * t);
}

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

  // Sky: top is the deep dome colour, horizon blends day <-> dusk-warm <-> night.
  const skyTop = mixHex(C_SKY_TOP_NIGHT, C_SKY_TOP_DAY, dayFactor);
  const skyHorizon = mixHex(
    mixHex(C_SKY_HORIZON_NIGHT, C_SKY_HORIZON_DUSK, dayFactor * 4 > 1 ? 1 : dayFactor * 4),
    C_SKY_HORIZON_DAY,
    dayFactor,
  );
  // Ambient/hemisphere fill: DERIVED FROM THE HORIZON, so the fill, the fog and
  // the clear colour are one colour. The night fill used to be a blue of its own
  // (`0x2b3550` against a `0x151b30` horizon), so even under a dark sky the world
  // was filled with a blue-grey that no part of the atmosphere produced.
  const ambientColor = mixHex(skyHorizon, C_AMBIENT_DAY, dayFactor);
  // Lowered at night (0.34 -> 0.10): a night filled by a third of a blue-grey
  // reads as an overcast evening, not a night, and it was half of why the night
  // never went dark.
  const ambientIntensity = lerp(0.1, 0.95, dayFactor);
  const fogColor = skyHorizon;
  const fogDensity = lerp(FOG_DENSITY_NIGHT, FOG_DENSITY_DAY, dayFactor);

  return {
    timeOfDay: t,
    sunAzimuthDeg,
    sunElevationDeg,
    moonPhase: (t * 29.5) % 1,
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
 * The night sky's two colours, with the ONE warm band.
 *
 * This is the single value the sky dome, `scene.background` and `scene.fog` all
 * read, so the dome's horizon stop, the clear colour and the fog colour are the
 * same colour by construction.
 *
 * `moonElevationDeg` and `moonRising` are parameters rather than values computed
 * here because the moon direction has exactly one owner
 * ({@link computeSunMoonDirections}): deriving a second one inside this function
 * would be a second owner of the sun/moon model, which is the duplication the
 * doctrine forbids. The caller reads the shared direction twice, which is free.
 */
export function sampleNightHorizonColors(
  nightFactor: number,
  moonElevationDeg: number,
  moonRising: boolean,
  out: { skyTop: number; horizon: number },
): void {
  const night = clamp01(nightFactor);
  const withinBand = clamp01(1 - Math.abs(moonElevationDeg) / MOONRISE_BAND_DEG);
  const warmth = moonRising ? withinBand : 0;
  const horizonNight = mixHex(C_SKY_HORIZON_NIGHT, C_MOONRISE_HORIZON, warmth);
  out.horizon = mixHex(C_SKY_HORIZON_NIGHT, horizonNight, night);
  // A moonless night still needs a readable silhouette, so the zenith lifts a shade
  // rather than being pure black against a pure black horizon.
  out.skyTop = mixHex(C_SKY_TOP_NIGHT, 0x020308, night);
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

/**
 * The ONE sun/moon direction model. Read by the sky dome, the world directional
 * light, the clouds and the admin panel; never re-derived anywhere else.
 */
export function computeSunMoonDirections(
  timeOfDay: number,
  out: { sunDirection: THREE.Vector3; moonDirection: THREE.Vector3 },
): void {
  const t = THREE.MathUtils.euclideanModulo(timeOfDay, 1);
  const sunElevationDeg = MAX_ELEVATION_DEG * Math.sin(TAU * (t - 0.25));
  const sunAzimuth = THREE.MathUtils.degToRad(THREE.MathUtils.euclideanModulo(BASE_AZIMUTH_DEG + t * 360, 360));
  const elevationRad = THREE.MathUtils.degToRad(sunElevationDeg);
  const horizontal = Math.cos(elevationRad);
  // The three components are built from ONE angle each and normalised explicitly.
  // An unnormalised direction downstream becomes an implicit scale
  // (AGENTS.md §3, the fourth row), and every consumer here feeds a light position.
  out.sunDirection
    .set(Math.sin(sunAzimuth) * horizontal, Math.sin(elevationRad), Math.cos(sunAzimuth) * horizontal)
    .normalize();
  // The moon is the anti-sun: same azimuth+180, opposite elevation. Both bodies
  // come out of the same `t`, so they can never drift apart.
  out.moonDirection
    .set(-out.sunDirection.x, -out.sunDirection.y, -out.sunDirection.z);
}

/** What `applyDayNightToScene` touched, so a caller can log/inspect without traversing again. */
export interface AppliedDayNightTargets {
  sun: THREE.DirectionalLight | null;
  ambient: THREE.AmbientLight | null;
  /** The hemisphere fill that was dimmed at night, or null when the scene had none. */
  hemisphere: THREE.HemisphereLight | null;
  changedBackground: boolean;
  changedFog: boolean;
}

/**
 * Optional moon takeover of the world's directional light at night.
 *
 * When supplied and the sun is below the horizon, the scene's OWN dominant
 * directional is re-aimed toward the moon and given moonlight — it is never
 * replaced or duplicated. The handover is what makes the sky and the world agree:
 * the moon in the dome is the moon the terrain is lit by, and the world's shadow
 * direction comes from the same value.
 */
export interface CelestialHandover {
  /** Unit direction toward the moon, from {@link computeSunMoonDirections}. */
  moonDirection: THREE.Vector3;
  /** Moonlight colour (hex int): cold, faint, slightly blue-grey. */
  moonColorHex: number;
  /** Full moonlight intensity when the moon is at zenith. */
  moonIntensity: number;
  /** Empty list to skip; used to keep an authored fill from staying a warm second sun. */
  secondaryDirections?: THREE.DirectionalLight[];
}

/** Fill intensity that keeps unlit faces readable at night. */
export const NIGHT_HEMISPHERE_INTENSITY = 0.14;

/**
 * Elevation (degrees) at or below which the moon takes the world light over.
 *
 * Small but NOT zero: `72 * sin(PI)` is `8.8e-15`, not `0`, so a `<= 0` test would
 * miss the handover for exactly the frame the sun sits on the horizon and aim the
 * light at a body with zero intensity. A light that is on for one frame and off for
 * the rest is the flicker that looks like a broken moonrise.
 */
const MOON_TAKEOVER_ELEVATION_DEG = 1e-6;

/** Secondary (fill) directional lights get a fraction of the primary's value. */
const SECONDARY_LIGHT_SHARE = 0.25;

interface ResolvedWorldLights {
  /** Dominant directional — the world sun. Never created, only adopted. */
  sun: THREE.DirectionalLight | null;
  /** Brightest ambient — the world ambient. */
  ambient: THREE.AmbientLight | null;
  /** Strongest hemisphere — the sky fill. */
  hemisphere: THREE.HemisphereLight | null;
}

/**
 * Find the three lights the day/night tandem is allowed to write.
 *
 * Deliberately ADOPTS rather than creates: a level's authored light keeps its
 * identity and its shadow configuration, and the stacked-darkness bug (three
 * overlapping shadow maps from three suns) cannot return through this path.
 *
 * Dominant directional = highest intensity, exactly the rule the old inline hunt
 * used. Brightest ambient wins for the same reason. A point or spot light is a
 * lamp, not a sky body, and must never be aimed at the moon.
 *
 * A standalone function rather than an inline traverse so that the control-flow
 * analysis of the caller can see the results: a `let` assigned inside a callback
 * narrows to `never` at the use site.
 */
function resolveWorldLights(scene: THREE.Scene): ResolvedWorldLights {
  let sun: THREE.DirectionalLight | null = null;
  let bestSunIntensity = -1;
  let ambient: THREE.AmbientLight | null = null;
  let hemisphere: THREE.HemisphereLight | null = null;

  scene.traverse((object) => {
    const light = object as THREE.Light;
    if (light.isLight !== true) return;
    // Separate casts rather than one intersection: an intersection of the three
    // light classes collapses to `never` in TypeScript (their discriminants
    // conflict), and a `never` cast compiles to a no-op that reads as a check.
    const directional = light as THREE.DirectionalLight;
    const hemisphereLight = light as THREE.HemisphereLight;
    const ambientLight = light as THREE.AmbientLight;
    if (directional.isDirectionalLight === true) {
      if (!sun || directional.intensity > bestSunIntensity) {
        sun = directional;
        bestSunIntensity = directional.intensity;
      }
      return;
    }
    if (ambientLight.isAmbientLight === true) {
      if (!ambient || ambientLight.intensity > ambient.intensity) ambient = ambientLight;
      return;
    }
    if (hemisphereLight.isHemisphereLight === true && hemisphere === null) {
      hemisphere = hemisphereLight;
    }
  });

  return { sun, ambient, hemisphere };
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
  handover: CelestialHandover | null = null,
): AppliedDayNightTargets {
  const result: AppliedDayNightTargets = {
    sun: null,
    ambient: null,
    hemisphere: null,
    changedBackground: false,
    changedFog: false,
  };
  if (!scene) return result;

  const { sun: sunLight, ambient: ambientLight, hemisphere } = resolveWorldLights(scene);
  result.sun = sunLight;
  result.ambient = ambientLight;
  result.hemisphere = hemisphere;

  const bx = anchor ? anchor.x : 0;
  const by = anchor ? anchor.y : 0;
  const bz = anchor ? anchor.z : 0;

  // ONE direction for the whole world. By day it is the sun; at night, with the
  // moon handover present, it is the moon. Nothing else may aim a light.
  //
  // THE EPSILON IS LOAD-BEARING. At the exact sunset crossing the elevation is a
  // floating-point residue (`72 * sin(PI)` is 8.8e-15, not 0), so a `<= 0` test
  // would miss the handover on that one frame and aim the light at a body whose
  // intensity is zero — a moon that flickers at moonrise for a single frame and
  // then comes back. The threshold is "the sun contributes nothing", expressed in
  // the unit the sample is in.
  const useMoon = handover !== null && sample.sunElevationDeg <= MOON_TAKEOVER_ELEVATION_DEG;
  const azimuth = THREE.MathUtils.degToRad(sample.sunAzimuthDeg);
  const elevation = THREE.MathUtils.degToRad(sample.sunElevationDeg);

  // The direction the world's light shines ALONG, and the colour/intensity it
  // carries. Computed once so the sun, the secondary fills and the target all use
  // the same three numbers.
  let dirX = Math.sin(azimuth) * Math.cos(elevation);
  let dirY = Math.sin(elevation);
  let dirZ = Math.cos(azimuth) * Math.cos(elevation);
  let lightHex = sample.sunColor;
  let intensity = sample.sunIntensity;
  if (useMoon && handover) {
    dirX = handover.moonDirection.x;
    dirY = handover.moonDirection.y;
    dirZ = handover.moonDirection.z;
    lightHex = handover.moonColorHex;
    // The moon lights only while it is up, and it is far fainter than the sun.
    // `smoothstep` over the lunar elevation keeps the handover continuous through
    // moonrise and moonset instead of switching at the horizon.
    intensity = handover.moonIntensity * smoothstep(-0.08, 0.25, handover.moonDirection.y);
  }

  if (sunLight) {
    sunLight.color.setHex(lightHex);
    sunLight.intensity = intensity;
    // Drive the sun only while it is above the horizon; below it, leave the last
    // position so it does not visibly snap — its intensity is already 0, so it
    // contributes nothing. This avoids a "sun jumps across the sky at midnight".
    // The moon handover is the exception: it aims the SAME light at a real body
    // the player can see, so it must move.
    if (sample.sunElevationDeg > MOON_TAKEOVER_ELEVATION_DEG || useMoon) {
      sunLight.position.set(bx + dirX * sunDistance, by + dirY * sunDistance, bz + dirZ * sunDistance);
      if (sunLight.target) {
        sunLight.target.position.set(bx, by, bz);
        sunLight.target.updateMatrixWorld();
      }
    }
  }

  // Secondary fills (an authored directional that exists to light unlit faces):
  // same direction, same colour, a fraction of the intensity. They cannot keep a
  // warm second sun alive after sunset — the "NO second light" half of the handover.
  for (const extra of handover?.secondaryDirections ?? []) {
    if (extra === sunLight) continue;
    extra.position.set(bx + dirX * sunDistance, by + dirY * sunDistance, bz + dirZ * sunDistance);
    if (extra.target) {
      extra.target.position.set(bx, by, bz);
      extra.target.updateMatrixWorld();
    }
    extra.color.setHex(lightHex);
    extra.intensity = intensity * SECONDARY_LIGHT_SHARE;
  }

  // Hemisphere fill: the light that keeps unlit faces readable by day. At night it
  // is the thing that reads as street lighting under a moonless sky, so it is
  // dimmed toward the night value and given the sky colour.
  if (hemisphere) {
    hemisphere.intensity = lerp(hemisphere.intensity, NIGHT_HEMISPHERE_INTENSITY, sample.nightFactor);
    hemisphere.color.setHex(sample.skyTop);
    hemisphere.groundColor.setHex(mixHex(sample.fogColor, C_AMBIENT_NIGHT, 0.5));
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
  } else if (fog && (fog as THREE.Fog).isFog === true) {
    // A linear fog cannot express a visibility distance, but it can still track the
    // night. Visibility scales as 1/density, so the ratio is inverted on purpose:
    // the DENSER night fog pulls the band IN rather than stretching it out.
    const ratio = FOG_DENSITY_DAY / Math.max(sample.fogDensity, 1e-6);
    (fog as THREE.Fog).near = Math.max(0, (fog as THREE.Fog).near * ratio);
    (fog as THREE.Fog).far = Math.max((fog as THREE.Fog).near + 1, (fog as THREE.Fog).far * ratio);
    (fog as THREE.Fog).color.setHex(sample.fogColor);
    result.changedFog = true;
  }

  return result;
}
