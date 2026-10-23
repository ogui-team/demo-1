/**
 * ViewmodelSocketSystem — first-person item attachment to character sockets.
 *
 * Attaches held items (tomes, weapons, shields) to named sockets on the
 * player's first-person rig instead of floating them in empty space.
 *
 * ARCHITECTURE NOTES
 * ------------------
 * 1. PORTS, NOT IMPORTS — this file declares `ViewmodelSocketConfig` ports and
 *    receives resolve functions from the bootstrap. It never imports the
 *    4-runtime inventory stack, WeaponSystem, or PlayerModelSystem directly,
 *    which would be an upward layer violation (2-systems importing 4-runtime).
 *
 * 2. BONE / GROUP ATTACHMENT — sockets resolve to either a THREE.Bone (skinned
 *    rigs) or a standard THREE.Group socket node. The attached mesh is re-
 *    parented under the socket node, so its world matrix is computed by the
 *    normal scene-graph traversal each frame. No manual pose math.
 *
 * 3. CULLING SAFETY — when a socket-attached mesh moves with its bone, three.js
 *    updates the world matrix automatically through updateMatrixWorld(). The
 *    mesh's bounding sphere (used by CullingSystem) is computed from the world
 *    matrix, so an equipped weapon/tome is never culled at the origin. The
 *    system calls `mesh.updateWorldMatrix(true, false)` each frame to force a
 *    fresh world matrix before culling reads it.
 *
 * 4. ZERO CIRCULAR DEPENDENCIES — ViewmodelSocketSystem knows nothing about
 *    inventory item data, weapon stats, or the ability system. It only moves
 *    meshes between sockets. Callers (WeaponPresentationSystem, ViewModelSystem)
 *    own *which* mesh goes where; this system owns *how* it stays attached.
 */

import * as THREE from 'three';
import {
  SocketId,
  SocketRegistryEntry,
  SocketTransformOffset,
  socketEntryFor,
  ALL_SOCKET_IDS,
} from '@shared/contracts';

/** The slice of PlayerModelSystem this system reads — one rig group per player. */
interface ViewmodelSocketRigPort {
  getGroup(playerId: string): THREE.Group | null | undefined;
}

/** Resolves the mesh to mount on a socket for a given item. */
interface ViewmodelSocketMeshPort {
  /** The mesh currently held for `itemId`, or null if none. */
  getHeldMesh(itemId: string): THREE.Object3D | null;
  /** Called after a mesh is attached to a socket — lets callers re-point VFX. */
  onMeshAttached?(itemId: string, mesh: THREE.Object3D, socketId: SocketId): void;
  /** Called before a mesh is detached from a socket. */
  onMeshDetached?(itemId: string, mesh: THREE.Object3D, socketId: SocketId): void;
}

interface ViewmodelSocketConfig {
  getLocalPlayerId: () => string | null;
  getRigGroup: () => ViewmodelSocketRigPort | null;
  getHeldMesh: () => ViewmodelSocketMeshPort | null;
}

/** One socket's current occupancy. */
interface SocketOccupancy {
  readonly socketId: SocketId;
  readonly itemId: string;
  readonly mesh: THREE.Object3D;
  readonly offset: SocketTransformOffset;
  /** Whether the socket node is a Bone (bone transform IS the socket position,
   *  so the mesh offset is NOT applied on top) or a Group (mesh gets the offset). */
  readonly isBone: boolean;
}

export class ViewmodelSocketSystem {
  private readonly getLocalPlayerId: () => string | null;
  private readonly getRigGroup: () => ViewmodelSocketRigPort | null;
  private readonly getHeldMesh: () => ViewmodelSocketMeshPort | null;

  /** Occupied sockets — one entry per socket id (exclusive slots). */
  private readonly occupied = new Map<SocketId, SocketOccupancy>();

  /** Socket nodes, resolved lazily from the rig (bone or group). */
  private readonly socketNodes = new Map<SocketId, THREE.Object3D>();

  constructor(config: ViewmodelSocketConfig) {
    this.getLocalPlayerId = config.getLocalPlayerId;
    this.getRigGroup = config.getRigGroup ?? (() => null);
    this.getHeldMesh = config.getHeldMesh ?? (() => null);
  }

