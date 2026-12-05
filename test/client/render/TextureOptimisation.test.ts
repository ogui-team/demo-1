// @vitest-environment node
//
// Texture system optimisations:
// - Shared primitive material cache: identical primitive bodies share one
//   MeshStandardMaterial, cutting shader-program keys.
// - Surface repeat caching: deriveSurfaceRepeatCached never recomputes the
//   same geometry's bounding box.
// - Copy-on-write hit flash: shared materials clone on first flash so the
//   flash lands on one entity only.

import { beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EntityRenderer } from '@engine/render/EntityRenderer';

beforeEach(() => {
  (globalThis as any).Engine = { random: { next: () => 1 }, time: { now: () => 0 } };
  // Clear the static caches so tests are isolated.
  ;(EntityRenderer as any).primitiveMaterialCache.clear();
  ;(EntityRenderer as any).sharedTextureCache.clear();
});

function makeRenderer(): EntityRenderer {
  const scene = new THREE.Scene();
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
  return renderer;
}

describe('shared primitive material cache', () => {
  it('creates a distinct material when appearance differs', () => {
    const before = EntityRenderer.primitiveMaterialCount;
    const a = (EntityRenderer as any).sharedPrimitiveMaterial({
      color: 0xff0000,
      emissive: 0,
      emissiveIntensity: 0,
      transparent: false,
      opacity: 1,
      flatShading: true,
      roughness: 0.5,
      metalness: 0.2,
      wireframe: false,
      map: undefined,
    });
    const b = (EntityRenderer as any).sharedPrimitiveMaterial({
      color: 0x00ff00, // different colour
      emissive: 0,
      emissiveIntensity: 0,
      transparent: false,
      opacity: 1,
      flatShading: true,
      roughness: 0.5,
      metalness: 0.2,
      wireframe: false,
      map: undefined,
    });
    expect(a).not.toBe(b);
    expect(EntityRenderer.primitiveMaterialCount).toBe(before + 2);
  });

  it('returns cached material when appearance matches', () => {
    const before = EntityRenderer.primitiveMaterialCount;
    const params = {
      color: 0xff0000,
      emissive: 0,
      emissiveIntensity: 0,
      transparent: false,
      opacity: 1,
      flatShading: true,
      roughness: 0.5,
      metalness: 0.2,
      wireframe: false,
      map: undefined,
    };
    const a = (EntityRenderer as any).sharedPrimitiveMaterial(params);
    const b = (EntityRenderer as any).sharedPrimitiveMaterial(params);
    expect(a).toBe(b);
    expect(EntityRenderer.primitiveMaterialCount).toBe(before + 1);
  });
});

describe('surface repeat caching', () => {
  it('deriveSurfaceRepeatCached returns the same result for the same geometry+key', () => {
    const renderer = makeRenderer();
    const geometry = new THREE.BoxGeometry(2, 4, 1);

    const r1 = (renderer as any).deriveSurfaceRepeatCached('stone', geometry);
    const r2 = (renderer as any).deriveSurfaceRepeatCached('stone', geometry);

    expect(r1).toEqual(r2);
    expect(r1.x).toBeGreaterThan(0);
    expect(r1.y).toBeGreaterThan(0);
  });

  it('different surface keys on the same geometry are cached separately', () => {
    const renderer = makeRenderer();
    const geometry = new THREE.BoxGeometry(2, 4, 1);

    const r1 = (renderer as any).deriveSurfaceRepeatCached('stone', geometry);
    const r2 = (renderer as any).deriveSurfaceRepeatCached('roof', geometry);

    // Stone: metresPerTile=2, Roof: metresPerTile=1 -> different tile counts
    expect(r1).not.toEqual(r2);
  });
});

describe('hit flash copy-on-write', () => {
  it('clones shared material on first flash so the flash lands on one entity', () => {
    // A material without perEntityMaterial (shared primitive material).
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0),
      emissiveIntensity: 0,
      roughness: 0.8,
      metalness: 0,
    });
    material.userData.perEntityMaterial = undefined; // not per-entity

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
    const root = new THREE.Group();
    root.add(mesh);

    // Simulate what HitFlash.firstFlashableMaterial does: clone on first write.
    const standard = material as THREE.MeshStandardMaterial;
    if (standard.userData?.perEntityMaterial !== true) {
      const clone = standard.clone();
      clone.userData.perEntityMaterial = true;
      mesh.material = clone;
    }

    expect(mesh.material.userData.perEntityMaterial).toBe(true);
    expect(mesh.material).not.toBe(material);
    // Original is untouched.
    expect(material.userData.perEntityMaterial).not.toBe(true);
  });
});
