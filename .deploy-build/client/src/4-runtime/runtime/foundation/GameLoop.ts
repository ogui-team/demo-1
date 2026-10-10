/**
 * GameLoop module
 * Handles the main game loop and timing
 */

import { runtimeFrameCostProfiler } from '@engine/4-runtime/diagnostics/debug/FrameCostProfiler';
import { getRuntimePerformanceMode, RuntimePerformanceMode } from '@engine/1-kernel/core/public-api';
import {
  advanceBulletTime,
  getVisualTimeScale,
  resetBulletTime,
} from '@engine/2-systems/graphics/BulletTimeClock';

type UpdateCallback = (deltaTime: number) => void;

/**
 * Render callbacks receive the VISUAL delta — real elapsed time multiplied by the
 * bullet-time scale.
 *
 * The parameter is what makes existing render callbacks valid unchanged: a
 * `() => void` is assignable to `(visualDeltaTime: number) => void`, so no
 * registration site has to be edited to opt in. Callbacks that ignore it keep
 * working at full speed; the ones that want the stretch read the argument.
 */
type RenderCallback = (visualDeltaTime: number) => void;

let isRunning = false;
const callbacks = {
  update: [] as UpdateCallback[],
  render: [] as RenderCallback[],
};
let lastTime = performance.now();
let deltaTime = 0;
let frameIndex = 0;
let activeFrameRequest: number | null = null;
let fpsWindowStartedAt = performance.now();
let fpsWindowFrames = 0;
let fps = 0;
let lastFrameMs = 0;
let lastUpdateMs = 0;
let lastRenderMs = 0;
let droppedFrameCount = 0;

/** Deterministic delta used by frame-stepping so a stepped frame never depends on wall clock. */
const FIXED_STEP_DELTA = 1 / 60;

let timeScale = 1;
let pendingStepFrames = 0;

/**
 * Simulation time scale. 0 freezes update callbacks while rendering continues,
 * which is what the admin panel's "Pause" and slow-motion controls need.
 * Rendering is deliberately NOT scaled: the panel must stay interactive.
 */
export function setEngineTimeScale(scale: number): void {
  if (!Number.isFinite(scale) || scale < 0) {
    console.warn('[GameLoop] Ignoring invalid time scale', scale);
    return;
  }
  timeScale = Math.min(scale, 20);
}

export function getEngineTimeScale(): number {
  return timeScale;
}

/**
 * The PRESENTATION time scale — see `BulletTimeClock` for why this is not
 * `getEngineTimeScale()`.
 *
 * Re-exported from the loop because the loop is the only place that knows the
 * real, unscaled frame delta, and therefore the only place the bullet-time ramp
 * can be advanced. The clock itself lives with the other graphics systems.
 */
export { getVisualTimeScale, isBulletTimeActive, triggerBulletTime } from '@engine/2-systems/graphics/BulletTimeClock';

/**
 * The delta a render-side animation should advance by this frame.
 *
 * Prefer this over multiplying by `getVisualTimeScale()` by hand: it keeps the
 * clamp on the real delta, which a caller multiplying a raw
 * `performance.now()` difference by hand would not get.
 */
export function getVisualDeltaTime(): number {
  return deltaTime * getVisualTimeScale();
}

/**
 * Queue N deterministic single-frame updates. Each stepped frame advances the
 * simulation by exactly FIXED_STEP_DELTA regardless of how long the previous
 * frame took, so replay/pause debugging stays reproducible.
 */
export function requestEngineFrameStep(frames = 1): void {
  const count = Number.isFinite(frames) ? Math.max(0, Math.floor(frames)) : 0;
  pendingStepFrames += count;
}

export function getPendingStepFrames(): number {
  return pendingStepFrames;
}

export function clearPendingStepFrames(): void {
  pendingStepFrames = 0;
}

export interface GameLoopStats {
  frameIndex: number;
  timeScale: number;
  /** Presentation scale. Diverges from `timeScale` only during a bullet-time ramp. */
  visualTimeScale: number;
  pendingStepFrames: number;
  fps: number;
  lastFrameMs: number;
  lastUpdateMs: number;
  lastRenderMs: number;
  droppedFrameCount: number;
  deltaTime: number;
}

