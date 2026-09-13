/**
 * GameLoop module
 * Handles the main game loop and timing
 */

import { runtimeFrameCostProfiler } from '@engine/4-runtime/diagnostics/debug/FrameCostProfiler';
import { getRuntimePerformanceMode, RuntimePerformanceMode } from '@engine/1-kernel/core/public-api';

type UpdateCallback = (deltaTime: number) => void;
type RenderCallback = () => void;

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

export interface GameLoopStats {
  frameIndex: number;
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

    const mode = getRuntimePerformanceMode();
    // DEV: profile every frame. STABLE: every 4th frame. RELEASE: never.
    const shouldProfile = mode === RuntimePerformanceMode.DEV
      || (mode === RuntimePerformanceMode.STABLE && (frameIndex & 3) === 0);

    runtimeFrameCostProfiler.beginFrame(shouldProfile);

    const updateStartedAt = performance.now();
    for (let i = 0, len = callbacks.update.length; i < len; i++) {
      callbacks.update[i](deltaTime);
    }
    lastUpdateMs = performance.now() - updateStartedAt;

    const renderStartedAt = performance.now();
    for (let i = 0, len = callbacks.render.length; i < len; i++) {
      callbacks.render[i]();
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
    fps: Number(fps.toFixed(1)),
    lastFrameMs: Number(lastFrameMs.toFixed(3)),
    lastUpdateMs: Number(lastUpdateMs.toFixed(3)),
    lastRenderMs: Number(lastRenderMs.toFixed(3)),
    droppedFrameCount,
    deltaTime,
  };
}
