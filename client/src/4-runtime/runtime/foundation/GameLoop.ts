/**
 * GameLoop module
 * Handles the main game loop and timing
 *
 * ── THE FIXED-STEP BACKBONE ───────────────────────────────────────────────────
 *
 * The loop used to hand every system a VARIABLE delta: the real time since the
 * last frame, clamped to 0.1 s. A simulation that integrates with a variable
 * delta is frame-rate dependent — the same input produces a different result
 * at 30 fps than at 144 fps, which is the opposite of what a deterministic
 * simulation needs and what the server (60 Hz) assumes.
 *
 * The loop now keeps an ACCUMULATOR: real elapsed time is carried into the
 * next frame until it adds up to a whole fixed step, and the fixed steps are
 * what the simulation runs. The leftover — the part of a step that has not
 * happened yet — is the interpolation ALPHA, and it is what a renderer blends
 * between the last two simulation states.
 *
 * TWO CHANNELS, TWO JOBS
 * -----------------------
 *   onFixedUpdate(cb)  the SIMULATION channel. Called 0..N times per frame,
 *                      each time with exactly FIXED_TIMESTEP_SECONDS. It is
 *                      the deterministic one, and it is the one a gameplay
 *                      system belongs on.
 *   onUpdate(cb)       the FRAME channel. Called once per frame with the real
 *                      elapsed delta, scaled by the time scale. Presentation
 *                      and per-frame housekeeping belong here.
 *
 * The frame channel kept its old contract on purpose. Converting it to fixed
 * steps would make every consumer run at 60 Hz — including the local player's
 * movement, whose rendered position comes straight from the ECS transform
 * with NO render interpolation behind it. At 144 fps that reads as 60 Hz
 * judder, which is a worse bug than the one the accumulator fixes. The
 * conversion belongs with whoever also adds the interpolation.
 *
 * ── THE CLOCKS ───────────────────────────────────────────────────────────────
 *
 *   getSimulationTime()          the SIMULATION clock: seconds of SIMULATED
 *                                 time, advancing only when a fixed step runs.
 *                                 Frame-rate independent, and identical for
 *                                 two runs of the same input.
 *   getInterpolatedSimulationTime()  the same clock, smoothed across the
 *                                 current step, for anything that animates.
 *   getVisualDeltaTime()         the PRESENTATION delta: real elapsed time
 *                                 multiplied by the bullet-time scale.
 *
 * `Engine.time.now()` is NOT one of these. It is a wall clock, and in the live
 * client it is frozen at zero by the determinism shim — a stopped clock is
 * indistinguishable from an unwired one.
 */

import { runtimeFrameCostProfiler } from '@engine/4-runtime/diagnostics/debug/FrameCostProfiler';
import { getRuntimePerformanceMode, RuntimePerformanceMode } from '@engine/1-kernel/core/public-api';
import {
  FIXED_TIMESTEP_SECONDS,
  MAX_FIXED_STEPS_PER_FRAME,
  TickManager,
  type FixedStepAdvance,
} from '@engine/1-kernel/core/kernel/TickManager';
import { TripleBuffer } from '@engine/0-foundation/foundation/TripleBuffer';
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

/**
 * A fixed-step callback. It receives the fixed step, in seconds — always
 * `FIXED_TIMESTEP_SECONDS`, never a variable delta.
 */
type FixedUpdateCallback = (fixedDeltaTime: number) => void;

/**
 * The longest frame delta the loop will ever accept, in seconds.
 *
 * Anything longer — a hidden tab, a debugger pause, a GC freeze — is
 * CLAMPED, not replayed: the fixed-step budget (MAX_FIXED_STEPS_PER_FRAME)
 * would discard the excess anyway, and the frame channel (movement,
 * camera) must never see a 15-second delta. 50 ms is a 20 fps floor:
 * below that the game slows down instead of exploding, which is the
 * honest failure mode. The floor of the clamp is 0 — a backwards clock
 * step yields a zero frame, never a negative advance.
 */
export const MAX_FRAME_DELTA_SECONDS = 0.05;

let isRunning = false;
const callbacks = {
  update: [] as UpdateCallback[],
  render: [] as RenderCallback[],
  fixedUpdate: [] as FixedUpdateCallback[],
};
let lastTime = performance.now();
let deltaTime = 0;
let frameIndex = 0;
let activeFrameRequest: number | null = null;
let lastFrameMs = 0;
let lastUpdateMs = 0;
let lastRenderMs = 0;
let droppedFrameCount = 0;

