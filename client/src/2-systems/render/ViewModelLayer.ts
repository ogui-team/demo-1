/**
 * ViewModelLayer — the first-person layer's own scene, drawn in its own pass.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The viewmodel used to live in the main scene and fight for the top of the
 * frame with `renderOrder` and the depth flags. No combination of those two is
 * sufficient, and each fix for one bug is the cause of the next:
 *
 *  - `renderOrder` alone cannot win. three.js draws its OPAQUE list, then its
 *    TRANSMISSIVE list, then its TRANSPARENT list, and only sorts `renderOrder`
 *    WITHIN a list. A weapon that stays opaque is therefore painted over by
 *    every transparent mesh in the world — additive VFX, glowing mobs, anything
 *    an entity was spawned with `transparent: true` — no matter how high its
 *    `renderOrder` is. That is "we see the world through our weapon".
 *  - Moving it into the transparent list fixes that, but with the depth flags
 *    off the weapon's OWN parts are then painted in draw order instead of depth
 *    order, so the far flank lands on top of the near flank: the cooling vents
 *    and coil rings on the far side show through the body. That is "we see
 *    through our own weapon".
 *  - Turning the depth flags back on fixes self-occlusion and hands the problem
 *    to the world again. The long weapons reach much further from the camera
 *    than the player can reach a wall — `PLAYER_COLLISION_RADIUS` is 0.8 m, a
 *    rifle's muzzle sits past 1.3 m — so backing into a wall would eat the
 *    barrel.
 *
 * The only configuration that satisfies all three at once is a SEPARATE PASS
 * with an EMPTY depth buffer. The weapon is drawn last; the world is not in its
 * depth buffer, so it can never swallow the weapon; and the weapon occludes
 * itself correctly because the buffer contains nothing but the weapon.
 *
 * WHERE THE PASS RUNS
 * -------------------
 * In every real render path, and there are three. `Renderer.render()` looks
 * like the frame but is only one of them, and wiring this into that one alone
 * would type-check and never draw a weapon. See `PS1RenderingPipeline.render()`
 * and `EngineBootstrapCore.ts`.
 *
 * WHEN THE PASS RUNS — AND WHEN IT MUST NOT
 * -----------------------------------------
 * "Every frame the engine renders" is NOT "every frame the player is playing".
 * The engine renders while the MAIN MENU is up, because the menu is a DOM
 * overlay over a live 3D frame rather than a separate screen. So the pass ran
 * for the menu too, and it drew the PLAYER'S HELD WEAPON over the menu's
 * backdrop — the pistol in the bottom-left corner of the main menu.
 *
 * The weapon's own `visible` flag is not the decider: the weapon system
 * re-asserts it every frame from the toolbar's active slot, and the toolbar
 * keeps its slots when a session ends. So the layer asks the question the
 * hotbar already answers — "is this the first-person view?" — with the same
 * signal and the same rule (`context === 'game'`, enumerated positively). See
 * `isFirstPersonViewActive` below.
 *
 * WHICH SPACE THE PASS DRAWS IN
 * -----------------------------
 * All three entry points open the floating-origin window BEFORE calling this
 * pass, so the camera is in RENDER space here and the roots must be too. The
 * roots are posed by their systems during the UPDATE phase, where the camera is
 * back in WORLD space — so the pass converts them, per root, by `-origin`, for
 * the duration of the draw only, and restores them verbatim afterwards. That is
 * the same conversion `Renderer.render()` and `PS1RenderingPipeline.render()`
 * apply to `entityRoot` for the same reason, and it is why the shift instance is
 * a parameter: `RenderOriginShift.maybeRebaseFor` fires inside
 * `beginRenderFrame`, so the origin can move AFTER the last update and only the
 * window's own instance is authoritative for this frame. See
 * `renderViewModelLayer` and `ViewModelLayer.originSpace.test.ts`.
 *
 * LIGHTING
 * --------
 * A second scene needs its own lights, and the layer must not guess: the world
 * is lit by `initLights()` in `Lights.ts` (ambient 0.35, key 1.0) ONLY when the
 * scene carries authored lights. `GlobalWorldLightManager.ensurePlayLighting()`
 * otherwise injects a much brighter fallback rig (ambient 0.62, key 1.85) so
 * play is never pitch black, and that is the rig most sessions actually run
 * under. A hardcoded rig would therefore make the weapon too bright in a dim
 * world and too dark in a bright one, so the layer reads whichever of the two
 * the world ended up with, once, when it is first mounted.
 *
 * A directional light's direction is `position - target`, and both rigs aim at
 * the origin, so copying the position reproduces the same direction wherever in
 * the world the weapon happens to be. Entity lights (torches, mob glows) do not
 * carry over. That is a readability win rather than a loss: a held tool should
 * not go black because you walked into a cave.
 *
 * FOG AND SHADOWS
 * ---------------
 * Neither is reproduced, because neither ever applied. The viewmodel sits
 * 0.3–1.4 m from the camera, where the scene fog factor is zero, and its meshes
 * never had `receiveShadow` set, so it received no world shadow before either.
 */

