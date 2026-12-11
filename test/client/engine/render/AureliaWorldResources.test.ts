// @vitest-environment happy-dom
//
// Sprite/CanvasTexture disposal needs a DOM canvas — same empirical marker
// as the sibling render suites.

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

import {
  AURELIA_RESOURCE_TRACKER_KEY,
  WorldResourceTracker,
  disposeWorldGroup,
} from '../../../../client/src/4-runtime/runtime/coordinators/AureliaWorldResources';

function spyDispose<T extends { dispose: () => void }>(resource: T): T {
  const holder: { dispose: () => void } = resource;
  vi.spyOn(holder, 'dispose');
  return resource;
}

describe('WorldResourceTracker + disposeWorldGroup', () => {
  it('disposes a shared material and geometry exactly once across many meshes', () => {
    const geometry = spyDispose(new THREE.BufferGeometry());
    const material = spyDispose(new THREE.MeshLambertMaterial());
    const root = new THREE.Group();
    root.add(new THREE.Mesh(geometry, material));
    root.add(new THREE.Mesh(geometry, material));
    const parent = new THREE.Group();
    parent.add(root);

    disposeWorldGroup(root);

    expect(geometry.dispose).toHaveBeenCalledTimes(1);
    expect(material.dispose).toHaveBeenCalledTimes(1);
    expect(root.parent).toBeNull();
  });

  it('protects the shared sprite quad but releases the owned label texture', () => {
    const canvas = document.createElement('canvas');
    const labelMap = spyDispose(new THREE.CanvasTexture(canvas));
    const spriteMaterial = spyDispose(new THREE.SpriteMaterial({ map: labelMap }));
    const sprite = new THREE.Sprite(spriteMaterial);
    const sharedQuad = sprite.geometry;
    const quadDispose = vi.spyOn(sharedQuad, 'dispose');
    const root = new THREE.Group();
    root.add(sprite);

    disposeWorldGroup(root);

    expect(quadDispose).not.toHaveBeenCalled();
    expect(labelMap.dispose).toHaveBeenCalledTimes(1);
    expect(spriteMaterial.dispose).toHaveBeenCalledTimes(1);
  });

  it('does not dispose a mesh material map (shared surface-library ownership)', () => {
    const canvas = document.createElement('canvas');
    const sharedMap = spyDispose(new THREE.CanvasTexture(canvas));
    const material = spyDispose(new THREE.MeshLambertMaterial({ map: sharedMap }));
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BufferGeometry(), material));

    disposeWorldGroup(root);

    expect(material.dispose).toHaveBeenCalledTimes(1);
    expect(sharedMap.dispose).not.toHaveBeenCalled();
  });

  it('drains builder-registered resources that live outside the tree', () => {
    const tracker = new WorldResourceTracker();
    const outsideMaterial = spyDispose(new THREE.MeshLambertMaterial());
    tracker.trackMaterial(outsideMaterial);
    tracker.registerRoot(new THREE.Group());

    const root = new THREE.Group();
    root.userData[AURELIA_RESOURCE_TRACKER_KEY] = tracker;
    root.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial()));

    disposeWorldGroup(root);

    expect(outsideMaterial.dispose).toHaveBeenCalledTimes(1);
    expect(tracker.getPendingCounts()).toEqual({ geometries: 0, materials: 0, textures: 0, roots: 0 });

    // Drain is idempotent: a second dispose releases nothing further.
    tracker.disposeAll();
    expect(outsideMaterial.dispose).toHaveBeenCalledTimes(1);
  });

  it('does not double-dispose a builder material that is also in the tree', () => {
    const tracker = new WorldResourceTracker();
    const shared = spyDispose(new THREE.MeshLambertMaterial());
    tracker.trackMaterial(shared);

    const root = new THREE.Group();
    root.userData[AURELIA_RESOURCE_TRACKER_KEY] = tracker;
    root.add(new THREE.Mesh(new THREE.BufferGeometry(), shared));

    disposeWorldGroup(root);

    expect(shared.dispose).toHaveBeenCalledTimes(1);
  });
});
