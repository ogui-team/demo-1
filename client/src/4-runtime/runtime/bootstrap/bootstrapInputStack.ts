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
import { gameBus } from '@engine/1-kernel/core/EventBus';
import type { RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { EditorController } from '@engine/4-runtime/editor/EditorController';
import { onRender } from '@engine/4-runtime/runtime/foundation/GameLoop';

// One unscaled render-channel tick for the editor flycam. The editor freezes the
// simulation channel (Engine.setEngineTimeScale(0)), and the EngineController —
// hence EditorController.update — ticks on that frozen channel, so the flycam
// never ran in the editor and only came alive after a play→editor cycle that
// left a non-zero scale. Re-assigning (rather than stacking) keeps one tick if
// the input stack is rebuilt.
let editorFlycamUnsub: (() => void) | null = null;

export interface GameplayInputStack {
  playController: PlayController;
  inputRouter: InputRouter;
  inputManager: InputManager;
  editorController: EditorController | null;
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
  // Optional-invoked for the same reason as `getEngineController` below: a
  // partially-initialised facade namespace (webpack import cycle) must degrade
  // to "nothing bound yet" rather than throw before the stack exists.
  const existing = Engine.getPlayController?.() ?? null;
  const existingRouter = Engine.getInputRouter?.() ?? null;
  if (existing && existingRouter) {
    return {
      playController: existing,
      inputRouter: existingRouter,
      inputManager: Engine.getInputManager() ?? new InputManager(existingRouter),
      editorController: Engine.getEditorController(),
    };
  }

  const playController = new PlayController({ moveSpeed: 6 });
  const engineScene = Engine.getEngineScene();
  if (engineScene) {
    playController.setScene(engineScene);
  }

  // ─ EDITOR FREE-FLY CAMERA (Hazard C topology) ─
  // EditorController existed only on the never-called full bootstrap path
  // (EngineBootstrapper.ts:555); on the live boot route the editor camera
  // never received ticks or WASD input. Construct it here and register it
  // with the EngineController so its update() runs in editor mode.
  //
  // Optional-invoked, and that is load-bearing. `import * as Engine` resolves
  // the facade namespace, and a namespace binding can be missing when this
  // module is evaluated as part of a webpack import cycle (the star re-exports
  // in `Engine.ts` are only defined once `EngineRuntimeApi` has executed) —
  // a direct call is then `Engine.getEngineController is not a function`, which
  // throws inside the bootstrap that was about to bind the input stack, taking
  // every key listener with it. `?.()` reads the same way as the direct call
  // and degrades to `null`, which the two guards below already handle.
  const engineController = Engine.getEngineController?.() ?? null;
  const editorController = new EditorController({
    moveSpeed: 8,
    minMoveSpeed: 0.5,
    maxMoveSpeed: 60,
    getSelectionSystem: () => Engine.getSelectionSystem() as any,
    getEntityRenderer: () => Engine.getEntityRenderer() as any,
    getGizmoSystem: () => Engine.getGizmoSystem() as any,
    forceSessionReset: (reason) => {
      engineController?.setRuntimeMode('editor', `editor-controller:${reason}`);
    },
  });

  // Drive the flycam from the UNSCALED render channel (see the note on
  // `editorFlycamUnsub`): input-driven camera motion must tick every frame even
  // when the simulation is frozen at timeScale 0. Play mode is unaffected —
  // EditorController.update early-returns while disabled.
  editorFlycamUnsub?.();
  editorFlycamUnsub = onRender((deltaTime) => editorController.update(deltaTime));

  if (engineController) {
    // BOTH controllers, and the reason `playController` is here rather than in
    // the core bootstrap is that this is where it is CONSTRUCTED.
    //
    // `playController` was registered with the `EngineController` only on the
    // never-called `bootstrapEngine` path, so on the live route it was never
    // ticked. `PlayController.update` is what writes the accumulated look
    // rotation onto the camera, decays the trauma shake, re-syncs the cursor
    // state and applies the virtual-touch look — so the player moved and the
    // view did not follow. The offline movement path reads
    // `getMovementInput()` directly and was never blocked by this, which is
    // exactly why the break survived: the parts that were obviously broken were
    // broken for a different reason.
    //
    // Registering the controller with the system that owns it keeps the
    // construction and the registration in one place. A registration that
    // lives somewhere else is a second place to forget.
    engineController.registerSystems({ editorController, playController });
  } else {
    // LOUD, because the alternative is silent.
    //
    // With no `EngineController` there is nothing to tick, so neither
    // controller would ever be updated: the editor camera would not fly and
    // the play camera would not follow the mouse. A quiet skip reads as
    // "registered" in a code review and in the console, and the symptom it
    // produces — a view that does not respond — has no obvious cause. The
    // optional invocation above is deliberate (a webpack import cycle can
    // leave the facade namespace unbound), so the skip is a real possibility
    // and has to be reported when it happens.
    console.warn(
      '[GameplayInputStack] EngineController unavailable — PlayController and EditorController were NOT registered and will never be ticked.',
    );
  }

  const inputRouter = new InputRouter({
    canvas: options.canvas,
    playController,
    editorController,
    enableDebugOverlay: false,
  });
  const inputManager = new InputManager(inputRouter);

  // Context binding state transition (not lazy getter registration).
  Engine.bindEngineInputStack({ playController, editorController, inputRouter, inputManager });

  // Release the routed controllers and global listeners together.
  options.teardown.register(() => {
    inputManager.dispose();
    inputRouter.destroy();
    editorController.destroy();
    playController.disable();
  });

  // The InputManager starts enabled so window key listeners exist immediately;
  // per-context routing (editor vs game) is the router's responsibility, and
  // play mode enablement flows through enablePlayRuntimeLifecycle on mode
  // transitions (Constraint 7 — logical, not physical-focus, activation).
  inputManager.enable();

  // Mode transitions drive controller enablement symmetrically: enter-play
  // enables the play controller, exit-play disables it (EngineLifecycleManager
  // parity with the full bootstrap path). The editor controller mirrors this:
  // enabled while editing, disabled while playing (also registered via
  // EngineLifecycleManager's enableEditorRuntimeLifecycle contract).
  if (options.modeManager) {
    const unsubscribeMode = options.modeManager.registerListener({
      onEnterPlay: () => {
        playController.enable();
        editorController.disable();
      },
      onExitPlay: () => {
        playController.disable();
      },
      onEnterEditor: () => {
        editorController.enable();
      },
      onExitEditor: () => {
        editorController.disable();
      },
    }) as (() => void) | void;
    if (typeof unsubscribeMode === 'function') {
      options.teardown.register(unsubscribeMode);
    }
  }

  // A same-mode startup does not emit enter hooks. Activate the initial mode
  // explicitly so the freshly constructed editor is not left disabled.
  if (engineController?.getRuntimeMode() === 'play') {
    playController.enable();
  } else {
    editorController.enable();
  }

  // ─ EDITOR TOOL INPUT CHAIN (Hazard C topology) ─
  // The drafting/painting tools are constructed by bootstrapEditorDraftingStack
  // (which runs before this module); the chain below resolves each tool lazily
  // on every event so late-bound stacks (bindEngineEditorStack) are picked up
  // too. Mirrors the full-path composite chain at EngineBootstrapper.ts:650-680.
  type OptionalHandler = { [K in keyof RoutedInputHandler]?: RoutedInputHandler[K] };
  const chain = (select: () => (OptionalHandler | null | undefined)[]): RoutedInputHandler => ({
    handleKeyDown: (event) => select().some((tool) => tool?.handleKeyDown?.(event) === true),
    handleKeyUp: (event) => select().some((tool) => tool?.handleKeyUp?.(event) === true),
    handlePointerDown: (event) => select().some((tool) => tool?.handlePointerDown?.(event) === true),
    handlePointerMove: (event) => select().some((tool) => tool?.handlePointerMove?.(event) === true),
    handlePointerUp: (event) => select().some((tool) => tool?.handlePointerUp?.(event) === true),
    handleDoubleClick: (event) => select().some((tool) => tool?.handleDoubleClick?.(event) === true),
    handleWheel: (event) => select().some((tool) => tool?.handleWheel?.(event) === true),
  });

  const editorToolHandlers: RoutedInputHandler = chain(() => [
    Engine.getSplineDraftingTool(),
    Engine.getWallDraftingTool(),
    Engine.getTriggerVolumeTool(),
    Engine.getEditorPainterSystem(),
    Engine.getTerrainPenTool(),
    Engine.getTexturePaintTool(),
    Engine.getPrefabPlacementSystem(),
  ]);

  inputRouter.setEditorHandlers({
    editorTool: editorToolHandlers,
    editorSelection: Engine.getSelectionSystem() ?? undefined,
    editorGizmo: Engine.getGizmoSystem() ?? undefined,
    editorController,
  });

  // ── LATE-BOUND ROUTED HANDLERS (Hazard C topology) ──
  //
  // The router is constructed above with ONLY canvas/playController/
  // editorController. The remaining routed slots are constructor-only in
  // `InputRouterConfig` and therefore have to be attached through their
  // setters, exactly like `RuntimeAuxiliaryAssembly.register()` does for the
  // combat system (RuntimeAuxiliaryAssembly.ts:311-312).
  //
  // The toolbar binding was missing entirely. `InputRouter.handleWheel` chains
  // `gameModeHandler → physGun → toolbarSystem → combatSystem`; with
  // `this.toolbarSystem === undefined` every invocation is a no-op
  // (`invoke()` returns false for a missing handler), so the chain fell through
  // to combatSystem, which drives `InventorySystem.quickSwap` on the ECS
  // inventory — a store the offline/Aurelia loadout never populates, so it
  // returned false and the wheel was silently dropped. The same missing binding
  // also killed the 1-5 hotkeys in `handleKeyDown`.
  //
  // `bootstrapGameplayInventoryStack` runs before this module, so the toolbar
  // instance already exists here.
  inputRouter.setToolbarSystem(Engine.getToolbarSystem() ?? undefined);
  inputRouter.setPhysGun(Engine.getPhysGunSystem() ?? undefined);

  // The E key. `handleKeyDown`'s game-context chain runs
  // `physGun → interactionSystem → toolbarSystem → gameMode → combat → play`,
  // and `interactionSystem` was the ONE routed slot with no setter at all — it
  // was only ever set through `InputRouterConfig` by `EngineBootstrapper`, the
  // path the app does not boot through. So the chain invoked `undefined`,
  // short-circuited on the first missing handler, and E reached nothing: not
  // pickup, not the toolbar, not combat. `PickupSystem` existed the entire time
  // and was fully implemented; it was simply not in the chain.
  //
  // `bootstrapGameplayInteractionStack` runs before this module, so the instance
  // is already bound here.
  inputRouter.setInteractionSystem(Engine.getPickupSystem() ?? undefined);

  // ── PRIMARY TRIGGER (full-auto) ───────────────────────────────────────────
  //
  // Over the bus, not by handing the router the weapon system. `WeaponSystem` is
  // built in a gameplay phase that runs AFTER this module, so there is no
  // instance to pass here — a direct call site would be a binding to whatever
  // exists at this moment, which is nothing. The router reports the edge it
  // observed; the weapon system latches it whenever it comes up.
  //
  // That ordering also means the FIRST press of a session can arrive before any
  // subscriber exists. That is harmless by construction: the weapon system
  // starts every player with `triggerHeld = false`, and a dropped press is a
  // dropped press, not a stuck trigger. A dropped RELEASE would be the dangerous
  // one, which is why the router's own release paths (window pointerup, blur,
  // visibilitychange, context switch, teardown) are unconditional and do not
  // depend on any subscriber being present.
  inputRouter.setTriggerSink({
    setTriggerHeld: (held) => {
      gameBus.emit('input:trigger', { held });
    },
  });

  console.log('[GameplayInputStack] Bound PlayController + EditorController + InputRouter + InputManager at gameplay bootstrap phase');

  return { playController, inputRouter, inputManager, editorController };
}