  /** Attach `itemId`'s held mesh to `socketId`. Replaces any existing occupant
   *  (exclusive slots). Returns false if no rig or no mesh is available. */
  attach(socketId: SocketId, itemId: string): boolean {
    const rigPort = this.getRigGroup();
    const meshPort = this.getHeldMesh();
    const playerId = this.getLocalPlayerId();
    if (!rigPort || !meshPort || !playerId) return false;

    const rig = rigPort.getGroup(playerId);
    if (!rig) return false;

    const mesh = meshPort.getHeldMesh(itemId);
    if (!mesh) return false;

    const entry = socketEntryFor(socketId);
    if (!entry) return false;

    // Detach anything currently occupying this exclusive socket.
    const existing = this.occupied.get(socketId);
    if (existing) {
      this.detach(socketId);
    }

    // Resolve (or create) the socket node under the rig.
    let socketNode = this.socketNodes.get(socketId);
    if (!socketNode) {
      socketNode = this.findOrCreateSocketNode(rig, socketId, entry.offset);
      this.socketNodes.set(socketId, socketNode);
      rig.add(socketNode);
    }

    const isBone = socketNode instanceof THREE.Bone;

    // Re-parent the mesh under the socket node and apply the socket offset.
    socketNode.add(mesh);
    if (!isBone) {
      mesh.position.set(entry.offset.position[0], entry.offset.position[1], entry.offset.position[2]);
      mesh.rotation.set(entry.offset.rotation[0], entry.offset.rotation[1], entry.offset.rotation[2]);
      mesh.scale.set(entry.offset.scale[0], entry.offset.scale[1], entry.offset.scale[2]);
    }
    mesh.updateMatrixWorld(true);

    this.occupied.set(socketId, {
      socketId,
      itemId,
      mesh,
      offset: entry.offset,
      isBone,
    });

    meshPort.onMeshAttached?.(itemId, mesh, socketId);
    return true;
  }

  /** Attach a caller-supplied mesh directly to `socketId`, bypassing the mesh
   *  port. Used by `WeaponPresentationSystem` which already owns its cached
   *  silhouette builds and does not need to register them through `getHeldMesh`.
   *
   *  Replaces any existing occupant (exclusive slots). Returns false if no rig
   *  is available.
   */
  attachMesh(socketId: SocketId, mesh: THREE.Object3D, offset: SocketTransformOffset): boolean {
    const rigPort = this.getRigGroup();
    const playerId = this.getLocalPlayerId();
    if (!rigPort || !playerId) return false;

    const rig = rigPort.getGroup(playerId);
    if (!rig) return false;

    const entry = socketEntryFor(socketId);
    if (!entry) return false;

    // Detach anything currently occupying this exclusive socket.
    const existing = this.occupied.get(socketId);
    if (existing) {
      this.detach(socketId);
    }

    // Resolve (or create) the socket node under the rig.
    let socketNode = this.socketNodes.get(socketId);
    if (!socketNode) {
      socketNode = this.findOrCreateSocketNode(rig, socketId, entry.offset);
      this.socketNodes.set(socketId, socketNode);
      rig.add(socketNode);
    }

    const isBone = socketNode instanceof THREE.Bone;

    // Re-parent the mesh under the socket node. For Bone sockets the bone's
    // animated transform IS the socket position, so the mesh offset is NOT
    // applied on top. For Group sockets (identity under the rig) the mesh
    // carries the socket offset.
    socketNode.add(mesh);
    if (!isBone) {
      mesh.position.set(offset.position[0], offset.position[1], offset.position[2]);
      mesh.rotation.set(offset.rotation[0], offset.rotation[1], offset.rotation[2]);
      mesh.scale.set(offset.scale[0], offset.scale[1], offset.scale[2]);
    }
    mesh.updateMatrixWorld(true);

    this.occupied.set(socketId, {
      socketId,
      itemId: mesh.userData.socketItemId ?? String(mesh.id),
      mesh,
      offset,
      isBone,
    });

    return true;
  }

  /** Detach whatever occupies `socketId` and re-orphan its mesh. */
  detach(socketId: SocketId): boolean {
    const existing = this.occupied.get(socketId);
    if (!existing) return false;

    const meshPort = this.getHeldMesh();
    const socketNode = this.socketNodes.get(socketId);
    if (socketNode && existing.mesh.parent === socketNode) {
      socketNode.remove(existing.mesh);
    }

    meshPort?.onMeshDetached?.(existing.itemId, existing.mesh, socketId);
    this.occupied.delete(socketId);
    return true;
  }

