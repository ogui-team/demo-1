// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

const fakeRenderData: Record<string, unknown> = {};
const fakeEntity = {
  hasComponent: () => true,
  getComponent: () => ({ data: fakeRenderData }),
  touch: vi.fn(),
};

vi.mock('@engine/4-runtime/runtime/foundation/EngineRuntimeApi', () => ({
  getEntityManager: () => ({
    getEntity: (id: string) => (id === 'e1' ? fakeEntity : null),
  }),
}));

import { TexturePaintTool } from '../../../client/src/4-runtime/editor/tools/TexturePaintTool';

describe('TexturePaintTool brushed-paint persistence', () => {
  beforeEach(() => {
    for (const key of Object.keys(fakeRenderData)) delete fakeRenderData[key];
    fakeEntity.touch.mockClear();
    document.body.innerHTML = '';
  });

  function makeToolAndMesh() {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const tool = new TexturePaintTool(scene, camera, () => true);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial());
    mesh.userData.entityId = 'e1';
    return { tool, mesh };
  }

  it('commit writes the canvas PNG data URL onto the render component', () => {
    const { tool, mesh } = makeToolAndMesh();
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    canvas.toDataURL = () => 'data:image/png;base64,AAAA';

    (tool as never as { persistTexturePaint(m: THREE.Mesh, c: HTMLCanvasElement): void })
      .persistTexturePaint(mesh, canvas);

    expect(fakeRenderData.texturePaintDataUrl).toBe('data:image/png;base64,AAAA');
    expect(fakeEntity.touch).toHaveBeenCalled();
  });

  it('stored data URL reads back for restore', () => {
    const { tool, mesh } = makeToolAndMesh();
    fakeRenderData.texturePaintDataUrl = 'data:image/png;base64,BBBB';
    const stored = (tool as never as { getStoredTexturePaintDataUrl(m: THREE.Mesh): string | null })
      .getStoredTexturePaintDataUrl(mesh);
    expect(stored).toBe('data:image/png;base64,BBBB');
  });

  it('meshes without a resolvable render entity persist nothing (and never throw)', () => {
    const { tool } = makeToolAndMesh();
    const orphan = new THREE.Mesh(new THREE.PlaneGeometry(1, 1));
    const canvas = document.createElement('canvas');
    canvas.toDataURL = () => 'data:image/png;base64,CCCC';
    expect(() =>
      (tool as never as { persistTexturePaint(m: THREE.Mesh, c: HTMLCanvasElement): void })
        .persistTexturePaint(orphan, canvas),
    ).not.toThrow();
    expect(fakeRenderData.texturePaintDataUrl).toBeUndefined();
  });
});
