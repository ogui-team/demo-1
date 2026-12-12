import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  clearGltfModelCache,
  cloneModelInstance,
  createGltfErrorProxy,
  ensureGeometryBounds,
  normalizeToFeet,
} from '../../../client/src/2-systems/gameplay/systems/assets/GltfModelCache';
import { editorAssetCatalog } from '../../../client/src/4-runtime/editor/assets/EditorAssetCatalog';

function offsetModel(): THREE.Group {
  // A 2x4x2 box whose centre sits at (5, 3, -2): bottom is y=1, XZ off-origin.
  const geometry = new THREE.BoxGeometry(2, 4, 2);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  mesh.position.set(5, 3, -2);
  const root = new THREE.Group();
  root.name = 'offset_model';
  root.add(mesh);
  return root;
}

describe('EditorAssetPipeline — bottom-center normalization', () => {
  it('lands the model flush on y=0 with XZ centred on the origin', () => {
    const { model, normalized, bounds } = normalizeToFeet(offsetModel());
    expect(normalized).toBe(true);
    expect(bounds.min.y).toBeCloseTo(0, 5);
    expect(bounds.center.x).toBeCloseTo(0, 5);
    expect(bounds.center.z).toBeCloseTo(0, 5);
    expect(bounds.size).toEqual({ x: 2, y: 4, z: 2 });

    model.updateWorldMatrix(true, true);
    const world = new THREE.Box3().setFromObject(model);
    expect(world.min.y).toBeCloseTo(0, 5);
    const centre = world.getCenter(new THREE.Vector3());
    expect(centre.x).toBeCloseTo(0, 5);
    expect(centre.z).toBeCloseTo(0, 5);
  });

  it('forces geometry bounding box/sphere so culling sees the model', () => {
    const root = offsetModel();
    const mesh = root.children[0] as THREE.Mesh;
    mesh.geometry.boundingBox = null;
    mesh.geometry.boundingSphere = null;
    ensureGeometryBounds(root);
    expect(mesh.geometry.boundingBox).not.toBeNull();
    expect(mesh.geometry.boundingSphere).not.toBeNull();
  });
});

describe('EditorAssetPipeline — clone independence', () => {
  it('moving instance #2 never moves #1, #3, or the template', () => {
    const template = offsetModel();
    const a = cloneModelInstance(template);
    const b = cloneModelInstance(template);
    const c = cloneModelInstance(template);
    expect(a).not.toBe(b);
    expect(b).not.toBe(c);

    b.position.set(99, 0, 99);
    b.scale.setScalar(3);
    expect(a.position.toArray()).toEqual([0, 0, 0]);
    expect(c.position.toArray()).toEqual([0, 0, 0]);
    expect(template.position.toArray()).toEqual([0, 0, 0]);
    expect(a.scale.toArray()).toEqual([1, 1, 1]);
  });

  it('skinned clones get their OWN skeleton bones (no shared rig)', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
    geometry.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array([0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), 4));
    geometry.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), 4));
    const boneA = new THREE.Bone();
    boneA.name = 'boneA';
    const boneB = new THREE.Bone();
    boneB.name = 'boneB';
    boneA.add(boneB);
    const skinned = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
    skinned.add(boneA);
    skinned.bind(new THREE.Skeleton([boneA, boneB]));

    const clone = cloneModelInstance(skinned) as THREE.SkinnedMesh;
    expect(clone).not.toBe(skinned);
    expect(clone.skeleton).toBeDefined();
    // Plain Object3D.clone() would share these bone objects with the template.
    expect(clone.skeleton!.bones[0]).not.toBe(skinned.skeleton!.bones[0]);
    expect(clone.skeleton!.bones[1]).not.toBe(skinned.skeleton!.bones[1]);
  });
});

describe('EditorAssetPipeline — error proxy & catalog fallback', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearGltfModelCache();
    globalThis.fetch = vi.fn(async () => new Response('missing', { status: 404 })) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearGltfModelCache();
    vi.restoreAllMocks();
  });

  it('error proxy is a visible 1x1x1 magenta cube sitting on y=0', () => {
    const proxy = createGltfErrorProxy('nope_key');
    expect(proxy.userData.isErrorProxy).toBe(true);
    expect(proxy.userData.assetKey).toBe('nope_key');
    proxy.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(proxy);
    box.getSize(new THREE.Vector3()).toArray().forEach((v) => expect(v).toBeCloseTo(1, 5));
    expect(box.min.y).toBeCloseTo(0, 5);
  });

  it('catalog returns DISTINCT roots per call for a missing asset; hiding #2 spares #1/#3', () => {
    const one = editorAssetCatalog.instantiate('definitely_missing_key_xyz');
    const two = editorAssetCatalog.instantiate('definitely_missing_key_xyz');
    const three = editorAssetCatalog.instantiate('definitely_missing_key_xyz');
    expect(one).not.toBe(two);
    expect(two).not.toBe(three);
    expect(one.userData.isErrorProxy).toBe(true);

    two.visible = false;
    two.position.set(50, 0, 50);
    expect(one.visible).toBe(true);
    expect(three.visible).toBe(true);
    expect(one.position.toArray()).toEqual([0, 0, 0]);
    expect(three.position.toArray()).toEqual([0, 0, 0]);
  });
});
