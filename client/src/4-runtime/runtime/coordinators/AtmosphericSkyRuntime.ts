import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { onUpdate } from '@engine/4-runtime/runtime/foundation/GameLoop';
import { AtmosphericSkyCoordinator } from '@engine/2-systems/render/sky/AtmosphericSkyCoordinator';
import type { WeatherPresetId } from '@engine/2-systems/render/sky/AtmosphericSkyContract';

/**
 * 4-runtime wiring for the atmospheric night sky.
 *
 * This lives in 4-runtime (not 2-systems) precisely because it reaches `Engine`
 * and the game loop — the coordinator in 2-systems is layer-pure and takes its
 * scene/camera/loop injected, which is why this file exists as the seam (layer
 * order law). It mirrors the day/night `DayNightCycleRuntime` seam.
 *
 * OPT-IN + determinism: off by default (`?sky=1` to enable), so no scene,
 * test or replay changes unless a world asks for it. The sky is a CLIENT VISUAL
 * gated behind the same rule the rest of the sky/day-night work follows: the sun/
 * moon PLACEMENT should come from the server-authoritative world-time once the
 * global-time migration lands (docs/AURELIA_DAY_NIGHT_GLOBAL_TIME.md); until then
 * `timeOfDay` is a fixed/default value passed in by the caller.
 */
export interface AtmosphericSkyRuntimeOptions {
  enabled?: boolean;
  weather?: WeatherPresetId;
  /** Fixed sun placement [0..1] until the authoritative world-time is wired. */
  timeOfDay?: number;
  moonPhase?: number;
}

/**
 * Start the sky; returns a teardown that disposes it. Calling with
 * `{ enabled: false }` returns a no-op teardown and touches nothing.
 */
export function startAtmosphericSky(options: AtmosphericSkyRuntimeOptions = {}): () => void {
  if (!options.enabled) return () => {};

  const coordinator = new AtmosphericSkyCoordinator({
    getScene: () => Engine.getEngineScene() as import('three').Scene | null,
    getCamera: () => Engine.getEngineCamera(),
    // No timeSource: the coordinator accumulates the fixed game-loop delta, which
    // is deterministic (NOT a wall clock). Swap in the engine/server clock here
    // when the world-time migration lands so replays + all clients agree.
  });

  if (options.weather) coordinator.setWeather(options.weather);
  coordinator.setTimeOfDay(options.timeOfDay ?? 0.75); // default: dusk/night
  if (options.moonPhase !== undefined) coordinator.setMoonPhase(options.moonPhase);

  // Register the per-frame update + anchor via the real game loop.
  coordinator.attach(onUpdate);

  return () => coordinator.dispose();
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
    weather: weather ? (weather as WeatherPresetId) : 'clear_night',
    timeOfDay: Number.isFinite(time) ? time : undefined,
    moonPhase: Number.isFinite(moon) ? moon : undefined,
  };
}
