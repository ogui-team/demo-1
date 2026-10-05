/**
 * 4-runtime/diagnostics/hub/hubApi.ts
 *
 * Phase 4 — Headless data API for CI/Playwright.
 *
 * Per the review's Inversion-of-Authority guard: the automated harnesses must
 * consume a pure data structure, never the debug UI. This module mounts the
 * hub's CI surface (window.__diagnosticsHub) WITHOUT any DOM — the UI in
 * hubUi.ts is a separate, optional consumer.
 *
 * Mounting rules:
 * - ?debug=hub           → hubApi + hubUi (human link)
 * - ?debug=hub-api       → hubApi only (CI link, no overlay, headless-safe)
 * - window.__diagnosticsHub is also available at any time via this module's
 *   export when wired by a bootstrap phase.
 */

import { readRuntimeDiagnosticSnapshot, type RuntimeDiagnosticSnapshot } from './hubSnapshot';
import { runHubChecks, type CheckResult } from './hubChecks';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { censusScene, type SceneCensus } from '@engine/2-systems/render/SceneTriangleCensus';

export interface HubDataApi {
  getSnapshot(): RuntimeDiagnosticSnapshot;
  runChecks(): { snapshot: RuntimeDiagnosticSnapshot; results: CheckResult[] };
  /**
   * Per-object triangle attribution for the LIVE gameplay scene.
   *
   * WHY IT IS HERE AND NOT IN THE SNAPSHOT
   * --------------------------------------
   * `getSnapshot()` returns scalars on demand and is read constantly; walking
   * every mesh in the scene is not free and does not belong on that path. This is
   * an explicit, opt-in call — a harness measuring a frame, never a hot loop.
   *
   * It respects this module's constraints rather than bending them: the scene
   * comes from the Engine facade (`getEngineScene()`), not from an internal
   * subsystem, and what leaves is a plain-data copy. The census holds no engine
   * object references, so nothing here can be used to mutate the scene through
   * the diagnostics surface.
   */
  sceneCensus(): HubSceneCensus;
  dispose(): void;
}

/** Never a bare null: "no scene" and "zero triangles" must not look alike. */
export interface HubSceneCensus {
  readonly available: boolean;
  readonly reason: string;
  readonly census: SceneCensus | null;
}

declare global {
  interface Window {
    __diagnosticsHub?: HubDataApi;
  }
}

let activeApi: HubDataApi | null = null;

/**
 * Mount the pure-data diagnostics hub API. Idempotent: repeated calls return
 * the active instance. No DOM is created, no listeners are registered, no
 * timers are started — the snapshot is computed strictly on demand.
 */
export function mountDiagnosticsHubApi(): HubDataApi {
  if (activeApi) return activeApi;

  const api: HubDataApi = {
    getSnapshot: () => readRuntimeDiagnosticSnapshot(),
    runChecks: () => {
      const snapshot = readRuntimeDiagnosticSnapshot();
      return { snapshot, results: runHubChecks(snapshot) };
    },
    sceneCensus: (): HubSceneCensus => {
      const scene = Engine.getEngineScene();
      if (!scene) {
        return { available: false, reason: 'the engine scene does not exist yet', census: null };
      }
      return { available: true, reason: '', census: censusScene(scene) };
    },
    dispose: () => {
      if (window.__diagnosticsHub === api) {
        delete window.__diagnosticsHub;
      }
      activeApi = null;
    },
  };

  window.__diagnosticsHub = api;
  activeApi = api;
  return api;
}

/** Access the mounted API (returns null when never mounted). */
export function getDiagnosticsHubApi(): HubDataApi | null {
  return activeApi ?? window.__diagnosticsHub ?? null;
}
