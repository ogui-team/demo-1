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

  it('rotated terrain plane: heights write the LOCAL Z axis (world up), not layout Y', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const tool = new TerrainPenTool({ scene, camera, enabled: true });
    // Editor/arena ground shape: PlaneGeometry in XY, mesh rotated -90degX,
    // heights displaced into local Z. Writing Y here scrambling the plane
    // layout was the "sculpt rebuilds flat / ground never changes" bug.
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(10, 10, 4, 4));
    mesh.rotation.x = -Math.PI / 2;
    scene.add(mesh);
    mesh.updateWorldMatrix(true, true);

    const toolPrivate = tool as never as {
      getHeightAxis(m: THREE.Mesh): string;
      snapshotHeights(m: THREE.Mesh): number[];
    };
    expect(toolPrivate.getHeightAxis(mesh)).toBe('z');

    const count = mesh.geometry.attributes.position.count;
    tool.applyHeightData(mesh, new Array<number>(count).fill(1.5));
    const position = mesh.geometry.attributes.position as THREE.BufferAttribute;
    expect(position.getZ(0)).toBeCloseTo(1.5);
    // Layout axis untouched.
    expect(position.getY(0)).toBeCloseTo(5);
    // Snapshot round-trips the same axis values (stroke undo path).
    expect(toolPrivate.snapshotHeights(mesh).every((v) => Math.abs(v - 1.5) < 1e-6)).toBe(true);

    tool.deactivate(scene);
  });
});
