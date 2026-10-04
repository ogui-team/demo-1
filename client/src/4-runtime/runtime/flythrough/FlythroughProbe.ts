// File: client/src/4-runtime/runtime/flythrough/FlythroughProbe.ts
//
// THE AUTOMATED READOUT OF THE FLY-THROUGH
// ----------------------------------------
// A minimal, stable surface for an external harness to read. It exists because
// the GPU numbers live inside a page with a live WebGL context, and every
// previous attempt to measure them from a terminal measured nothing.
//
// It reports and it does not assert. Nothing here throws, and nothing here
// decides pass or fail: a performance gate needs a baseline from committed
// hardware, and this project's machines vary by an order of magnitude. A gate that
// fails on a slower laptop teaches people to ignore gates.
//
// WHAT IS DELIBERATELY ABSENT
// ---------------------------
// No mutation. Nothing here starts a shot, changes a field size or switches
// stage — the harness observes the demo as a user would meet it, and a probe that
// can drive the thing it measures will eventually be used to make the number look
// good. `scripts/browser-harness.mjs` switches stage by pressing keys for exactly
// that reason.

import type { FlythroughCameraSystem } from '@engine/2-systems/render/cinematic';

export interface FlythroughProbeReading {
  readonly active: boolean;
  readonly stage: string;
  readonly shotTitle: string;
  readonly shotIndex: number;
  readonly shotCount: number;
  readonly gpuMs: number;
  readonly impliedFps: number;
  readonly gpuSupported: boolean;
  readonly gpuReason: string;
  readonly observedFps: number;
  readonly cpuMs: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly verdict: string;
  readonly terrainTriangleNote: string;
}

export interface FlythroughProbe {
  isActive(): boolean;
  read(): FlythroughProbeReading;
}

declare global {
  interface Window {
    __flythroughProbe?: FlythroughProbe;
  }
}

/**
 * Build the probe and publish it.
 *
 * `read()` returns a fresh object each call rather than a cached one, because the
 * harness may hold on to two readings and compare them — and a shared mutable
 * object would make both samples the same numbers.
 */
export function publishFlythroughProbe(system: FlythroughCameraSystem, host: {
  getGpuTiming: () => {
    supported: boolean;
    reason: string;
    gpuMs: number;
    impliedFps: number;
    sampleCount: number;
    disjointCount: number;
    lostCount: number;
    pending: boolean;
  };
  getFrameStats: () => { fps: number; frameMs: number };
  getGpuCounters: () => { drawCalls: number; triangles: number };
  getStage: () => string;
  getShot: () => { index: number; count: number; title: string };
  getVerdict: () => string;
  getTerrainNote: () => string;
}): FlythroughProbe {
  const probe: FlythroughProbe = {
    isActive: () => system.isActive(),
    read: (): FlythroughProbeReading => {
      const gpu = host.getGpuTiming();
      const stats = host.getFrameStats();
      const counters = host.getGpuCounters();
      const shot = host.getShot();
      return {
        active: system.isActive(),
        stage: host.getStage(),
        shotTitle: shot.title,
        shotIndex: shot.index,
        shotCount: shot.count,
        gpuMs: gpu.gpuMs,
        impliedFps: gpu.impliedFps,
        gpuSupported: gpu.supported,
        gpuReason: gpu.supported
          ? (gpu.sampleCount > 0 ? '' : 'no sample yet')
          : gpu.reason,
        observedFps: stats.fps,
        cpuMs: stats.frameMs,
        drawCalls: counters.drawCalls,
        triangles: counters.triangles,
        verdict: host.getVerdict(),
        terrainTriangleNote: host.getTerrainNote(),
      };
    },
  };

  if (typeof window !== 'undefined') {
    window.__flythroughProbe = probe;
  }
  return probe;
}

/** Remove the probe. Called on teardown so a stale one cannot be read. */
export function unpublishFlythroughProbe(): void {
  if (typeof window === 'undefined') return;
  delete window.__flythroughProbe;
}