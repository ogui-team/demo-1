// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { TerrainPenTool } from '../../../client/src/4-runtime/editor/tools/TerrainPenTool';
import { TerrainHeightProvider } from '../../../client/src/0-foundation/foundation/TerrainHeightProvider';

describe('TerrainPenTool.applyHeightData (stroke undo/redo write-back)', () => {
  afterEach(() => TerrainHeightProvider.dispose());

  it('writes heights, refreshes normals/bounds, and rebakes the height provider', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const tool = new TerrainPenTool({ scene, camera, enabled: true });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(10, 10, 4, 4));
    mesh.geometry.boundingBox = null;
    mesh.geometry.boundingSphere = null;

    const heights = new Array<number>(mesh.geometry.attributes.position.count).fill(2.5);
    tool.applyHeightData(mesh, heights);

    const position = mesh.geometry.attributes.position as THREE.BufferAttribute;
    expect(position.getY(0)).toBeCloseTo(2.5);
    expect(mesh.geometry.boundingBox).not.toBeNull();
    expect(mesh.geometry.boundingBox!.min.y).toBeCloseTo(2.5);
    expect(mesh.geometry.boundingSphere).not.toBeNull();
    expect(TerrainHeightProvider.hasActiveMesh()).toBe(true);

    // Undo write-back restores the flat field.
    tool.applyHeightData(mesh, new Array<number>(position.count).fill(0));
    expect(position.getY(0)).toBeCloseTo(0);

    tool.deactivate(scene);
  });
});