import * as THREE from 'three';
import { gameBus, getContext, onContextChange } from '@engine/1-kernel/core/public-api';
import type { InputContext } from '@engine/1-kernel/core/public-api';
import { getScene } from './Scene';
import type { RenderOriginShift } from './world/RenderOriginShift';

/** `GlobalWorldLightManager` names, used to detect the injected play rig. */
const FALLBACK_AMBIENT_NAME = 'global_world_light_fallback_ambient';
const FALLBACK_KEY_NAME = 'global_world_light_fallback_directional';

/** `Lights.ts` values, used when the world exposes nothing to copy. */
const FALLBACK_AMBIENT_COLOR = 0xd8e8ff;
const FALLBACK_AMBIENT_INTENSITY = 0.35;
const FALLBACK_KEY_COLOR = 0xf6f4eb;
const FALLBACK_KEY_INTENSITY = 1.0;
const FALLBACK_KEY_POSITION = new THREE.Vector3(5, 10, 7);

/**
 * The first-person scene.
 *
 * Exported so `WeaponPresentationSystem` and `ViewModelSystem` can mount their
 * roots into it. Everything else in the engine keeps using the main scene.
 */
export const viewModelScene = new THREE.Scene();

let lightsReady = false;

// ─── Is the first-person view the one on screen? ──────────────────────────────
//
// WHY THE LAYER ASKED
// ===================
// The layer is drawn as a SECOND PASS over EVERY frame the engine renders — and the
// engine renders while the MAIN MENU is up, because the menu is a DOM overlay over
// a live 3D frame rather than a separate screen. So the pass ran for the menu too.
//
// The weapon in that pass is the PLAYER'S held weapon: `WeaponPresentationSystem`
// mounts it into `viewModelScene` and re-asserts `viewModelRoot.visible = true`
// every frame from the toolbar's active slot. The toolbar keeps its slots when a
// session ends, so a player who had a pistol in the hotbar came back to the main
// menu and found the pistol in the bottom-left of the frame, drawn by the same
// pass that draws the world.
//
// It was not the MENU that drew the gun. It was the menu INHERITING a gameplay
// presentation it never asked for — the same shape as a scene global that one
// owner replaces and never puts back.
//
// THE RULE, AND WHY IT IS THE SAME RULE THE HOTBAR USES
// =====================================================
// The hotbar already answers exactly this question, with exactly this signal:
// `ToolbarSystem` shows itself only in the `game` input context
// (`ToolbarSystem.ts:322` — `context === 'game'`, enumerated POSITIVELY so a
// context added later defaults to NOT showing gameplay chrome).
//
// The weapon in your hand and the bar at the bottom of the screen are the same
// class of thing: gameplay chrome that belongs to the first-person view. When the
// view goes away — the menu, the editor, a modal — both go away with it. The
// input context is the one signal that already means "a modal is up"
// (`MainMenu.show()` sets `'ui'`; `MainMenu.hide()` restores the authoritative
// one), and it lives in 1-kernel, below this layer.
//
// `gameModeStarted` closes the same hole the toolbar had to close: the launch path
// hides the menu with `preserveInputContext`, so on a SAME-MODE relaunch
// `ModeManager.applyMode` early-outs and never re-asserts `'game'` — the context
// would stay `'ui'` and the weapon would stay hidden IN GAME. The event says a
// match has started, which is a thing the layer may believe.
//
// The subscription lives as long as the page, like the layer itself: this module
// is a singleton with no teardown, and the game bus is a singleton too.

let firstPersonViewActive = false;
let contextWatchInstalled = false;