export function startGameLoop(): void {
  if (isRunning) return;
  isRunning = true;
  lastTime = performance.now();

  function tick(currentTime: number) {
    if (!isRunning) {
      activeFrameRequest = null;
      return;
    }

    // Clamp long RAF gaps so tab switches/debugger pauses cannot explode physics.
    const rawDeltaTime = (currentTime - lastTime) / 1000;
    if (rawDeltaTime > 0.1) {
      droppedFrameCount += Math.max(0, Math.floor(rawDeltaTime / (1 / 60)) - 1);
    }
    deltaTime = Math.min(rawDeltaTime, 0.1);
    lastTime = currentTime;
    frameIndex += 1;
    const frameStartedAt = performance.now();

    // Advanced with the UNSCALED delta, deliberately. The bullet-time ramp is a
    // real-time dramatic beat: a 1.2 s stall has to last 1.2 wall-clock seconds
    // whether the simulation behind it is running at 1x, at the admin panel's
    // 0.25x, or frozen at 0. If this were driven by `updateDelta` the stall
    // would lengthen whenever the game was already in slow motion.
    advanceBulletTime(deltaTime);

    const mode = getRuntimePerformanceMode();
    // DEV: profile every frame. STABLE: every 4th frame. RELEASE: never.
    const shouldProfile = mode === RuntimePerformanceMode.DEV
      || (mode === RuntimePerformanceMode.STABLE && (frameIndex & 3) === 0);

    runtimeFrameCostProfiler.beginFrame(shouldProfile);

    // A queued step always runs one full-rate deterministic frame; otherwise the
    // scale multiplies real elapsed time (0 freezes updates, render continues).
    const steppedThisFrame = pendingStepFrames > 0;
    if (steppedThisFrame) {
      pendingStepFrames -= 1;
    }
    const updateDelta = steppedThisFrame
      ? FIXED_STEP_DELTA
      : deltaTime * timeScale;

    const updateStartedAt = performance.now();
    if (updateDelta > 0) {
      for (let i = 0, len = callbacks.update.length; i < len; i++) {
        callbacks.update[i](updateDelta);
      }
    }
    lastUpdateMs = performance.now() - updateStartedAt;

    const renderStartedAt = performance.now();
    // Render callbacks get the VISUAL delta. They are not scaled by the
    // simulation `timeScale` and were not before — the panel has to stay
    // interactive while paused — and they are not scaled by it now either.
    const visualDelta = deltaTime * getVisualTimeScale();
    for (let i = 0, len = callbacks.render.length; i < len; i++) {
      callbacks.render[i](visualDelta);
    }
    lastRenderMs = performance.now() - renderStartedAt;
    lastFrameMs = performance.now() - frameStartedAt;

    fpsWindowFrames += 1;
    const fpsWindowElapsed = currentTime - fpsWindowStartedAt;
    if (fpsWindowElapsed >= 1000) {
      fps = (fpsWindowFrames * 1000) / fpsWindowElapsed;
      fpsWindowFrames = 0;
      fpsWindowStartedAt = currentTime;
    }

    runtimeFrameCostProfiler.endFrame(deltaTime * 1000);

    if (isRunning) {
      activeFrameRequest = requestAnimationFrame(tick);
    } else {
      activeFrameRequest = null;
    }
  }

  activeFrameRequest = requestAnimationFrame(tick);
}

export function stopGameLoop(): void {
  if (activeFrameRequest !== null) {
    cancelAnimationFrame(activeFrameRequest);
    activeFrameRequest = null;
  }
  isRunning = false;
  // A ramp cannot finish once the loop that advances it is stopped, so without
  // this the scale would sit wherever it was when the loop died and the next
  // `startGameLoop` would open in permanent slow motion.
  resetBulletTime();
}

export function onUpdate(callback: UpdateCallback): () => void {
  callbacks.update.push(callback);

  // Return unsubscribe function
  return () => {
    const index = callbacks.update.indexOf(callback);
    if (index > -1) {
      callbacks.update.splice(index, 1);
    }
  };
}

export function onRender(callback: RenderCallback): () => void {
  callbacks.render.push(callback);

  // Return unsubscribe function
  return () => {
    const index = callbacks.render.indexOf(callback);
    if (index > -1) {
      callbacks.render.splice(index, 1);
    }
  };
}

export function getDeltaTime(): number {
  return deltaTime;
}

export function isGameLoopRunning(): boolean {
  return isRunning;
}

export function getGameLoopStats(): GameLoopStats {
  return {
    frameIndex,
    timeScale,
    visualTimeScale: Number(getVisualTimeScale().toFixed(3)),
    pendingStepFrames,
    fps: Number(fps.toFixed(1)),
    lastFrameMs: Number(lastFrameMs.toFixed(3)),
    lastUpdateMs: Number(lastUpdateMs.toFixed(3)),
    lastRenderMs: Number(lastRenderMs.toFixed(3)),
    droppedFrameCount,
    deltaTime,
  };
}
