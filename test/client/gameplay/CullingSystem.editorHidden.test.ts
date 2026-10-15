import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { CullingSystem } from '@engine/2-systems/gameplay/systems/rendering/CullingSystem';
import { mountEngineGlobalProxy } from '@engine/0-foundation/foundation/EngineGlobals';

/**
 * The hierarchy eye toggle wrote the right things — `userData.editorHidden`
 * plus `mesh.visible = false` — and a LATER pass silently undid it. The cull
 * predicate consulted only `forceHidden` and then assigned `object.visible`
 * outright, so every editor-hidden mesh was re-shown within one cull interval
 * (0.1 s on the live system). The eye appeared to do nothing.
 *
 * THE FIX makes this pass honor `editorHidden` like it already honors
 * `forceHidden`: a flag is owned by every reader of it, not by the writer.
 */
describe('CullingSystem editor-hidden flag', () => {
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  let culling: CullingSystem;

  beforeEach(() => {
    mountEngineGlobalProxy();
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
    camera.position.set(0, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    scene.add(camera);
    // cullInterval 0 → every update() is a full cull pass.
    culling = new CullingSystem(camera, scene, 0, { renderOrigin: () => null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function addMesh(): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    mesh.position.set(0, 0, -5);
    scene.add(mesh);
    culling.registerForCulling(mesh, mesh.uuid, 'world');
    return mesh;
  }

  it('does not re-show a mesh the editor hid', () => {
    const mesh = addMesh();
    culling.update(0.016);
    expect(mesh.visible).toBe(true); // visible to start with

    // Exactly what the hierarchy eye / setMarkerVisible writes.
    mesh.userData.editorHidden = true;
    culling.update(0.016);
    expect(mesh.visible).toBe(false);

    // The regression is the SECOND pass: the first hide survives until the
    // next cull interval assigns `object.visible` back to true.
    culling.update(0.016);
    expect(mesh.visible).toBe(false);
  });

  it('still shows the mesh again once the flag is cleared', () => {
    const mesh = addMesh();
    mesh.userData.editorHidden = true;
    culling.update(0.016);
    expect(mesh.visible).toBe(false);

    mesh.userData.editorHidden = false;
    culling.update(0.016);
    expect(mesh.visible).toBe(true);
  });

  it('keeps force-hidden meshes hidden too — the flag it always honored', () => {
    const mesh = addMesh();
    mesh.userData.forceHidden = true;
    culling.update(0.016);
    expect(mesh.visible).toBe(false);
  });

  it('hands back visible — but never resurrects an editor-hidden mesh — when disabled', () => {
    const mesh = addMesh();
    mesh.userData.editorHidden = true;
    culling.update(0.016);
    expect(mesh.visible).toBe(false);

    culling.setEnabled(false);
    // The documented contract: an object the system stops managing is handed
    // back VISIBLE. The editor's choice is not the culling system's to undo.
    expect(mesh.visible).toBe(false);

    culling.setEnabled(true);
    culling.update(0.016);
    expect(mesh.visible).toBe(false);
  });
});