// Tracked unsub functions so the listener graph can be torn down
const _unsubs: Array<() => void> = [];
let _disposed = false;

/**
 * Tear down all tracked subscriptions. Safe to call multiple times.
 * Required to prevent listener leaks across mode transitions.
 */
export function disposeViewModelLayer(): void {
  if (_disposed) return;
  _disposed = true;
  for (const unsub of _unsubs) {
    try {
      unsub();
    } catch {
      // Best-effort cleanup.
    }
  }
  _unsubs.length = 0;
  firstPersonViewActive = false;
  contextWatchInstalled = false;
}

/**
 * The ONE context in which a first-person weapon may be drawn.
 *
 * Enumerated positively, for the reason `ToolbarSystem` enumerates: a context
 * added later should default to NOT showing the weapon, not inherit it silently.
 */
function isFirstPersonContext(context: InputContext): boolean {
  return context === 'game';
}

function installContextWatch(): void {
  if (contextWatchInstalled) return;
  if (_disposed) return;
  contextWatchInstalled = true;
  _unsubs.push(
    onContextChange((next) => {
      firstPersonViewActive = isFirstPersonContext(next);
    }),
  );
  _unsubs.push(
    gameBus.on('gameModeStarted', () => {
      firstPersonViewActive = true;
    }),
  );
  // The transition that already happened: the menu is up at bootstrap, long
  // before anything subscribed.
  firstPersonViewActive = isFirstPersonContext(getContext());
}

/**
 * Whether the first-person layer may draw right now.
 *
 * Exported for the diagnostics, and for the test that has to assert on the DRAW
 * rather than on a flag: a layer that reports "the weapon is visible" while the
 * menu is up is exactly the bug, so the answer that matters is the one about the
 * pass, not the one about the mesh.
 */
export function isFirstPersonViewActive(): boolean {
  installContextWatch();
  return firstPersonViewActive;
}

/**
 * Reads the rig the world is lit by.
 *
 * The named fallback wins when it is there, because it is the one that replaces
 * the authored rig wholesale and is easy to identify. Otherwise the first
 * ambient and the first directional light in the world are used, which is
 * exactly what a world with no authored lighting expects.
 *
 * The result is held in an object rather than two `let` bindings because the
 * assignments happen inside a `traverse` callback, and control-flow narrowing
 * cannot see those.
 */
function readWorldLightRig(): {
  ambient: THREE.AmbientLight | null;
  key: THREE.DirectionalLight | null;
} {
  const worldScene = getScene();
  if (!worldScene) {
    return { ambient: null, key: null };
  }

  const fallbackAmbient = worldScene.getObjectByName(FALLBACK_AMBIENT_NAME) as THREE.AmbientLight | undefined;
  const fallbackKey = worldScene.getObjectByName(FALLBACK_KEY_NAME) as THREE.DirectionalLight | undefined;
  if (fallbackAmbient && fallbackKey) {
    return { ambient: fallbackAmbient, key: fallbackKey };
  }

  const found: { ambient: THREE.AmbientLight | null; key: THREE.DirectionalLight | null } = {
    ambient: null,
    key: null,
  };
  worldScene.traverse((object) => {
    if (!found.ambient && object instanceof THREE.AmbientLight) found.ambient = object;
    if (!found.key && object instanceof THREE.DirectionalLight) found.key = object;
  });
  return found;
}

/**
 * Builds the light rig. Idempotent, and called from every entry point below, so
 * a layer mounted into the scene directly still gets lit.
 */
export function initViewModelLayer(): void {
  if (lightsReady) return;
  lightsReady = true;

  const rig = readWorldLightRig();

  viewModelScene.add(new THREE.AmbientLight(
    rig.ambient ? rig.ambient.color : new THREE.Color(FALLBACK_AMBIENT_COLOR),
    rig.ambient ? rig.ambient.intensity : FALLBACK_AMBIENT_INTENSITY,
  ));

  const key = new THREE.DirectionalLight(
    rig.key ? rig.key.color : new THREE.Color(FALLBACK_KEY_COLOR),
    rig.key ? rig.key.intensity : FALLBACK_KEY_INTENSITY,
  );
  key.position.copy(rig.key ? rig.key.position : FALLBACK_KEY_POSITION);
  // No shadow camera. The viewmodel casts no shadow and received none before,
  // so a shadow pass here would cost a second full shadow render per frame for
  // nothing.
  key.castShadow = false;
  viewModelScene.add(key);
}

