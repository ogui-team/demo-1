import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { onUpdate } from '@engine/4-runtime/runtime/foundation/GameLoop';
import { getAtmosphericSkyControl } from '@engine/2-systems/render/sky/AtmosphericSkyControl';
import { AtmosphericSkyCoordinator } from '@engine/2-systems/render/sky/AtmosphericSkyCoordinator';
import {
  DEFAULT_SKY_TIME_OF_DAY,
  type WeatherPresetId,
} from '@engine/2-systems/render/sky/AtmosphericSkyContract';
import {
  type DayNightSample,
  applyDayNightToScene,
  computeSunMoonDirections,
  sampleDayNight,
  sampleNightHorizonColors,
  visibilityToFogDensity,
} from '@engine/2-systems/render/DayNightCycle';

/**
 * 4-runtime wiring for the atmospheric night sky.
 *
 * This lives in 4-runtime (not 2-systems) precisely because it reaches `Engine`
 * and the game loop — the coordinator in 2-systems is layer-pure and takes its
 * scene/camera/loop injected, which is why this file exists as the seam (layer
 * order law). It mirrors the day/night `DayNightCycleRuntime` seam.
 *
 * DEFAULT ON, `?sky=0` to opt out — the decision belongs to
 * `RuntimeOverlayCoordinator`, which is the only place that knows what the
 * session is for (menu, editor, world). This module's job is to be correct when
 * it is on, which includes choosing a TIME OF DAY for a caller that did not
 * specify one: see `DEFAULT_SKY_TIME_OF_DAY`.
 *
 * The sun/moon PLACEMENT should come from the server-authoritative world-time
 * once the global-time migration doc in docs/ lands; until then `timeOfDay` is
 * the default above or a value the caller passes in.
 */
export interface AtmosphericSkyRuntimeOptions {
  enabled?: boolean;
  weather?: WeatherPresetId;
  /** Fixed sun placement [0..1] until the authoritative world-time is wired. */
  timeOfDay?: number;
  moonPhase?: number;
  /**
   * Optional hook for a UI mirror to be told the darkness this tandem drives.
   * Called with 0..1, only when the value moves materially — it must NOT write
   * the scene, because this runtime is the single writer of the world lighting
   * while it runs.
   */
  reportDarkness?: (darkness: number) => void;
  /**
   * Hub backdrop sky: when true, show the authored SVG as a fullscreen 3D sky
   * instead of the procedural dome (see AtmosphericSkyCoordinator). Injected so
   * the 2-systems coordinator stays layer-pure.
   */
  backdropSky?: () => boolean;
  /**
   * Selects the authored backdrop variant drawn by the hub quad (mountains,
   * sea, forest or lowlands). Injected so the 2-systems coordinator stays
   * layer-pure; omitted means 'mountains'.
   */
  backdropVariant?: (timeSeconds: number) => import('@engine/2-systems/render/2d/BackdropAtlasGenerator').BackdropVariant;
  /**
   * Optional teardown hook forwarded to `startWorldAtmosphere`. Called when the
   * tandem stops, so a caller that set a tandem-active flag can clear it.
   */
  onTandemTeardown?: () => void;
}

/**
 * Optional callback receiving the coordinator right after construction, before
 * the first `update()`. Lets callers wire UI (e.g. the editor day/night toggle)
 * to the live coordinator without reaching inside `startAtmosphericSky`.
 */
export type OnAtmosphericSkyCoordinator = (
  coordinator: AtmosphericSkyCoordinator,
) => void;

/**
 * Start the sky; returns a teardown that disposes it. Calling with
 * `{ enabled: false }` returns a no-op teardown and touches nothing.
 */
