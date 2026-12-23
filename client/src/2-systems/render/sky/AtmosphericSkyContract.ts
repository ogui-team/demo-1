import * as THREE from 'three';

/**
 * AtmosphericSkyContract — data, uniforms, and weather presets for the Aurelia
 * atmospheric night sky & volumetric cloud shader.
 *
 * This file holds NO GLSL and NO Three.js scene objects beyond the uniform
 * carrier. It is the single vocabulary the shader and the coordinator share, so a
 * new uniform is added in exactly one place and cannot drift from the GLSL that
 * reads it. Everything here is PURE / deterministic — no `Math.random`, no wall
 * clock (AGENTS.md §5); the coordinator feeds real values in from the game loop.
 */

/** Weather state identities. Each is a named, tuned starting point. */
export type WeatherPresetId =
  | 'clear_day'
  | 'clear_night'
  | 'overcast_mist'
  | 'storm_front'
  | 'lunar_eclipse'
  | 'golden_hour'
  | 'dawn_drama'
  | 'heavy_overcast'
  | 'tropical_cumulus'
  | 'dusky';

/**
 * The time of day a session starts at when nobody asked for one: NOON.
 *
 * WHY THIS IS A CONSTANT AND NOT A LITERAL AT EACH CALL SITE
 * ----------------------------------------------------------
 * There were three answers to "what time is it":
 *
 *   `AtmosphericSkyCoordinator` field   `0.5`  (noon)
 *   `readAtmosphericSkyOptions` default `0.25` (sunrise)
 *   `startAtmosphericSky` fallback      `0`    (midnight)
 *
 * The sky is DEFAULT ON, and `readAtmosphericSkyOptions` only fills in a time
 * when `?sky=1` is passed explicitly — so on the ordinary no-parameter boot the
 * overlay enabled the sky, defaulted the *weather* to `clear_day`, and let the
 * runtime seed the one clock that matters with `0`. Midnight.
 *
 * The result was reported for a fortnight as four unrelated bugs: "the editor is
 * pitch black", "the main menu has no login vista", "the benchmark flythrough is
 * super dark", "a black void creeps up on me". All four are one number. The tell
 * that cracked it was the user's own workaround — `?sky=0` made the editor work,
 * which no fog setting can explain.
 *
 * So the value lives here, beside the presets it has to agree with: `clear_day`
 * is authored for noon, and pairing it with any other hour is how a "clear day"
 * sky came to paint a near-black dome over a lit world.
 */
export const DEFAULT_SKY_TIME_OF_DAY = 0.5;

export interface WeatherPreset {
  readonly id: WeatherPresetId;
  readonly label: string;
  /** Cloud field coverage [0..1]; drives the cloud threshold. */
  cloudCoverage: number;
  /** Cloud optical density [0..1]; multiplies extinction. */
  cloudDensity: number;
  /** Base scale of the cumulus layer in world units. */
  cloudScale: number;
  /** High cirrus veil amount [0..1]. */
  cirrusAmount: number;
  /** Persistent wind offset in the cloud plane, in world units (deterministic). */
  wind: THREE.Vector2;
  /** Precipitation [0..1]: darkens cloud edges and raises density. */
  precipitation: number;
  /** Star visibility [0..1]; a storm or eclipse dims the field. */
  starVisibility: number;
  /** Moon disc + corona visibility [0..1]; an eclipse dims it. */
  moonVisibility: number;
  /** Sun disc visibility cap [0..1]. The coordinator multiplies by the daylight gate, so the sun is only drawn while it is above the horizon. */
  sunVisibility: number;
  /** Sky gradient + fog colours for this weather. */
  skyTop: THREE.Color;
  skyHorizon: THREE.Color;
  fogColor: THREE.Color;
  fogDensity: number;
  /** Overall night brightness multiplier on the scattering term [0..~1]. */
  nightAmbient: number;
}

