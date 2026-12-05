// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setContext } from '@engine/1-kernel/core/public-api';
import * as THREE from 'three';
import {
  addToViewModelLayer,
  isViewModelLayerOccupied,
  renderViewModelLayer,
  viewModelScene,
} from '@engine/2-systems/render/ViewModelLayer';

/**
 * The viewmodel layer's contract — and, deliberately, the limit of it.
 *
 * WHY THIS FILE RECEDES
 * =====================
 * A first attempt at this asserted that the layer should hold the weapon at its authored
 * offset FROM THE CAMERA, and shipped a change that did exactly that. It made the weapon
 * worse: it filled the screen as a black slab, because the weapon system already positions
 * the viewmodel relative to the camera every frame and the layer was adding the camera
 * position on top of a position that was already camera-relative.
 *
 * So the honest statement of the contract is the one that survives: the layer OWNS the pass
 * (a separate scene, cleared depth, drawn with the main camera, `autoClear` left as found)
 * and it does NOT own placement. Placement belongs to whatever already does it, and the
 * layer moving it is a second, competing answer — which is exactly how a camera-relative
 * offset became a world-space one.
 *
 * The regression this guards is therefore a placement one, asserted here as "the layer
 * leaves the transform alone". If the weapon ever legitimately needs to move with the
 * camera, that change belongs in the system that already positions it, and this case is
 * the thing that should be argued with rather than deleted.
 *
 * The one thing the layer DOES now do to the roots is convert their SPACE for the
 * duration of the pass — WORLD → RENDER by `-origin` — because the systems pose them
 * in world space during the update phase while this pass runs inside the
 * floating-origin window. That conversion borrows the transform and restores it
 * verbatim; it is not placement, and every case here passes `null` for the origin,
 * which makes it a no-op. The conversion itself is guarded, with the 2 km walk probe
 * and the mid-band discriminator, in `ViewModelLayer.originSpace.test.ts` — the two
 * files have to be read together.
 */

/** The three members `renderViewModelLayer` touches on the renderer. */
function fakeRenderer() {
  return {
    autoClear: true,
    clearDepth: vi.fn(),
    render: vi.fn(),
  } as unknown as THREE.WebGLRenderer & { autoClear: boolean };
}

function weapon(at: { x: number; y: number; z: number } = { x: 0.4, y: -0.35, z: -1.1 }): THREE.Object3D {
  const root = new THREE.Object3D();
  root.position.set(at.x, at.y, at.z);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.6));
  mesh.visible = true;
  root.add(mesh);
  return root;
}

function cameraAt(x: number, y: number, z: number): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(70, 1.6, 0.1, 5000);
  camera.position.set(x, y, z);
  camera.updateMatrixWorld(true);
  return camera;
}

describe('viewmodel layer draws the weapon and owns nothing else', () => {
  beforeEach(() => {
    // A module singleton, so it has to be emptied between cases or a leftover root from
    // an earlier test is still in the pass.
    for (const child of [...viewModelScene.children]) {
      if (!(child as unknown as { isLight?: boolean }).isLight) viewModelScene.remove(child);
    }
    vi.clearAllMocks();
    setContext('game');
  });

  it('draws the layer with the main camera', () => {
    const renderer = fakeRenderer();
    addToViewModelLayer(weapon());

    renderViewModelLayer(renderer, cameraAt(0, 0, 0), null);

    expect(renderer.render).toHaveBeenCalledWith(viewModelScene, expect.anything());
  });

  it('does NOT move the weapon — placement belongs to the system that owns it', () => {
    // The regression this file exists for. The weapon system already positions the
    // viewmodel relative to the camera; a second, competing answer here turned a
    // camera-relative offset into a world-space one and filled the screen with it.
    const root = weapon();
    addToViewModelLayer(root);

    renderViewModelLayer(fakeRenderer(), cameraAt(412, 18, -260), null);

    expect([root.position.x, root.position.y, root.position.z]).toEqual([0.4, -0.35, -1.1]);
  });

  it('leaves placement alone across many frames at many camera positions', () => {
    const root = weapon();
    addToViewModelLayer(root);
    const renderer = fakeRenderer();

    for (let i = 1; i <= 60; i += 1) {
      renderViewModelLayer(renderer, cameraAt(i * 7, i, -i * 4), null);
    }

    expect([root.position.x, root.position.y, root.position.z]).toEqual([0.4, -0.35, -1.1]);
  });

  it('clears depth before the pass and leaves autoClear as it found it', () => {
    // `renderOrder` and the depth flags cannot each win alone, so the ordering IS the
    // contract: clear depth, draw the viewmodel, restore autoClear.
    const renderer = fakeRenderer();
    addToViewModelLayer(weapon());

    renderViewModelLayer(renderer, cameraAt(1, 2, 3), null);
    expect(renderer.clearDepth).toHaveBeenCalledTimes(1);
    expect(renderer.autoClear).toBe(true);

    renderer.autoClear = false;
    renderViewModelLayer(renderer, cameraAt(1, 2, 3), null);
    expect(renderer.autoClear).toBe(false);
  });

  it('skips the pass entirely when nothing is mounted', () => {
    const renderer = fakeRenderer();
    expect(isViewModelLayerOccupied()).toBe(false);

    renderViewModelLayer(renderer, cameraAt(5, 0, 5), null);

    expect(renderer.render).not.toHaveBeenCalled();
  });

  it('reports an occupied layer when a mesh is mounted', () => {
    addToViewModelLayer(weapon());
    expect(isViewModelLayerOccupied()).toBe(true);
  });

  it('reparents rather than duplicating a root mounted in the main scene', () => {
    // `add()` reparents, so a root an older build left in the world scene is MOVED.
    // Leaving it in both would draw the weapon twice, and the world copy is the one
    // transparent geometry paints over.
    const root = weapon();
    const elsewhere = new THREE.Group();
    elsewhere.add(root);

    addToViewModelLayer(root);

    expect(viewModelScene.children).toContain(root);
    expect(elsewhere.children).not.toContain(root);
  });
});
