import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { applyVertexAOToGroup } from '@engine/2-systems/render/VertexAO';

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
