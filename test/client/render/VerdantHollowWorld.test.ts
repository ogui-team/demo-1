// The forest world, built and inspected headlessly.
//
// This is the suite that proves the hollow is a POPULATION and not a promise:
// the instance counts really are the config, a load change really does dispose
// the previous population, and a given seed really does produce the same forest
// twice. None of that needs a WebGL context — `InstancedMesh` is a scene-graph
// object — which is why it runs in the default node environment.

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  DEFAULT_VERDANT_LOAD,
  MAX_VERDANT_LOAD,
  VERDANT_FLOATING_ROCK_COUNT,
  VERDANT_RUNGS,
  estimateVerdantTriangles,
  verdantInstanceCount,
} from '../../../client/src/2-systems/render/cinematic/verdant/VerdantHollowConfig';
import {
  buildVerdantHollowWorld,
  VERDANT_FLOOR_SEGMENTS,
} from '../../../client/src/2-systems/render/cinematic/verdant/VerdantHollowWorld';

const LIGHT_LOAD = {
  trees: 12,
  leaves: 240,
  ferns: 120,
  mushrooms: 8,
  rocks: 12,
  flowers: 20,
  birds: 6,
  insects: 4,
  fireflies: 30,
  shafts: 3,
  fallingLeaves: 20,
};

function countOf(root: THREE.Object3D, name: string): number {
  const object = root.getObjectByName(name);
  expect(object, `${name} should exist`).toBeDefined();
  return object instanceof THREE.InstancedMesh ? object.count : -1;
}

