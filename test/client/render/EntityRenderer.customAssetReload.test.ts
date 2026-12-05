// @vitest-environment happy-dom
/**
 * A prefab whose `.glb` is not loaded yet must be rebuilt when THE CACHE THE
 * RENDERER READS reports it ready.
 *
 * WHY THIS EXISTS
 * ---------------
 * `createBestAvailableInstance` draws from `GltfModelCache`. The pending rebuild
 * for a `custom` entity used to wait on `AssetLoader` instead — a different
 * cache, holding the raw GLTF. `AssetLoader` reporting "ready" says nothing
 * about `GltfModelCache` having an instance, so the rebuild re-created the
 * identical wireframe box, deleted the waiter list, and nothing ever waited on
 * the cache again. The body only appeared on some later, unrelated
 * `syncEntity` — a selection, a drag, an inspector edit — which is why props
 * seemed to "load when I hover over them in the hierarchy" and why some never
 * appeared at all.
 *
 * It also explains why the spawn library thumbnail looked right: the thumbnail
 * resolves through `AssetRegistry`/`AssetLoader`, the cache the broken code
 * populated. The world reads the other one.
 *
 * These cases are mutation-checked against the old implementation: restoring
 * `AssetLoader.loadGLTF` + `onReady` here fails the first two (the rebuild never
 * happens, because `loadGltfModel` is never called).
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

// The loaded body stands in for a `.glb` instance; identity is what is asserted.
let loaded = false;
let loadResolve: (() => void) | null = null;
const loadedBody = new THREE.Mesh(
  new THREE.BoxGeometry(1, 1, 1),
  new THREE.MeshStandardMaterial({ color: 0x00ff00 }),
);
const loadGltfModel = vi.fn(() => new Promise<void>((resolve) => { loadResolve = resolve; }));

vi.mock('@engine/2-systems/gameplay/systems/assets/GltfModelCache', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    loadGltfModel,
    hasLoadedGltfModel: () => loaded,
    createBestAvailableInstance: () => (loaded ? loadedBody.clone(true) : null),
    isAuthoredModelBody: () => loaded,
  };
});

// `vi.mock` is hoisted above the module body, so the renderer is imported
// dynamically once the mock is registered. A top-level `await` is not available
// under this tsconfig's `module` setting, so the import happens in `beforeAll` —
// which still runs before any test body constructs a renderer.
type EntityRendererCtor = typeof import('@engine/render/EntityRenderer').EntityRenderer;
let EntityRenderer: EntityRendererCtor;
beforeAll(async () => {
  ({ EntityRenderer } = await import('@engine/render/EntityRenderer'));
});
type RenderComponentData = import('@engine/render/EntityRendererTypes').RenderComponentData;

beforeEach(() => {
  loaded = false;
  loadResolve = null;
  loadGltfModel.mockClear();
  (globalThis as any).Engine = { random: { next: () => 1 }, time: { now: () => 0 } };
});

function makeEntity(id: string, data: RenderComponentData) {
  const entity: any = {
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
  const entityManager = {
    onEntityCreated: () => () => {},
    onEntityDestroyed: () => () => {},
    onEntityUpdated: () => () => {},
    getEntities: () => [],
    // `onPendingAssetReady` re-fetches the entity by id before rebuilding.
    getEntity: (id: string) => (id === 'e1' ? currentEntity : undefined),
  };
  const renderer = new EntityRenderer(entityManager as any, scene, undefined, false);
  const meshOf = (id: string) => (renderer as any).meshMap.get(id) as THREE.Object3D | undefined;
  return { renderer, scene, meshOf };
}

let currentEntity: ReturnType<typeof makeEntity>;

const CUSTOM: RenderComponentData = { meshType: 'custom', geometry: { assetKey: 'probe_prop' } } as any;

describe('EntityRenderer custom-asset reload contract', () => {
  it('waits on GltfModelCache, then replaces the stand-in with the loaded body', async () => {
    const { renderer, meshOf } = makeRenderer();
    currentEntity = makeEntity('e1', CUSTOM);

    renderer.syncEntity(currentEntity as any);
    const standIn = meshOf('e1');
    expect(standIn).toBeDefined();

    // The reload must have been started through the cache the renderer reads.
    expect(loadGltfModel).toHaveBeenCalledWith('probe_prop');

    // Model arrives: the cache now has it, and the pending load resolves.
    loaded = true;
    loadResolve?.();
    await Promise.resolve();
    await Promise.resolve();

    const rebuilt = meshOf('e1');
    // A NEW object, not the stand-in kept alive — and it is the loaded body.
    expect(rebuilt).not.toBe(standIn);
    expect((rebuilt as THREE.Mesh).material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(((rebuilt as THREE.Mesh).material as THREE.MeshStandardMaterial).color.getHex()).toBe(0x00ff00);
  });

  it('does not consume the waiters when the load produced nothing', async () => {
    const { renderer, meshOf } = makeRenderer();
    currentEntity = makeEntity('e1', CUSTOM);

    renderer.syncEntity(currentEntity as any);
    const standIn = meshOf('e1');

    // The fetch terminated without a model (404 / parse failure).
    loaded = false;
    loadResolve?.();
    await Promise.resolve();
    await Promise.resolve();

    // Nothing was rebuilt over nothing: the stand-in is untouched so a later
    // successful attempt still has an entity to upgrade.
    expect(meshOf('e1')).toBe(standIn);
  });
});
