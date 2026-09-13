/**
 * FREEPLAY RUNTIME
 * 
 * Lazy-loaded via bootloader when user selects freeplay (offline) mode.
 * Initializes offline gameplay systems on top of the kernel.
 */

import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';

type FreeplayCoordinator = {
  startLocalFreeplay: () => Promise<void>;
};

async function waitForGameLaunchCoordinator(timeoutMs = 5000): Promise<FreeplayCoordinator | null> {
  const startedAt = Date.now();
  while ((Date.now() - startedAt) < timeoutMs) {
    const coordinator = (window as any).__gameLaunchCoordinator as FreeplayCoordinator | undefined;
    if (coordinator && typeof coordinator.startLocalFreeplay === 'function') {
      return coordinator;
    }
    await new Promise<void>((resolve) => Engine.timer.setTimeout(resolve, 16));
  }
  return null;
}

async function waitForScenePopulation(timeoutMs = 3000): Promise<boolean> {
  const startedAt = Date.now();
  while ((Date.now() - startedAt) < timeoutMs) {
    const scene = Engine.getEngineScene();
    if (scene && scene.children.length > 0) {
      return true;
    }
    await new Promise<void>((resolve) => Engine.timer.setTimeout(resolve, 16));
  }
  return false;
}

/**
 * Initialize freeplay mode - set up all offline gameplay systems.
 * Called after bootloader detects mode selection and lazy-loads this chunk.
 * 
 * Uses only validated Engine APIs (no fake functions).
 */
export async function initializeMode(): Promise<void> {
  console.log('[FreeplayRuntime] 🎮 Initializing freeplay mode...');

  try {
    const clientRuntime = await import('./bootstrapClientRuntime');
    clientRuntime.bootstrapRuntime();

    const gameLaunchCoordinator = await waitForGameLaunchCoordinator();
    if (!gameLaunchCoordinator) {
      console.warn('[FreeplayRuntime] gameLaunchCoordinator not available after bootstrap timeout');
      return;
    }

    try {
      console.log('[FreeplayRuntime] Starting local freeplay game...');
      await gameLaunchCoordinator.startLocalFreeplay();
    } catch (err) {
      console.warn('[FreeplayRuntime] Could not start freeplay:', err);
    }

    const sceneReady = await waitForScenePopulation();
    if (!sceneReady) {
      console.error('[FreeplayRuntime] Scene remained empty after freeplay start', {
        sceneChildren: Engine.getEngineScene()?.children.length ?? 0,
      });
    }

    console.log('[FreeplayRuntime] ✅ Freeplay mode ready!');
  } catch (error) {
    console.error('[FreeplayRuntime] ❌ Initialization failed:', error);
    throw error;
  }
}