describe('VerdantHollowWorld', () => {
  it('builds every population at the requested counts', () => {
    const world = buildVerdantHollowWorld({ load: LIGHT_LOAD });

    expect(countOf(world.group, 'verdant-trunks')).toBe(LIGHT_LOAD.trees);
    expect(countOf(world.group, 'verdant-leaves')).toBe(LIGHT_LOAD.leaves);
    expect(countOf(world.group, 'verdant-ferns')).toBe(LIGHT_LOAD.ferns);
    expect(countOf(world.group, 'verdant-mushroom-stems')).toBe(LIGHT_LOAD.mushrooms);
    expect(countOf(world.group, 'verdant-mushroom-caps')).toBe(LIGHT_LOAD.mushrooms);
    expect(countOf(world.group, 'verdant-rocks')).toBe(LIGHT_LOAD.rocks);
    expect(countOf(world.group, 'verdant-flowers')).toBe(LIGHT_LOAD.flowers);
    expect(countOf(world.group, 'verdant-birds')).toBe(LIGHT_LOAD.birds);
    expect(countOf(world.group, 'verdant-insects')).toBe(LIGHT_LOAD.insects);
    expect(world.group.getObjectByName('verdant-wisps')).toBeInstanceOf(THREE.Points);
    expect(countOf(world.group, 'verdant-floating-rocks')).toBe(VERDANT_FLOATING_ROCK_COUNT);
    expect(countOf(world.group, 'verdant-falling-leaves')).toBe(LIGHT_LOAD.fallingLeaves);

    const shafts = world.group.getObjectByName('verdant-light-shafts');
    expect(shafts).toBeInstanceOf(THREE.Group);
    expect(shafts?.children.length).toBe(LIGHT_LOAD.shafts * 2);

    const fireflies = world.group.getObjectByName('verdant-fireflies');
    expect(fireflies).toBeInstanceOf(THREE.Points);
    expect((fireflies as THREE.Points).geometry.getAttribute('position').count).toBe(LIGHT_LOAD.fireflies);

    const stats = world.stats();
    expect(stats.instances).toBe(verdantInstanceCount(LIGHT_LOAD));
    expect(stats.load.trees).toBe(LIGHT_LOAD.trees);
    expect(stats.triangles).toBeGreaterThan(0);
    expect(stats.drawCalls).toBeGreaterThan(1);
  });

  it('is deterministic for a given seed and load', () => {
    const a = buildVerdantHollowWorld({ load: LIGHT_LOAD });
    const b = buildVerdantHollowWorld({ load: LIGHT_LOAD });

    const trunkA = a.group.getObjectByName('verdant-trunks') as THREE.InstancedMesh;
    const trunkB = b.group.getObjectByName('verdant-trunks') as THREE.InstancedMesh;
    expect(Array.from(trunkA.instanceMatrix.array.slice(0, 32))).toEqual(
      Array.from(trunkB.instanceMatrix.array.slice(0, 32)),
    );

    const leafA = a.group.getObjectByName('verdant-leaves') as THREE.InstancedMesh;
    const leafB = b.group.getObjectByName('verdant-leaves') as THREE.InstancedMesh;
    expect(Array.from(leafA.instanceMatrix.array.slice(0, 32))).toEqual(
      Array.from(leafB.instanceMatrix.array.slice(0, 32)),
    );

    a.dispose();
    b.dispose();
  });

  it('rebuilds the population on setLoad and removes the previous one', () => {
    const world = buildVerdantHollowWorld({ load: LIGHT_LOAD });
    const previous = world.group.getObjectByName('verdant-trunks') as THREE.InstancedMesh;

    const applied = world.setLoad({ trees: 3, leaves: 9, ferns: 4, mushrooms: 1, rocks: 2, flowers: 3, fireflies: 2, shafts: 1, fallingLeaves: 2 });

    expect(applied.trees).toBe(3);
    expect(previous.parent).toBeNull();
    expect(countOf(world.group, 'verdant-trunks')).toBe(3);
    expect(countOf(world.group, 'verdant-leaves')).toBe(9);
    expect(countOf(world.group, 'verdant-rocks')).toBe(2);
    expect(countOf(world.group, 'verdant-flowers')).toBe(3);
    expect(world.stats().instances).toBe(verdantInstanceCount(applied));

    world.dispose();
  });

  it('clamps a hostile load into the supported range', () => {
    const world = buildVerdantHollowWorld({
      load: {
        trees: -10,
        leaves: Number.MAX_SAFE_INTEGER,
        ferns: Number.NaN,
        mushrooms: 2.9,
        fireflies: 5,
        shafts: 0,
        fallingLeaves: 1,
      },
    });
    const load = world.getLoad();
    expect(load.trees).toBe(0);
    expect(load.leaves).toBe(MAX_VERDANT_LOAD.leaves);
    expect(load.ferns).toBe(0);
    expect(load.mushrooms).toBe(2);
    world.dispose();
  });

  it('drops an empty population entirely rather than allocating a zero-length buffer', () => {
    const world = buildVerdantHollowWorld({ load: { ...LIGHT_LOAD, trees: 0, leaves: 0 } });
    expect(world.group.getObjectByName('verdant-trunks')).toBeUndefined();
    expect(world.group.getObjectByName('verdant-leaves')).toBeUndefined();
    expect(world.stats().drawCalls).toBe(24);
    world.dispose();
  });

  it('keeps the camera above the terrain and animates the falling leaves', () => {
    const world = buildVerdantHollowWorld({ load: LIGHT_LOAD });
    for (let i = 0; i < 200; i += 1) {
      const x = (i * 37) % 300 - 150;
      const z = (i * 53) % 300 - 150;
      expect(Number.isFinite(world.heightAt(x, z))).toBe(true);
      expect(Math.abs(world.heightAt(x, z))).toBeLessThan(10);
    }

    const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 100);
    camera.position.set(4, 3, -6);
    const mesh = world.group.getObjectByName('verdant-falling-leaves') as THREE.InstancedMesh;
    const before = Array.from(mesh.instanceMatrix.array.slice(0, 32));

    world.update(2.5, 0.5, camera);

    expect(Array.from(mesh.instanceMatrix.array.slice(0, 32))).not.toEqual(before);
    const fireflies = world.group.getObjectByName('verdant-fireflies') as THREE.Points;
    expect(fireflies.position.x).toBe(camera.position.x);
    expect(fireflies.position.z).toBe(camera.position.z);
    world.dispose();
  });

  it('re-bases the whole forest when the floating origin moves', () => {
    const world = buildVerdantHollowWorld({ load: LIGHT_LOAD });
    world.applyRenderOrigin({ x: 256, y: 0, z: -128 });
    expect(world.group.position.x).toBe(-256);
    expect(world.group.position.z).toBe(128);
    world.applyRenderOrigin(null);
    expect(world.group.position.lengthSq()).toBe(0);
    world.dispose();
  });

  it('disposes every geometry and material it owns', () => {
    const world = buildVerdantHollowWorld({ load: LIGHT_LOAD });
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    world.group.traverse((object) => {
      const renderable = object as THREE.Mesh;
      if (renderable.geometry) geometries.add(renderable.geometry);
      if (renderable.material) {
        const list = Array.isArray(renderable.material) ? renderable.material : [renderable.material];
        for (const material of list) materials.add(material);
      }
    });

    const spies = [
      ...Array.from(geometries).map((item) => vi.spyOn(item, 'dispose')),
      ...Array.from(materials).map((item) => vi.spyOn(item, 'dispose')),
    ];
    expect(spies.length).toBeGreaterThan(0);

    world.dispose();

    for (const spy of spies) {
      expect(spy).toHaveBeenCalled();
    }
    expect(world.group.children.length).toBe(0);
    // Idempotent: a second teardown must not throw on already-disposed resources.
    expect(() => world.dispose()).not.toThrow();
  });

  it('ships a default load that matches a real rung', () => {
    const shipped = VERDANT_RUNGS.find((rung) => rung.shipped);
    expect(shipped).toBeDefined();
    expect(DEFAULT_VERDANT_LOAD).toEqual(shipped?.config);
    expect(estimateVerdantTriangles(DEFAULT_VERDANT_LOAD)).toBeGreaterThan(estimateVerdantTriangles(VERDANT_RUNGS[0].config));
  });

  it('uses the expected terrain tessellation', () => {
    const world = buildVerdantHollowWorld({ load: LIGHT_LOAD });
    const terrain = world.group.getObjectByName('verdant-terrain') as THREE.Mesh;
    const position = terrain.geometry.getAttribute('position');
    // (segments + 1)² vertices for a PlaneGeometry.
    expect(position.count).toBe((VERDANT_FLOOR_SEGMENTS + 1) * (VERDANT_FLOOR_SEGMENTS + 1));
    world.dispose();
  });
});