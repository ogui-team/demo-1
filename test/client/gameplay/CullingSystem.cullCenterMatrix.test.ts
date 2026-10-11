/**
 * `CullingSystem` pays for the matrix compose only when it reads the matrix.
 *
 * WHY THIS TEST EXISTS
 * --------------------
 * The frontier level chunks its instanced prop batches spatially (see
 * `AureliaInstancedProps` and `PROP_CHUNK_SIZE`), which multiplies the cull
 * entry count by ~23 so that the sun's shadow pass stops rendering whole
 * sectors. That made this loop the thing the entry count buys: 15,512 entries
 * measured 6.4 ms a pass with an unconditional `updateWorldMatrix` and 2.9 ms
 * without it, against `PerformanceBudgets.cullPassWarnMs` of 2.5.
 *
 * The compose was only ever needed by the branch that reads `matrixWorld` —
 * the `else` under `hasCustomCenter`, for entity meshes that carry no
 * `cullCenter`. An entry WITH a valid centre takes that centre from `userData`
 * and never touches the object's transform, so the refresh bought nothing.
 *
 * WHAT THIS LOCKS
 * ---------------
 * The verdict must not change — an entry with a valid `cullCenter` is judged by
 * that centre, never by its transform — and the compose must not come back for
 * entries that do not read it. The second half is the one that can silently
 * regress, so the spy counts calls rather than trusting a comment.
 *
 * The render loop refreshes `scene.updateMatrixWorld()` every frame
 * independently, so nothing downstream depends on the system having run this
 * call, and the rebase walker moves `cullCenter` itself.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { CullingSystem } from '@engine/2-systems/gameplay/systems/rendering/CullingSystem';
import { mountEngineGlobalProxy } from '@engine/0-foundation/foundation/EngineGlobals';

function makeSystem(): { culling: CullingSystem; camera: THREE.PerspectiveCamera; scene: THREE.Scene } {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
  camera.position.set(0, 0, 0);
  camera.lookAt(0, 0, -1);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return { culling: new CullingSystem(camera, scene, 0), camera, scene };
}

/** A static prop batch: chunk-centre in userData, transform at the origin. */
function chunkBatchAt(centre: THREE.Vector3): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), 1);
  mesh.userData.cullCenter = { x: centre.x, y: centre.y, z: centre.z };
  mesh.userData.cullRadius = 200;
  mesh.userData.cullMaxDistance = 1500;
  return mesh;
}

describe('CullingSystem — the matrix refresh is paid for by its readers', () => {
  beforeEach(() => {
    // Without the proxy `Engine.time.now()` inside `update` reads null and the
    // pass throws rather than measuring anything.
    mountEngineGlobalProxy();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not refresh the matrix of an entry whose centre is already known', () => {
    const { culling, camera } = makeSystem();
    // The camera takes the same call inside the pass (it rebuilds its view
    // matrix each update), so the spy goes on the ENTRY — counting prototype
    // calls would read the camera's refresh as the system's.
    const batch = chunkBatchAt(new THREE.Vector3(0, 0, -20));
    culling.registerForCulling(batch, 'batch', 'world');
    // AFTER registration — registering an entry refreshes its own matrix once,
    // and the camera takes the same call inside the pass, so a prototype-level
    // spy would count both and call this a regression that is not one.
    const spy = vi.spyOn(batch, 'updateWorldMatrix');

    culling.update(0);

    expect(spy).not.toHaveBeenCalled();
    // …and the entry is still judged: near the camera, inside the budget.
    expect(batch.visible).toBe(true);
  });

  it('still refreshes the matrix of an entry that has no centre of its own', () => {
    const { culling } = makeSystem();

    const mob = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial());
    mob.position.set(0, 0, -20);
    culling.registerForCulling(mob, 'mob', 'world');
    const spy = vi.spyOn(mob, 'updateWorldMatrix');

    culling.update(0);

    expect(spy).toHaveBeenCalled();
    expect(mob.visible).toBe(true);
  });

  it('judges an entry by its cullCentre even when its transform says otherwise', () => {
    // The contract that makes skipping the compose safe: the centre is the
    // verdict, and a stale `matrixWorld` cannot talk it out of one. If this
    // ever fails, the optimisation is culling by the wrong half of the entry.
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -1);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    const culling = new CullingSystem(camera, scene, 0);

    // Object sits at the ORIGIN (inside every budget); its centre is 3 km away
    // (outside all of them). The distance test must read the centre.
    const batch = chunkBatchAt(new THREE.Vector3(3000, 0, 0));
    culling.registerForCulling(batch, 'far', 'world');
    culling.update(0);
    expect(batch.visible).toBe(false);

    // …and the converse: object far away, centre nearby.
    const batch2 = chunkBatchAt(new THREE.Vector3(0, 0, -5));
    batch2.position.set(9000, 0, 0);
    culling.registerForCulling(batch2, 'near', 'world');
    culling.update(0);
    expect(batch2.visible).toBe(true);
  });
});
