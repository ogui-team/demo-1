/**
 * A missing `meshRenderDataSources` entry is not a changed body.
 *
 * THE DEFECT THIS GUARDS
 * ----------------------
 * `meshRenderDataSources` records which render-data object the CURRENT mesh was
 * built from. `removeMeshForEntity` clears that record, and the asynchronous
 * model loads (`onPendingAssetReady`, `onPendingAuthoredModel`) build a body
 * WITHOUT going through `syncEntity` — so after a `.glb` finished loading, the
 * entity had a correct mesh and NO record.
 *
 * `syncEntity` read that absence as "the data changed" and rebuilt. The rebuild
 * disposes the geometry it is replacing, so the body that was on screen the
 * frame before is torn down and re-created. Done once per click (the click is
 * the first `syncEntity` after the load), that is the reported "I place a model
 * and it vanishes when I click it". Done on every hover/selection pass, it is
 * also the rebuild thrash behind "the editor is slow with models".
 *
 * HOW IT IS MEASURED
 * ------------------
 * Through the real binding path and the real remove/create pair the async
 * rebuild uses, then the real `syncEntity` a click reaches. The assertion is
 * MESH IDENTITY: the second sync must keep the body the rebuild produced. A
 * rebuild is only correct when the data object actually changed, and the last
 * case pins that so the fix cannot degenerate into "never rebuild".
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EntityRenderer } from '@engine/render/EntityRenderer';

beforeEach(() => {
  (globalThis as any).Engine = { random: { next: () => 1 }, time: { now: () => 0 } };
});

function makeEntityManager() {
  return {
    onEntityCreated: () => () => {},
    onEntityDestroyed: () => () => {},
    onEntityUpdated: () => () => {},
    getEntities: () => [],
  };
}

function makeEntity(id: string, renderData: unknown) {
  return {
    id,
    type: 'EditorObject_Cube',
    getComponent: (name: string) => (name === 'render' ? { name, data: renderData } : undefined),
    hasComponent: (name: string) => name === 'render',
    getTransform: () => ({
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    }),
    getPosition: () => ({ x: 0, y: 0, z: 0 }),
    getRotation: () => ({ x: 0, y: 0, z: 0 }),
    getScale: () => ({ x: 1, y: 1, z: 1 }),
  } as any;
}

function makeRenderer() {
  const scene = new THREE.Scene();
  const root = new THREE.Group();
  root.name = 'entityRoot';
  scene.add(root);
  const renderer = new EntityRenderer(makeEntityManager() as any, scene, root, false);
  return { renderer, scene, root };
}

describe('EntityRenderer render-data bookkeeping across an async rebuild', () => {
  it('keeps the body an async rebuild produced when syncEntity runs afterwards', () => {
    const { renderer, root } = makeRenderer();
    const renderData = { meshType: 'box', color: 0x996633, geometry: { width: 1, height: 1, depth: 1 } };
    const entity = makeEntity('A', renderData);

    renderer.syncEntity(entity);
    const first = renderer.getMeshForEntity('A') as THREE.Object3D;
    expect(first).toBeDefined();

    // Exactly what the async model reload does: remove, then create, inline.
    // The remove clears the render-data record and the create never restores it.
    (renderer as any).removeMeshForEntity(entity);
    (renderer as any).createMeshForEntity(entity);
    const rebuilt = renderer.getMeshForEntity('A') as THREE.Object3D;
    expect(rebuilt).toBeDefined();
    expect(rebuilt).not.toBe(first);

    // The click: the next syncEntity for an unchanged body.
    renderer.syncEntity(entity);

    // The body the rebuild produced is still the body on screen. Before the fix
    // this was a THIRD mesh and `rebuilt` had just been disposed.
    expect(renderer.getMeshForEntity('A')).toBe(rebuilt);
    expect(rebuilt.parent).toBe(root);
    expect(root.getObjectByName('entity_A')).toBe(rebuilt);
  });

  it('does not rebuild on repeated syncs of an unchanged body (no thrash)', () => {
    const { renderer } = makeRenderer();
    const renderData = { meshType: 'box', color: 0x3366cc };
    const entity = makeEntity('B', renderData);

    renderer.syncEntity(entity);
    const body = renderer.getMeshForEntity('B');

    for (let i = 0; i < 50; i += 1) renderer.syncEntity(entity);

    expect(renderer.getMeshForEntity('B')).toBe(body);
  });

  it('still rebuilds when the render data object genuinely changed', () => {
    const { renderer } = makeRenderer();
    const entity = makeEntity('C', { meshType: 'box', color: 0x111111 });
    renderer.syncEntity(entity);
    const before = renderer.getMeshForEntity('C');

    // A re-authored body: a NEW data object, as a weapon swap or variant change
    // produces. This must still rebuild, or the old avatar would stay.
    (entity as any).getComponent = (name: string) =>
      name === 'render' ? { name, data: { meshType: 'sphere', color: 0xabcdef } } : undefined;
    renderer.syncEntity(entity);

    const after = renderer.getMeshForEntity('C');
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
  });
});