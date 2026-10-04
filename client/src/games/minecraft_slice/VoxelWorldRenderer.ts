/**
 * VoxelWorldRenderer
 * ==================
 * The only module in the slice that touches THREE. It converts the pure mesh
 * data from `VoxelMesher` into BufferGeometry, one opaque and one transparent
 * mesh per chunk, and keeps them in sync with the world's dirty set.
 *
 * Geometry is chunk-local and the mesh carries the chunk translation, so a
 * rebuild never re-uploads world-space coordinates and float precision stays
 * irrelevant no matter how far the world origin moves.
 *
 * Chunk meshes are built on a budget: `buildInitial()` builds the spawn
 * surroundings synchronously, `flushDirty()` spreads the rest over frames so
 * installing the slice never freezes the tab.
 */

import * as THREE from 'three';

import { CHUNK_SIZE, type VoxelWorld } from './VoxelWorld';
import { buildChunkMesh, EMPTY_CHUNK_MESH, type ChunkMeshData } from './VoxelMesher';

export interface VoxelRendererOptions {
  /** Chunks meshed per `flushDirty()` call. */
  chunkBuildBudget?: number;
  /** Chunks meshed synchronously on install (0 = none). */
  initialChunkBudget?: number;
  /**
   * Add the world group to the given scene in the constructor. Default `true`.
   *
   * Set `false` when the host owns the scene lifetime — the Minecraft slice does,
   * because it must not put a block world into a scene it is not currently playing
   * in.
   */
  attach?: boolean;
}

interface ChunkMeshes {
  cx: number;
  cz: number;
  opaque: THREE.Mesh | null;
  transparent: THREE.Mesh | null;
}

const DEFAULTS: Required<VoxelRendererOptions> = {
  chunkBuildBudget: 2,
  initialChunkBudget: 9,
  // `Required<>` demands every key, and the constructor reads `options.attach ??
  // true` rather than this, so the value is documentation: attaching is on unless
  // a host says otherwise.
  attach: true,
};

function chunkKey(cx: number, cz: number): number {
  return ((cx & 0xffff) << 16) | (cz & 0xffff);
}

export class VoxelWorldRenderer {
  readonly group: THREE.Group;

  private readonly world: VoxelWorld;
  private readonly meshes = new Map<number, ChunkMeshes>();
  private readonly opaqueMaterial: THREE.MeshLambertMaterial;
  private readonly transparentMaterial: THREE.MeshLambertMaterial;
  private readonly chunkBuildBudget: number;
  private triangleCount = 0;
  private disposed = false;

