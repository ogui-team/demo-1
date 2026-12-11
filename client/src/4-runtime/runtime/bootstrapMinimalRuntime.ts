/**
 * MINIMAL RUNTIME BOOTSTRAP
 * 
 * Phase 3: Core-First Pattern
 * Initializes ONLY the rendering kernel and critical systems.
 * All game systems (HUD, gameplay, multiplayer client) are deferred to lazy-loaded bootstrap functions.
 */

import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { initializeEditorUIOverlay } from '../editor/ui/EditorUIOverlay';
import { exposeRuntimeDebugGlobals } from './bootstrap/runtimeWindowUtilities';
import { mountDiagnosticsHubApi } from '../diagnostics/hub/hubApi';
import type { BootstrapPort } from '../runtime/BootstrapPort'; // Sprint 1 — breaks cycle

/**
 * Initialize the minimal runtime kernel:
 * - Three.js rendering (scene, camera, renderer)
 * - Entity manager (kernel buffers)
 * - Network sync system (reconciliation)
 * - State manager (global state)
 * 
 * Returns when kernel is ready. Game systems are NOT initialized here.
 */
export async function bootstrapMinimalRuntime(canvas: HTMLCanvasElement): Promise<void> {
  try {
    // Initialize Engine kernel (physics + rendering)
    console.log('[MinimalRuntime] Initializing kernel...');
    
    await Engine.initCore(canvas, {
      // NO ATMOSPHERE OVERRIDE HERE.
      //
      // This call used to pass `fogDensity: 0.02, fogColor: 0x334444` (and
      // `0.4 / 0.8` light intensities). `Engine.initCore` spreads its options
      // OVER `bootstrapCoreEngine`'s defaults, so those two numbers beat every
      // reader that had already been moved onto the shared fog constant:
      // `Fog.ts`, the state schema, `WorldEnvironmentService` and the inspector
      // all agreed on `0.004 / 0x7aaed6` and the live boot path replaced the
      // value after they ran. That is why the editor stayed black through a fix
      // that changed four owners correctly.
      //
      // The light intensities were doing the same thing from the other side:
      // `bootstrapCoreEngine`'s defaults were unreachable, and the values here
      // only reached the state tree, never `initLights()`.
      //
      // Both now come from the ONE owner (`fogAtmosphereDefaults.ts` and the
      // bootstrap config). A launch path that wants a different atmosphere
      // passes it where the atmosphere is OWNED, not by pre-empting the default.
    });

    // Initialize DOM-Overlay system for editor UI
    console.log('[MinimalRuntime] Initializing editor UI overlay...');
    initializeEditorUIOverlay();

    // Validate critical systems are initialized
    const stateManager = Engine.getStateManagerInstance();
    if (!stateManager) {
      throw new Error('StateManager initialization failed');
    }

    const engineController = Engine.getEngineController();
    if (!engineController) {
      throw new Error('EngineController initialization failed');
    }

    const networkSyncSystem = Engine.getNetworkSyncSystem();
    if (!networkSyncSystem) {
      throw new Error('NetworkSyncSystem initialization failed');
    }

    const systemContext = Engine.getSystemContext();
    if (!systemContext) {
      throw new Error('System context initialization failed');
    }

    // The menu IS a runtime surface: the loop is already running (started
    // by the bootloader right after this returns), so the debug globals
    // and the pure-data diagnostics hub must exist in the minimal phase
    // too — otherwise `window.__Engine` / `window.__diagnosticsHub` are
    // absent until Play is clicked and every menu-phase consumer (FPS
    // scorecard, diagnostics probes) reads null against a live loop.
    // Both are idempotent; the full bootstrap re-mounts harmlessly.
    exposeRuntimeDebugGlobals();
    mountDiagnosticsHubApi();

    console.log('[MinimalRuntime] ✓ Kernel ready. Game systems can now be lazy-loaded.');

  } catch (error) {
    console.error('[MinimalRuntime] ✗ Kernel initialization failed:', error);
    throw error;
  }
}
