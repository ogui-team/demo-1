/**
 * The render root must be re-targeted on a rebind, not merely re-traversed.
 *
 * THE DEFECT THIS GUARDS
 * ----------------------
 * `replaceSceneRoot` (`2-systems/render/Scene.ts:56`) swaps the scene's
 * children for clones of a captured scene root on every editor→play and
 * play→editor transition. `EntityRenderer` holds the boot-time `entityRoot`
 * group, and the first such swap detaches it permanently. `rebindSceneMeshes`
 * used to clear `meshMap` and traverse THAT stale reference — so after one
 * play cycle:
 *
 *   - `meshMap` bound the detached group's objects (updating them, hiding
 *     them, destroying them — all invisible work; the viewport showed the
 *     mounted clones),
 *   - every entity created afterwards was `this.scene.add`-ed into the
 *     detached group: present in the ECS and the hierarchy panel, absent
 *     from the viewport,
 *   - anything placed from the editor spawn library after the first P cycle
 *     read as "cannot be added visually".
 *
 * The rebind now takes the live engine scene and re-points the render root
 * through `resolveEntityRoot` (`world/EntityRootOriginOffset.ts`), the same
 * by-name convention the per-frame render window already trusts.
 *
 * HOW IT IS MEASURED
 * ------------------
 * Through the real binding path: `mesh.name = 'entity_<id>'` is how both the
 * constructor path and the rebind path identify meshes (EntityRenderer.ts:874
 * and the rebind's own traverse). A live group named `entityRoot` inside a
 * new scene stands in for the mounted clone the production flow creates.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EntityRenderer } from '@engine/render/EntityRenderer';
import { resolveEntityRoot } from '@engine/render/world/EntityRootOriginOffset';

// `EntityRenderer` reads the seeded RNG and clock globals in update paths this
// suite never calls, but module initialisation reaches for them on assignment.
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

describe('rebindSceneMeshes re-targets the render root onto the live scene', () => {
  it('creates meshes synced after the rebind inside the LIVE tree, never the detached boot root', () => {
    // Boot condition: the renderer's render root is the (future) detached group.
    const oldScene = new THREE.Scene();
    const oldRoot = new THREE.Group();
    oldRoot.name = 'entityRoot';
    oldScene.add(oldRoot);
    const renderer = makeRendererWithBootRoot(oldScene, oldRoot);

    // Pre-toggle world: entity A materializes into the boot root.
    renderer.syncEntity(makeBoxEntity('A', 0x996633));
    const meshA = renderer.getMeshForEntity('A');
    expect(meshA).toBeDefined();
    expect(isInSubtree(meshA as THREE.Object3D, oldRoot)).toBe(true);

    // First P cycle: a new scene root mounts a CLONE that still carries the
    // `entityRoot` name; the boot root is now detached garbage.
    const newScene = new THREE.Scene();
    const mountedRoot = new THREE.Group();
    mountedRoot.name = 'entityRoot';
    newScene.add(mountedRoot);

    renderer.rebindSceneMeshes(newScene);

    // The pre-toggle binding to the detached object is gone: next sync rebuilds
    // under the live root rather than updating an invisible copy.
    expect(renderer.getMeshForEntity('A')).toBeUndefined();

    // The user-visible bug: placing after the first cycle must be VISIBLE.
    renderer.syncEntity(makeBoxEntity('B', 0x3366cc));
    const meshB = renderer.getMeshForEntity('B');
    expect(meshB).toBeDefined();
    expect(isInSubtree(meshB as THREE.Object3D, mountedRoot)).toBe(true);
    expect(mountedRoot.getObjectByName('entity_B')).toBe(meshB as THREE.Object3D);
    // And the detached boot root gained nothing.
    expect(oldRoot.getObjectByName('entity_B')).toBeUndefined();
    expect(oldRoot.children.length).toBe(1); // still only entity_A's mesh
  });

  it('binds an existing live mesh in place — updates hit the object the viewport renders', () => {
    const oldScene = new THREE.Scene();
    const oldRoot = new THREE.Group();
    oldRoot.name = 'entityRoot';
    oldScene.add(oldRoot);
    const renderer = makeRendererWithBootRoot(oldScene, oldRoot);

    // Mounted world: the clone of entity A lives in the new scene's root.
    const newScene = new THREE.Scene();
    const mountedRoot = new THREE.Group();
    mountedRoot.name = 'entityRoot';
    newScene.add(mountedRoot);
    const liveBody = new THREE.Group();
    liveBody.name = 'entity_A';
    mountedRoot.add(liveBody);

    renderer.rebindSceneMeshes(newScene);

    // The live body is bound by name (this is what rebindSceneMeshes is FOR).
    expect(renderer.getMeshForEntity('A')).toBe(liveBody);

    // A runtime update lands on the object the viewport renders — the
    // pre-fix behaviour mutated a detached copy instead and read as a no-op.
    renderer.setEntityVisibility('A', false);
    expect(liveBody.visible).toBe(false);
    // And nothing appeared under the detached boot root.
    expect(oldRoot.getObjectByName('entity_A')).toBeUndefined();
  });

  it('createMesh removal after a rebind removes from the live tree, not the ghost root', () => {
    const oldScene = new THREE.Scene();
    const oldRoot = new THREE.Group();
    oldRoot.name = 'entityRoot';
    oldScene.add(oldRoot);
    const renderer = makeRendererWithBootRoot(oldScene, oldRoot);

    const newScene = new THREE.Scene();
    const mountedRoot = new THREE.Group();
    mountedRoot.name = 'entityRoot';
    newScene.add(mountedRoot);
    const liveBody = new THREE.Group();
    liveBody.name = 'entity_A';
    mountedRoot.add(liveBody);
    renderer.rebindSceneMeshes(newScene);

    // A re-sync (same as the deserialize path on the next buffer apply) rebuilds
    // the body under the LIVE root; none of it may land on the ghost root.
    renderer.syncEntity(makeBoxEntity('A', 0x44aadd));
    const rebuilt = renderer.getMeshForEntity('A');
    expect(rebuilt).toBeDefined();
    expect((rebuilt as THREE.Object3D).name).toBe('entity_A');
    expect(isInSubtree(rebuilt as THREE.Object3D, mountedRoot)).toBe(true);
    expect(oldRoot.children.length).toBe(0);
  });
});

describe('resolveEntityRoot picks the owned node, or the scene itself as fallback', () => {
  it('returns the named entityRoot group wherever it lives in the scene', () => {
    const scene = new THREE.Scene();
    const container = new THREE.Group();
    scene.add(container);
    const root = new THREE.Group();
    root.name = 'entityRoot';
    container.add(root);

    expect(resolveEntityRoot(scene)).toBe(root);
  });

  it('falls back to the given root when no group carries the name', () => {
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)));

    expect(resolveEntityRoot(scene)).toBe(scene);
  });
});

describe('the scene-root funnel (EngineRuntimeApi.setSceneRoot)', () => {
  it('mounts the root and fails open when no renderer is registered yet', async () => {
    // Every production scene-root swap goes through this funnel, and the funnel
    // owns the invariant that the render root is never left stale. At boot and
    // in unbound contexts (this suite) no renderer is registered — the belt
    // must be a no-op then, never a crash, and the mount must still complete.
    // Scene creation lives behind the full boot, so the module singleton is
    // seeded here through its owner (`2-systems/render/Scene`), which is the
    // exact variable the funnel reads.
    const { initScene } = await import('@engine/2-systems/render/Scene');
    const api = await import('@engine/4-runtime/runtime/foundation/EngineRuntimeApi');

    const scene = initScene(); // (re)binds the module scene singleton for this process

    const root = new THREE.Group();
    // Mirror the production shape: the captured scene root is a WRAPPER whose
    // children are the mounted groups (snapshotSceneRoot wraps the scene's
    // children into a fresh group; replaceSceneRoot mounts those children as
    // clones).
    const entityRoot = new THREE.Group();
    entityRoot.name = 'entityRoot';
    entityRoot.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)));
    root.add(entityRoot);

    expect(() => api.setSceneRoot(root)).not.toThrow();
    expect(api.getEngineScene()).toBe(scene);
    const mounted = scene.getObjectByName('entityRoot');
    expect(mounted).toBeDefined();
    expect(mounted).not.toBe(entityRoot); // it is a clone, per the snapshot contract
    expect(mounted!.children.some((child) => child instanceof THREE.Mesh)).toBe(true);
  });
});