  constructor(world: VoxelWorld, scene: THREE.Scene, options: VoxelRendererOptions = {}) {
    this.world = world;
    this.chunkBuildBudget = options.chunkBuildBudget ?? DEFAULTS.chunkBuildBudget;

    this.opaqueMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.transparentMaterial = new THREE.MeshLambertMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.74,
      depthWrite: false,
    });

    this.group = new THREE.Group();
    this.group.name = 'voxel_slice_world';
    // Attaching is the CALLER's decision, via `options.attach` (default true so a
    // standalone host still works). The slice passes false and attaches the world
    // itself, on its first frame in an actual play session — a renderer that
    // guesses paints a block world over whatever scene it was handed.
    if (options.attach ?? true) {
      scene.add(this.group);
    }

    this.buildInitial(options.initialChunkBudget ?? DEFAULTS.initialChunkBudget);
  }

  private buildInitial(budget: number): void {
    if (budget <= 0) return;
    // Centre of the world first: that is where the player spawns, so it must be
    // solid before the first frame rather than one budget tick later.
    const centre = { cx: 0, cz: 0 };
    this.buildChunk(centre.cx, centre.cz);
    this.world.clearDirty(centre.cx, centre.cz);
    for (let i = 1; i < budget; i++) {
      const next = this.world.takeDirtyChunks(1)[0];
      if (!next) break;
      this.buildChunk(next.cx, next.cz);
      this.world.clearDirty(next.cx, next.cz);
    }
  }

  /** Rebuilds up to `budget` dirty chunks. Returns how many were rebuilt. */
  flushDirty(budget: number = this.chunkBuildBudget): number {
    if (this.disposed) return 0;
    const pending = this.world.takeDirtyChunks(budget);
    let built = 0;
    for (const { cx, cz } of pending) {
      this.buildChunk(cx, cz);
      this.world.clearDirty(cx, cz);
      built++;
    }
    return built;
  }

  /** Meshes everything still pending, ignoring the per-frame budget. */
  flushDirtyAll(maxChunks = 4096): number {
    return this.flushDirty(maxChunks);
  }

  private buildChunk(cx: number, cz: number): void {
    if (this.disposed) return;
    const key = chunkKey(cx, cz);
    const passes = buildChunkMesh(this.world, cx, cz);
    const existing = this.meshes.get(key);

    const opaque = this.syncMesh(existing?.opaque ?? null, passes.opaque, this.opaqueMaterial, cx, cz);
    const transparent = this.syncMesh(
      existing?.transparent ?? null,
      passes.transparent,
      this.transparentMaterial,
      cx,
      cz,
    );

    if (opaque || transparent) {
      this.meshes.set(key, { cx, cz, opaque, transparent });
    } else {
      this.meshes.delete(key);
    }
  }

  private syncMesh(
    previous: THREE.Mesh | null,
    data: ChunkMeshData,
    material: THREE.Material,
    cx: number,
    cz: number,
  ): THREE.Mesh | null {
    const triangles = data.faceCount * 2;
    const previousTriangles = (previous?.userData.triangles as number | undefined) ?? 0;

    if (data === EMPTY_CHUNK_MESH || data.faceCount === 0) {
      if (previous) {
        this.group.remove(previous);
        previous.geometry.dispose();
        this.triangleCount -= previousTriangles;
      }
      return null;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geometry.computeBoundingSphere();

    if (previous) {
      previous.geometry.dispose();
      previous.geometry = geometry;
      previous.position.set(cx * CHUNK_SIZE, 0, cz * CHUNK_SIZE);
      previous.userData.triangles = triangles;
      this.triangleCount += triangles - previousTriangles;
      return previous;
    }

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `voxel_chunk_${cx}_${cz}`;
    mesh.position.set(cx * CHUNK_SIZE, 0, cz * CHUNK_SIZE);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.userData.triangles = triangles;
    this.triangleCount += triangles;
    this.group.add(mesh);
    return mesh;
  }

  getPendingChunks(): number {
    return this.world.getDirtyChunkCount();
  }

  getStats(): Record<string, unknown> {
    let transparentMeshes = 0;
    for (const entry of this.meshes.values()) {
      if (entry.transparent) transparentMeshes++;
    }
    return {
      chunkMeshes: this.meshes.size,
      transparentMeshes,
      triangles: this.triangleCount,
      pendingChunks: this.world.getDirtyChunkCount(),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.meshes.values()) {
      entry.opaque?.geometry.dispose();
      entry.transparent?.geometry.dispose();
    }
    this.meshes.clear();
    this.group.removeFromParent();
    this.opaqueMaterial.dispose();
    this.transparentMaterial.dispose();
  }
}

/** Wireframe box on the block under the crosshair. */
export class VoxelBlockHighlight {
  readonly object: THREE.LineSegments;

  constructor() {
    const geometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004));
    const material = new THREE.LineBasicMaterial({
      color: 0x101014,
      transparent: true,
      opacity: 0.85,
      depthTest: true,
    });
    this.object = new THREE.LineSegments(geometry, material);
    this.object.name = 'voxel_block_highlight';
    this.object.visible = false;
    this.object.renderOrder = 2;
  }

  setTarget(x: number, y: number, z: number): void {
    this.object.visible = true;
    this.object.position.set(x + 0.5, y + 0.5, z + 0.5);
  }

  clear(): void {
    this.object.visible = false;
  }

  dispose(): void {
    this.object.geometry.dispose();
    (this.object.material as THREE.Material).dispose();
    this.object.removeFromParent();
  }
}
