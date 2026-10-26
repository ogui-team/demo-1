/**
 * Gameplay Interaction Stack Bootstrap (Hazard C topology)
 *
 * WHY THIS MODULE EXISTS — E DID NOTHING
 * ──────────────────────────────────────
 * `InteractionManager` and `PickupSystem` were constructed in exactly one place,
 * `EngineBootstrapper.ts:260,271`, inside `bootstrapEngine()`, which is reachable
 * only through `Engine.init()` — which has no call site. The live route is
 * `bootstrapMinimalRuntime.ts:26` → `Engine.initCore()` → `bootstrapCoreEngine()`,
 * and that binds `interactionManager: null, pickupSystem: null`
 * (EngineBootstrapCore.ts:607-608).
 *
 * Three separate breaks stacked here, and each had to be fixed on its own — which
 * is why "E does not pick things up" was never one bug:
 *
 *   1. THE SYSTEMS DID NOT EXIST. No `ProximityInteraction` scan, no
 *      `HighlightSystem`, no prompt, and the E keydown never reached a handler.
 *   2. NOTHING TICKED THEM. Even constructed, `InteractionManager.update` and
 *      `PickupSystem.update` have no call site anywhere in `client/src` outside the
 *      unreachable bootstrapper. A proximity target is a per-frame answer; a
 *      system that is never updated has no target, forever.
 *   3. THE ROUTER HAD NO SLOT FILLED. `InputRouter.interactionSystem` was
 *      constructor-only, and the live path builds the router before this stack
 *      exists. `handleKeyDown`'s `physGun → interactionSystem → toolbar → …`
 *      chain invoked `undefined` and short-circuited.
 *
 * Fixing only (1) would have produced a pickup system that computed a target
 * nobody read. Fixing (1) and (2) would have produced one the E key never
 * reached. All three.
 *
 * ORDERING
 * --------
 * Runs BEFORE `bootstrapGameplayInventoryStack`, because that stack's
 * `attachPickupGrant` looks up `Engine.getPickupSystem()` and warns
 * "Loot cannot be collected this session" when it is null. That warning was the
 * corroborating string for this whole defect: the grant policy had been written
 * and was correctly refusing to fire against a system that was never built.
 *
 * The InputRouter binding below is a no-op on this pass and the load-bearing one
 * is in `bootstrapInputStack` (which runs later and owns the router). Both are
 * present deliberately: the router is reached through the engine accessor, so
 * whichever stack runs second finds it, and neither stack's correctness depends
 * on the other's ordering.
 *
 * CAMERA
 * ------
 * Resolved per frame by `InteractionManager` through a `getCamera` closure rather
 * than captured at construction. The P-editor's orthographic switch REPLACES the
 * engine camera (`Camera.ts:135`), so a captured perspective reference makes the
 * scan measure distances from a camera that is no longer the one rendering —
 * the same abandoned-frustum defect the PhysGun wiring documents at
 * EngineBootstrapper.ts:248.
 */

import * as THREE from 'three';
import {
  InteractionManager,
  PickupSystem,
} from '@engine/4-runtime/runtime/BootstrapKit';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { bindEngineInteractionStack } from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';

export interface GameplayInteractionStack {
  interactionManager: InteractionManager;
  pickupSystem: PickupSystem;
}

export interface BootstrapInteractionStackOptions {
  /** Registry that deterministically releases the interaction-owned resources. */
  teardown: { register: (callback: () => void) => void };
}

/**
 * Construct and bind the gameplay interaction stack.
 *
 * Idempotent, in the same sense as its siblings: if the engine already exposes a
 * live interaction manager (full bootstrap ran first), that pair is returned and
 * nothing new is constructed. Idempotency matters because this runs on every
 * `__reloadPhase`, and a second `PickupSystem` would build a second prompt
 * element and a second `HighlightSystem` outline on the same scene.
 */