/**
 * The FPS readout is a SLIDING AVERAGE over the last few seconds — the common
 * way a counter behaves — computed from real `requestAnimationFrame`
 * timestamps in the RENDER path.
 *
 * It is deliberately NOT derived from the update delta. That delta is
 * `FIXED_TIMESTEP_SECONDS` on a stepped frame and `deltaTime * timeScale`
 * otherwise, so a counter built on it reports a constant 60 while stepping and
 * drifts by `1 / timeScale` under slow motion or pause — a frame-time sample
 * taken in the update path, which the doctrine forbids. The timestamps here
 * are wall-clock presentation times and are never scaled.
 *
 * The window is a fixed ring buffer: no per-frame allocation, and a hitch ages
 * out of the average after {@link FPS_AVERAGE_WINDOW_SECONDS} seconds instead
 * of pinning the number for a whole tumbling window.
 */
export const FPS_AVERAGE_WINDOW_SECONDS = 3;
const FPS_RING_CAPACITY = 2048; // > 3 s at any refresh rate a browser presents
const fpsRing = new Float64Array(FPS_RING_CAPACITY);
let fpsRingHead = 0; // next write
let fpsRingTail = 0; // oldest valid sample
let fpsRingCount = 0;
let fps = 0;

function resetFpsWindow(): void {
  fpsRingHead = 0;
  fpsRingTail = 0;
  fpsRingCount = 0;
  fps = 0;
}

/** Record one presented frame and recompute the windowed average. */
function sampleFps(nowMs: number): void {
  fpsRing[fpsRingHead] = nowMs;
  fpsRingHead = (fpsRingHead + 1) % FPS_RING_CAPACITY;
  if (fpsRingCount < FPS_RING_CAPACITY) {
    fpsRingCount += 1;
  } else {
    // The write overwrote the oldest sample; the tail moves with it.
    fpsRingTail = fpsRingHead;
  }

  const cutoff = nowMs - FPS_AVERAGE_WINDOW_SECONDS * 1000;
  while (fpsRingCount > 0 && fpsRing[fpsRingTail] < cutoff) {
    fpsRingTail = (fpsRingTail + 1) % FPS_RING_CAPACITY;
    fpsRingCount -= 1;
  }

  if (fpsRingCount >= 2) {
    const newest = fpsRing[(fpsRingHead - 1 + FPS_RING_CAPACITY) % FPS_RING_CAPACITY];
    const spanMs = newest - fpsRing[fpsRingTail];
    fps = spanMs > 0 ? ((fpsRingCount - 1) * 1000) / spanMs : 0;
  } else {
    fps = 0;
  }
}

/**
 * The fixed step, in seconds. ONE definition, owned by `TickManager` — the
 * physics kernel and the render interpolation read the same number.
 */
export { FIXED_TIMESTEP_SECONDS, MAX_FIXED_STEPS_PER_FRAME };

/**
 * The fixed-step clock. It owns the accumulator, the simulation clock and the
 * interpolation alpha.
 *
 * It is the ONLY accumulator in the client. A second one would be a second
 * answer to "how far has the simulation got", and the two would disagree
 * exactly when it matters — after a hitch.
 */
const fixedStepClock = new TickManager(60, MAX_FIXED_STEPS_PER_FRAME);

/**
 * The simulation frame state, published through the ping-pong buffer.
 *
 * Axis X carries the simulation time, axis Y the step index and axis Z the
 * leftover accumulator. Only X is CONTINUOUS — Y and Z are step-quantised and
 * are published for diagnostics, not for interpolation. The buffer exists so
 * the render side can read a SMOOTHED simulation clock (the interpolated time
 * between the last completed step and the next one) without keeping a second
 * copy of the clock's state.
 */
const simulationState = new TripleBuffer({ capacity: 1 });

/** Scratch for reading the interpolated simulation state. */
const simulationStateScratch = { x: 0, y: 0, z: 0 };

/** The last `advance()` result, for the stats panel and the diagnostics hub. */
let lastAdvance: FixedStepAdvance = {
  steps: 0,
  droppedSteps: 0,
  alpha: 0,
  simulationTime: 0,
  simulationTick: 0,
  accumulator: 0,
};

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
 * THE SIMULATION CLOCK — seconds of SIMULATED time.
 *
 * It advances only when a fixed step runs, so it is frame-rate independent
 * and two runs of the same input produce the same value. This is the clock an
 * animation clip, a replay or a server-parity check must read.
 *
 * NOT `Engine.time.now()`: that is a wall clock, and in the live client it is
 * frozen at zero by the determinism shim.
 */