/**
 * Parents a first-person hierarchy into the layer.
 *
 * `add()` reparents, so a root that an older build mounted in the main scene is
 * MOVED rather than duplicated. That matters: leaving it in both places would
 * draw the weapon twice, and the copy in the main scene is the one transparent
 * world geometry paints over.
 *
 * MOUNTING ONLY — NO PLACEMENT, AND NO SPACE CONVERSION
 * ----------------------------------------------------
 * This function records nothing and moves nothing, and that is deliberate twice
 * over. It used to carry a docblock promising that it captured each root's
 * mount-time offset so the layer could re-add the camera position every frame;
 * the capture was never written (the `WeakMap` and the scratch vector it named
 * were dead on arrival), and the weapon kept vanishing on a long walk because
 * the pose was world-space while the pass draws in render space. A comment that
 * describes a fix that does not exist is worse than no comment.
 *
 * The conversion that fixes it lives in {@link renderViewModelLayer}, and it
 * subtracts the ORIGIN rather than adding the camera — an earlier attempt to add
 * the camera position here is what produced the black-slab regression recorded
 * in `ViewModelLayer.followsCamera.test.ts`. Placement stays with the systems
 * that already own it (`WeaponPresentationSystem.updateViewModel`,
 * `ViewModelSystem.syncRootToCamera`); the layer's only job is the space the
 * pass draws in.
 */
export function addToViewModelLayer(object: THREE.Object3D): void {
  initViewModelLayer();
  viewModelScene.add(object);
}

/** Whether anything is actually mounted, so an idle frame can skip the pass. */
function hasVisibleContent(): boolean {
  for (const child of viewModelScene.children) {
    if (!child.visible) continue;
    if ((child as THREE.Mesh).isMesh) return true;
    // A group only counts if something under it is a visible mesh. Three levels
    // is enough for the first-person roots: root -> cached build -> parts, and
    // root -> orb group -> orb.
    for (const grandChild of child.children) {
      if (!grandChild.visible) continue;
      if ((grandChild as THREE.Mesh).isMesh) return true;
      for (const greatGrandChild of grandChild.children) {
        if (greatGrandChild.visible && (greatGrandChild as THREE.Mesh).isMesh) return true;
      }
    }
  }
  return false;
}

/**
 * The light rig's membership test, structural on purpose.
 *
 * `instanceof` silently reports false when two copies of three.js are loaded
 * (the two-`three`-copies situation `CullingSystem` documents), and a light that
 * fails the test gets translated with the roots — swinging the weapon's key
 * light by the full origin offset as the player walks out.
 */
function isLightRigObject(object: THREE.Object3D): boolean {
  return (object as Partial<THREE.Light>).isLight === true;
}

/**
 * WORLD → RENDER for the mounted roots, applied for the duration of the pass.
 *
 * THE BUG THIS IS THE FIX FOR (POS-001)
 * -------------------------------------
 * The systems pose the roots in WORLD space: `WeaponPresentationSystem` and
 * `ViewModelSystem` run in the UPDATE phase, where `endRenderFrame` has already
 * put the camera back at its world position, and they place the root through
 * `camera.localToWorld(offset)`. This pass runs INSIDE the window that
 * `beginRenderFrame` opened, where the camera sits at `world - origin`. Drawing a
 * world-space root against a render-space camera therefore displaces the weapon
 * by exactly `+origin` — zero at spawn, so it looks correct, and equal to the
 * player's whole distance from spawn after each rebase, so it is gone. A 2 km
 * walk puts the held weapon 2 km from the eye: outside the frustum, and outside
 * the far plane in any narrower configuration.
 *
 * WHY SUBTRACT THE ORIGIN AND NOT ADD THE CAMERA
 * -----------------------------------------------
 * A previous attempt added the camera position to each root and the weapon
 * became a slab filling the screen, because at that time the root was already
 * camera-relative (the lesson is recorded in
 * `ViewModelLayer.followsCamera.test.ts`). The root is world-space NOW, so the
 * conversion to the space the camera is in is a subtraction. The mid-band case
 * in `ViewModelLayer.originSpace.test.ts` — origin between spawn and camera —
 * is what tells the two implementations apart, and it is why this test file
 * exists separately from the followsCamera one.
 *
 * WHY AT PASS TIME AND NOT AT UPDATE TIME
 * ---------------------------------------
 * `RenderOriginShift.maybeRebaseFor` fires inside `beginRenderFrame`, i.e.
 * AFTER the last update: the origin can move between the pose being written and
 * the draw. A conversion applied during the update would carry the previous
 * frame's origin and be wrong by up to the rebase band. Only the instance the
 * window itself used is authoritative for this frame, which is why the shift is
 * a parameter handed down from the three entry points rather than read from
 * anywhere.
 *
 * The lights are skipped: a `DirectionalLight`'s direction is
 * `position - target`, both rigs aim at the origin, and the held weapon sits
 * close enough to the camera that translating the rig with the roots would only
 * tilt its lighting.
 *
 * The inverse is applied in `finally`, and it is exact by construction: the same
 * three numbers are added back, and the systems overwrite the pose every frame
 * regardless, so nothing can accumulate. A throw from `renderer.render` must not
 * leave the layer in render space.
 */
