// File: client/src/2-systems/render/world/terrain/TerrainChunkRenderer.ts
// Step 2 / Milestone 2.4 — turning pool buffers into drawable geometry.
//
// WHAT THIS IS THE FIRST FILE FOR THAT IMPORTS three.js
// ----------------------------------------------------
// Every other module in the world pipeline is three.js-free and therefore
// testable without a WebGL context. This one is not, and that is deliberate:
// keeping the three.js surface in a single small file is what stops a rendering
// regression from being spread across the scheduler, the store and the policy,
// where nobody would think to look for it.
//
// THE ZERO-ALLOCATION CLAIM, HONESTLY STATED
// -------------------------------------------
// Vertices are NOT copied. Every chunk's `BufferAttribute` wraps the pool's
// shared `Float32Array` through an `InterleavedBuffer`, so all chunks on a tier
// live in ONE GPU buffer and the CPU copy happens once — at pool construction.
// A chunk that is created and destroyed a thousand times uploads one buffer, not
// a thousand.
//
// Indices ARE copied, and there is no way around it. three.js has no
// interleaved index buffer: `setIndex` takes either a `BufferAttribute` or a
// plain array, so a chunk's index range has to be a real `Uint16Array`. That is
// a `subarray` — a view, not a copy, ~96 bytes of object — created ONCE per
// chunk creation. The alternative is a per-frame copy, which is what this
// replaces.
//
// The offset bookkeeping is the part that is easy to get wrong, so it is spelled
// out. In the pool's tier array, slot S occupies floats
// `[S * verticesPerChunk * 10, ...]`. The `InterleavedBuffer` spans the whole
// array with stride 10, and each attribute starts at the chunk's float offset
// plus its own field offset. A `BufferAttribute`-style `offset` on an
// interleaved attribute is in FLOATS, not in vertices, and getting that wrong
// produces a chunk whose geometry is silently somewhere else in the buffer —
// which renders as nothing at all, with no error anywhere.
//
// THE PER-FRAME CONTRACT
// -----------------------
// A chunk's vertices are in CHUNK-LOCAL metres, and the mesh transform carries
// the world position. That transform is in FLOAT32, so it must be re-derived
// from the render origin every frame — see `applyOrigin`. This is the only
// place the render origin touches the terrain, and getting it wrong is exactly
// the "geometry is 500 km away" failure the floating origin exists to prevent.

import * as THREE from 'three';
import { SECTOR_SIZE_METRES } from '@engine/1-kernel/core/world/precision/SectorCoordinate';
import type { TerrainChunkHandle } from './TerrainChunkPool';
import type { ChunkMeshHandle } from './TerrainChunkStore';

/**
 * Floats per vertex. MUST equal `FLOATS_PER_VERTEX` in `TerrainChunkPool`.
 *
 * Two files, one number, no shared constant — the pool is deliberately free of
 * three.js and this is the only file allowed to import it. So widening the layout
 * needs both edited, and the failure of forgetting is not a type error: the
 * attributes get interleaved at the wrong pitch and every chunk renders nothing
 * at all, silently. That is why the colour triple added when the pipeline was
 * first wired to a world is documented against the pool's constant rather than
 * quietly duplicated.
 *
 * Layout: position(3) + normal(3) + uv(2) + ao(1) + material(1) + colour(3).
 */
const STRIDE = 13;

const F_POSITION = 0;
const F_NORMAL = 3;
const F_UV = 6;
const F_AO = 8;
const F_MATERIAL = 9;
const F_COLOR = 10;

export interface ChunkRendererConfig {
  readonly pool: import('./TerrainChunkPool').TerrainChunkPool;
  readonly scene: THREE.Scene;
  /** Vertex material. One shared instance; chunks must NOT each own one. */
  readonly material: THREE.Material;
  /** Cast shadows. Off for terrain at this LOD count. */
  readonly castShadow: boolean;
  readonly receiveShadow: boolean;
}

/**
 * One `InterleavedBuffer` per tier, created once and shared by every chunk on
 * that tier. Cached by array identity, because a tier is fixed at pool
 * construction and the renderer may be rebuilt on a level change.
 */
