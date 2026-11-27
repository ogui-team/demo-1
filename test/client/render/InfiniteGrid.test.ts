// @vitest-environment happy-dom
//
// Milestone 2 — infinite procedural grid: one camera-following plane, dual-level
// AA grid, distance fade. Verifies the mesh/uniform contract, camera-follow snap,
// visibility, and that dispose releases the GPU resources it owns.

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { InfiniteGrid } from '@engine/2-systems/render/InfiniteGrid';

describe('InfiniteGrid', () => {
  it('builds a single mesh with a shader material and the expected uniforms', () => {
    const grid = new InfiniteGrid({ minorSpacing: 1, majorSpacing: 5, fadeDistance: 300 });
    expect(grid.mesh).toBeInstanceOf(THREE.Mesh);
    expect(grid.mesh.material).toBeInstanceOf(THREE.ShaderMaterial);
    const uniforms = (grid.mesh.material as THREE.ShaderMaterial).uniforms;
    expect(uniforms.uMinor.value).toBe(1);
    expect(uniforms.uMajor.value).toBe(5);
    expect(uniforms.uFade.value).toBe(300);
    grid.dispose();
  });

  it('follows the camera on XZ, snapped to the minor spacing', () => {
    const grid = new InfiniteGrid({ minorSpacing: 1 });
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    camera.position.set(10.4, 5, -3.6);
    grid.update(camera);

    // Snapped to the nearest whole unit; Y stays on the ground plane.
    expect(grid.mesh.position.x).toBe(10);
    expect(grid.mesh.position.z).toBe(-4);
    expect(grid.mesh.position.y).toBe(0);
    const camUniform = (grid.mesh.material as THREE.ShaderMaterial).uniforms.uCameraPos.value as THREE.Vector3;
    expect(camUniform.x).toBeCloseTo(10.4, 5);
    grid.dispose();
  });

  it('dispose releases the geometry and material it owns', () => {
    const grid = new InfiniteGrid();
    const geomSpy = vi.spyOn(grid.mesh.geometry, 'dispose');
    const matSpy = vi.spyOn(grid.mesh.material as THREE.Material, 'dispose');
    grid.dispose();
    expect(geomSpy).toHaveBeenCalledTimes(1);
    expect(matSpy).toHaveBeenCalledTimes(1);
  });
});