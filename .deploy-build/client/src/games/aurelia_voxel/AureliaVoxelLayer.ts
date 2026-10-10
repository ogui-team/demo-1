/**
 * AureliaVoxelLayer
 * =================
 * The Minecraft slice's voxel mechanics, hosted in the Aurelia frontier.
 *
 * ── Why this is not just `VoxelWorld` ────────────────────────────────────────
 * Aurelia's terrain is a pure FUNCTION, not data:
 *
 *     getAureliaTerrainHeight(x, z): number
 *
 * There is no heightmap, no chunks, no tiles. `VoxelWorld` cannot wrap it
 * directly, because `VoxelMesher` walks a fixed 16 x 48 x 16 lattice per chunk
 * (12 288 `getBlock` calls) and a 1024 m world at 1 m voxels would need 4096 of
 * those chunks — the whole world meshed to show one house.
 *
 * So this layer keeps the two halves apart:
 *
 *   - TERRAIN is Aurelia's, queried through `TerrainHeightProvider` so placed
 *     blocks and movement collision can never disagree about where the ground is.
 *   - STRUCTURES are ours: a sparse map of placed blocks, keyed by cell. Only
 *     those exist, only those are meshed, and only those become colliders.
 *
 * The result is Minecraft placement on Aurelia's ground with Aurelia's
 * collision, at a cost proportional to what the player built rather than to the
 * size of the world.
 *
 * ── What is deliberately not here ───────────────────────────────────────────
 *   - No mining of Aurelia terrain. Terrain is procedural, so breaking it would
 *     mean either a height override (and every query would need to consult it) or
 *     accepting that the ground heals. Mining applies to placed structures only.
 *   - No persistence. Placed blocks live for the session; `serialize()` is the
 *     hook, and the mode-end teardown clears the colliders.
 *   - No crafting UI here. `VoxelCrafting` is engine-free and is driven by the
 *     slice's own panel, which is reusable as-is.
 */

import * as THREE from 'three';

import {
  BLOCK,
  getBlockDef,
  isSolidBlock,
  type BlockId,
} from '../minecraft_slice/VoxelBlocks';
import type { Box3 } from '../minecraft_slice/VoxelWorld';
import { VoxelBodyPhysics } from '../minecraft_slice/VoxelBodyPhysics';

/** Ground query. `TerrainHeightProvider.getHeightAt(x, z)` satisfies this. */
export interface TerrainHeightSource {
  getHeightAt(x: number, z: number, fallback?: number): number;
}

/**
 * The vertical band a structure may occupy, shared by placement and targeting.
 *
 * One constant because the two must agree: a block placed outside the band the
 * raycast walks is a block the player can never look at again.
 */
export const MAX_BUILD_HEIGHT = 256;

/** Collision registry. `CollisionAuthoritySystem` satisfies this. */
export interface DynamicColliderPort {
  upsertDynamicCollider(
    id: string,
    position: { x: number; y: number; z: number },
    halfExtents: { x: number; y: number; z: number },
    deterministic?: boolean,
  ): void;
  removeDynamicCollider(id: string): void;
  clearDynamicColliders(): void;
}

/** One placed block. */
export interface PlacedBlock {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly block: BlockId;
}

export interface AureliaVoxelOptions {
  terrain: TerrainHeightSource;
  colliders: DynamicColliderPort;
  /** How far the player can place from where they stand. */
  reach?: number;
  /** Half-extent of one block, for the collider. */
  halfExtent?: number;
}

export interface VoxelHit {
  /** Block coordinates of the hit cell (structure or terrain surface). */
  x: number;
  y: number;
  z: number;
  block: BlockId;
  isTerrain: boolean;
  normal: { x: number; y: number; z: number };
  point: THREE.Vector3;
  distance: number;
}

/**
 * Sparse placed-block store over Aurelia terrain.
 *
 * Cell size is 1 m and matches the slice's, so `VoxelInventory` stacks and
 * `VoxelCrafting` recipes mean the same thing in both worlds. Block ids come from
 * the same `VoxelBlocks` catalogue, which is why a brick crafted in the slice is
 * the same brick here.
 */
export class AureliaVoxelLayer {
  private readonly terrain: TerrainHeightSource;
  private readonly colliders: DynamicColliderPort;
  private readonly reach: number;
  private readonly halfExtent: number;

  /** Key is the packed cell coordinate; only player-built blocks live here. */
  private readonly placed = new Map<number, PlacedBlock>();
  /** Instanced mesh, one instance per block type. Rebuild is coarse by design. */
  private readonly group = new THREE.Group();
  private readonly meshes = new Map<BlockId, THREE.InstancedMesh>();
  private dirty = true;

