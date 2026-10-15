/**
 * The world-frame stage — the one implementation every render path shares.
 *
 * WHY THIS EXISTS
 * ---------------
 * "Render the world for a frame" was written three times, by hand, once per
 * render entry point, and the hand-written copies diverged in the two ways
 * that matter:
 *
 *   1. `PS1RenderingPipeline.renderFrame()` got it right: clear the target,
 *      background 2D passes, the 3D world, the first-person layer, then the
 *      world2D/entities2D/ui2D passes — with the ordering rule written as a
 *      comment ("immediately after the 3D world, immediately before the 2D
 *      passes … not negotiable").
 *   2. The CrunchyModern branch in `EngineBootstrapCore` rendered `scene` and
 *      nothing else: no origin displacement for `entityRoot` (fixed separately
 *      by `EntityRootOriginOffset`), no viewmodel, and no 2D layer passes at
 *      all — so switching looks silently dropped every background parallax
 *      layer, every tilemap, every sprite, the 2D foliage and the UI2D health
 *      bars.
 *
 * The bug class is the duplication: each entry point hand-assembled a stage
 * whose ordering is load-bearing, and the third one chose its own. This module
 * is the stage; the entry points now choose a TARGET and a LOOK, which is all
 * they should be choosing.
 *
 * THE ORDERING CONTRACT, NOW STRUCTURAL
 * -------------------------------------
 *   clear → background externals → 3D world → first-person layer → 2D overlays
 *
 * The first-person layer sits exactly there because both neighbours constrain
 * it: it clears the depth buffer itself, so it must come AFTER the world or the
 * world's depth would eat the weapon, and the 2D passes also clear the depth
 * buffer and composite over the frame, so it must come BEFORE them or the
 * overlays would paint over the weapon. That used to be two paragraphs of
 * comment in one file; a caller cannot get it wrong any more.
 *
 * The external passes are COLLECTED BY THE CALLER and handed in, because the
 * collection walks the system registry once per frame and the caller may want
 * to render the stage into a chosen target with the same set. A caller that
 * has nothing to pass can call {@link collectExternalRenderPasses} itself.
 */

import * as THREE from 'three';
import { listSystems } from '@engine/1-kernel/core/public-api';
import type { TwoDRenderLayer, TwoDRenderPass, TwoDRenderPassProvider } from '@engine/2-systems/render/2d/TwoDTypes';
import { renderViewModelLayer } from '../ViewModelLayer';
import type { RenderOriginShift } from './RenderOriginShift';

/** The layer order every frame uses: background behind the world, overlays in front of it. */
const EXTERNAL_LAYER_ORDER: Record<TwoDRenderLayer, number> = {
  background: 0,
  world2D: 1,
  entities2D: 2,
  ui2D: 3,
};

/** The layers that composite OVER the world (and over the first-person layer). */
const FRONT_LAYERS: readonly TwoDRenderLayer[] = ['world2D', 'entities2D', 'ui2D'];

/**
 * The passes the registered 2D systems offer for this frame, in layer order.
 *
 * `listSystems()` is the registry the 2D systems are registered in; a provider
 * is duck-typed structurally because the systems live in another layer and an
 * `instanceof` would couple the frame stage to them. A pass without a scene or
 * a camera is dropped here rather than at the draw, where it would throw
 * mid-frame.
 */
export function collectExternalRenderPasses(): TwoDRenderPass[] {
  return listSystems()
    .flatMap((entry) => {
      const provider = entry.system as TwoDRenderPassProvider | undefined;
      return typeof provider?.getRenderPasses === 'function' ? provider.getRenderPasses() : [];
    })
    .filter((pass) => !!pass?.scene && !!pass?.camera)
    .sort((left, right) => EXTERNAL_LAYER_ORDER[left.layer] - EXTERNAL_LAYER_ORDER[right.layer]);
}

/**
 * Draw the given layers of external passes into `target`.
 *
 * `autoClear` is forced false across the group and restored after: each pass
 * clears only DEPTH, so the passes composite over what is already in the
 * target instead of wiping it — that is what makes them overlays rather than
 * backgrounds. Depth per pass is why a pass that is meant to be occluded by
 * the world cannot be drawn with this helper, which is why `background` is the
 * only layer drawn BEFORE the world.
 */
function renderExternalRenderPasses(
  renderer: THREE.WebGLRenderer,
  target: THREE.WebGLRenderTarget | null,
  layers: readonly TwoDRenderLayer[],
  externalPasses: readonly TwoDRenderPass[],
): void {
  const passes = externalPasses.filter((pass) => layers.includes(pass.layer));
  if (passes.length === 0) return;
  const originalAutoClear = renderer.autoClear;
  renderer.autoClear = false;
  renderer.setRenderTarget(target);
  for (const pass of passes) {
    renderer.clearDepth();
    renderer.render(pass.scene, pass.camera);
  }
  renderer.autoClear = originalAutoClear;
}

/** What a caller hands {@link renderWorldFrameInto}. */
export interface WorldFrameStageOptions {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  activeCamera: THREE.Camera;
  /**
   * The SAME shift instance the caller's render window used, or null when no
   * floating origin is installed. The first-person layer converts its roots
   * with it, so a caller that opens a window and then passes a different (or
   * no) origin reintroduces the weapon-displacement bug.
   */
  renderOrigin: RenderOriginShift | null;
  /** Where the world is drawn: an offscreen target for post-processing, or null for the backbuffer. */
  target: THREE.WebGLRenderTarget | null;
  /** The frame's external passes, from {@link collectExternalRenderPasses}. */
  externalPasses: readonly TwoDRenderPass[];
}

/**
 * The world-frame stage: background layers, the 3D world, the first-person
 * layer, then the 2D overlays, into `target`.
 *
 * The origin WINDOW is NOT opened here — it belongs to the caller, who owns the
 * `finally` that closes it and the GPU-timer bracket around the whole frame.
 * What this stage does carry is the window's CONSEQUENCE: the first-person
 * layer's render-space conversion, which needs the same shift instance.
 */
export function renderWorldFrameInto(options: WorldFrameStageOptions): void {
  const { renderer, scene, activeCamera, renderOrigin, target, externalPasses } = options;

  renderer.setRenderTarget(target);
  renderer.clear(true, true, true);
  renderExternalRenderPasses(renderer, target, ['background'], externalPasses);
  renderer.render(scene, activeCamera);
  renderViewModelLayer(renderer, activeCamera, renderOrigin);
  renderExternalRenderPasses(renderer, target, FRONT_LAYERS, externalPasses);
}