function offsetMountedRootsByOrigin(origin: RenderOriginShift, sign: number): void {
  const dx = sign * origin.getOriginX();
  const dy = sign * origin.getOriginY();
  const dz = sign * origin.getOriginZ();
  for (const child of viewModelScene.children) {
    if (isLightRigObject(child)) continue;
    child.position.x += dx;
    child.position.y += dy;
    child.position.z += dz;
  }
}

/**
 * Draws the first-person layer on top of the frame that was already rendered.
 *
 * The depth buffer is cleared first and the colour buffer is not, which is
 * the whole point: the weapon starts from an empty depth buffer — so it occludes
 * itself correctly and the world, whose depth is gone, cannot swallow it — and it
 * keeps the pixels the world already put there everywhere it does not cover.
 *
 * The render target is NOT changed, so this is equally valid inside the PS1
 * pipeline's intermediate targets, where the weapon has to be before the
 * composite rather than after it.
 *
 * `origin` is the SAME `RenderOriginShift` instance the caller's render window
 * used. It is required — nullable, but required — so that no entry point can
 * draw the layer without stating which space it is drawing in; a forgotten
 * origin is the silent "weapon vanishes after a 512 m walk" bug, and a compiler
 * error at the call site is the cheapest place to catch it. `null` means no
 * floating origin is installed (`?rebase=0`, or a level built before the
 * rebase is bound), which makes this a byte-identical no-op.
 *
 * `autoClear` is saved and restored rather than assumed, because the external
 * 2D passes and the PS1 pipeline both drive that flag; a caller that manages
 * its own clearing must still find it set the way it left it.
 */
export function renderViewModelLayer(
  renderer: THREE.WebGLRenderer,
  camera: THREE.Camera,
  origin: RenderOriginShift | null,
): void {
  // THE FRONT END IS NOT A FIRST-PERSON VIEW.
  //
  // This pass runs on every frame the engine renders, and the engine renders
  // while the main menu is up — so without this gate the player's held weapon
  // was drawn over the menu's backdrop, in the corner, in a menu that has no
  // business showing a gun. The weapon's own visibility is not the decider: it
  // is re-asserted every frame by the weapon system, which has no way of
  // knowing that the front end is on screen.
  //
  // The gate is checked BEFORE anything else, so a suppressed pass does no work
  // at all — not even the light rig.
  if (!isFirstPersonViewActive()) return;

  initViewModelLayer();
  if (!hasVisibleContent()) return;

  const previousAutoClear = renderer.autoClear;
  renderer.autoClear = false;
  renderer.clearDepth();
  if (origin !== null && !origin.isIdentity()) {
    offsetMountedRootsByOrigin(origin, -1);
  }
  try {
    renderer.render(viewModelScene, camera);
  } finally {
    if (origin !== null && !origin.isIdentity()) {
      offsetMountedRootsByOrigin(origin, +1);
    }
    renderer.autoClear = previousAutoClear;
  }
}

/**
 * Whether the layer currently holds something to draw.
 *
 * Read by the diagnostics hooks so an empty hand is distinguishable from a
 * weapon that is mounted but invisible — or, worse, mounted in the wrong scene.
 */
export function isViewModelLayerOccupied(): boolean {
  return hasVisibleContent();
}