export function bootstrapGameplayInteractionStack(
  options: BootstrapInteractionStackOptions,
): GameplayInteractionStack | null {
  const existing = Engine.getInteractionManager();
  const existingPickup = Engine.getPickupSystem();
  if (existing && existingPickup) {
    return { interactionManager: existing, pickupSystem: existingPickup };
  }

  const scene = Engine.getEngineScene();
  const entityManager = Engine.getEntityManager();
  const entityRenderer = Engine.getEntityRenderer();

  if (!scene || !entityManager || !entityRenderer) {
    // Said out loud rather than skipped. A null interaction manager is
    // indistinguishable from "E is broken", and this module exists because that
    // distinction was invisible for exactly this long.
    console.error(
      '[GameplayInteractionStack] Kernel not ready (scene/entityManager/entityRenderer missing). ' +
        'E will not collect anything this session.',
    );
    return null;
  }

  /**
   * The live camera, or null while the editor is in its orthographic P-mode.
   *
   * Resolved per call because the engine camera object is REPLACED on an
   * orthographic switch, not mutated. `InteractionManager` takes a
   * `getCamera` closure for the same reason `PhysGunSystem` does
   * (EngineBootstrapper.ts:253).
   */
  const getCamera = (): THREE.PerspectiveCamera | null => Engine.getEngineCamera();

  const interactionManager = new InteractionManager({
    scene,
    getCamera,
    entityManager,
    entityRenderer,
  });

  const pickupSystem = new PickupSystem({
    entityManager,
    interactionManager,
    // The world prompt is a scene object, so the system needs the scene to mount
    // it and the camera to billboard it. Both are resolved per frame.
    scene,
    getCamera,
    // `availableAt` is a SERVER wall-clock timestamp. Compare it with the
    // network-synchronized clock, not the client's local one; without a network
    // sync (offline), fall back to the engine shim.
    now: () => Engine.getNetworkSyncSystem()?.getSynchronizedTimeMs() ?? Engine.time.now(),
  });

  bindEngineInteractionStack({ interactionManager, pickupSystem });

  // `PickupSystem` gates both `update()` and `handleKeyDown()` on an `_enabled`
  // latch that only `enablePlayRuntimeLifecycle` ever sets — and on the live route
  // that never runs. `Engine.start()` calls `resumeRuntimeLifecycle()` exactly once,
  // at boot, while the engine is still in `editor` mode, so it takes the EDITOR
  // branch; `pickupSystem.enable()` has no other caller in `client/src`. The
  // symptom was a proximity highlight drawing around a dropped chest and E doing
  // nothing at all: `InteractionManager` has no such latch and ticks happily, so
  // the box appeared while the system that serves the keypress stayed dark.
  //
  // Enabled HERE rather than by teaching the lifecycle manager about mode
  // transitions, because doing the latter properly re-enables `playController` and
  // `physGunSystem` too — a different subsystem's blast radius, and one that a
  // `stop()`/`start()` cycle leaves broken anyway (`stop` disables, `start` only
  // re-enables when already in play).
  //
  // SAFE IN THE EDITOR, which is the only thing this argument has to survive: the
  // prompt requires a proximity target, a proximity target requires
  // `InteractionManager.update()`, and that tick is gated on
  // `Engine.isEngineInPlayMode()`. So there is no target outside play mode and
  // therefore nothing for an enabled system to draw. The latch is not what makes
  // the prompt play-only — it is one layer further down, and that layer was always
  // correct.
  pickupSystem.enable();

  // Teardown is symmetric with construction: `PickupSystem.destroy()` removes the
  // DOM prompt AND disposes the sprite's canvas texture, and `HighlightSystem`
  // owns a `LineSegments` it added to `scene`. Leaking either across a
  // `__reloadPhase` accumulates one outline and one prompt per cycle.
  options.teardown.register(() => {
    pickupSystem.destroy();
    interactionManager.destroy();
  });

  console.log(
    '[GameplayInteractionStack] Bound InteractionManager + PickupSystem ' +
      '(E collects, proximity prompt, world-space "press E" label)',
  );

  return { interactionManager, pickupSystem };
}
