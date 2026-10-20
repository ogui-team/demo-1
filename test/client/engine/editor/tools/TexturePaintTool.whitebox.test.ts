// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { TexturePaintTool } from '@engine/4-runtime/editor/tools/TexturePaintTool';

describe('TexturePaintTool whitebox targeting', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.querySelectorAll('canvas[data-engine-canvas="true"]').forEach((canvas) => canvas.remove());
  });

  it('includes whitebox and paintable meshes in the raycast target list', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const whitebox = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshStandardMaterial({ color: 0xffffff }),
    );
    whitebox.name = 'whitebox';
    whitebox.userData.entityType = 'Whitebox';
    whitebox.userData.isWhitebox = true;
    whitebox.userData.paintable = true;
    scene.add(whitebox);
    const tool = new TexturePaintTool(scene, camera, () => true);
    expect((tool as any).paintableMeshes).toContain(whitebox);
    tool.dispose();
  });

  it('assigns the selected palette material without creating an overlay texture', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const whitebox = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0.1 }),
    );
    whitebox.userData.entityId = 'whitebox-1';
    whitebox.userData.isWhitebox = true;
    scene.add(whitebox);
    const tool = new TexturePaintTool(scene, camera, () => true);
    (tool as any).config.paintMode = 'material';
    (tool as any).config.selectedTexture = 'brick';
    (tool as any).applyPaletteMaterial(whitebox);
    const material = whitebox.material as THREE.MeshStandardMaterial;
    expect(material.color.getHexString()).toBe('9b4f3d');
    expect(whitebox.userData.whiteboxTexture).toBe('brick');
    tool.dispose();
  });
});