/** Factories so each caller gets a fresh, mutable preset (no shared instances). */
export const ATMOSPHERIC_WEATHER_PRESETS: Readonly<Record<WeatherPresetId, () => WeatherPreset>> = {
  clear_day: () => ({
    id: 'clear_day',
    label: 'Clear Day',
    cloudCoverage: 0.35,
    cloudDensity: 0.45,
    cloudScale: 1.0,
    cirrusAmount: 0.25,
    wind: new THREE.Vector2(0.4, 0.15),
    precipitation: 0.0,
    starVisibility: 0.0,
    moonVisibility: 0.0,
    sunVisibility: 1.0,
    skyTop: new THREE.Color(0x6fa8dc),
    skyHorizon: new THREE.Color(0x9fd0e8),
    fogColor: new THREE.Color(0x9fd0e8),
    fogDensity: 0.004,
    nightAmbient: 1.0,
  }),
  clear_night: () => ({
    id: 'clear_night',
    label: 'Clear Night',
    cloudCoverage: 0.18,
    cloudDensity: 0.5,
    cloudScale: 1.0,
    cirrusAmount: 0.15,
    wind: new THREE.Vector2(0.6, 0.2),
    precipitation: 0.0,
    starVisibility: 1.0,
    moonVisibility: 1.0,
    sunVisibility: 0.0,
    skyTop: new THREE.Color(0x03040a),
    skyHorizon: new THREE.Color(0x05070e),
    fogColor: new THREE.Color(0x05070e),
    fogDensity: 0.006,
    nightAmbient: 1.0,
  }),
  overcast_mist: () => ({
    id: 'overcast_mist',
    label: 'Overcast Mist',
    cloudCoverage: 0.72,
    cloudDensity: 0.7,
    cloudScale: 1.15,
    cirrusAmount: 0.5,
    wind: new THREE.Vector2(0.35, 0.5),
    precipitation: 0.05,
    starVisibility: 0.12,
    moonVisibility: 0.35,
    sunVisibility: 0.7,
    skyTop: new THREE.Color(0x0b0d13),
    skyHorizon: new THREE.Color(0x111318),
    fogColor: new THREE.Color(0x111318),
    fogDensity: 0.014,
    nightAmbient: 0.6,
  }),
  storm_front: () => ({
    id: 'storm_front',
    label: 'Storm Front',
    cloudCoverage: 0.95,
    cloudDensity: 1.0,
    cloudScale: 0.9,
    cirrusAmount: 0.8,
    wind: new THREE.Vector2(1.4, 0.9),
    precipitation: 0.9,
    starVisibility: 0.0,
    moonVisibility: 0.18,
    sunVisibility: 0.4,
    skyTop: new THREE.Color(0x07070a),
    skyHorizon: new THREE.Color(0x0d0d11),
    fogColor: new THREE.Color(0x0d0d11),
    fogDensity: 0.02,
    nightAmbient: 0.4,
  }),
  lunar_eclipse: () => ({
    id: 'lunar_eclipse',
    label: 'Lunar Eclipse',
    cloudCoverage: 0.4,
    cloudDensity: 0.45,
    cloudScale: 1.05,
    cirrusAmount: 0.3,
    wind: new THREE.Vector2(0.3, -0.2),
    precipitation: 0.0,
    starVisibility: 0.85,
    // The corona stays but the disc is masked — the phase slider drives the umbra.
    moonVisibility: 0.9,
    sunVisibility: 0.0,
    skyTop: new THREE.Color(0x05040c),
    skyHorizon: new THREE.Color(0x0f070e),
    fogColor: new THREE.Color(0x0f070e),
    fogDensity: 0.007,
    nightAmbient: 0.9,
  }),
  golden_hour: () => ({
    id: 'golden_hour',
    label: 'GOLDEN HOUR',
    cloudCoverage: 0.7,
    cloudDensity: 0.6,
    cloudScale: 1.8,
    cirrusAmount: 0.5,
    wind: new THREE.Vector2(0.2, 0.1),
    precipitation: 0.0,
    starVisibility: 0.0,
    moonVisibility: 0.0,
    sunVisibility: 1.0,
    skyTop: new THREE.Color(0x1a3a5c),
    skyHorizon: new THREE.Color(0xff8c42),
    fogColor: new THREE.Color(0xffa055),
    fogDensity: 0.004,
    nightAmbient: 1.0,
  }),
  dawn_drama: () => ({
    id: 'dawn_drama',
    label: 'DAWN DRAMA',
    cloudCoverage: 0.85,
    cloudDensity: 0.75,
    cloudScale: 2.0,
    cirrusAmount: 0.6,
    wind: new THREE.Vector2(0.15, 0.05),
    precipitation: 0.0,
    starVisibility: 0.3,
    moonVisibility: 0.2,
    sunVisibility: 0.8,
    skyTop: new THREE.Color(0x2a1a4a),
    skyHorizon: new THREE.Color(0xff6b35),
    fogColor: new THREE.Color(0xff7f50),
    fogDensity: 0.005,
    nightAmbient: 0.8,
  }),
  heavy_overcast: () => ({
    id: 'heavy_overcast',
    label: 'HEAVY OVERCAST',
    cloudCoverage: 0.95,
    cloudDensity: 0.85,
    cloudScale: 1.6,
    cirrusAmount: 0.3,
    wind: new THREE.Vector2(0.3, 0.2),
    precipitation: 0.15,
    starVisibility: 0.0,
    moonVisibility: 0.0,
    sunVisibility: 0.2,
    skyTop: new THREE.Color(0x3a3a3a),
    skyHorizon: new THREE.Color(0x5a5a5a),
    fogColor: new THREE.Color(0x5a5a5a),
    fogDensity: 0.012,
    nightAmbient: 0.5,
  }),
  tropical_cumulus: () => ({
    id: 'tropical_cumulus',
    label: 'TROPICAL CUMULUS',
    cloudCoverage: 0.6,
    cloudDensity: 0.5,
    cloudScale: 2.2,
    cirrusAmount: 0.4,
    wind: new THREE.Vector2(0.2, 0.15),
    precipitation: 0.0,
    starVisibility: 0.0,
    moonVisibility: 0.0,
    sunVisibility: 1.0,
    skyTop: new THREE.Color(0x3a8fd4),
    skyHorizon: new THREE.Color(0x87ceeb),
    fogColor: new THREE.Color(0x87ceeb),
    fogDensity: 0.003,
    nightAmbient: 1.0,
  }),
  dusky: () => ({
    id: 'dusky',
    label: 'DUSKY',
    cloudCoverage: 0.88,
    cloudDensity: 0.8,
    cloudScale: 1.9,
    cirrusAmount: 0.7,
    wind: new THREE.Vector2(0.1, 0.05),
    precipitation: 0.0,
    starVisibility: 0.5,
    moonVisibility: 0.6,
    sunVisibility: 0.3,
    skyTop: new THREE.Color(0x1a1a2e),
    skyHorizon: new THREE.Color(0xc45a3c),
    fogColor: new THREE.Color(0x8b3a3a),
    fogDensity: 0.007,
    nightAmbient: 0.7,
  }),
};

