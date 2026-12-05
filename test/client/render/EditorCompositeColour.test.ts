// @vitest-environment node
//
// Composite prefabs carry colour PER PART, and the editor's per-part colour
// inspector must land on exactly the part it names -- never on a sibling, and
// never as a top-level swatch collapse (AGENTS.md §3, the composite-colour
// bug). This suite measures the real `applyEntityMaterialSettings` path the
// editor uses, against a real bound composite mesh.

import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EntityRenderer } from '@engine/render/EntityRenderer';
import { buildCompositeObject, compositeMeshes } from '@engine/render/CompositeMeshBuilder';
import type { RenderCompositePart } from '@engine/2-systems/gameplay/game/components/RenderComponent';

beforeEach(() => {
  (globalThis as any).Engine = { random: { next: () => 1 }, time: { now: () => 0 } };
});

const PART_A: RenderCompositePart = {
  name: 'body',
  type: 'box',
  color: '#6c2e2c',
  scale: [1, 1, 1],
  position: [0, 0, 0],
};
const PART_B: RenderCompositePart = {
  name: 'head',
  type: 'box',
  color: '#892b2e',
  scale: [0.5, 0.5, 0.5],
  position: [0, 1, 0],
};

function makeRenderer(root: THREE.Group): EntityRenderer {
  const scene = new THREE.Scene();
  scene.add(root);
  const renderer = new EntityRenderer(
    {
      onEntityCreated: () => () => {},
      onEntityDestroyed: () => () => {},
      onEntityUpdated: () => () => {},
      getEntities: () => [],
    } as any,
    scene,
    undefined,
    false,
  );
  renderer.rebindSceneMeshes(scene);
  return renderer;
}

/** Composite parts are `MeshStandardMaterial`; `Mesh.material` is a union. */
function partMaterial(mesh: THREE.Mesh): THREE.MeshStandardMaterial {
  return mesh.material as THREE.MeshStandardMaterial;
}

describe('composite per-part colour editing', () => {
  it('recolours only the named part and leaves its siblings untouched', () => {
    const root = buildCompositeObject([PART_A, PART_B]);
    root.name = 'entity_e1';
    const renderer = makeRenderer(root);

    const materialsBefore = compositeMeshes(root).map((m) => m.material);

    renderer.applyEntityMaterialSettings('e1', {
      meshType: 'composite',
      compositeParts: [
        { ...PART_A, color: '#ff0000' },
        PART_B,
      ],
    });

    const meshes = compositeMeshes(root);
    expect(meshes.length).toBe(2);
    expect(partMaterial(meshes[0]).color.getHex()).toBe(0xff0000);
    // The sibling is a DIFFERENT material object whose colour is unchanged.
    expect(meshes[1].material).not.toBe(meshes[0].material);
    expect(partMaterial(meshes[1]).color.getHex()).toBe(0x892b2e);
    // Build-order match: the first mesh is the first part.
    expect(meshes[0].userData.compositePartName).toBe('body');
    expect(meshes[1].userData.compositePartName).toBe('head');
  });

  it('is a no-op when the part data is unchanged, preserving material identity', () => {
    const root = buildCompositeObject([PART_A, PART_B]);
    root.name = 'entity_e1';
    const renderer = makeRenderer(root);

    const meshes = compositeMeshes(root);
    const materialA = meshes[0].material;

    renderer.applyEntityMaterialSettings('e1', {
      meshType: 'composite',
      compositeParts: [PART_A, PART_B],
    });

    expect(compositeMeshes(root)[0].material).toBe(materialA);
    expect(partMaterial(compositeMeshes(root)[0]).color.getHex()).toBe(0x6c2e2c);
  });

  it('re-applies roughness and metalness per part', () => {
    const root = buildCompositeObject([PART_A]);
    root.name = 'entity_e2';
    const renderer = makeRenderer(root);

    renderer.applyEntityMaterialSettings('e2', {
      meshType: 'composite',
      compositeParts: [
        { ...PART_A, roughness: 0.3, metalness: 0.9 },
      ],
    });

    expect(partMaterial(compositeMeshes(root)[0]).roughness).toBeCloseTo(0.3, 5);
    expect(partMaterial(compositeMeshes(root)[0]).metalness).toBeCloseTo(0.9, 5);
  });
});
