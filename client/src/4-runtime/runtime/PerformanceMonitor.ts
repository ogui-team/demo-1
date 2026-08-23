/**
 * PERFORMANCE MONITOR
 * Phase 4: Continuous performance tracking & monitoring
 * 
 * Collects and persists performance metrics:
 * - Time-to-interactive (TTI)
 * - Chunk load times
 * - Memory usage
 * - Frame rate (FPS)
 * - Mode transition times
 * - Detects regressions
 */

export interface PerformanceMetrics {
  timestamp: number;
  bootloaderToKernel: number; // ms
  kernelToUIReady: number; // ms
  modeSelectionToGameplay: number; // ms
  totalTTI: number; // ms
  chunkLoadTime?: number; // ms
  memoryUsed: number; // MB
  fps?: number;
}

import * as Engine from '../../0-foundation/foundation/Engine';

export interface PerformanceAlert {
  type: 'regression' | 'threshold' | 'anomaly';
  metric: string;
  currentValue: number;
  threshold: number;
  message: string;
  timestamp: number;
}

export class PerformanceMonitor {
  private metrics: PerformanceMetrics[] = [];
  private alerts: PerformanceAlert[] = [];
  private thresholds = {
    bootloaderToKernel: 400, // ms
    totalTTI: 1200, // ms
    modeSelectionToGameplay: 800, // ms
    chunkLoadTime: 800, // ms
  };
  private maxMetricsHistory = 1000;
  private fpsCounter = 0;
  private lastFpsCheck = performance.now();
  private frameCount = 0;
  private isMonitoring = false;
  private bootMetrics: Record<string, number> = {};
  private frameTimes: number[] = [];
  private lastFrameTimestamp = performance.now();
  private uiReadyTime: number | null = null;
  private playActiveTime: number | null = null;

  constructor() {
    this.importBootMetrics();
    this.startFpsMonitoring();
  }

  private importBootMetrics(): void {
    if (typeof window === 'undefined') {
      return;
    }

    const globalBootMetrics = (window as any).__boot_metrics;
    if (!Array.isArray(globalBootMetrics)) {
      return;
    }

    for (const entry of globalBootMetrics) {
      if (entry && typeof entry === 'object' && typeof entry.key === 'string' && typeof entry.timestamp === 'number') {
        this.bootMetrics[entry.key] = entry.timestamp;
      }
    }

    const kernelStart = this.bootMetrics.kernel_init_start;
    const kernelEnd = this.bootMetrics.kernel_init_end;
    if (typeof kernelStart === 'number' && typeof kernelEnd === 'number') {
      this.recordBootloaderMetrics(kernelStart, kernelEnd);
    }

    const extendedStart = this.bootMetrics.extended_init_start;
    const extendedEnd = this.bootMetrics.extended_init_end;
    if (typeof extendedStart === 'number' && typeof extendedEnd === 'number') {
      this.recordChunkLoadMetrics('extendedInitialization', extendedEnd - extendedStart);
    }
  }

  /**
   * Record bootloader phase metrics
   */
  recordBootloaderMetrics(startTime: number, kernelReadyTime: number): void {
    const bootloaderDuration = kernelReadyTime - startTime;

    console.log(`[PerformanceMonitor] Bootloader → Kernel: ${bootloaderDuration.toFixed(0)}ms`);

    if (bootloaderDuration > this.thresholds.bootloaderToKernel) {
      this.addAlert({
        type: 'threshold',
        metric: 'bootloaderToKernel',
        currentValue: bootloaderDuration,
        threshold: this.thresholds.bootloaderToKernel,
        message: `Bootloader exceeded threshold: ${bootloaderDuration.toFixed(0)}ms > ${this.thresholds.bootloaderToKernel}ms`,
      });
    }
  }

  /**
   * Record UI ready metrics
   */
  recordUIReadyMetrics(uiReadyTime: number): void {
    this.uiReadyTime = uiReadyTime;
    const bootloaderStartTime = this.bootMetrics.kernel_init_start;
    const kernelReadyTime = this.bootMetrics.kernel_init_end;

    if (typeof bootloaderStartTime !== 'number' || typeof kernelReadyTime !== 'number') {
      console.warn('[PerformanceMonitor] Missing boot metrics; cannot record UI ready metrics.');
      return;
    }

    const totalTime = uiReadyTime - bootloaderStartTime;
    const kernelToUi = uiReadyTime - kernelReadyTime;

    console.log(`[PerformanceMonitor] Bootloader → UI Ready: ${totalTime.toFixed(0)}ms`);

    if (kernelToUi > this.thresholds.totalTTI) {
      this.addAlert({
        type: 'threshold',
        metric: 'kernelToUIReady',
        currentValue: kernelToUi,
        threshold: this.thresholds.totalTTI,
        message: `UI ready exceeded threshold: ${kernelToUi.toFixed(0)}ms`,
      });
    }
  }

