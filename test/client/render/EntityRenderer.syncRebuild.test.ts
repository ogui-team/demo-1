// @vitest-environment happy-dom
/**
 * `syncEntity` must tell "the same body, moved" from "a different body".
 *
 * WHY THIS EXISTS
 * ---------------
 * `syncEntity` used to remove the mesh and rebuild it on every call. That is
 * correct but wasteful: an entity whose position changes every frame disposes
 * and recreates a geometry per call, leaving a trail of GPU allocations behind
 * fast-moving projectiles.
 *
 * The optimisation is to update in place. But `updateMeshForEntity` refreshes
 * the transform, scale, material and visibility ONLY -- it never looks at
 * `meshType`, `geometry.assetKey`, `compositeParts` or `enemyVariant`. So an
 * in-place-only `syncEntity` silently keeps the previous avatar whenever an
 * entity is re-authored while alive: a weapon swap, a prefab change, a mob
 * variant change. No error, no warning, correct data, wrong body -- the
 * recurring shape in AGENTS.md §3.
 *
 * The three cases below are the whole contract. Removing the "same object"
 * branch fails the first (the optimisation is gone); removing the "different
 * object" branch fails the second (a re-authored entity keeps its old mesh).
 * A test that only asserted one of them would pass against one of the two bugs.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EntityRenderer } from '@engine/render/EntityRenderer';
import type { RenderComponentData } from '@engine/render/EntityRendererTypes';

// `EntityRenderer` reaches for the engine's seeded RNG in `update()`, which this
// suite never calls; the global is supplied so module-level reads have a target.
beforeEach(() => {
  (globalThis as any).Engine = { random: { next: () => 1 }, time: { now: () => 0 } };
});

interface FakeEntity {
  id: string;
  type: string;
  data: RenderComponentData | null;
  getComponent: (key: string) => { data: unknown } | undefined;
  hasComponent: (key: string) => boolean;
  getTransform: () => {
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    scale: { x: number; y: number; z: number };
  };
}

function makeEntity(id: string, data: RenderComponentData): FakeEntity {
  const entity: FakeEntity = {
    id,
    type: 'prop',
    data,
    getComponent: (key: string) => (key === 'render' && entity.data ? { data: entity.data } : undefined),
    hasComponent: (key: string) => key === 'render' && entity.data !== null,
    getTransform: () => ({
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    }),
  };
  return entity;
}

function makeRenderer() {
  const scene = new THREE.Scene();
  const renderer = new EntityRenderer(
    { onEntityCreated: () => () => {}, onEntityDestroyed: () => () => {}, onEntityUpdated: () => () => {}, getEntities: () => [] } as any,
    scene,
    undefined,
    false,
  );
  const meshOf = (id: string) => (renderer as any).meshMap.get(id) as THREE.Object3D | undefined;
  return { renderer, scene, meshOf };
}

const BOX: RenderComponentData = { meshType: 'box' };
const SPHERE: RenderComponentData = { meshType: 'sphere' };

describe('EntityRenderer.syncEntity rebuild contract', () => {
  it('keeps the SAME mesh when the render data object is unchanged', () => {
    const { renderer, scene, meshOf } = makeRenderer();
    const entity = makeEntity('e1', BOX);

    renderer.syncEntity(entity as any);
    const first = meshOf('e1');
    expect(first).toBeDefined();

    renderer.syncEntity(entity as any);
    const second = meshOf('e1');

    // Identity, not equality: an update in place must not dispose and replace.
    expect(second).toBe(first);
    // And no orphan left behind in the scene graph.
    const meshCount = scene.children.filter((child) => child.type === 'Mesh').length;
    expect(meshCount).toBe(1);
  });

  it('REBUILDS when the render data object changes, so the body cannot go stale', () => {
    const { renderer, meshOf } = makeRenderer();
    const entity = makeEntity('e2', BOX);

    renderer.syncEntity(entity as any);
    const boxMesh = meshOf('e2');

    // Re-authored while alive: new data object, different body.
    entity.data = SPHERE;
    renderer.syncEntity(entity as any);
    const sphereMesh = meshOf('e2');

    expect(sphereMesh).not.toBe(boxMesh);
    // The assertion that makes this discriminate: the geometry is really the
    // new kind, not just a new object wrapping the old geometry.
    expect((sphereMesh as THREE.Mesh).geometry.type).toBe('SphereGeometry');
  });

  it('drops the mesh and its bookkeeping when the render component is removed', () => {
    const { renderer, meshOf } = makeRenderer();
    const entity = makeEntity('e3', BOX);

    renderer.syncEntity(entity as any);
    expect(meshOf('e3')).toBeDefined();

    entity.data = null;
    renderer.syncEntity(entity as any);

    expect(meshOf('e3')).toBeUndefined();
    expect((renderer as any).meshRenderDataSources.has('e3')).toBe(false);
  });
});