/**
 * The uniform names + value carriers. Declared ONCE, at material construction,
 * and mutated afterwards via `.value`. GLSL reads exactly these identifiers — the
 * fragment shader in `AtmosphericSkyShader` is the mirror of this list, and
 * `AtmosphericSkyCoordinator` dispatches into it. A new value goes here, in the
 * GLSL, and in `dispatch()` — never added to the uniforms object after
 * construction (three uploads the keys it was built with; a later key is a silent
 * no-op — see the note in PS1RenderingPipeline).
 */
export type AtmosphericSkyUniforms = Record<string, THREE.IUniform>;

/** Build a fresh uniform map. Every value is deterministic / set by the coordinator. */
export function buildAtmosphericSkyUniforms(): AtmosphericSkyUniforms {
  return {
    uTimeSeconds: { value: 0 },
    uResolution: { value: new THREE.Vector2(1, 1) },
    // Camera render-space position, updated each frame (dome is camera-anchored).
    uCameraLocalPos: { value: new THREE.Vector3() },
    /**
     * Radians per screen pixel at the dome, derived by the coordinator from the
     * live camera fov + viewport height. The star tiers size their support with
     * it, so a star narrower than a pixel still has one pixel of ramp to dim
     * across rather than aliasing in and out of existence. Clamped by the
     * coordinator to a sane range; never zero (a zero would divide in the
     * shader's support radius).
     */
    uPixelArc: { value: 0.001 },
    // Unit direction vectors toward the sun + moon (from the shared celestial model).
    uSunDirection: { value: new THREE.Vector3(0, 1, 0) },
    uMoonDirection: { value: new THREE.Vector3(0, -1, 0) },
    uMoonPhase: { value: 0.5 }, // 0 new .. 0.5 full .. 1 new (north-lit crescent etc.)
    uEclipseAmount: { value: 0 }, // 0 none .. 1 full
    // Weather.
    uCoverage: { value: 0.18 },
    uDensity: { value: 0.5 },
    uCloudScale: { value: 1.0 },
    uCirrus: { value: 0.15 },
    uWindOffset: { value: new THREE.Vector2(0, 0) },
    uPrecipitation: { value: 0.0 },
    uStarVisibility: { value: 1.0 },
    uMoonVisibility: { value: 1.0 },
    uSunVisibility: { value: 0.0 },
    uNightAmbient: { value: 1.0 },
    // Colour. Defaults are the `clear_night` preset, so a dome built without a
    // weather call still paints the same near-black sky.
    uSkyTop: { value: new THREE.Color(0x03040a) },
    uSkyHorizon: { value: new THREE.Color(0x05070e) },
    uMoonColor: { value: new THREE.Color(0xdde6f2) },
    uSunColor: { value: new THREE.Color(0xfff1d6) },
    uFogColor: { value: new THREE.Color(0x05070e) },
  };
}