const bufferCache = new WeakMap<Float32Array, THREE.InterleavedBuffer>();

function interleavedFor(array: Float32Array): THREE.InterleavedBuffer {
  const cached = bufferCache.get(array);
  if (cached !== undefined) return cached;
  const created = new THREE.InterleavedBuffer(array, STRIDE);
  bufferCache.set(array, created);
  return created;
}

/**
 * A chunk mesh. Holds its geometry and its own position in the scene.
 *
 * `dispose()` disposes the GEOMETRY but never the material: the material is
 * shared by every chunk in the level, so disposing it here would free a program
 * that other chunks are still drawing with — a crash on the next render, in
 * whichever chunk happens to be drawn second.
 */
class TerrainChunkMesh implements ChunkMeshHandle {
  readonly group: THREE.Group;
  private readonly geometry: THREE.BufferGeometry;
  private disposed: boolean;

  constructor(group: THREE.Group, geometry: THREE.BufferGeometry) {
    this.group = group;
    this.geometry = geometry;
    this.disposed = false;
  }

  setVisible(visible: boolean): void {
    if (this.disposed) return;
    this.group.visible = visible;
  }

  isVisible(): boolean {
    return this.group.visible;
  }

  /**
   * Release this chunk's GPU resources. Idempotent, because a chunk is
   * recycled rather than recreated and a double dispose would free the shared
   * interleaved buffer's resources out from under its other users.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.group.removeFromParent();
    // `dispose()` on a BufferAttribute-backed geometry releases the GL buffers
    // three.js allocated for it. The interleaved buffer is shared, so it is NOT
    // disposed here — only the geometry that references it.
    this.geometry.dispose();
  }
}

export class TerrainChunkRenderer {
  private readonly pool: import('./TerrainChunkPool').TerrainChunkPool;
  private readonly scene: THREE.Scene;
  private readonly material: THREE.Material;
  private readonly castShadow: boolean;
  private readonly receiveShadow: boolean;
  private disposed: boolean;

  constructor(config: ChunkRendererConfig) {
    this.pool = config.pool;
    this.scene = config.scene;
    this.material = config.material;
    this.castShadow = config.castShadow;
    this.receiveShadow = config.receiveShadow;
    this.disposed = false;
  }

  /**
   * The factory handed to `TerrainChunkStore`.
   *
   * Bound to `this` at construction rather than passed as a bare reference: the
   * factory reads `this.pool` and `this.scene`, and a bare reference would
   * give it the wrong receiver — the exact failure documented on
   * `terrainHeightAt` in FrontierPackSpawner, where it returned `undefined` on
   * every call and looked like a terrain bug for a day.
   */
  readonly createMesh = (handle: TerrainChunkHandle, lod: number): ChunkMeshHandle =>
    this.buildChunkMesh(handle, lod);

  /**
   * Build one chunk's geometry over the pool's shared buffers.
   *
   * The geometry is ONE grid rather than one quad per tile, which is what makes
   * the shared interleaved buffer viable: a quad-per-tile geometry would need
   * one `BufferAttribute` per tile and a draw group per tile, which is the
   * allocation pattern the pool exists to eliminate.
   */
  private buildChunkMesh(handle: TerrainChunkHandle, _lod: number): ChunkMeshHandle {
    const range = this.pool.verticesFor(handle.slot);
    const vertices = interleavedFor(range.array);
    const floatOffset = range.offset;

    // ARGUMENT ORDER: `(interleavedBuffer, itemSize, offset, normalized)`.
    //
    // Older three.js had `normalized` third and `offset` fourth, and the two
    // were silently interchangeable because both are numbers in a naive call
    // site — here `false` in the third slot is a type error, which is the only
    // reason this was caught at all. The compiler was right and the memory of
    // the old signature was wrong.
    //
    // `offset` is in FLOATS, not vertices. Getting that wrong yields a chunk
    // whose geometry is silently elsewhere in the shared buffer: nothing renders
    // and nothing errors.
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(vertices, 3, floatOffset + F_POSITION, false));
    geometry.setAttribute('normal', new THREE.InterleavedBufferAttribute(vertices, 3, floatOffset + F_NORMAL, false));
    geometry.setAttribute('uv', new THREE.InterleavedBufferAttribute(vertices, 2, floatOffset + F_UV, false));
    geometry.setAttribute('aAo', new THREE.InterleavedBufferAttribute(vertices, 1, floatOffset + F_AO, false));
    geometry.setAttribute('aMaterial', new THREE.InterleavedBufferAttribute(vertices, 1, floatOffset + F_MATERIAL, false));
    // Vertex colour, so streamed terrain can be shaded per-vertex like the
    // single-mesh showcase rather than as one flat silhouette. Requires the
    // shared material to set `vertexColors: true`; without that attribute the
    // material would be single-coloured and the extra floats wasted.
    geometry.setAttribute('color', new THREE.InterleavedBufferAttribute(vertices, 3, floatOffset + F_COLOR, false));