export function startAtmosphericSky(
  options: AtmosphericSkyRuntimeOptions = {},
  onCoordinator?: OnAtmosphericSkyCoordinator,
): () => void {
  if (!options.enabled) return () => {};

  const coordinator = new AtmosphericSkyCoordinator({
    getScene: () => Engine.getEngineScene() as import('three').Scene | null,
    getCamera: () => Engine.getEngineCamera(),
    // No timeSource: the coordinator accumulates the fixed game-loop delta, which
    // is deterministic (NOT a wall clock). Swap in the engine/server clock here
    // when the world-time migration lands so replays + all clients agree.
  }, { backdropSky: options.backdropSky, backdropVariant: options.backdropVariant });

  if (onCoordinator) onCoordinator(coordinator);

  // Seed the ONE control with the initial time so the admin panel reads the
  // truth instead of 0, and attach the coordinator as a sink so the dome
  // follows when the operator moves the slider. Without this the control's
  // `isActive()` is always false and the slider silently does nothing.
  const control = getAtmosphericSkyControl();
  // NOON, not midnight. `?? 0` was here, and 0 is the middle of the night:
  // `sampleDayNight(0)` puts the sun at its lowest elevation, so the dome paints
  // near-black, the fog is the 150 m night fog and the fill light is moonlight
  // only. The sky is default-ON and `readAtmosphericSkyOptions` supplies a time
  // only for an explicit `?sky=1`, so the ordinary boot took this branch every
  // single time — the editor, the menu backdrop and the flythrough were all
  // rendering at midnight. See `DEFAULT_SKY_TIME_OF_DAY`.
  const timeOfDay = options.timeOfDay ?? DEFAULT_SKY_TIME_OF_DAY;
  control.setTimeOfDay(timeOfDay);
  if (options.weather) control.setWeather(options.weather);
  const detachSink = control.attach(coordinator);

  if (options.weather) coordinator.setWeather(options.weather);
  coordinator.setTimeOfDay(timeOfDay);
  if (options.moonPhase !== undefined) coordinator.setMoonPhase(options.moonPhase);

  // Register the per-frame update + anchor via the real game loop.
  coordinator.attach(onUpdate);

  const disposers: Array<() => void> = [() => coordinator.dispose()];

  // The world half of the tandem. Opt-in with the dome, because the two halves
  // are ONE feature: a night sky over a daylight world reads as a backdrop pasted
  // on a lit scene, which is exactly the failure mode the dome was added to fix.
  // `startWorldAtmosphere` returns a restore-able teardown of its own.
  // The world tandem reads `options.timeOfDay` live each frame. Pass a getter
  // bound to the ONE control so the admin panel's slider moves the world light,
  // not just the dome. A captured number would be undone on the next frame.
  const stopWorldAtmosphere = startWorldAtmosphere({
    get timeOfDay(): number {
      return control.getTimeOfDay();
    },
    coordinator,
    // The frontier's environment controller, when it exists, is told the darkness
    // being driven (not written) so the admin slider keeps reading the truth.
    reportDarkness: options.reportDarkness,
    onTandemTeardown: options.onTandemTeardown,
  });
  if (stopWorldAtmosphere) disposers.unshift(stopWorldAtmosphere);

  // Detach the coordinator from the control so isActive() reflects reality.
  disposers.push(() => detachSink());

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    // Reversed on purpose: the world atmosphere owns the scene lights/fog while it
    // runs, so it is stood down FIRST and the dome last, or the world ends a frame
    // lit for a sky that is already gone.
    for (const dispose of disposers) dispose();
  };
}

/**
 * The WORLD half of the sky tandem.
 *
 * WHY THIS EXISTS
 * ---------------
 * The dome paints the sky; this drives what the sky does to the world. Both halves
 * read ONE direction model (`computeSunMoonDirections`) and ONE horizon colour
 * (`sampleNightHorizonColors`), so the moon in the dome is the moon the terrain is
 * lit by, the world's fog colour is the dome's horizon stop, and the fill light is
 * a darkened version of the same value. That is the whole fix for the blue haze:
 * the far hills used to fade into a fog colour (`0x16202e`) that no part of the sky
 * ever painted, because the fog, the ambient and the background each carried their
 * own blue.
 *
 * WHAT IT DRIVES (never creates)
 * ------------------------------
 * - the scene's own dominant directional, aimed at the SUN by day and at the MOON
 *   at night ({@link CelestialHandover}) — one light, two names for it;
 * - every OTHER directional, at a quarter of the same direction/intensity, so an
 *   authored fill cannot stay a warm second sun after sunset;
 * - the hemisphere fill (dimmed at night) and the brightest ambient;
 * - `scene.background`, `scene.fog` colour AND density;
 * - the dome's horizon/zenith colours, eased from their weather presets toward the
 *   same horizon the world fog uses.
 *
 * SAVE-BY-REFERENCE, RESTORE-VERBATIM
 * -----------------------------------
 * The authored intensities and fog density are captured once at start and eased
 * toward the night target by `nightFactor` each frame, so the tandem returns the
 * world to its authored lighting by day WITHOUT ever needing to know what that was.
 * The teardown additionally snap-restores the captured fog density, so a session
 * that turns the sky off mid-night does not leave a dense night fog behind.
 *
 * NO SECOND WRITER
 * ----------------
 * The frontier's environment controller runs `reapply()` at the end of every world
 * build and writes the same lights/fog from the operator's slider state. This runs
 * every frame AFTER it, so it wins. The controller is told the tandem's darkness
 * through `reportTandemDarkness` so the admin slider keeps reading the truth, but it
 * is never allowed to write while the tandem is active.
 */
