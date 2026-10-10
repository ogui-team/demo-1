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
import type * as THREE from 'three';
import { censusScene, type SceneCensus } from '@engine/2-systems/render/SceneTriangleCensus';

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

export interface FlythroughSceneCensusReading {
  /** False when the fly-through has no scene to walk yet. `reason` says why. */
  readonly available: boolean;
  readonly reason: string;
  readonly census: SceneCensus | null;
}

export interface FlythroughProbe {
  isActive(): boolean;
  read(): FlythroughProbeReading;
  /**
   * Per-object triangle attribution for the scene the fly-through is looking at.
   *
   * WHY IT LIVES HERE
   * -----------------
   * `read()` reports one triangle total, and a total cannot settle an argument
   * about what to optimise next: "1.26M triangles" is consistent with a hundred
   * streaming terrain sectors and with one enormous unsplit mesh. The engine
   * exposes no scene handle anywhere (`window.__scene` is declared in types and
   * assigned nowhere), so this probe — the one surface built to be read from
   * outside — is the only place a per-object breakdown can be obtained without
   * inventing a second measurement path.
   *
   * It is a snapshot, not a series: frame-varying budgets belong to the sweep.
   */
  census(): FlythroughSceneCensusReading;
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
  /**
   * The scene the fly-through is looking at, for the per-object census.
   *
   * Taken from the host rather than the system because that is where the scene
   * lives: `FlythroughHost.getScene()` is the engine capability the system is
   * *given*. Reading it off the system would be a second path to the same
   * object, and two paths to one scene is how a caller ends up censusing a
   * different graph than the one being rendered.
   */
  getScene: () => THREE.Scene | null;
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
    census: (): FlythroughSceneCensusReading => {
      const scene = host.getScene();
      if (!scene) {
        // Observable rather than a bare null: "no census" and "zero triangles"
        // must never look the same.
        return { available: false, reason: 'the fly-through has no scene yet', census: null };
      }
      return { available: true, reason: '', census: censusScene(scene) };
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