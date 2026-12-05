/**
 * Viewmodel socket wiring integration tests.
 *
 * Verifies WeaponPresentationSystem ↔ ViewmodelSocketSystem vertical slice:
 * equipping puts the weapon mesh into the socket hierarchy, swapping replaces
 * the occupant cleanly, detaching clears the scene, and the per-frame update
 * keeps world matrices fresh for culling.
 *
 * LOCKS THESE SEAMS
 * -----------------
 * 1. Equip: `applyModel` parents the silhouette build to `socket_hand_r` via
 *    the socket system, not directly to `viewModelRoot`.
 * 2. Swap: equipping a second weapon detaches the first from its socket before
 *    mounting the second — no orphaned meshes linger in the bone hierarchy.
 * 3. Detach: `dispose()` calls `socketSystem.detachAll()`, leaving the rig
 *    clean for a future rebuild.
 * 4. Culling safety: `socketSystem.update()` calls `updateWorldMatrix(true,
 *    false)` on every attached mesh so the CullingSystem reads a fresh world
 *    matrix, not a stale origin matrix.
 * 5. Semantic socket mapping: weapon keys starting with `weapon_` map to
 *    `socket_hand_r`.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as THREE from 'three';
import { WeaponPresentationSystem } from '../../../client/src/2-systems/gameplay/game/WeaponPresentationSystem';
import { ViewmodelSocketSystem } from '../../../client/src/2-systems/gameplay/game/ViewmodelSocketSystem';

const PLAYER_ID = 'player_1';

function makeSocketSystem(rig: THREE.Group): ViewmodelSocketSystem {
  return new ViewmodelSocketSystem({
    getLocalPlayerId: () => PLAYER_ID,
    getRigGroup: () => ({
      getGroup: () => rig,
    } as never),
    getHeldMesh: () => null,
  } as never);
}

function makeWeaponPresentationSystem(socketSystem: ViewmodelSocketSystem, rig: THREE.Group): {
  wps: WeaponPresentationSystem;
} {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1.65, 0);
  camera.lookAt(0, 1.65, -1);

  const wps = new WeaponPresentationSystem({
    scene: new THREE.Group(),
    getCamera: () => camera,
    getLocalPlayerId: () => PLAYER_ID,
    weaponSystem: {
      getEquipped: () => undefined,
      getChargeFraction: () => 0,
    } as never,
    playerModels: {
      getGroup: () => rig,
    } as never,
    vfxMaker: {
      triggerPreset: vi.fn(),
    } as never,
    getSocketSystem: () => socketSystem,
    getSocketRig: () => rig,
  } as never);

  return { wps };
}

describe('WeaponPresentationSystem ↔ ViewmodelSocketSystem wiring', () => {
  let rig: THREE.Group;
  let socketSystem: ViewmodelSocketSystem;

  beforeEach(() => {
    rig = new THREE.Group();
    rig.name = 'test_rig';
    socketSystem = makeSocketSystem(rig);
  });

  it('equipping a weapon puts its mesh into the socket hierarchy', () => {
    const { wps } = makeWeaponPresentationSystem(socketSystem, rig);

    (wps as any).applyModel('weapon_pistol');

    expect(socketSystem.isOccupied('socket_hand_r')).toBe(true);

    // The mounted build's root mesh is parented under a socket node in the rig.
    const socketNode = rig.children.find((c) => c.name === 'socket_hand_r');
    expect(socketNode).toBeDefined();
    expect(socketNode!.children.length).toBeGreaterThan(0);
  });

  it('equipping a second weapon replaces the first occupant cleanly', () => {
    const { wps } = makeWeaponPresentationSystem(socketSystem, rig);

    (wps as any).applyModel('weapon_pistol');
    expect(socketSystem.occupant('socket_hand_r')).toBeTruthy();

    const firstSocketNode = rig.children.find((c) => c.name === 'socket_hand_r');
    const firstMeshCount = firstSocketNode!.children.length;

    // Swap to a different weapon
    (wps as any).applyModel('weapon_shortsword');
    expect(socketSystem.isOccupied('socket_hand_r')).toBe(true);

    // The socket node should still exist with exactly one mesh (the new one).
    expect(firstSocketNode!.children.length).toBe(firstMeshCount);

    // No orphaned meshes from the first weapon remain elsewhere in the rig.
    let orphanCount = 0;
    rig.traverse((node) => {
      if (node.userData.socketItemId === 'weapon_pistol') {
        orphanCount += 1;
      }
    });
    expect(orphanCount).toBe(0);
  });

  it('dispose() detaches all sockets, leaving the rig clean', () => {
    const { wps } = makeWeaponPresentationSystem(socketSystem, rig);

    (wps as any).applyModel('weapon_pistol');
    expect(socketSystem.isOccupied('socket_hand_r')).toBe(true);

    wps.dispose();
    expect(socketSystem.isOccupied('socket_hand_r')).toBe(false);
    expect(socketSystem.getDiagnostics().occupiedSockets).toEqual([]);

    // Rig should have no socket nodes left.
    expect(rig.children.find((c) => c.name === 'socket_hand_r')).toBeUndefined();
  });

  it('socketSystem.update() keeps attached mesh world matrices fresh', () => {
    const { wps } = makeWeaponPresentationSystem(socketSystem, rig);

    (wps as any).applyModel('weapon_pistol');

    // Spy on updateWorldMatrix for all Object3Ds in the rig (the mounted
    // build root is a Group, not a Mesh).
    let updateWorldMatrixCalls = 0;
    rig.traverse((node) => {
      const orig = node.updateWorldMatrix.bind(node);
      node.updateWorldMatrix = (...args: [boolean, boolean]) => {
        updateWorldMatrixCalls += 1;
        return orig(...args);
      };
    });

    socketSystem.update();
    expect(updateWorldMatrixCalls).toBeGreaterThan(0);
  });

  it('non-weapon keys do not map to a socket (legacy fallback path)', () => {
    const { wps } = makeWeaponPresentationSystem(socketSystem, rig);

    // 'torch' is not a weapon_ key, so socketForWeapon returns null.
    // The socket system should NOT be occupied.
    (wps as any).applyModel('torch');
    expect(socketSystem.isOccupied('socket_hand_r')).toBe(false);
  });
});