export interface WorldAtmosphereOptions {
  /** Fraction of day 0..1. THE authority for both bodies. Read live each frame. */
  readonly timeOfDay: number;
  /** The dome whose horizon colour this tandem drives. Null when no dome is up. */
  coordinator?: AtmosphericSkyCoordinator | null;
  /** Optional: report the driven darkness so a UI mirror stays truthful. */
  reportDarkness?: (darkness: number) => void;
  /**
   * Optional teardown hook. Called when the tandem stops, so a caller that
   * set a tandem-active flag can clear it and let the environment controller
   * write the scene again. Without this the flag stays true forever and the
   * controller's sliders silently do nothing after the sky is turned off.
   */
  onTandemTeardown?: () => void;
}

/** Distance at which the tandem's night fog is fully opaque. Day stays authored. */
const NIGHT_VISIBILITY_METRES = 150;

/** Moonlight: cold and readable on terrain, never a warm "second sun". */
const MOON_COLOR_HEX = 0x8fa0c8;
const MOON_INTENSITY = 0.8;

/**
 * Drives the world's lighting from the sky sample. Returns a teardown, or null
 * when there is no scene yet (the caller then keeps the dome-only behaviour).
 */
export function startWorldAtmosphere(options: WorldAtmosphereOptions): (() => void) | null {
  const scene = Engine.getEngineScene();
  if (!scene) return null;

  // Authored values, captured once. These are what the world returns to by day.
  const fog = scene.fog;
  const authoredFogDensity = fog instanceof THREE.FogExp2 ? fog.density : 0;
  const authoredFogColor = fog instanceof THREE.FogExp2 ? fog.color.clone() : null;

  // Module scratch, reused every frame: zero allocation on the render path.
  const dirs = { sunDirection: new THREE.Vector3(), moonDirection: new THREE.Vector3() };
  const nightColors = { skyTop: 0, horizon: 0 };
  const nightSkyTop = new THREE.Color();
  const nightSkyHorizon = new THREE.Color();

  let lastMoonElevation = Number.NaN;
  let lastReportedDarkness = -1;
  // The dome is read through the local binding rather than a module singleton, so
  // two sessions cannot cross-wire each other's night colours.
  const coordinatorRef = options.coordinator ?? null;

  const unsubscribe = onUpdate(() => {
    // Read the time-of-day from the options the caller gave us — a live getter
    // when the caller wants the admin panel's slider to move the world light,
    // a captured number when the caller only needs the start value. Reading
    // the global singleton here was the defect: a control that changed the
    // time was undone on the very next frame because the singleton still held
    // the old value (or a different session's value). One owner, read live.
    const timeOfDay = options.timeOfDay;
    const sample: DayNightSample = sampleDayNight(timeOfDay);
    computeSunMoonDirections(timeOfDay, dirs);

    // The moon's elevation and its direction of travel, both read off the ONE
    // direction model. Two reads, not a second model.
    const moonElevationDeg = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(dirs.moonDirection.y, -1, 1)));
    const moonRising = Number.isNaN(lastMoonElevation)
      ? false
      : moonElevationDeg > lastMoonElevation;
    lastMoonElevation = moonElevationDeg;

    // ONE horizon colour for the sky dome, the background, the fog and the ambient.
    sampleNightHorizonColors(sample.nightFactor, moonElevationDeg, moonRising, nightColors);
    nightSkyTop.setHex(nightColors.skyTop);
    nightSkyHorizon.setHex(nightColors.horizon);

    applyDayNightToScene(scene, sample, Engine.getEngineCamera()?.position ?? null, 220, {
      moonDirection: dirs.moonDirection,
      moonColorHex: MOON_COLOR_HEX,
      moonIntensity: MOON_INTENSITY,
    });

    // Fog: eased from the authored density toward the night target, so a day
    // restores the authored value with no stored copy of it. `FogExp2` density is
    // the inverse of visibility, so the denser night fog is a SHORTER distance.
    if (scene.fog instanceof THREE.FogExp2) {
      const target = sample.nightFactor > 0.01
        ? visibilityToFogDensity(THREE.MathUtils.lerp(NIGHT_VISIBILITY_METRES, 250, 1 - sample.nightFactor))
        : authoredFogDensity;
      const fogColorTarget = authoredFogColor ?? scene.fog.color;
      scene.fog.density = THREE.MathUtils.lerp(scene.fog.density, target, sample.nightFactor);
      scene.fog.color.copy(fogColorTarget).lerp(nightSkyHorizon, sample.nightFactor);
    }

    // The dome's horizon is the world's fog colour, which is the seam fix.
    const coordinator = coordinatorRef;
    coordinator?.setNightSky(nightSkyTop, nightSkyHorizon, sample.nightFactor);

    // Report, not write: the environment controller keeps its slider truthful
    // without becoming a second writer of the scene.
    if (options.reportDarkness) {
      const rounded = Math.round(sample.nightFactor * 50) / 50;
      if (rounded !== lastReportedDarkness) {
        lastReportedDarkness = rounded;
        options.reportDarkness(rounded);
      }
    }
  });

  return () => {
    unsubscribe();
    // Restore the authored fog VERBATIM. Without this, turning the sky off at full
    // night leaves the world inside a 150 m fog for the rest of the session — a
    // teardown that leaves the world in the state the feature put it in is the
    // same leak with better manners.
    if (scene.fog instanceof THREE.FogExp2) {
      if (authoredFogDensity > 0) scene.fog.density = authoredFogDensity;
      if (authoredFogColor) scene.fog.color.copy(authoredFogColor);
    }
    coordinatorRef?.setNightSky(nightSkyTop, nightSkyHorizon, 0);
    // Let the environment controller write the scene again now that the
    // tandem no longer owns every light and fog value.
    options.onTandemTeardown?.();
  };
}

