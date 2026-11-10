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
  private fpsAccumulator = 0;
  private fpsFrames = 0;
  private fps = 0;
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

  update(deltaTime: number): void {
    this.fpsAccumulator += deltaTime;
    this.fpsFrames += 1;
    this.heavyRefreshAccumulator += deltaTime;

    if (this.fpsAccumulator >= 0.5) {
      this.fps = Math.round(this.fpsFrames / this.fpsAccumulator);
      this.fpsAccumulator = 0;
      this.fpsFrames = 0;
    }

    const mode = getRuntimePerformanceMode();
    const heavyRefreshInterval = mode === RuntimePerformanceMode.DEV ? 0 : 0.25;
    if (heavyRefreshInterval > 0 && this.heavyRefreshAccumulator < heavyRefreshInterval) {
      this.lastStats = {
        ...this.lastStats,
        fps: this.fps,
        frameTimeMs: Math.round(deltaTime * 1000 * 100) / 100,
        drawCalls: this.lastFrameDrawCalls,
      };
      return;
    }

    this.heavyRefreshAccumulator = 0;
    const perfMemory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    this.lastStats = {
      fps: this.fps,
      frameTimeMs: Math.round(deltaTime * 1000 * 100) / 100,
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
