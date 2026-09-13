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

export interface HubDataApi {
  getSnapshot(): RuntimeDiagnosticSnapshot;
  runChecks(): { snapshot: RuntimeDiagnosticSnapshot; results: CheckResult[] };
  dispose(): void;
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