/** Read `?sky=1`, `?sky_weather=<id>`, `?sky_time=<0..1>`, `?sky_moon=<0..1>`. Pure, for tests. */
export function readAtmosphericSkyOptions(search: string): AtmosphericSkyRuntimeOptions {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return { enabled: false };
  }
  if (params.get('sky') !== '1') return { enabled: false };

  const weather = params.get('sky_weather');
  // Only parse a value that is actually present — `Number(null)` is 0 (finite),
  // which would silently force midnight/moon-0 and override the caller default.
  const timeRaw = params.get('sky_time');
  const moonRaw = params.get('sky_moon');
  const time = timeRaw === null ? NaN : Number(timeRaw);
  const moon = moonRaw === null ? NaN : Number(moonRaw);
  return {
    enabled: true,
    // `clear_day` is authored for NOON, so the fallback time has to be noon too.
    // It used to be `0.25` (sunrise) here while the coordinator's own default was
    // `0.5` and the runtime's fallback was `0` — three answers to one question,
    // and the caller could not tell which one it had got.
    //
    // This reader still reports `enabled: false` for anything but an explicit
    // `?sky=1`, because `RuntimeOverlayCoordinator` owns that decision now and
    // overrides it. That is exactly why the time matters here: the overlay takes
    // `weather` from this object and enables the sky itself, so a reader that
    // withheld its time left the runtime on its own fallback.
    weather: weather ? (weather as WeatherPresetId) : 'clear_day',
    timeOfDay: Number.isFinite(time) ? time : DEFAULT_SKY_TIME_OF_DAY,
    moonPhase: Number.isFinite(moon) ? moon : undefined,
  };
}
