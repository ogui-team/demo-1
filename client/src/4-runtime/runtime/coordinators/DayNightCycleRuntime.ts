import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { onUpdate } from '@engine/4-runtime/runtime/foundation/GameLoop';
import {
  DAY_NIGHT_CYCLE_SECONDS,
  applyDayNightToScene,
  computeTimeOfDay,
  sampleDayNight,
} from '@engine/2-systems/render/DayNightCycle';

/**
 * The opt-in runtime driver for the day/night cycle.
 *
 * Determinism: time comes from the game loop's fixed deltaTime (`onUpdate`), which
 * is the simulation clock — never `Date.now()`. That means a replay sees the same
 * sky on the same frame as the original session, and a paused game (the input loop
 * at rest) freezes the cycle rather than drifting it on wall time. It is also
 * gated OFF unless the caller passes `enabled`, so no session changes unless it
 * opts in (e.g. `?daynight=1`).
 */
export interface DayNightCycleOptions {
  /** Register the per-frame driver. When false, returns a no-op teardown immediately. */
  enabled?: boolean;
  /** Cycle speed multiplier. 2 = a full day every two minutes. Default 1. */
  speed?: number;
  /** Start fraction of the day (0 = midnight, 0.5 = noon). Default 0. */
  startFraction?: number;
}

/**
 * Register the day/night driver on the game loop. Returns a teardown that
 * unsubscribes it; call it on engine dispose so a rebuilt engine starts with a
 * clean loop instead of a second driver left pushing the previous one's time.
 *
 * The driver MUTATES the active scene's own sun / ambient / fog / background
 * through {@link applyDayNightToScene}; it creates no lights, camera or renderer.
 */
export function startDayNightCycle(options: DayNightCycleOptions = {}): () => void {
  if (!options.enabled) return () => {};
  const speed = options.speed && options.speed > 0 ? options.speed : 1;
  const startFraction = Number.isFinite(options.startFraction) ? (options.startFraction as number) : 0;
  // Accumulated in seconds (not as a normalised fraction) so rounding never makes
  // the cycle creep: each frame adds a real, fixed delta.
  let accumulatedSeconds = startFraction * DAY_NIGHT_CYCLE_SECONDS;

  const unsubscribe = onUpdate((deltaTime: number) => {
    accumulatedSeconds += deltaTime * speed;
    const scene = Engine.getEngineScene();
    if (!scene) return;
    const timeOfDay = computeTimeOfDay(accumulatedSeconds);
    const anchor = Engine.getEngineCamera()?.position ?? null;
    applyDayNightToScene(scene, sampleDayNight(timeOfDay), anchor);
  });

  return unsubscribe;
}

/** Read `?daynight=1` and `?daynight_speed=<n>` off a search string. Pure, for tests and reuse. */
export function readDayNightOptions(search: string): DayNightCycleOptions {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return { enabled: false };
  }
  if (params.get('daynight') !== '1') return { enabled: false };
  const rawSpeed = Number(params.get('daynight_speed'));
  return {
    enabled: true,
    speed: Number.isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : 1,
    startFraction: 0,
  };
}
