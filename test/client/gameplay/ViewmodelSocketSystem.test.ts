/**
 * ViewmodelSocketSystem regression tests.
 *
 * LOCKS THESE SEAMS
 * -----------------
 * 1. Attachment: attaching an item to a socket re-parents its mesh under the
 *    socket node and applies the socket's transform offset.
 * 2. Detachment: detaching removes the mesh from the socket node and calls
 *    onMeshDetached.
 * 3. Exclusive slots: attaching to an occupied socket replaces the previous
 *    occupant (detach + attach).
 * 4. Culling safety: update() calls updateWorldMatrix(true, false) on every
 *    attached mesh so the CullingSystem reads a fresh world matrix, not a
 *    stale origin matrix.
 * 5. Socket node resolution: finds an existing bone/group named after the
 *    socket on the rig; otherwise creates a Group.
 * 6. Occupant queries: occupant() / isOccupied() reflect current state.
 * 7. Safe with no rig: attach/detach/update return false / no-op when no rig
 *    or mesh port is bound.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as THREE from 'three';
import { ViewmodelSocketSystem } from '../../../client/src/2-systems/gameplay/game/ViewmodelSocketSystem';
import type { SocketId } from '@shared/contracts';

const PLAYER_ID = 'player_1';

function makeMesh(): THREE.Mesh {
  return new THREE.Mesh(
    new THREE.BoxGeometry(0.1, 0.1, 0.1),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
  );
}

function makeRig(withBone: boolean = false): THREE.Group {
  const rig = new THREE.Group();
  rig.name = 'player_rig';
  if (withBone) {
    const bone = new THREE.Bone();
    bone.name = 'socket_hand_r';
    rig.add(bone);
  }
  return rig;
}

function makeSystem(overrides: {
  getRigGroup?: () => { getGroup: (id: string) => THREE.Group | null | undefined } | null;
  getHeldMesh?: () => { getHeldMesh: (id: string) => THREE.Object3D | null; onMeshAttached?: (id: string, mesh: THREE.Object3D, socket: SocketId) => void; onMeshDetached?: (id: string, mesh: THREE.Object3D, socket: SocketId) => void } | null;
  getLocalPlayerId?: () => string | null;
} = {}): {
  system: ViewmodelSocketSystem;
  rig: THREE.Group | null;
  meshPort: { getHeldMesh: NonNullable<ReturnType<NonNullable<typeof overrides.getHeldMesh>>>['getHeldMesh']; onMeshAttached: ReturnType<typeof vi.fn>; onMeshDetached: ReturnType<typeof vi.fn> };
} {
  const rig = makeRig(overrides.getRigGroup !== undefined);
  const rigPort = overrides.getRigGroup
    ? overrides.getRigGroup()
    : { getGroup: () => rig } as never;

  const attachedMeshes: Array<{ itemId: string; mesh: THREE.Object3D; socket: SocketId }> = [];
  const detachedMeshes: Array<{ itemId: string; mesh: THREE.Object3D; socket: SocketId }> = [];
  const meshPort = overrides.getHeldMesh
    ? overrides.getHeldMesh()
    : {
        getHeldMesh: (itemId: string) => makeMesh(),
        onMeshAttached: (itemId: string, mesh: THREE.Object3D, socket: SocketId) => {
          attachedMeshes.push({ itemId, mesh, socket });
        },
        onMeshDetached: (itemId: string, mesh: THREE.Object3D, socket: SocketId) => {
          detachedMeshes.push({ itemId, mesh, socket });
        },
      } as never;

  const system = new ViewmodelSocketSystem({
    getLocalPlayerId: overrides.getLocalPlayerId ?? (() => PLAYER_ID),
    getRigGroup: () => rigPort,
    getHeldMesh: () => meshPort,
  } as never);

  return { system, rig, meshPort: meshPort as never };
}

describe('ViewmodelSocketSystem — attachment', () => {
  it('attaches mesh to socket, applies offset, re-parents under socket node', () => {
    const { system, rig } = makeSystem();
    const mesh = makeMesh();

    // Manually inject the mesh through the mesh port override is not possible
    // via the simple factory; instead, override getHeldMesh to return our mesh.
    const system2 = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => ({ getGroup: () => rig } as never),
      getHeldMesh: () => ({
        getHeldMesh: () => mesh,
        onMeshAttached: vi.fn(),
        onMeshDetached: vi.fn(),
      } as never),
    } as never);

    const result = system2.attach('socket_hand_r', 'tome_fireball');
    expect(result).toBe(true);

    // Mesh is re-parented under the socket node (child of rig).
    const socketNode = rig!.children.find((c) => c.name === 'socket_hand_r');
    expect(socketNode).toBeDefined();
    expect(socketNode!.children).toContain(mesh);
    expect(mesh.parent).toBe(socketNode);

    // Socket offset applied.
    expect(mesh.position).toEqual(
      new THREE.Vector3(0.06, -0.18, 0.04),
    );
    expect(mesh.rotation.x).toBe(-0.35);
    expect(mesh.rotation.y).toBe(0);
    expect(mesh.rotation.z).toBe(0);
  });

  it('finds existing bone named after socket instead of creating group', () => {
    const rigWithBone = makeRig(true);
    const mesh = makeMesh();
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => ({ getGroup: () => rigWithBone } as never),
      getHeldMesh: () => ({ getHeldMesh: () => mesh, onMeshAttached: vi.fn(), onMeshDetached: vi.fn() } as never),
    } as never);

    system.attach('socket_hand_r', 'tome_fireball');

    // The existing Bone should be used, not a new Group created.
    const socketNode = rigWithBone.children.find((c) => c.name === 'socket_hand_r');
    expect(socketNode).toBeInstanceOf(THREE.Bone);
    expect(socketNode!.children).toContain(mesh);
  });

  it('creates a Group socket node when no bone exists', () => {
    const { system, rig } = makeSystem({
      getHeldMesh: () => ({
        getHeldMesh: () => makeMesh(),
        onMeshAttached: vi.fn(),
        onMeshDetached: vi.fn(),
      } as never),
    });

    system.attach('socket_back', 'weapon_longsword');
    const socketNode = rig!.children.find((c) => c.name === 'socket_back');
    expect(socketNode).toBeDefined();
    expect(socketNode).not.toBeInstanceOf(THREE.Bone);
    expect(socketNode).toBeInstanceOf(THREE.Group);
  });

  it('returns false when no rig is available', () => {
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => null,
      getHeldMesh: () => ({ getHeldMesh: () => makeMesh(), onMeshAttached: vi.fn(), onMeshDetached: vi.fn() } as never),
    } as never);

    expect(system.attach('socket_hand_r', 'tome_fireball')).toBe(false);
  });

  it('returns false when no mesh is available for the item', () => {
    const { system } = makeSystem({
      getHeldMesh: () => ({
        getHeldMesh: () => null,
        onMeshAttached: vi.fn(),
        onMeshDetached: vi.fn(),
      } as never),
    });

    expect(system.attach('socket_hand_r', 'tome_fireball')).toBe(false);
  });
});

describe('ViewmodelSocketSystem — detachment', () => {
  it('detaches mesh from socket node and calls onMeshDetached', () => {
    const onMeshDetached = vi.fn();
    const mesh = makeMesh();
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => ({ getGroup: () => makeRig() } as never),
      getHeldMesh: () => ({
        getHeldMesh: () => mesh,
        onMeshAttached: vi.fn(),
        onMeshDetached,
      } as never),
    } as never);

    system.attach('socket_hand_r', 'tome_fireball');
    const socketNode = (system as any).socketNodes.get('socket_hand_r');
    expect(socketNode!.children).toContain(mesh);

    const result = system.detach('socket_hand_r');
    expect(result).toBe(true);
    expect(socketNode!.children).not.toContain(mesh);
    expect(mesh.parent).toBeNull();
    expect(onMeshDetached).toHaveBeenCalledWith('tome_fireball', mesh, 'socket_hand_r');
  });

  it('returns false when socket is not occupied', () => {
    const { system } = makeSystem();
    expect(system.detach('socket_hand_r')).toBe(false);
  });
});

describe('ViewmodelSocketSystem — exclusive slots', () => {
  it('attaching to occupied socket replaces previous occupant', () => {
    const onMeshDetached = vi.fn();
    const meshA = makeMesh();
    const meshB = makeMesh();
    let meshIndex = 0;
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => ({ getGroup: () => makeRig() } as never),
      getHeldMesh: () => ({
        getHeldMesh: () => {
          meshIndex += 1;
          return meshIndex === 1 ? meshA : meshB;
        },
        onMeshAttached: vi.fn(),
        onMeshDetached,
      } as never),
    } as never);

    system.attach('socket_hand_r', 'tome_fireball');
    expect(system.occupant('socket_hand_r')).toBe('tome_fireball');
    expect(system.isOccupied('socket_hand_r')).toBe(true);

    // Attach a second item to the same exclusive socket.
    system.attach('socket_hand_r', 'weapon_macuahuitl');
    expect(system.occupant('socket_hand_r')).toBe('weapon_macuahuitl');

    // The first mesh was detached.
    expect(onMeshDetached).toHaveBeenCalledWith('tome_fireball', meshA, 'socket_hand_r');
  });

  it('different sockets can be occupied simultaneously', () => {
    const meshA = makeMesh();
    const meshB = makeMesh();
    let meshIndex = 0;
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => ({ getGroup: () => makeRig() } as never),
      getHeldMesh: () => ({
        getHeldMesh: () => {
          meshIndex += 1;
          return meshIndex === 1 ? meshA : meshB;
        },
        onMeshAttached: vi.fn(),
        onMeshDetached: vi.fn(),
      } as never),
    } as never);

    system.attach('socket_hand_r', 'tome_fireball');
    system.attach('socket_hand_l', 'weapon_dagger');
    expect(system.occupant('socket_hand_r')).toBe('tome_fireball');
    expect(system.occupant('socket_hand_l')).toBe('weapon_dagger');
    expect(system.isOccupied('socket_hand_r')).toBe(true);
    expect(system.isOccupied('socket_hand_l')).toBe(true);
  });
});

describe('ViewmodelSocketSystem — culling safety', () => {
  it('update() calls updateWorldMatrix on every attached mesh', () => {
    const mesh = makeMesh();
    const updateWorldMatrixSpy = vi.spyOn(mesh, 'updateWorldMatrix');
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => ({ getGroup: () => makeRig() } as never),
      getHeldMesh: () => ({
        getHeldMesh: () => mesh,
        onMeshAttached: vi.fn(),
        onMeshDetached: vi.fn(),
      } as never),
    } as never);

    system.attach('socket_hand_r', 'tome_fireball');
    updateWorldMatrixSpy.mockClear();

    system.update();
    expect(updateWorldMatrixSpy).toHaveBeenCalledWith(true, false);
  });

  it('update() is safe with no rig', () => {
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => null,
      getHeldMesh: () => ({ getHeldMesh: () => makeMesh(), onMeshAttached: vi.fn(), onMeshDetached: vi.fn() } as never),
    } as never);

    expect(() => system.update()).not.toThrow();
  });

  it('update() is safe with no local player id', () => {
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => null,
      getRigGroup: () => ({ getGroup: () => makeRig() } as never),
      getHeldMesh: () => ({ getHeldMesh: () => makeMesh(), onMeshAttached: vi.fn(), onMeshDetached: vi.fn() } as never),
    } as never);

    expect(() => system.update()).not.toThrow();
  });
});

describe('ViewmodelSocketSystem — occupant queries', () => {
  it('occupant() and isOccupied() reflect attach/detach state', () => {
    const mesh = makeMesh();
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => ({ getGroup: () => makeRig() } as never),
      getHeldMesh: () => ({
        getHeldMesh: () => mesh,
        onMeshAttached: vi.fn(),
        onMeshDetached: vi.fn(),
      } as never),
    } as never);

    expect(system.isOccupied('socket_hand_r')).toBe(false);
    expect(system.occupant('socket_hand_r')).toBeNull();

    system.attach('socket_hand_r', 'tome_fireball');
    expect(system.isOccupied('socket_hand_r')).toBe(true);
    expect(system.occupant('socket_hand_r')).toBe('tome_fireball');

    system.detach('socket_hand_r');
    expect(system.isOccupied('socket_hand_r')).toBe(false);
    expect(system.occupant('socket_hand_r')).toBeNull();
  });
});

describe('ViewmodelSocketSystem — getSocketWorldTransform', () => {
  it('returns null when socket is not occupied', () => {
    const rig = makeRig();
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => ({ getGroup: () => rig } as never),
      getHeldMesh: () => ({ getHeldMesh: () => makeMesh(), onMeshAttached: vi.fn(), onMeshDetached: vi.fn() } as never),
    } as never);

    expect(system.getSocketWorldTransform('socket_hand_r')).toBeNull();
  });

  it('returns a matrix when socket is occupied', () => {
    const rig = makeRig();
    const mesh = makeMesh();
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => ({ getGroup: () => rig } as never),
      getHeldMesh: () => ({ getHeldMesh: () => mesh, onMeshAttached: vi.fn(), onMeshDetached: vi.fn() } as never),
    } as never);

    system.attach('socket_hand_r', 'tome_fireball');
    const matrix = system.getSocketWorldTransform('socket_hand_r');
    expect(matrix).not.toBeNull();
    expect(matrix).toBeInstanceOf(THREE.Matrix4);
  });

  it('reflects parent movement (matrix updates under moving parents)', () => {
    const rig = makeRig();
    const mesh = makeMesh();
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => ({ getGroup: () => rig } as never),
      getHeldMesh: () => ({ getHeldMesh: () => mesh, onMeshAttached: vi.fn(), onMeshDetached: vi.fn() } as never),
    } as never);

    system.attach('socket_hand_r', 'tome_fireball');

    // Move the rig (simulating camera/player movement).
    rig.position.set(5, 2, -3);
    rig.updateMatrixWorld(true);

    const matrix = system.getSocketWorldTransform('socket_hand_r');
    expect(matrix).not.toBeNull();

    // The socket world matrix should reflect the rig's new position.
    const position = new THREE.Vector3();
    position.setFromMatrixPosition(matrix!);
    expect(position.x).toBeCloseTo(5.06, 1);
    expect(position.y).toBeCloseTo(1.82, 1);
    expect(position.z).toBeCloseTo(-2.96, 1);
  });
});
describe('ViewmodelSocketSystem — detachAll', () => {
  it('detaches all occupied sockets', () => {
    const meshA = makeMesh();
    const meshB = makeMesh();
    let meshIndex = 0;
    const onMeshDetached = vi.fn();
    const system = new ViewmodelSocketSystem({
      getLocalPlayerId: () => PLAYER_ID,
      getRigGroup: () => ({ getGroup: () => makeRig() } as never),
      getHeldMesh: () => ({
        getHeldMesh: () => {
          meshIndex += 1;
          return meshIndex === 1 ? meshA : meshB;
        },
        onMeshAttached: vi.fn(),
        onMeshDetached,
      } as never),
    } as never);

    system.attach('socket_hand_r', 'tome_fireball');
    system.attach('socket_hand_l', 'weapon_dagger');
    expect(system.isOccupied('socket_hand_r')).toBe(true);
    expect(system.isOccupied('socket_hand_l')).toBe(true);

    system.detachAll();
    expect(system.isOccupied('socket_hand_r')).toBe(false);
    expect(system.isOccupied('socket_hand_l')).toBe(false);
    expect(onMeshDetached).toHaveBeenCalledTimes(2);
  });
});