export function getSimulationTime(): number {
  return fixedStepClock.getSimulationTime();
}

/**
 * The simulation clock, SMOOTHED across the current fixed step.
 *
 * `getSimulationTime()` jumps in whole steps of 1/60 s. Anything that
 * animates — a walk cycle, a camera lerp — wants the time BETWEEN two steps,
 * which is the simulation time plus the leftover accumulator, scaled by the
 * interpolation alpha.
 */
export function getInterpolatedSimulationTime(): number {
  const alpha = fixedStepClock.calculateRenderAlpha();
  simulationState.sample(0, alpha, simulationStateScratch);
  return simulationStateScratch.x;
}

/** The number of fixed steps executed since the loop started. */
export function getSimulationTick(): number {
  return fixedStepClock.getSimulationTick();
}

/**
 * The interpolation alpha: how far into the NEXT fixed step the renderer is,
 * in [0, 1].
 */
export function getRenderAlpha(): number {
  return fixedStepClock.calculateRenderAlpha();
}

/**
 * A snapshot of the fixed-step state, for the stats panel and the diagnostics
 * hub.
 */
export interface FixedStepState {
  /** Seconds of simulated time. */
  simulationTime: number;
  /** Fixed steps executed. */
  simulationTick: number;
  /** The fixed step, in seconds. */
  fixedDelta: number;
  /** The interpolation alpha, in [0, 1]. */
  alpha: number;
  /** Seconds still in the accumulator. */
  accumulator: number;
  /** Fixed steps run in the last frame. */
  stepsLastFrame: number;
  /** Fixed steps DISCARDED in the last frame because the budget ran out. */
  droppedStepsLastFrame: number;
}

export function getFixedStepState(): FixedStepState {
  return {
    simulationTime: fixedStepClock.getSimulationTime(),
    simulationTick: fixedStepClock.getSimulationTick(),
    fixedDelta: FIXED_TIMESTEP_SECONDS,
    alpha: fixedStepClock.calculateRenderAlpha(),
    accumulator: fixedStepClock.getAccumulator(),
    stepsLastFrame: lastAdvance.steps,
    droppedStepsLastFrame: lastAdvance.droppedSteps,
  };
}

/**
 * Reset the simulation clock and the accumulator.
 *
 * For a mode transition: the next match starts at simulation time zero, not at
 * whatever the editor session had accumulated.
 */
export function resetSimulationClock(): void {
  fixedStepClock.reset();
  lastAdvance = {
    steps: 0,
    droppedSteps: 0,
    alpha: 0,
    simulationTime: 0,
    simulationTick: 0,
    accumulator: 0,
  };
}

/**
 * Queue N deterministic single-frame updates. Each stepped frame advances the
 * simulation by exactly FIXED_TIMESTEP_SECONDS regardless of how long the
 * previous frame took, so replay/pause debugging stays reproducible.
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
  /** Seconds of SIMULATED time — the simulation clock. */
  simulationTime: number;
  /** Fixed steps executed. */
  simulationTick: number;
  /** The interpolation alpha, in [0, 1]. */
  fixedAlpha: number;
  /** Fixed steps run in the last frame. */
  fixedStepsLastFrame: number;
  /** Fixed steps DISCARDED in the last frame because the budget ran out. */
  droppedFixedSteps: number;
}

/**
 * Run one fixed step: the simulation callbacks, then the frame-state
 * publication.
 *
 * The publication is INSIDE the step, not after the loop over the steps, so
 * the ping-pong buffer's "current" state is always the state the last
 * completed step produced. A reader that samples it mid-frame sees the
 * finished step, never a half-written one.
 */
function runFixedStep(fixedDelta: number): void {
  for (let i = 0, len = callbacks.fixedUpdate.length; i < len; i++) {
    callbacks.fixedUpdate[i](fixedDelta);
  }

  const slot = simulationState.beginWrite();
  const simTime = fixedStepClock.getSimulationTime();
  const simTick = fixedStepClock.getSimulationTick();
  const accumulator = fixedStepClock.getAccumulator();
  simulationState.write(
    0,
    slot,
    simTime,
    simTick,
    accumulator,
    simTime - fixedDelta,
    simTick - 1,
    accumulator + fixedDelta,
  );
  simulationState.flip(slot);
}

/**
 * Tab-hidden time must not exist. rAF pauses while hidden, so the first
 * frame back would otherwise carry the whole hidden span as its delta
 * (clamped, but still a full bogus frame plus a poisoned FPS ring).
 * On becoming visible: rebase the clock and drop the accumulator
 * leftover, so the frame after the switch is an ordinary frame.
 */