  recordPlayActiveMetrics(playActiveTime: number): void {
    this.playActiveTime = playActiveTime;
    const uiReadyTime = this.uiReadyTime;
    const kernelReadyTime = this.bootMetrics.kernel_init_end;
    const bootloaderStartTime = this.bootMetrics.kernel_init_start;

    if (
      typeof uiReadyTime !== 'number' ||
      typeof kernelReadyTime !== 'number' ||
      typeof bootloaderStartTime !== 'number'
    ) {
      console.warn('[PerformanceMonitor] Missing boot or UI ready metrics; cannot record PLAY_ACTIVE metrics.');
      return;
    }

    const bootloaderToKernel = kernelReadyTime - bootloaderStartTime;
    const kernelToUI = uiReadyTime - kernelReadyTime;
    const modeToGameplay = playActiveTime - uiReadyTime;

    this.recordSessionMetrics(bootloaderToKernel, kernelToUI, modeToGameplay);
  }

  /**
   * Record chunk load metrics
   */
  recordChunkLoadMetrics(mode: string, loadTime: number): void {
    console.log(`[PerformanceMonitor] ${mode} chunk loaded: ${loadTime.toFixed(0)}ms`);

    if (loadTime > this.thresholds.chunkLoadTime) {
      this.addAlert({
        type: 'threshold',
        metric: 'chunkLoadTime',
        currentValue: loadTime,
        threshold: this.thresholds.chunkLoadTime,
        message: `${mode} chunk exceeded threshold: ${loadTime.toFixed(0)}ms > ${this.thresholds.chunkLoadTime}ms`,
      });
    }
  }

  /**
   * Record complete session metrics
   */
  recordSessionMetrics(
    bootloaderToKernel: number,
    kernelToUI: number,
    modeToGameplay: number,
    chunkLoadTime?: number
  ): void {
    const totalTTI = bootloaderToKernel + kernelToUI + modeToGameplay;
    const memoryUsed = this.getMemoryUsage();

    const metric: PerformanceMetrics = {
      timestamp: performance.now(),
      bootloaderToKernel,
      kernelToUIReady: kernelToUI,
      modeSelectionToGameplay: modeToGameplay,
      totalTTI,
      chunkLoadTime,
      memoryUsed,
      fps: this.fpsCounter,
    };

    this.metrics.push(metric);

    // Keep history bounded
    if (this.metrics.length > this.maxMetricsHistory) {
      this.metrics.shift();
    }

    console.log(
      `[PerformanceMonitor] Session metrics: TTI=${totalTTI.toFixed(0)}ms, Memory=${memoryUsed.toFixed(1)}MB`
    );

    // Check for regressions
    this.checkForRegressions(metric);

    // Persist to localStorage
    this.persistMetrics();
  }

  /**
   * Check for performance regressions
   */
  private checkForRegressions(currentMetric: PerformanceMetrics): void {
    if (this.metrics.length < 5) {
      return; // Need at least 5 metrics to detect regression
    }

    const recent = this.metrics.slice(-10);
    const average = {
      totalTTI: recent.reduce((sum, m) => sum + m.totalTTI, 0) / recent.length,
      chunkLoad: recent.reduce((sum, m) => sum + (m.chunkLoadTime || 0), 0) / recent.length,
    };

    // If current TTI is 10% slower than average
    if (currentMetric.totalTTI > average.totalTTI * 1.1) {
      this.addAlert({
        type: 'regression',
        metric: 'totalTTI',
        currentValue: currentMetric.totalTTI,
        threshold: average.totalTTI,
        message: `Performance regression detected: TTI increased from ${average.totalTTI.toFixed(0)}ms to ${currentMetric.totalTTI.toFixed(0)}ms`,
      });
    }
  }

  /**
   * Start FPS monitoring
   */
  private startFpsMonitoring(): void {
    const raf = typeof globalThis.requestAnimationFrame === 'function'
      ? globalThis.requestAnimationFrame.bind(globalThis)
      : undefined;

    if (!raf) {
      console.warn('[PerformanceMonitor] requestAnimationFrame is not available; FPS monitoring disabled.');
      return;
    }

    const measureFps = () => {
      const now = performance.now();
      const delta = now - this.lastFrameTimestamp;
      this.lastFrameTimestamp = now;
      if (delta > 0) {
        this.frameTimes.push(delta);
        if (this.frameTimes.length > 600) {
          this.frameTimes.shift();
        }
      }
      this.frameCount++;

      if (now - this.lastFpsCheck >= 1000) {
        this.fpsCounter = this.frameCount;
        this.frameCount = 0;
        this.lastFpsCheck = now;
      }

      raf(measureFps);
    };

    raf(measureFps);
  }

  getBootMetrics(): Record<string, number> {
    return { ...this.bootMetrics };
  }

