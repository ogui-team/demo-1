import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createPlankRiverBridge } from '@engine/assets/props/proceduralRiverBridge';
import {
  createAnvil,
  createWaterBarrel,
  createWoodenFence,
} from '@engine/assets/props/proceduralSmithyProps';

function meshCount(g: THREE.Group): number {
  let n = 0;
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) n += 1;
  });
  return n;
}

function validBounds(g: THREE.Group): boolean {
  const box = new THREE.Box3().setFromObject(g);
  const size = new THREE.Vector3();
  box.getSize(size);
  return size.x > 0 && size.y > 0 && size.z > 0 && isFinite(size.x);
}

describe('procedural props', () => {
  it('builds a plank river bridge as a THREE.Group with valid bounds and meshes', () => {
    const g = createPlankRiverBridge();
    expect(g).toBeInstanceOf(THREE.Group);
    expect(validBounds(g)).toBe(true);
    expect(meshCount(g)).toBeGreaterThan(5);
  });

  it('builds an anvil', () => {
    const g = createAnvil();
    expect(g).toBeInstanceOf(THREE.Group);
    expect(validBounds(g)).toBe(true);
    expect(meshCount(g)).toBeGreaterThan(3);
  });

  it('builds a water barrel', () => {
    const g = createWaterBarrel();
    expect(g).toBeInstanceOf(THREE.Group);
    expect(validBounds(g)).toBe(true);
    expect(meshCount(g)).toBeGreaterThan(3);
  });

  it('builds a wooden fence', () => {
    const g = createWoodenFence();
    expect(g).toBeInstanceOf(THREE.Group);
    expect(validBounds(g)).toBe(true);
    expect(meshCount(g)).toBeGreaterThan(5);
  });

  it('performs no network or file fetches', () => {
    const origFetch = (globalThis as { fetch?: unknown }).fetch;
    let fetchCalls = 0;
    (globalThis as { fetch?: (...a: unknown[]) => Promise<unknown> }).fetch = async () => {
      fetchCalls += 1;
      return {} as unknown;
    };
    try {
      createPlankRiverBridge();
      createAnvil();
      createWaterBarrel();
      createWoodenFence();
      expect(fetchCalls).toBe(0);
    } finally {
      (globalThis as { fetch?: unknown }).fetch = origFetch;
    }
  });
});
