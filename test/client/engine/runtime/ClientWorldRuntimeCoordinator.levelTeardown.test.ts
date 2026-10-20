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

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { ScriptedLevelSystem } from '@engine/2-systems/gameplay/game/ScriptedLevelSystem';
import type { CollisionAuthoritySystem } from '@engine/3-network/network/CollisionAuthoritySystem';
import { clearActiveLevelHelper } from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorHelpers';

/**
 * `clearActiveLevelHelper` is the teardown half of the editor/play
 * cycle: it disposes everything under the active level group. A Sprite
 * is the one object kind where "everything" splits into two halves
 * with OPPOSITE ownership:
 *
 * - the geometry is three.js's module-level sprite quad, shared by
 *   every sprite in the application (enemy health bars, the pickup
 *   prompt). Not the level's to release — disposing it forces a
 *   re-upload for every sprite still alive.
 * - the material and its CanvasTexture are built per world label by
 *   `createLabelSprite`. The level's to release — and disposing a
 *   SpriteMaterial does NOT dispose its map, so without the explicit
 *   map disposal the GPU copy of every authored label survived every
 *   editor/play cycle.
 *
 * Mutation-checked: deleting the sprite branch from the traverse fails
 * the first suite twice over (the texture survives AND the shared
 * geometry is released); dropping the `instanceof THREE.CanvasTexture`
 * guard fails the second; reverting to a Mesh-only check fails the
 * third.
 */

interface LabelParts {
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  texture: THREE.CanvasTexture;
}

function makeLabel(text: string): LabelParts {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 96;
  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  return { sprite, material, texture };
}

function makeContext(activeLevelGroup: THREE.Group) {
  return {
    activeLevelGroup,
    scriptedLevelSystem: null as ScriptedLevelSystem | null,
    collisionAuthoritySystem: { clearDynamicColliders: vi.fn() } as unknown as CollisionAuthoritySystem,
    unregisterStaticLevelGeometryFromCulling: vi.fn(),
  };
}

describe('clearActiveLevelHelper — sprite disposal', () => {
  it("disposes a world label's CanvasTexture and material, but not the shared sprite geometry", () => {
    const { sprite, material, texture } = makeLabel('Sunwell Ring');
    const group = new THREE.Group();
    group.add(sprite);

    // Pins the premise the ownership rule rests on: every Sprite in the
    // process renders from the same module-level quad. If three.js ever
    // gives sprites their own geometry, this assertion fails and the
    // "not the level's to release" half of the rule has to be revisited.
    expect(sprite.geometry).toBe(new THREE.Sprite().geometry);

    const textureDispose = vi.spyOn(texture, 'dispose');
    const materialDispose = vi.spyOn(material, 'dispose');
    const sharedGeometryDispose = vi.spyOn(sprite.geometry, 'dispose');

    clearActiveLevelHelper(makeContext(group));

    expect(textureDispose).toHaveBeenCalledOnce();
    expect(materialDispose).toHaveBeenCalledOnce();
    expect(sharedGeometryDispose).not.toHaveBeenCalled();
  });

  it('leaves a non-canvas sprite map to its owner', () => {
    // The guard is an ownership statement, not a type detail: a sprite
    // material carrying a Texture from a cache (not a label canvas drawn
    // for this level) must have its material released without releasing
    // a texture someone else still holds.
    const texture = new THREE.Texture();
    const material = new THREE.SpriteMaterial({ map: texture });
    const sprite = new THREE.Sprite(material);
    const group = new THREE.Group();
    group.add(sprite);

    const textureDispose = vi.spyOn(texture, 'dispose');
    const materialDispose = vi.spyOn(material, 'dispose');

    clearActiveLevelHelper(makeContext(group));

    expect(materialDispose).toHaveBeenCalledOnce();
    expect(textureDispose).not.toHaveBeenCalled();
  });

  it('still disposes mesh and line geometry and materials', () => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial());
    const line = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
    const group = new THREE.Group();
    group.add(mesh, line);

    const meshGeometryDispose = vi.spyOn(mesh.geometry, 'dispose');
    const meshMaterialDispose = vi.spyOn(mesh.material, 'dispose');
    const lineGeometryDispose = vi.spyOn(line.geometry, 'dispose');
    const lineMaterialDispose = vi.spyOn(line.material, 'dispose');

    clearActiveLevelHelper(makeContext(group));

    expect(meshGeometryDispose).toHaveBeenCalledOnce();
    expect(meshMaterialDispose).toHaveBeenCalledOnce();
    expect(lineGeometryDispose).toHaveBeenCalledOnce();
    expect(lineMaterialDispose).toHaveBeenCalledOnce();
  });
});