  constructor(options: AureliaVoxelOptions) {
    this.terrain = options.terrain;
    this.colliders = options.colliders;
    this.reach = options.reach ?? 6;
    this.halfExtent = options.halfExtent ?? 0.5;
    this.group.name = 'aurelia_voxel_layer';
  }

  /**
 * Packs a cell into one exact number.
 *
 * 20 bits of X, 13 of Y, 20 of Z = 53 bits, which is the largest integer a
 * double represents exactly. The obvious `0x400000` (21 bits per axis) packing
 * peaks around 3.7e19 and silently aliases cells once |x| passes ~1024 — two
 * different blocks in one column sharing a key, and one overwriting the other.
 * Aurelia's world is +/-512 m and the build band is 256 high, so this covers it
 * with room to spare.
 */
  static key(x: number, y: number, z: number): number {
    return ((x + 0x80000) * 0x2000 + (y + 0x1000)) * 0x100000 + (z + 0x80000);
  }

  // ─── Queries ───────────────────────────────────────────────────────────────

  /**
   * The block at a cell: a placed block if there is one, otherwise whatever
   * Aurelia's terrain says is solid there, otherwise air.
   *
   * This is the ONE method a `VoxelBodyPhysics` needs, and routing both the
   * collider check and the mesher through it is what keeps "what you see" and
   * "what you stand on" from drifting apart.
   *
   * ── Why `Math.floor` and what it costs ─────────────────────────────────────
   * `TerrainHeightProvider.getHeightAt` returns a FRACTIONAL height (its mesh
   * sampler bilinear-interpolates), and Aurelia's own movement stands the player
   * on that raw value. A 1 m voxel grid cannot represent 10.6, so this layer
   * quantises: the surface cell is `floor(h)` and everything below it is solid.
   *
   * The consequence is up to 1 m of disagreement with Aurelia's movement floor,
   * and it is deliberate and one-sided: `createBodyPhysics()` produces a
   * self-consistent voxel body that rests at `floor(h) + 1`, not a body that
   * fights the engine's prediction path. Placement uses the same quantisation,
   * so what the player builds and what the voxel solver sees agree with each
   * other, which is the property that actually matters.
   */
  getBlock(x: number, y: number, z: number): BlockId {
    const placedBlock = this.placed.get(AureliaVoxelLayer.key(x, y, z));
    if (placedBlock) return placedBlock.block;

    const floorY = Math.floor(this.terrain.getHeightAt(x, z));
    if (y < floorY) return BLOCK.STONE;
    if (y === floorY) {
      // The surface cell. Sand where the terrain is low, grass where it is not —
      // a purely cosmetic split that costs one comparison and makes a placed
      // wall on a beach not look like a wall made of cobblestone.
      return floorY <= 20 ? BLOCK.SAND : BLOCK.GRASS;
    }
    return BLOCK.AIR;
  }

  isSolidAt(x: number, y: number, z: number): boolean {
    return isSolidBlock(this.getBlock(x, y, z));
  }