  /** Detach all occupied sockets. */
  detachAll(): void {
    const rigPort = this.getRigGroup();
    const playerId = this.getLocalPlayerId();
    const rig = rigPort && playerId ? rigPort.getGroup(playerId) : null;

    for (const socketId of [...this.occupied.keys()]) {
      this.detach(socketId);
    }

    // Remove socket node groups from the rig so the rig is left clean.
    if (rig) {
      for (const socketNode of this.socketNodes.values()) {
        if (socketNode.parent === rig) {
          rig.remove(socketNode);
        }
      }
    }
    this.socketNodes.clear();
  }

  /** The item id currently occupying `socketId`, or null. */
  occupant(socketId: SocketId): string | null {
    return this.occupied.get(socketId)?.itemId ?? null;
  }

  /** Whether `socketId` is currently occupied. */
  isOccupied(socketId: SocketId): boolean {
    return this.occupied.has(socketId);
  }

  /** Per-frame tick: refresh socket node poses from the rig and force world
   *  matrix updates on attached meshes so culling reads a fresh world matrix. */
  update(): void {
    const rigPort = this.getRigGroup();
    const playerId = this.getLocalPlayerId();
    if (!rigPort || !playerId) return;

    const rig = rigPort.getGroup(playerId);
    if (!rig) return;

    // Ensure socket nodes still exist under the rig (rig may have been rebuilt).
    for (const [socketId, entry] of this.occupied) {
      let socketNode = this.socketNodes.get(socketId);
      if (!socketNode || socketNode.parent !== rig) {
        const registryEntry = socketEntryFor(socketId);
        if (!registryEntry) continue;
        socketNode = this.findOrCreateSocketNode(rig, socketId, registryEntry.offset);
        this.socketNodes.set(socketId, socketNode);
        rig.add(socketNode);
      }

      // Re-parent the mesh under the (possibly re-resolved) socket node.
      if (entry.mesh.parent !== socketNode) {
        socketNode.add(entry.mesh);
        if (!entry.isBone) {
          entry.mesh.position.set(
            entry.offset.position[0],
            entry.offset.position[1],
            entry.offset.position[2],
          );
          entry.mesh.rotation.set(
            entry.offset.rotation[0],
            entry.offset.rotation[1],
            entry.offset.rotation[2],
          );
          entry.mesh.scale.set(
            entry.offset.scale[0],
            entry.offset.scale[1],
            entry.offset.scale[2],
          );
        }
      }

      // Force a fresh world matrix so culling reads the bone-driven pose,
      // not a stale origin matrix.
      entry.mesh.updateWorldMatrix(true, false);
    }
  }

  /** Diagnostics for the HUD / debug overlay. */
  getDiagnostics(): {
    occupiedSockets: Array<{ socketId: SocketId; itemId: string }>;
    socketCount: number;
  } {
    return {
      occupiedSockets: Array.from(this.occupied.values()).map((o) => ({
        socketId: o.socketId,
        itemId: o.itemId,
      })),
      socketCount: this.occupied.size,
    };
  }

  /** Return the world-space transform of a socket, if occupied.
   *
   *  The returned matrix is the socket node's world matrix. Callers can read
   *  position (`matrix.decompose()` gives translation, rotation, scale) or
   *  extract the forward vector from the matrix basis. Returns null when the
   *  socket is not occupied or the rig is unavailable.
   */
  getSocketWorldTransform(socketId: SocketId): THREE.Matrix4 | null {
    const entry = this.occupied.get(socketId);
    if (!entry) return null;

    const socketNode = this.socketNodes.get(socketId);
    if (!socketNode) return null;

    // Force a fresh world matrix before reading so the result reflects the
    // current bone/rig pose, not a stale frame.
    socketNode.updateMatrixWorld(true);
    return socketNode.matrixWorld.clone();
  }

  /** Find an existing bone/group named after the socket, or create a Group. */
  private findOrCreateSocketNode(
    rig: THREE.Object3D,
    socketId: SocketId,
    offset: SocketTransformOffset,
  ): THREE.Object3D {
    // Prefer an existing bone or group authored on the rig with this exact name.
    let found: THREE.Object3D | null = null;
    rig.traverse((object) => {
      if (found) return;
      if (object.name === socketId && (object instanceof THREE.Bone || object instanceof THREE.Group)) {
        found = object;
      }
    });
    if (found) return found;

    // Otherwise create a socket group at the rig root.
    const socketGroup = new THREE.Group();
    socketGroup.name = socketId;
    socketGroup.position.set(offset.position[0], offset.position[1], offset.position[2]);
    socketGroup.rotation.set(offset.rotation[0], offset.rotation[1], offset.rotation[2]);
    socketGroup.scale.set(offset.scale[0], offset.scale[1], offset.scale[2]);
    return socketGroup;
  }
}
