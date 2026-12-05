/**
 * Play/Edit (P-key) cycle: render root, entity container, and camera layers
 * stay synchronized so existing objects remain visible and newly placed
 * entities render in the viewport.
 *
 * THE DEFECT THIS GUARDS
 * ----------------------
 * `replaceSceneRoot` swaps the scene's children for clones of a captured
 * scene root on every editor→play and play→editor transition. If the
 * renderer's render root is not re-targeted to the live `entityRoot` group
 * on each transition, then after the first P cycle:
 *
 *   - Existing entity meshes are parented to a detached (ghost) root:
 *     present in the ECS/hierarchy, absent from the viewport.
 *   - Newly placed entities are added to the same ghost root: invisible.
 *   - Camera layers can drift from the entity mesh layers, so even meshes
 *     that happen to be in the live tree are culled.
 *
 * The fix: `rebindSceneMeshes(liveScene)` re-points `this.scene` through
 * `resolveEntityRoot(liveScene)` on every transition, and placement goes
 * through `resolveEntityRoot(Engine.getEngineScene())`.
 *
 * HOW IT IS MEASURED
 * ------------------
 * Through the real binding path: `mesh.name = 'entity_<id>'` identifies
 * meshes, `resolveEntityRoot` finds the live `entityRoot` group by name,
 * and `camera.layers.test(mesh.layers)` checks culling-layer parity.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EntityRenderer } from '@engine/render/EntityRenderer';
import { resolveEntityRoot } from '@engine/render/world/EntityRootOriginOffset';

beforeEach(() => {
  (globalThis as any).Engine = { random: { next: () => 1 }, time: { now: () => 0 } };
});

function makeEntityManager(): {
  onEntityCreated: () => () => void;
  onEntityDestroyed: () => () => void;
  onEntityUpdated: () => () => void;
  getEntities: () => unknown[];
} {
  return {
    onEntityCreated: () => () => {},
    onEntityDestroyed: () => () => {},
    onEntityUpdated: () => () => {},
    getEntities: () => [],
  };
}

function makeBoxEntity(id: string, color = 0x996633): any {
  const renderData = { meshType: 'box', color, roughness: 0.6, metalness: 0.1 };
  return {
    id,
    type: 'EditorObject_Cube',
    getComponent: (name: string) => (name === 'render' ? { name, data: renderData } : undefined),
    hasComponent: (name: string) => name === 'render',
    getTransform: () => ({ position: { x: 1, y: 0, z: 2 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }),
    getPosition: () => ({ x: 1, y: 0, z: 2 }),
    getRotation: () => ({ x: 0, y: 0, z: 0 }),
    getScale: () => ({ x: 1, y: 1, z: 1 }),
  };
}

function makeRendererWithBootRoot(scene: THREE.Scene, entityRoot: THREE.Group): EntityRenderer {
  const renderer = new EntityRenderer(
    makeEntityManager() as any,
    scene,
    entityRoot,
    false,
  );
  return renderer;
}

function isInSubtree(object: THREE.Object3D, root: THREE.Object3D): boolean {
  let current: THREE.Object3D | null = object;
  while (current) {
    if (current === root) return true;
    current = current.parent;
  }
  return false;
}

describe('Play/Edit cycle keeps render root, entity container, and camera layers synchronized', () => {
  it('existing entities stay attached to the active render root and visible across P->P', () => {
    // --- EDIT MODE: entity placed ---
    const editScene = new THREE.Scene();
    const editRoot = new THREE.Group();
    editRoot.name = 'entityRoot';
    editScene.add(editRoot);

    const renderer = makeRendererWithBootRoot(editScene, editRoot);

    // Place entity A in edit mode.
    renderer.syncEntity(makeBoxEntity('A', 0x996633));
    const meshA = renderer.getMeshForEntity('A');
    expect(meshA).toBeDefined();
    expect((meshA as THREE.Object3D).parent).toBe(editRoot);
    expect((meshA as THREE.Object3D).visible).toBe(true);

    // --- TOGGLE PLAY (P): scene root is replaced with clones ---
    const playScene = new THREE.Scene();
    const playRoot = new THREE.Group();
    playRoot.name = 'entityRoot';
    playScene.add(playRoot);
    const liveBodyA = new THREE.Group();
    liveBodyA.name = 'entity_A';
    playRoot.add(liveBodyA);

    renderer.rebindSceneMeshes(playScene);

    // Entity A's mesh is now bound to the live clone, not the ghost root.
    expect(renderer.getMeshForEntity('A')).toBe(liveBodyA);
    expect(liveBodyA.visible).toBe(true);

    // --- TOGGLE EDIT (P): scene root is replaced again ---
    const editScene2 = new THREE.Scene();
    const editRoot2 = new THREE.Group();
    editRoot2.name = 'entityRoot';
    editScene2.add(editRoot2);
    const liveBodyA2 = new THREE.Group();
    liveBodyA2.name = 'entity_A';
    editRoot2.add(liveBodyA2);

    renderer.rebindSceneMeshes(editScene2);

    // Existing entity retains parent === activeRenderScene and visible === true.
    const meshAAfter = renderer.getMeshForEntity('A');
    expect(meshAAfter).toBe(liveBodyA2);
    expect((meshAAfter as THREE.Object3D).parent).toBe(editRoot2);
    expect((meshAAfter as THREE.Object3D).visible).toBe(true);
  });

  it('newly placed entity attaches to the active render tree and matches camera layers', () => {
    const editScene = new THREE.Scene();
    const editRoot = new THREE.Group();
    editRoot.name = 'entityRoot';
    editScene.add(editRoot);

    const renderer = makeRendererWithBootRoot(editScene, editRoot);

    // Simulate a P cycle: play then back to edit.
    const playScene = new THREE.Scene();
    const playRoot = new THREE.Group();
    playRoot.name = 'entityRoot';
    playScene.add(playRoot);
    renderer.rebindSceneMeshes(playScene);

    const editScene2 = new THREE.Scene();
    const editRoot2 = new THREE.Group();
    editRoot2.name = 'entityRoot';
    editScene2.add(editRoot2);
    renderer.rebindSceneMeshes(editScene2);

    // Place a NEW entity after the P cycle.
    renderer.syncEntity(makeBoxEntity('B', 0x3366cc));
    const meshB = renderer.getMeshForEntity('B');
    expect(meshB).toBeDefined();
    expect((meshB as THREE.Object3D).parent).toBe(editRoot2);
    expect((meshB as THREE.Object3D).visible).toBe(true);

    // Camera culling layers match: default layer 0 on both.
    const camera = new THREE.PerspectiveCamera();
    expect(camera.layers.test((meshB as THREE.Object3D).layers)).toBe(true);
  });

  it('resolveEntityRoot finds the live entityRoot group by name after a scene swap', () => {
    const scene = new THREE.Scene();
    const container = new THREE.Group();
    scene.add(container);
    const root = new THREE.Group();
    root.name = 'entityRoot';
    container.add(root);

    expect(resolveEntityRoot(scene)).toBe(root);
    expect(isInSubtree(root, scene)).toBe(true);
  });
});
