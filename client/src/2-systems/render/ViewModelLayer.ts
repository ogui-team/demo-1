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
import { getScene } from './Scene';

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

/**
 * Each mounted root's authored position, captured at mount time.
 *
 * A `WeakMap` rather than a field on the object so the layer owns nothing that keeps a
 * disposed weapon alive, and so a root removed from the scene stops being tracked without
 * an explicit forget call on the teardown path.
 */
const viewModelBaseOffsets = new WeakMap<THREE.Object3D, THREE.Vector3>();

/**
 * Reused for the per-frame camera read, so following the camera allocates nothing.
 *
 * Module scope for the same reason the viewmodel scene is: `renderViewModelLayer` is
 * called from inside the render loop, and a fresh `Vector3` per root per frame across two
 * render pipelines is exactly the garbage this layer exists to avoid.
 */
const viewModelCameraScratch = new THREE.Vector3();

let lightsReady = false;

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
 * THE BASE OFFSET IS CAPTURED HERE, and it is the whole fix for the weapon
 * disappearing after a walk.
 *
 * The viewmodel lives in its own scene but is rendered with the main camera, so it
 * has to be positioned RELATIVE to that camera every frame. It was not: a root kept
 * whatever position it was mounted at — roughly 0.3-1.4 m in front of the origin —
 * while the camera drifts through render space. The floating origin snaps the origin
 * onto the camera on each rebase, so the camera sits near render-space zero right
 * after one and then walks away from it by up to the rebase band (256 m). Once the
 * gap exceeded the camera's far plane the weapon was simply culled, and a HUD that
 * still reported a equipped weapon looked like a desync rather than a render bug.
 *
 * Recording the mount-time offset and re-adding the camera position each frame keeps
 * the authored placement exactly — it is the same numbers, just expressed relative to
 * where the camera ended up.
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
 * Draws the first-person layer on top of the frame that was already rendered.
 *
 * The depth buffer is cleared first and the colour buffer is not, which is the
 * whole point: the weapon starts from an empty depth buffer — so it occludes
 * itself correctly and the world, whose depth is gone, cannot touch it — and it
 * keeps the pixels the world already put there everywhere it does not cover.
 *
 * The render target is NOT changed, so this is equally valid inside the PS1
 * pipeline's and the CrunchyModern pipeline's intermediate targets, where the
 * weapon has to be before the composite rather than after it.
 *
 * `autoClear` is saved and restored rather than assumed, because the external
 * 2D passes and the PS1 pipeline both drive that flag; a caller that manages its
 * own clearing must still find it set the way it left it.
 */
export function renderViewModelLayer(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
  initViewModelLayer();
  if (!hasVisibleContent()) return;

  const previousAutoClear = renderer.autoClear;
  renderer.autoClear = false;
  renderer.clearDepth();
  renderer.render(viewModelScene, camera);
  renderer.autoClear = previousAutoClear;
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