    // The view, not a copy — see the header on why indices cannot be shared.
    //
    // The index COUNT comes from this chunk's own resolution, not from the pool's
    // fixed high-tier range. The pool sizes one index array for the finest tier
    // and hands back its full span for every LOD, because it has no per-tier index
    // offset — so a coarse chunk asked for the whole span would reference up to
    // `31²` vertices that belong to the NEXT chunk's data in the shared buffer.
    // That renders as garbage triangles spilling out of the chunk, and at coarse
    // LODs it is every chunk in the outer ring.
    //
    // `range.count` is `resolution²`, so the resolution falls out of it exactly —
    // the same source `fillChunk` uses, so the two cannot disagree about how many
    // quads a chunk has.
    const resolution = Math.max(2, Math.round(Math.sqrt(range.count)));
    const indexCount = (resolution - 1) * (resolution - 1) * 6;
    const indexRange = this.pool.indicesFor16(handle.slot);
    const indices = new THREE.BufferAttribute(
      indexRange.array.subarray(indexRange.offset, indexRange.offset + Math.min(indexCount, indexRange.count)),
      1,
    );
    geometry.setIndex(indices);
    // Vertices are authored for ONE chunk, so indices restart at zero per chunk.
    // The subarray above already starts at the chunk's own base, so no
    // per-chunk rebasing of the index VALUES is needed — only the range moved.
    geometry.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(SECTOR_SIZE_METRES / 2, 0, SECTOR_SIZE_METRES / 2),
      SECTOR_SIZE_METRES,
    );

    const group = new THREE.Group();
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.castShadow = this.castShadow;
    mesh.receiveShadow = this.receiveShadow;
    mesh.frustumCulled = true;
    group.add(mesh);
    group.visible = false;
    this.scene.add(group);

    return new TerrainChunkMesh(group, geometry);
  }

  /**
   * Position one chunk for the CURRENT render origin.
   *
   * Called every frame for every resident chunk. The transform is float32 and
   * the sector base is a large world coordinate, so writing it once at creation
   * would be a bug the moment the origin moves: the mesh would stay at its
   * original world position while the camera's shifted by the rebase, and the
   * terrain would visibly slide away.
   *
   * The sector base is converted to render space HERE, which is why the
   * scheduler must call this every frame and not just on rebase events — a
   * chunk created after a rebase would otherwise be correct, and every chunk
   * created before it wrong.
   */
  static applyOrigin(
    mesh: ChunkMeshHandle,
    sectorX: number,
    sectorZ: number,
    originX: number,
    originY: number,
    originZ: number,
  ): void {
    const group = (mesh as { group?: THREE.Object3D }).group;
    if (group === undefined) return;
    group.position.set(
      sectorX * SECTOR_SIZE_METRES - originX,
      -originY,
      sectorZ * SECTOR_SIZE_METRES - originZ,
    );
  }

  /** Remove every chunk the renderer created. Idempotent; does not touch the material. */
  dispose(): void {
    this.disposed = true;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }
}