/**
 * Sun / moon direction vectors from a normalised time-of-day, in the engine's
 * convention. PURE. The dome reads the same sun azimuth/elevation the world's
 * directional light uses — so the sky and the shadows cannot disagree — and it
 * creates NO light (the spec's "celestial handover"): the caller wires the shared
 * time-of-day (server-authoritative once the global-time migration lands) in, and
 * optionally points the actual directional light at this same vector.
 *
 * Convention matches `DayNightCycle.sampleDayNight`: sin(2π (t - 0.25)) elevation
 * (sunrise 0.25 / noon 0.5 / sunset 0.75), azimuth rotates 360 over the day. The
 * moon is the sun's antipode with a phase-progressed offset so it is up at night.
 */
export function computeSunMoonDirections(
  timeOfDay: number,
  out: { sunDirection: THREE.Vector3; moonDirection: THREE.Vector3 },
): void {
  const t = THREE.MathUtils.euclideanModulo(timeOfDay, 1);
  const azimuthSun = THREE.MathUtils.degToRad(90 + t * 360);
  const elevationSun = THREE.MathUtils.degToRad(72 * Math.sin(Math.PI * 2 * (t - 0.25)));
  out.sunDirection.set(
    Math.sin(azimuthSun) * Math.cos(elevationSun),
    Math.sin(elevationSun),
    Math.cos(azimuthSun) * Math.cos(elevationSun),
  ).normalize();
  // Moon is anti-solar with a slow phase rotation so the crescent advances.
  const azimuthMoon = azimuthSun + Math.PI + t * Math.PI * 2 * 0.06;
  const elevationMoon = -elevationSun;
  out.moonDirection.set(
    Math.sin(azimuthMoon) * Math.cos(elevationMoon),
    Math.sin(elevationMoon),
    Math.cos(azimuthMoon) * Math.cos(elevationMoon),
  ).normalize();
}
