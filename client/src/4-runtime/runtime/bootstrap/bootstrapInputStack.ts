/**
 * Gameplay Input Stack Bootstrap (Hazard C topology)
 *
 * The minimal kernel bootstrap (bootstrapCoreEngine) intentionally leaves
 * playController / inputRouter / inputManager null — the core is mode-agnostic.
 * This module runs during the extended gameplay bootstrap (bootstrapClientRuntime),
 * which is the mode-aware boundary, and constructs + binds the concrete input
 * stack: PlayController (freeplay FPS controller), InputRouter (contextual
 * routing), and InputManager (window-level listener substrate).
 *
 * Mirrors the full-path construction at EngineBootstrapper.ts:559,646-689.
 * Registration happens through Engine.bindEngineInputStack() — a context
 * binding state transition, never a lazy getter (Constraint 2).
 *
 * Teardown symmetry (Constraint 6): the InputManager listener set is
 * deterministically released via the provided teardown registry; mode
 * enter/exit flow through enable/disablePlayRuntimeLifecycle.
 */

import { PlayController } from '@engine/4-runtime/runtime/foundation/PlayController';
import { InputRouter } from '@engine/1-kernel/core/InputRouter';
import { InputManager } from '@engine/1-kernel/core/InputManager';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';

export interface GameplayInputStack {
  playController: PlayController;
  inputRouter: InputRouter;
  inputManager: InputManager;
}

export interface BootstrapInputStackOptions {
  canvas: HTMLCanvasElement;
  /** Registry that deterministically releases the input listeners. */
  teardown: { register: (callback: () => void) => void };
  /**
   * Mode manager providing enter/exit play transition hooks. PlayController
   * enablement is driven by these logical lifecycle transitions (Constraint 7),
   * not by physical DOM focus or pointer-lock events.
   */
  modeManager?: {
    registerListener(listener: {
      onEnterPlay?(): void;
      onExitPlay?(): void;
      onEnterEditor?(): void;
      onExitEditor?(): void;
    }): unknown;
  } | null;
}

/**
 * Construct and bind the gameplay input stack. Idempotent: if the engine
 * already exposes a live input stack (e.g., full bootstrap ran first), it is
 * returned as-is and nothing new is constructed.
 */
export function bootstrapGameplayInputStack(options: BootstrapInputStackOptions): GameplayInputStack {
  const existing = Engine.getPlayController();
  const existingRouter = Engine.getInputRouter();
  if (existing && existingRouter) {
    return {
      playController: existing,
      inputRouter: existingRouter,
      inputManager: Engine.getInputManager() ?? new InputManager(existingRouter),
    };
  }

  const playController = new PlayController({ moveSpeed: 6 });
  const engineScene = Engine.getEngineScene();
  if (engineScene) {
    playController.setScene(engineScene);
  }

  const inputRouter = new InputRouter({
    canvas: options.canvas,
    playController,
    enableDebugOverlay: false,
  });
  const inputManager = new InputManager(inputRouter);

  // Context binding state transition (not lazy getter registration).
  Engine.bindEngineInputStack({ playController, inputRouter, inputManager });

  // Constraint 6 — deterministic teardown: InputManager.disable() clears all
  // window/document listeners it registered via its listener registry.
  options.teardown.register(() => {
    inputManager.dispose();
    playController.disable();
  });

  // The InputManager starts enabled so window key listeners exist immediately;
  // per-context routing (editor vs game) is the router's responsibility, and
  // play mode enablement flows through enablePlayRuntimeLifecycle on mode
  // transitions (Constraint 7 — logical, not physical-focus, activation).
  inputManager.enable();

  // Mode transitions drive controller enablement symmetrically: enter-play
  // enables the play controller, exit-play disables it (EngineLifecycleManager
  // parity with the full bootstrap path).
  if (options.modeManager) {
    const unsubscribeMode = options.modeManager.registerListener({
      onEnterPlay: () => {
        playController.enable();
      },
      onExitPlay: () => {
        playController.disable();
      },
    }) as (() => void) | void;
    if (typeof unsubscribeMode === 'function') {
      options.teardown.register(unsubscribeMode);
    }
  }

  console.log('[GameplayInputStack] Bound PlayController + InputRouter + InputManager at gameplay bootstrap phase');

  return { playController, inputRouter, inputManager };
}
