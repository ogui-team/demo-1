import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applyVertexAOToGroup,
  ensureVertexColorAttribute,
  ensureVertexColorsForGroup,
} from '@engine/2-systems/render/VertexAO';

describe('applyVertexAOToGroup', () => {
  it('does not bake object-space ground AO into shared instanced unit geometry', () => {
    const root = new THREE.Group();
    const geometry = new THREE.ConeGeometry(1, 1, 6);
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    const instances = new THREE.InstancedMesh(geometry, material, 2);
    const tall = new THREE.Matrix4().makeScale(1, 14, 1);
    tall.setPosition(0, 7, 0);
    instances.setMatrixAt(0, tall);
    root.add(instances);

    expect(applyVertexAOToGroup(root)).toBe(0);
    expect(geometry.getAttribute('color')).toBeUndefined();

    geometry.dispose();
    material.dispose();
  });

  it('continues baking non-instanced geometry', () => {
    const root = new THREE.Group();
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ vertexColors: true }));
    root.add(mesh);

    expect(applyVertexAOToGroup(root)).toBe(1);
    const colors = geometry.getAttribute('color');
    expect(colors).toBeDefined();
    expect(colors.getY(0)).toBeLessThan(1);

    geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  });
});

describe('ensureVertexColorAttribute', () => {
  it('creates a neutral attribute when the geometry has none and preserves an existing one', () => {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const created = ensureVertexColorAttribute(geometry);
    expect(created).toBeDefined();
    expect(created!.count).toBe(24);
    for (let index = 0; index < created!.count; index += 1) {
      expect(created!.getX(index)).toBe(1);
      expect(created!.getY(index)).toBe(1);
      expect(created!.getZ(index)).toBe(1);
    }

    const existing = new THREE.Float32BufferAttribute(new Float32Array(24 * 3).fill(0.25), 3);
    geometry.setAttribute('color', existing);
    expect(ensureVertexColorAttribute(geometry)).toBe(existing);
    expect(geometry.getAttribute('color')).toBe(existing);

    geometry.dispose();
  });
});

describe('ensureVertexColorsForGroup', () => {
  it('fills both instanced and non-instanced vertex-colored geometry, not plain materials', () => {
    const root = new THREE.Group();
    const instancedGeometry = new THREE.ConeGeometry(1, 1, 6);
    const instancedMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
    root.add(new THREE.InstancedMesh(instancedGeometry, instancedMaterial, 1));

    const meshGeometry = new THREE.BoxGeometry(1, 1, 1);
    const meshMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
    root.add(new THREE.Mesh(meshGeometry, meshMaterial));

    const plainGeometry = new THREE.BoxGeometry(1, 1, 1);
    const plainMaterial = new THREE.MeshLambertMaterial({ vertexColors: false });
    root.add(new THREE.Mesh(plainGeometry, plainMaterial));

    expect(ensureVertexColorsForGroup(root)).toBe(2);
    for (const geometry of [instancedGeometry, meshGeometry]) {
      const color = geometry.getAttribute('color');
      expect(color).toBeDefined();
      // Neutral, not AO-baked: the instanced unit primitive is shared by every
      // instance, so a local-space gradient here would be the wrong shade.
      for (let index = 0; index < color.count; index += 1) {
        expect(color.getX(index)).toBe(1);
        expect(color.getY(index)).toBe(1);
        expect(color.getZ(index)).toBe(1);
      }
    }
    expect(plainGeometry.getAttribute('color')).toBeUndefined();

    instancedGeometry.dispose();
    instancedMaterial.dispose();
    meshGeometry.dispose();
    meshMaterial.dispose();
    plainGeometry.dispose();
    plainMaterial.dispose();
  });

  it('does not overwrite an AO-baked color attribute', () => {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const baked = new THREE.Float32BufferAttribute(new Float32Array(24 * 3).fill(0.5), 3);
    geometry.setAttribute('color', baked);
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    const root = new THREE.Mesh(geometry, material);

    expect(ensureVertexColorsForGroup(root)).toBe(1);
    expect(geometry.getAttribute('color')).toBe(baked);

    geometry.dispose();
    material.dispose();
  });
});