  getFrameTimeStats(): { p95: number; p99: number; sampleCount: number; averageMs: number } {
    const frameTimes = [...this.frameTimes];
    if (frameTimes.length === 0) {
      return { p95: 0, p99: 0, sampleCount: 0, averageMs: 0 };
    }

    frameTimes.sort((a, b) => a - b);
    const averageMs = frameTimes.reduce((sum, value) => sum + value, 0) / frameTimes.length;
    const p95 = this.percentile(frameTimes, 0.95);
    const p99 = this.percentile(frameTimes, 0.99);

    return {
      p95: Math.round(p95 * 100) / 100,
      p99: Math.round(p99 * 100) / 100,
      sampleCount: frameTimes.length,
      averageMs: Math.round(averageMs * 100) / 100,
    };
  }

  private percentile(data: number[], ratio: number): number {
    const index = Math.min(data.length - 1, Math.max(0, Math.floor(ratio * data.length)));
    return data[index];
  }

  getSnapshot(): Record<string, unknown> {
    return {
      bootMetrics: this.getBootMetrics(),
      frameTimeStats: this.getFrameTimeStats(),
      currentFps: this.fpsCounter,
      recentMetrics: this.getRecentMetrics(5),
      recentAlerts: this.alerts.slice(-5),
      uiReadyTime: this.uiReadyTime,
      playActiveTime: this.playActiveTime,
    };
  }

  /**
   * Get current memory usage in MB
   */
  private getMemoryUsage(): number {
    try {
      // performance.memory is a non-standard Chrome DevTools API
      if ((performance as any).memory && (performance as any).memory.usedJSHeapSize) {
        return (performance as any).memory.usedJSHeapSize / (1024 * 1024);
      }
    } catch (e) {
      // Silently fail - not available in all browsers
    }
    return 0; // Not available
  }

  /**
   * Add performance alert
   */
  private addAlert(config: Omit<PerformanceAlert, 'timestamp'>): void {
    const alert: PerformanceAlert = {
      ...config,
      timestamp: performance.now(),
    };

    this.alerts.push(alert);
    console.warn(`[PerformanceMonitor] ALERT: ${alert.message}`);
  }

  /**
   * Get summary statistics
   */
  getStats(): {
    metricsCollected: number;
    averageTTI: number;
    worstTTI: number;
    bestTTI: number;
    averageMemory: number;
    alertsTriggered: number;
  } {
    if (this.metrics.length === 0) {
      return {
        metricsCollected: 0,
        averageTTI: 0,
        worstTTI: 0,
        bestTTI: 0,
        averageMemory: 0,
        alertsTriggered: 0,
      };
    }

    const ttis = this.metrics.map((m) => m.totalTTI);
    const memories = this.metrics.map((m) => m.memoryUsed);

    return {
      metricsCollected: this.metrics.length,
      averageTTI: ttis.reduce((a, b) => a + b, 0) / ttis.length,
      worstTTI: Math.max(...ttis),
      bestTTI: Math.min(...ttis),
      averageMemory: memories.reduce((a, b) => a + b, 0) / memories.length,
      alertsTriggered: this.alerts.length,
    };
  }

  /**
   * Get recent metrics
   */
  getRecentMetrics(count: number = 10): PerformanceMetrics[] {
    return this.metrics.slice(-count);
  }

  /**
   * Get all alerts
   */
  getAlerts(): PerformanceAlert[] {
    return [...this.alerts];
  }

  /**
   * Persist metrics to localStorage
   */
  private persistMetrics(): void {
    try {
      const data = {
        timestamp: Engine.time.date().toISOString(),
        stats: this.getStats(),
        recentMetrics: this.getRecentMetrics(5),
        alerts: this.alerts.slice(-10),
      };

      localStorage.setItem('game-performance-metrics', JSON.stringify(data));
    } catch (error) {
      console.warn('[PerformanceMonitor] Could not persist metrics:', error);
    }
  }

  /**
   * Load persisted metrics from previous session
   */
  static loadPersistedMetrics(): any {
    try {
      const data = localStorage.getItem('game-performance-metrics');
      if (data) {
        return JSON.parse(data);
      }
    } catch (error) {
      console.warn('[PerformanceMonitor] Could not load persisted metrics:', error);
    }
    return null;
  }

  /**
   * Export metrics as JSON for analysis
   */
  exportMetrics(): string {
    return JSON.stringify({
      metrics: this.metrics,
      alerts: this.alerts,
      stats: this.getStats(),
      bootMetrics: this.getBootMetrics(),
      frameTimeStats: this.getFrameTimeStats(),
      exportTime: new Date().toISOString(),
    }, null, 2);
  }

  /**
   * Clear all metrics
   */
  clear(): void {
    this.metrics = [];
    this.alerts = [];
    console.log('[PerformanceMonitor] Metrics cleared');
  }
}

export const performanceMonitor = new PerformanceMonitor();
