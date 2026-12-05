/**
 * `CullingSystem` must not hide what the editor placed, and must judge a body by
 * a sphere that actually contains it.
 *
 * WHY THIS TEST EXISTS
 * --------------------
 * Two defects, one symptom ("models I drag into the scene go invisible when I
 * click them / deselect and reselect"):
 *
 * 1. The editor-placed exemption was DEAD. `CullingSystem` skips an entry whose
 *    `userData.editorPlacement` is set, but that flag exists only as an ECS
 *    component — nothing ever copied it onto the mesh, so every placed model
 *    stayed cullable and commit 8c203c9a ("never cull editor-placed entities")
 *    never took effect.
 *
 * 2. The per-frame centre was `setFromMatrixPosition(object.matrixWorld)` — the
 *    object's ORIGIN — while the radius stayed the children-derived one. A
 *    composite prefab whose parts sit away from its origin therefore got a
 *    sphere that does not contain it, and the frustum test failed at some camera
 *    angles. Anything that re-registered the entry (a selection refresh)
 *    recomputed the sphere correctly and the model reappeared, which is why it
 *    read as click-dependent.
 *
 * WHAT THIS LOCKS
 * ---------------
 * The exemption fires for a placed body that is behind the camera AND beyond its
 * distance limit; a body whose parts are offset from its origin is judged by the
 * moved children-derived centre, not by its origin; and an ordinary entity is
 * still culled, so the exemption is not a blanket disable.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import { CullingSystem } from '@engine/2-systems/gameplay/systems/rendering/CullingSystem';
import { EntityRenderer } from '@engine/render/EntityRenderer';
import { mountEngineGlobalProxy } from '@engine/0-foundation/foundation/EngineGlobals';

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

/** A box entity; `editorPlaced` decides whether it carries the ECS component. */
function makeBoxEntity(id: string, editorPlaced: boolean): any {
  const renderData = { meshType: 'box', color: 0x996633, roughness: 0.6, metalness: 0.1 };
  return {
    id,
    type: 'EditorObject_Cube',
    getComponent: (name: string) => {
      if (name === 'render') return { name, data: renderData };
      if (name === 'editorPlacement' && editorPlaced) return { name, data: { serialize: true } };
      return undefined;
    },
    hasComponent: (name: string) => name === 'render' || (name === 'editorPlacement' && editorPlaced),
    getTransform: () => ({ position: { x: 1, y: 0, z: 2 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }),
    getPosition: () => ({ x: 1, y: 0, z: 2 }),
    getRotation: () => ({ x: 0, y: 0, z: 0 }),
    getScale: () => ({ x: 1, y: 1, z: 1 }),
  };
}

function makeSystem(): { culling: CullingSystem; camera: THREE.PerspectiveCamera; scene: THREE.Scene } {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
  camera.position.set(0, 0, 0);
  camera.lookAt(0, 0, -1);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return { culling: new CullingSystem(camera, scene, 0), camera, scene };
}

/** A body 40 m BEHIND the camera and past any sane distance limit. */
function behindCamera(): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial());
  mesh.position.set(0, 0, 40);
  mesh.userData.cullMaxDistance = 10;
  return mesh;
}

describe('CullingSystem — editor-placed bodies and offset pivots', () => {
  beforeEach(() => {
    // Without the proxy `Engine.time.now()` inside `update` reads null and the
    // pass throws rather than measuring anything.
    mountEngineGlobalProxy();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stamps the ECS editorPlacement component onto the mesh the cull pass reads', () => {
    const scene = new THREE.Scene();
    const root = new THREE.Group();
    root.name = 'entityRoot';
    scene.add(root);
    const renderer = new EntityRenderer(makeEntityManager() as any, scene, root, false);

    renderer.syncEntity(makeBoxEntity('placed', true));
    renderer.syncEntity(makeBoxEntity('plain', false));

    expect(scene.getObjectByName('entity_placed')?.userData.editorPlacement).toBe(true);
    expect(scene.getObjectByName('entity_plain')?.userData.editorPlacement).toBe(false);
  });

  it('never culls a body the editor placed, even behind the camera', () => {
    const { culling } = makeSystem();
    const placed = behindCamera();
    placed.userData.editorPlacement = true;
    culling.registerForCulling(placed, 'placed');

    culling.update(0.016);

    expect(placed.visible).toBe(true);
  });

  it('still culls an ordinary entity behind the camera', () => {
    const { culling } = makeSystem();
    const entity = behindCamera();
    culling.registerForCulling(entity, 'entity');

    culling.update(0.016);

    expect(entity.visible).toBe(false);
  });

  it('judges an offset-pivot body by its parts, not by its origin', () => {
    const { culling } = makeSystem();
    // Origin BEHIND the camera, the only part 30 m in FRONT of it. The origin is
    // outside the frustum; the body is inside it.
    const group = new THREE.Group();
    group.position.set(0, 0, 5);
    const part = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial());
    part.position.set(0, 0, -35);
    group.add(part);
    group.userData.cullMaxDistance = 100;
    culling.registerForCulling(group, 'offset');

    culling.update(0.016);

    expect(group.visible).toBe(true);
  });

  it('carries the registered centre through a move instead of collapsing to the origin', () => {
    const { culling } = makeSystem();
    const group = new THREE.Group();
    const part = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial());
    part.position.set(0, 0, -30);
    group.add(part);
    group.userData.cullMaxDistance = 100;
    culling.registerForCulling(group, 'moved');

    // The gizmo drags the body 20 m further away; the part is still in front.
    group.position.set(0, 0, -20);
    culling.update(0.016);

    expect(group.visible).toBe(true);
    const entry = (culling as unknown as { cullEntries: Map<string, { boundingSphere: THREE.Sphere }> })
      .cullEntries.get('moved');
    expect(entry?.boundingSphere.center.z).toBeCloseTo(-50, 1);
  });
});