function onVisibilityChange(): void {
  if (typeof document === 'undefined') return;
  if (document.visibilityState !== 'visible') return;
  lastTime = performance.now();
  fixedStepClock.resetAccumulator();
  resetFpsWindow();
}

let visibilityListenerRegistered = false;

function ensureVisibilityListener(): void {
  if (visibilityListenerRegistered) return;
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  document.addEventListener('visibilitychange', onVisibilityChange);
  visibilityListenerRegistered = true;
}

function removeVisibilityListener(): void {
  if (!visibilityListenerRegistered) return;
  if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  visibilityListenerRegistered = false;
}

export function startGameLoop(): void {
  if (isRunning) return;
  // Single-RAF guarantee, belt over braces: never schedule over a live
  // request, whatever path left `activeFrameRequest` populated.
  if (activeFrameRequest !== null) {
    cancelAnimationFrame(activeFrameRequest);
    activeFrameRequest = null;
  }
  isRunning = true;
  lastTime = performance.now();
  resetFpsWindow();
  ensureVisibilityListener();

  function tick(currentTime: number) {
    if (!isRunning) {
      activeFrameRequest = null;
      return;
    }

    // Clamp long RAF gaps so tab switches/debugger pauses cannot explode physics.
    const rawDeltaTime = (currentTime - lastTime) / 1000;
    if (rawDeltaTime > MAX_FRAME_DELTA_SECONDS) {
      // Count only simulation time the clamp actually DISCARDS. A 52 ms
      // frame under a 50 ms clamp discards 2 ms — no fixed step is lost,
      // so nothing was "dropped"; counting floor(raw/step)-1 there made a
      // merely slow machine report thousands of dropped frames. A hidden
      // tab or debugger pause discards its whole excess, which is the
      // event this counter exists to surface.
      droppedFrameCount += Math.floor((rawDeltaTime - MAX_FRAME_DELTA_SECONDS) / FIXED_TIMESTEP_SECONDS);
    }
    deltaTime = Math.min(Math.max(rawDeltaTime, 0), MAX_FRAME_DELTA_SECONDS);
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

    // ── THE FIXED-STEP BACKBONE ──────────────────────────────────────────────
    //
    // Real elapsed time is scaled by the time scale and carried in the
    // accumulator; whole fixed steps are run and the leftover becomes the
    // interpolation alpha. A manual step DISCARDS the leftover first, so a
    // stepped frame advances the simulation by exactly one fixed step no
    // matter how long the previous frame took.
    if (steppedThisFrame) {
      fixedStepClock.resetAccumulator();
      lastAdvance = fixedStepClock.advance(FIXED_TIMESTEP_SECONDS, runFixedStep);
    } else {
      lastAdvance = fixedStepClock.advance(deltaTime * timeScale, runFixedStep);
    }

    const updateStartedAt = performance.now();
    const updateDelta = steppedThisFrame
      ? FIXED_TIMESTEP_SECONDS
      : deltaTime * timeScale;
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

    // FPS is sampled from the rAF timestamp in the render path, never from the
    // update delta — see the ring-buffer note above.
    sampleFps(currentTime);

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
  removeVisibilityListener();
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

/**
 * Subscribe to the SIMULATION channel.
 *
 * The callback is invoked once per fixed step — 0..N times per frame — and
 * always receives `FIXED_TIMESTEP_SECONDS`. A gameplay system that must not
 * depend on the frame rate belongs here.
 *
 * The returned function unsubscribes.
 */
export function onFixedUpdate(callback: FixedUpdateCallback): () => void {
  callbacks.fixedUpdate.push(callback);

  return () => {
    const index = callbacks.fixedUpdate.indexOf(callback);
    if (index > -1) {
      callbacks.fixedUpdate.splice(index, 1);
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

/**
 * The windowed presentation FPS. A scalar accessor so the render path can read
 * it without allocating a `GameLoopStats` object every frame.
 */
export function getFps(): number {
  return fps;
}

/** The last frame's full render cost, in milliseconds. */
export function getLastFrameMs(): number {
  return lastFrameMs;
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
    simulationTime: Number(fixedStepClock.getSimulationTime().toFixed(6)),
    simulationTick: fixedStepClock.getSimulationTick(),
    fixedAlpha: Number(fixedStepClock.calculateRenderAlpha().toFixed(4)),
    fixedStepsLastFrame: lastAdvance.steps,
    droppedFixedSteps: lastAdvance.droppedSteps,
  };
}