  /** AABB vs. placed blocks plus the terrain floor. */
  isBoxSolid(box: Box3): boolean {
    const minX = Math.floor(box.minX);
    const maxX = Math.floor(box.maxX - 1e-6);
    const minY = Math.floor(box.minY);
    const maxY = Math.floor(box.maxY - 1e-6);
    const minZ = Math.floor(box.minZ);
    const maxZ = Math.floor(box.maxZ - 1e-6);

    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          if (this.isSolidAt(x, y, z)) return true;
        }
      }
    }
    return false;
  }

  heightAt(wx: number, wz: number): number {
    return Math.floor(this.terrain.getHeightAt(wx, wz));
  }

  get size(): number {
    return this.placed.size;
  }

  // ─── Placing ───────────────────────────────────────────────────────────────

  /**
   * True when a block may go here.
   *
   * Rejects a cell that already holds a structure, and one that would intersect
   * a body — the same rule the slice uses, so a player standing in the spot is
   * not sealed inside a block.
   */
  canPlaceAt(x: number, y: number, z: number, bodies: Box3[] = []): boolean {
    // The band is the same one the raycast traverses. Without the upper bound
    // here, a player could stack past the raycast's cutoff and those blocks
    // would be invisible to targeting — unhighlightable, unbreakable, unreachable.
    if (y < 0 || y >= MAX_BUILD_HEIGHT) return false;
    if (this.placed.has(AureliaVoxelLayer.key(x, y, z))) return false;
    if (y <= this.heightAt(x, z)) return false;

    const cell: Box3 = { minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 1, maxZ: z + 1 };
    return !bodies.some((body) => (
      cell.minX < body.maxX && cell.maxX > body.minX
      && cell.minY < body.maxY && cell.maxY > body.minY
      && cell.minZ < body.maxZ && cell.maxZ > body.minZ
    ));
  }

  /**
   * Places a block and registers its collider.
   *
   * The collider id is namespaced `aurelia-voxel:<cell>` on purpose: the dynamic
   * collider registry is a flat namespace shared with `FrontierCombatLockSystem`,
   * and a generic id would let one system's teardown delete the other's.
   */
  place(x: number, y: number, z: number, block: BlockId, bodies: Box3[] = []): boolean {
    if (!isSolidBlock(block)) return false;
    if (!this.canPlaceAt(x, y, z, bodies)) return false;

    this.placed.set(AureliaVoxelLayer.key(x, y, z), { x, y, z, block });
    this.colliders.upsertDynamicCollider(
      `aurelia-voxel:${x}:${y}:${z}`,
      { x: x + 0.5, y: y + 0.5, z: z + 0.5 },
      { x: this.halfExtent, y: this.halfExtent, z: this.halfExtent },
      true,
    );
    this.dirty = true;
    return true;
  }

  /** Removes a placed block. Terrain is never affected — it cannot be. */
  remove(x: number, y: number, z: number): BlockId | null {
    const key = AureliaVoxelLayer.key(x, y, z);
    const block = this.placed.get(key);
    if (!block) return null;
    this.placed.delete(key);
    this.colliders.removeDynamicCollider(`aurelia-voxel:${x}:${y}:${z}`);
    this.dirty = true;
    return block.block;
  }

  // ─── Targeting ─────────────────────────────────────────────────────────────

  /**
   * DDA against placed blocks AND the terrain floor, in one pass.
   *
   * The slice's own `raycast` walks its chunk arrays; here the ground is a
   * function, so the traversal is done once and the terrain is consulted as the
   * ray descends. Same algorithm, same cell size, so a hit means the same thing
   * in both worlds.
   */
  raycast(origin: THREE.Vector3, direction: THREE.Vector3, maxDistance: number = this.reach): VoxelHit | null {
    const length = direction.length();
    if (length < 1e-8) return null;
    const dx = direction.x / length;
    const dy = direction.y / length;
    const dz = direction.z / length;

    let x = Math.floor(origin.x);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z);

    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;

    const tDeltaX = stepX === 0 ? Number.POSITIVE_INFINITY : Math.abs(1 / dx);
    const tDeltaY = stepY === 0 ? Number.POSITIVE_INFINITY : Math.abs(1 / dy);
    const tDeltaZ = stepZ === 0 ? Number.POSITIVE_INFINITY : Math.abs(1 / dz);

    let tMaxX = stepX === 0
      ? Number.POSITIVE_INFINITY
      : (stepX > 0 ? x + 1 - origin.x : origin.x - x) * tDeltaX;
    let tMaxY = stepY === 0
      ? Number.POSITIVE_INFINITY
      : (stepY > 0 ? y + 1 - origin.y : origin.y - y) * tDeltaY;
    let tMaxZ = stepZ === 0
      ? Number.POSITIVE_INFINITY
      : (stepZ > 0 ? z + 1 - origin.z : origin.z - z) * tDeltaZ;

    let normalX = 0;
    let normalY = 0;
    let normalZ = 0;
    let travelled = 0;

    for (let guard = 0; guard < 512; guard++) {
      const placedBlock = this.placed.get(AureliaVoxelLayer.key(x, y, z));
      if (placedBlock) {
        // The ray starting INSIDE a block has no face to place against: the
        // normal is still all zeros at guard 0, and `place()` would compute the
        // same cell and refuse. Better to report no target at all.
        if (guard === 0) return null;
        return this.makeHit(
          x, y, z, placedBlock.block, false,
          normalX, normalY, normalZ,
          origin, dx, dy, dz, travelled,
        );
      }

      // Terrain: the cell is solid at or below the local floor.
      const floorY = Math.floor(this.terrain.getHeightAt(x, z));
      if (y <= floorY) {
        // The ray walked into the ground. Report the surface cell it met; the
        // normal still points the right way because it tracks the last axis the
        // traversal stepped along.
        if (guard === 0) return null;
        return this.makeHit(
          x, Math.max(y, floorY), z, this.getBlock(x, floorY, z), true,
          normalX, normalY, normalZ,
          origin, dx, dy, dz, travelled,
        );
      }

      if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
        if (!Number.isFinite(tMaxX) || tMaxX > maxDistance) return null;
        x += stepX;
        travelled = tMaxX;
        tMaxX += tDeltaX;
        normalX = -stepX;
        normalY = 0;
        normalZ = 0;
      } else if (tMaxY <= tMaxZ) {
        if (!Number.isFinite(tMaxY) || tMaxY > maxDistance) return null;
        y += stepY;
        travelled = tMaxY;
        tMaxY += tDeltaY;
        normalX = 0;
        normalY = -stepY;
        normalZ = 0;
      } else {
        if (!Number.isFinite(tMaxZ) || tMaxZ > maxDistance) return null;
        z += stepZ;
        travelled = tMaxZ;
        tMaxZ += tDeltaZ;
        normalX = 0;
        normalY = 0;
        normalZ = -stepZ;
      }

      if (y < -4 || y > MAX_BUILD_HEIGHT) return null;
    }
    return null;
  }

  private makeHit(
    x: number,
    y: number,
    z: number,
    block: BlockId,
    isTerrain: boolean,
    normalX: number,
    normalY: number,
    normalZ: number,
    origin: THREE.Vector3,
    dx: number,
    dy: number,
    dz: number,
    travelled: number,
  ): VoxelHit {
    return {
      x,
      y,
      z,
      block,
      isTerrain,
      normal: { x: normalX, y: normalY, z: normalZ },
      point: new THREE.Vector3(
        origin.x + dx * travelled,
        origin.y + dy * travelled,
        origin.z + dz * travelled,
      ),
      distance: travelled,
    };
  }

  // ─── Rendering ─────────────────────────────────────────────────────────────

  /**
   * Rebuilds the instanced meshes from the placed set.
   *
   * Instanced, one draw call per block type, and rebuilt only when something
   * changed. The alternative — a mesh per block — is what makes a Minecraft clone
   * fall over at a few hundred blocks.
   */
  syncMeshes(scene: THREE.Scene): void {
    if (scene && this.group.parent !== scene) scene.add(this.group);
    if (!this.dirty) return;
    this.dirty = false;

    const byBlock = new Map<BlockId, PlacedBlock[]>();
    for (const block of this.placed.values()) {
      const list = byBlock.get(block.block) ?? [];
      list.push(block);
      byBlock.set(block.block, list);
    }

    for (const [id, existing] of this.meshes) {
      if (byBlock.has(id)) continue;
      this.group.remove(existing);
      existing.geometry.dispose();
      (existing.material as THREE.Material).dispose();
      this.meshes.delete(id);
    }

    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const matrix = new THREE.Matrix4();

    for (const [block, blocks] of byBlock) {
      let mesh = this.meshes.get(block);
      // Capacity is fixed at construction. `setMatrixAt` past it is a silent
      // out-of-range TypedArray write, so growing means a new InstancedMesh —
      // place one plank (capacity 1), break it, place two, and without this the
      // second block simply never appears.
      if (!mesh || blocks.length > (mesh.userData.capacity as number)) {
        if (mesh) {
          this.group.remove(mesh);
          mesh.geometry.dispose();
          (mesh.material as THREE.Material).dispose();
        }
        const material = new THREE.MeshLambertMaterial({ color: getBlockDef(block).colorSide });
        mesh = new THREE.InstancedMesh(geometry.clone(), material, blocks.length);
        mesh.userData.capacity = blocks.length;
        mesh.name = `aurelia_voxel_${block}`;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.meshes.set(block, mesh);
        this.group.add(mesh);
      }
      mesh.count = blocks.length;
      blocks.forEach((entry, index) => {
        matrix.makeTranslation(entry.x + 0.5, entry.y + 0.5, entry.z + 0.5);
        mesh!.setMatrixAt(index, matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }

    // Only ever a clone source, never rendered — disposing it here keeps a
    // placement from leaking one geometry per call for the whole session.
    geometry.dispose();
  }

  // ─── Physics adapter ───────────────────────────────────────────────────────

  /**
   * A `VoxelBodyPhysics` over this layer.
   *
   * The port seam: give a host body voxel collision — step-up, jumping onto a
   * block, being stopped by a wall someone built — without touching the ECS
   * prediction path. Aurelia itself keeps its own movement, so this is unused
   * until a host wants bodies on blocks; see `getBlock`'s docblock for why the
   * result is quantised to 1 m cells rather than tracking Aurelia's fractional
   * ground exactly.
   */
  createBodyPhysics(): VoxelBodyPhysics {
    return new VoxelBodyPhysics(this);
  }

  /** Clears structures and their colliders. Call on mode end. */
  clear(): void {
    for (const { x, y, z } of this.placed.values()) {
      this.colliders.removeDynamicCollider(`aurelia-voxel:${x}:${y}:${z}`);
    }
    this.placed.clear();
    for (const mesh of this.meshes.values()) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.meshes.clear();
    this.dirty = true;
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
  }
}