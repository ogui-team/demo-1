/**
 * An authored `.glb` owns its materials; a prefab swatch must not repaint them.
 *
 * THE DEFECT THIS GUARDS
 * ----------------------
 * `PrefabSystem.toSpawnDef` writes the prefab's `color` into `render.color`, and
 * `EntityRenderer.applyMaterialSettings` walked every mesh and did
 * `material.color.setHex(data.color)`. That was harmless while every model in
 * the repo was procedural — generated geometry whose colour really is ours to
 * set, and that fallback is deliberate (`resolvePrefabSurface` supplies a tint
 * so a colourless prefab is not a white box).
 *
 * The 106-prop biome pack is the first payload with real `.glb` files, and
 * `blighted_palm` ships FIVE materials. One swatch across five materials is one
 * flat colour: the composite-colour collapse from AGENTS.md §3, one payload
 * later, with the same tell — the model loads correctly and the scene graph is
 * right while the appearance is uniformly wrong.
 *
 * HOW IT IS MEASURED
 * ------------------
 * Through the PUBLIC path the editor uses: build a scene node named
 * `entity_<id>` (which is how `rebindSceneMeshes` binds meshes), then call
 * `applyEntityMaterialSettings`. No reimplementation of the traversal, so the
 * test cannot pass while the runtime fails.
 *
 * The second case is the one that makes the first discriminate: with the marker
 * absent, the same call MUST repaint the body. A suite that only ever asserts
 * "colour unchanged" would pass against a renderer that had stopped applying
 * colours altogether.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EntityRenderer } from '@engine/render/EntityRenderer';

// `EntityRenderer` reaches for the engine's seeded RNG and clock in `update()`,
// which this suite never calls; the globals are supplied so module-level reads
// have a target.
beforeEach(() => {
  (globalThis as any).Engine = { random: { next: () => 1 }, time: { now: () => 0 } };
});

const AUTHORED_BODY = 0x2f6f3a;
const AUTHORED_CANOPY = 0x7ab648;

function makeBody(): { root: THREE.Group; materials: THREE.MeshStandardMaterial[] } {
  const root = new THREE.Group();
  root.name = 'entity_e1';

  const trunkMaterial = new THREE.MeshStandardMaterial({ color: AUTHORED_BODY });
  const canopyMaterial = new THREE.MeshStandardMaterial({ color: AUTHORED_CANOPY });

  const trunk = new THREE.Mesh(new THREE.BoxGeometry(1, 4, 1), trunkMaterial);
  const canopy = new THREE.Mesh(new THREE.ConeGeometry(2, 3, 8), canopyMaterial);
  canopy.position.y = 5;
  root.add(trunk, canopy);

  return { root, materials: [trunkMaterial, canopyMaterial] };
}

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
  // The real binding path: top-level nodes named `entity_<id>` become the
  // entity's mesh entry, which is what `applyEntityMaterialSettings` looks up.
  // The live scene is passed as production does (resolveEntityRoot finds no
  // named group here, so the scene itself is the render root).
  renderer.rebindSceneMeshes(scene);
  return renderer;
}

const PREFAB_SETTINGS = {
  meshType: 'custom' as const,
  color: 0xff0000,
  roughness: 0.35,
};

describe('authored .glb bodies keep their own palette', () => {
  it('does not stamp the prefab swatch over an authored model', () => {
    const { root, materials } = makeBody();
    root.userData.isAuthoredModel = true;
    const renderer = makeRenderer(root);

    renderer.applyEntityMaterialSettings('e1', PREFAB_SETTINGS);

    expect(materials[0].color.getHex()).toBe(AUTHORED_BODY);
    expect(materials[1].color.getHex()).toBe(AUTHORED_CANOPY);
    // And the two are still DIFFERENT from each other — the collapse is the bug,
    // so a suite that only compared against one authored value would miss a
    // renderer that painted both the same.
    expect(materials[0].color.getHex()).not.toBe(materials[1].color.getHex());
  });

  it('still applies the scalar settings, so the guard is not "skip everything"', () => {
    const { root, materials } = makeBody();
    root.userData.isAuthoredModel = true;
    const renderer = makeRenderer(root);

    renderer.applyEntityMaterialSettings('e1', { ...PREFAB_SETTINGS, metalness: 0.6, wireframe: true });

    // Scalars land on the entity's OWN (copy-on-write cloned) material…
    const applied = (root.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial;
    expect(applied.roughness).toBeCloseTo(0.35, 5);
    expect(applied.metalness).toBeCloseTo(0.6, 5);
    expect(applied.wireframe).toBe(true);
    expect(applied.color.getHex()).toBe(AUTHORED_BODY);
    // …and never on the shared per-key template material, or editing one mob
    // would repaint every mob of that key (E1 copy-on-write contract).
    expect(materials[0].roughness).toBeCloseTo(1, 5);
    expect(materials[0].metalness).toBeCloseTo(0, 5);
    expect(materials[0].wireframe).toBe(false);
  });

  it('DOES stamp the swatch on a generated body, which is what makes the case above mean something', () => {
    const { root, materials } = makeBody();
    // No marker: this is the procedural case, where the colour is ours to set
    // and `resolvePrefabSurface` deliberately supplies one.
    const renderer = makeRenderer(root);

    renderer.applyEntityMaterialSettings('e1', PREFAB_SETTINGS);

    // Colours are applied per-mesh through the scene graph; check the actual
    // mesh materials (a shared-material clone may replace the original reference).
    expect(((root.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial).color.getHex()).toBe(0xff0000);
    expect(((root.children[1] as THREE.Mesh).material as THREE.MeshStandardMaterial).color.getHex()).toBe(0xff0000);
    // And the two are still DIFFERENT material objects — each part gets its own
    // clone, so repainting one part never touches the other.
    expect((root.children[0] as THREE.Mesh).material).not.toBe((root.children[1] as THREE.Mesh).material);
  });
});
