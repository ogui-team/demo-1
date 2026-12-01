import * as THREE from 'three';
import { EntityManager } from './EntityManager';
import { getActiveSystemNames } from './SystemRegistry';
import { getRuntimePerformanceMode, RuntimePerformanceMode } from './RuntimePerformanceMode';

export interface EngineStats {
  fps: number;
  frameTimeMs: number;
  memoryUsageMB: number | null;
  entityCount: number;
  activeSystems: string[];
  drawCalls: number;
  timestamp: number;
}

export class EngineDiagnostics {
  private renderer: THREE.WebGLRenderer;
  private entityManager: EntityManager;
  /**
   * Presentation FPS and frame cost, fed from the RENDER path via
   * {@link recordFrameTiming}. They are NOT computed here: this class is
   * ticked from the update path, whose delta is a fixed step or a time-scaled
   * value, so a counter derived from it would report a constant 60 while
   * stepping and drift under slow motion. The loop owns the real number; this
   * only mirrors it.
   */
  private lastFps = 0;
  private lastFrameTimeMs = 0;
  private heavyRefreshAccumulator = 0;
  /**
   * Draw calls for the last completed frame, accumulated across every render
   * pass by the active render path. Set externally (e.g. by the pipeline's
   * render callback) so this never reads `renderer.info` mid-pipeline: the
   * counters reset per `render()` call and a raw read after a multi-pass frame
   * reports only the final composite pass.
   */
  private lastFrameDrawCalls = 0;
  private lastStats: EngineStats = {
    fps: 0,
    frameTimeMs: 0,
    memoryUsageMB: null,
    entityCount: 0,
    activeSystems: [],
    drawCalls: 0,
    timestamp: Engine.time.now(),
  };

  constructor(renderer: THREE.WebGLRenderer, entityManager: EntityManager) {
    this.renderer = renderer;
    this.entityManager = entityManager;
  }

  /**
   * Record the draw-call total for the frame that just rendered. The value must
   * span the whole frame (all passes), not a single `WebGLRenderer.render()`.
   */
  recordFrameDrawCalls(drawCalls: number): void {
    this.lastFrameDrawCalls = Math.max(0, Math.round(drawCalls));
  }

  /**
   * Record the frame timing sampled in the render path. The loop is the single
   * owner of these numbers; this method exists so a 1-kernel class can mirror
   * them without importing the 4-runtime loop (layer order).
   */
  recordFrameTiming(fps: number, frameTimeMs: number): void {
    this.lastFps = Number.isFinite(fps) ? Math.max(0, fps) : 0;
    this.lastFrameTimeMs = Number.isFinite(frameTimeMs) ? Math.max(0, frameTimeMs) : 0;
  }

  update(deltaTime: number): void {
    this.heavyRefreshAccumulator += deltaTime;

    const mode = getRuntimePerformanceMode();
    const heavyRefreshInterval = mode === RuntimePerformanceMode.DEV ? 0 : 0.25;
    if (heavyRefreshInterval > 0 && this.heavyRefreshAccumulator < heavyRefreshInterval) {
      this.lastStats = {
        ...this.lastStats,
        fps: this.lastFps,
        frameTimeMs: this.lastFrameTimeMs,
        drawCalls: this.lastFrameDrawCalls,
      };
      return;
    }

    this.heavyRefreshAccumulator = 0;
    const perfMemory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    this.lastStats = {
      fps: this.lastFps,
      frameTimeMs: this.lastFrameTimeMs,
      memoryUsageMB: perfMemory ? Math.round((perfMemory.usedJSHeapSize / (1024 * 1024)) * 10) / 10 : null,
      entityCount: this.entityManager.getEntityCount(),
      activeSystems: getActiveSystemNames(),
      drawCalls: this.lastFrameDrawCalls,
      timestamp: Engine.time.now(),
    };
  }

  getDiagnostics(): EngineStats {
    return {
      ...this.lastStats,
      activeSystems: [...this.lastStats.activeSystems],
    };
  }
}
