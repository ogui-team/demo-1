import * as THREE from 'three';
import { getEngineLogger } from '../logging/EngineLogger';

interface TerrainHeightGrid {
  minX: number;
  minZ: number;
  sizeX: number;
  sizeZ: number;
  resolution: number;
  heights: Float32Array;
  hasMesh: boolean;
  /** Direct lattice sampler used for regular grid terrain (e.g. PlaneGeometry). */
  sampleDirect: ((x: number, z: number) => number | null) | null;
}

/**
 * E1 (P1.3): terrain height source as an injectable, per-instance service.
 *
 * The class holds the analytic base provider and the optional baked mesh grid
 * (with the floating-origin refusal enforced). `TerrainHeightProvider` is a
 * default instance for backwards compatibility; callers wanting isolation
 * (tests, a cartridge with its own terrain) construct their own instance instead
 * of mutating process-global state.
 */
export class TerrainHeightProviderService {
  private baseHeightProvider: ((x: number, z: number) => number) | null = null;
  private activeMeshGrid: TerrainHeightGrid | null = null;

  constructor(baseProvider?: ((x: number, z: number) => number) | null) {
    this.baseHeightProvider = baseProvider ?? null;
  }

  setBaseProvider(provider: ((x: number, z: number) => number) | null): void {
    this.baseHeightProvider = provider;
  }

  getBaseProvider(): ((x: number, z: number) => number) | null {
    return this.baseHeightProvider;
  }

  sample(x: number, z: number, fallback = 0): number {
    const meshHeight = sampleGrid(this.activeMeshGrid, x, z);
    if (meshHeight !== null) return meshHeight;
    const baseHeight = this.baseHeightProvider?.(x, z);
    return typeof baseHeight === 'number' && Number.isFinite(baseHeight) ? baseHeight : fallback;
  }

  /**
   * Canonical placement query. Every world builder, the movement floor, and
   * the editor terrain pen read the ground height through this method so
   * placement and collision can never disagree.
   */
  getHeightAt(x: number, z: number, fallback = 0): number {
    return this.sample(x, z, fallback);
  }

  /**
   * Bake a mesh's vertices into a world-space sampling grid.
   *
   * THE CAVEAT IS ENFORCED, NOT DOCUMENTED, because the failure it guards against is
   * silent and wrong in a way nobody would look for.
   *
   * `buildMeshGrid` bakes `local → world` through `mesh.matrixWorld`, so the grid is
   * in whatever space the mesh is drawn in. For a mesh parented under the active level
   * group that is RENDER space — the floating origin offsets the group by `-origin` —
   * while every caller of `sample(x, z)` passes WORLD XZ. Handing back a render-space
   * height would return terrain heights displaced by up to a whole origin, to any
   * number of consumers, with no error anywhere.
   *
   * A bake cannot simply be corrected at query time: the group's offset CHANGES on
   * every rebase, so a grid baked once is stale the moment the player walks far enough
   * to trip one. There is no version of "bake the world positions" that stays true.
   * So an unshifted mesh is the only thing that may be baked at all.
   *
   * Refusing degrades to `hasActiveMesh() === false`, which is the correct signal: the
   * mesh path is unavailable and `sample` falls through to the analytic base provider.
   */
  setActiveMesh(mesh: THREE.Mesh | null): void {
    if (!mesh) {
      this.activeMeshGrid = null;
      return;
    }
    if (hasFloatingOriginOffset(mesh)) {
      getEngineLogger().warn(
        'TerrainHeightProvider',
        'setActiveMesh refused: this mesh is under the floating-origin '
        + 'shift, so a world-space bake would answer in render space while every caller samples '
        + 'world XZ. The grid cannot be corrected at query time because the offset moves on every '
        + 'rebase. Using the base height provider instead.',
      );
      this.activeMeshGrid = null;
      return;
    }
    this.activeMeshGrid = buildMeshGrid(mesh);
  }

  hasActiveMesh(): boolean {
    return this.activeMeshGrid?.hasMesh === true;
  }

  dispose(): void {
    this.baseHeightProvider = null;
    this.activeMeshGrid = null;
  }
}

/** Default singleton — keeps every existing call site working unchanged. */
export const TerrainHeightProvider = new TerrainHeightProviderService();

function smoothstep(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

const TERRAIN_GRID_RESOLUTION = 64;

/**
 * Is any ancestor of `mesh` carrying a non-identity translation?
 *
 * A coarse but sufficient test, and deliberately so. The floating origin sets the
 * level group's `position` to `-origin`, so a mesh under it has a world position that
 * differs from its local one. Checking the accumulated translation is cheaper than
 * importing the shift system into the foundation layer — this file is layer 0 and must
 * not depend upward — and it cannot produce a false NEGATIVE, which is the direction
 * that matters: refusing a legal bake is a warning plus a fallback, while accepting an
 * illegal one is wrong heights.
 *
 * A false POSITIVE is possible if a mesh has a legitimate non-identity ancestor
 * transform, and that costs a warning and a fallback rather than a wrong number.
 */
function hasFloatingOriginOffset(mesh: THREE.Object3D): boolean {
  let node: THREE.Object3D | null = mesh.parent;
  while (node) {
    const p = node.position;
    if (p.x !== 0 || p.y !== 0 || p.z !== 0) return true;
    node = node.parent;
  }
  return false;
}

function buildMeshGrid(mesh: THREE.Mesh): TerrainHeightGrid {
  const geometry = mesh.geometry;
  const position = geometry?.getAttribute?.('position');
  if (!geometry || !position || position.itemSize !== 3 || position.count === 0) {
    return emptyGrid();
  }

  mesh.updateWorldMatrix(true, false);
  const local = new THREE.Vector3();
  const world = new THREE.Vector3();
  let minX = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  const worldPositions = new Float32Array(position.count * 2);
  const worldHeights = new Float32Array(position.count);

  for (let index = 0; index < position.count; index += 1) {
    local.fromBufferAttribute(position, index);
    world.copy(local).applyMatrix4(mesh.matrixWorld);
    const gridIndex = index * 2;
    worldPositions[gridIndex] = world.x;
    worldPositions[gridIndex + 1] = world.z;
    worldHeights[index] = world.y;
    minX = Math.min(minX, world.x);
    minZ = Math.min(minZ, world.z);
    maxX = Math.max(maxX, world.x);
    maxZ = Math.max(maxZ, world.z);
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minZ) || !Number.isFinite(maxX) || !Number.isFinite(maxZ)) {
    return emptyGrid();
  }
  const sizeX = Math.max(0.001, maxX - minX);
  const sizeZ = Math.max(0.001, maxZ - minZ);
  const fastPath = buildRegularGridSampler(minX, minZ, sizeX, sizeZ, worldPositions, worldHeights);

  return {
    minX,
    minZ,
    sizeX,
    sizeZ,
    resolution: fastPath?.resolution ?? TERRAIN_GRID_RESOLUTION,
    heights: fastPath?.heights ?? buildNearestGridHeights(minX, minZ, sizeX, sizeZ, worldPositions, worldHeights),
    hasMesh: true,
    sampleDirect: fastPath?.sample ?? null,
  };
}

function emptyGrid(): TerrainHeightGrid {
  return {
    minX: 0,
    minZ: 0,
    sizeX: 0,
    sizeZ: 0,
    resolution: 0,
    heights: new Float32Array(0),
    hasMesh: false,
    sampleDirect: null,
  };
}

/**
 * PlaneGeometry writes vertices in a regular row-major lattice, so the height
 * at any world XZ can be read directly from the lattice without building a
 * sampling grid at all.
 */
function buildRegularGridSampler(
  minX: number,
  minZ: number,
  sizeX: number,
  sizeZ: number,
  worldPositions: Float32Array,
  worldHeights: Float32Array,
): { resolution: number; heights: Float32Array; sample: (x: number, z: number) => number | null } | null {
  const count = worldHeights.length;
  if (count < 4) return null;

  // The lattice side is the largest n with n² ≤ count — for a perfect square
  // count, which every PlaneGeometry has, that is exactly sqrt(count).
  //
  // This used to be a `while ((columns + 1) * (columns + 1) <= count) columns += 1`
  // loop followed by `candidate = columns + 1`, which made candidate = side + 1
  // for every perfect square: 81 vertices gave candidate 10, 10² ≠ 81, null.
  // The fast path was therefore DEAD for every regular lattice and each bake
  // fell through to the 65² nearest-grid fallback — ~10⁸ ring-bucket probes for
  // a 400 m mesh, 95 seconds in the test suite and a multi-second freeze per
  // terrain-pen edit in the editor.
  const candidate = Math.floor(Math.sqrt(count));
  if (candidate * candidate !== count) return null;

  const stride = candidate;
  const resolution = candidate - 1;
  // The lattice is usable when every vertex sits exactly where the uniform
  // grid implied by its bounds says it must: x a function of the COLUMN
  // alone, z a function of the ROW alone, both at the constant pitch the
  // sample() closure below indexes with.
  //
  // This used to compare each vertex with its right/down neighbour and
  // demand the distance be under 1e-4 — which every real lattice fails,
  // because neighbours are a pitch (50 m on the editor's terrain plane)
  // apart. The fast path was therefore dead for every PlaneGeometry and
  // every bake fell through to the 65² nearest-grid fallback: ~10⁸ bucket
  // probes, 95+ seconds in the suite, a multi-second freeze per
  // terrain-pen edit.
  const pitchX = sizeX / resolution;
  const pitchZ = sizeZ / resolution;
  const latticeEpsilon = 0.001;
  let regular = true;
  for (let row = 0; row < candidate && regular; row += 1) {
    for (let column = 0; column < candidate; column += 1) {
      const index = row * stride + column;
      const px = worldPositions[index * 2];
      const pz = worldPositions[index * 2 + 1];
      if (Math.abs(px - (minX + column * pitchX)) > latticeEpsilon
        || Math.abs(pz - (minZ + row * pitchZ)) > latticeEpsilon) {
        regular = false;
        break;
      }
    }
  }
  if (!regular) return null;

  const heights = new Float32Array(count);
  heights.set(worldHeights);
  const xScale = resolution / sizeX;
  const zScale = resolution / sizeZ;

  return {
    resolution,
    heights,
    sample: (x: number, z: number): number | null => {
      const column = (x - minX) * xScale;
      const row = (z - minZ) * zScale;
      const c0 = Math.max(0, Math.min(resolution, Math.floor(column)));
      const r0 = Math.max(0, Math.min(resolution, Math.floor(row)));
      const c1 = Math.min(resolution, c0 + 1);
      const r1 = Math.min(resolution, r0 + 1);
      const tx = smoothstep(column - c0);
      const tz = smoothstep(row - r0);
      const h00 = heights[r0 * stride + c0];
      const h10 = heights[r0 * stride + c1];
      const h01 = heights[r1 * stride + c0];
      const h11 = heights[r1 * stride + c1];
      return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
    },
  };
}

function buildNearestGridHeights(
  minX: number,
  minZ: number,
  sizeX: number,
  sizeZ: number,
  worldPositions: Float32Array,
  worldHeights: Float32Array,
): Float32Array {
  const resolution = TERRAIN_GRID_RESOLUTION;
  const heights = new Float32Array((resolution + 1) * (resolution + 1));
  // Bucket size must ALSO scale with world size: with vertex-count-only
  // sizing, a huge low-density mesh (arena ground, skybox) produced
  // (sizeX/1) x (sizeZ/1) buckets — millions of empty arrays and a
  // RangeError that aborted the terrain stroke committing it.
  const bucketSize = Math.max(
    1,
    Math.ceil(Math.sqrt(worldHeights.length / 64)),
    Math.ceil(Math.max(sizeX, sizeZ) / 512),
  );
  const bucketsX = Math.max(1, Math.ceil(sizeX / bucketSize) + 1);
  const bucketsZ = Math.max(1, Math.ceil(sizeZ / bucketSize) + 1);
  const buckets: number[][] = Array.from({ length: bucketsX * bucketsZ }, () => []);

  for (let index = 0; index < worldHeights.length; index += 1) {
    const bx = Math.min(bucketsX - 1, Math.max(0, Math.floor((worldPositions[index * 2] - minX) / bucketSize)));
    const bz = Math.min(bucketsZ - 1, Math.max(0, Math.floor((worldPositions[index * 2 + 1] - minZ) / bucketSize)));
    buckets[bz * bucketsX + bx].push(index);
  }

  for (let row = 0; row <= resolution; row += 1) {
    for (let column = 0; column <= resolution; column += 1) {
      const x = minX + (column / resolution) * sizeX;
      const z = minZ + (row / resolution) * sizeZ;
      const bx = Math.min(bucketsX - 1, Math.max(0, Math.floor((x - minX) / bucketSize)));
      const bz = Math.min(bucketsZ - 1, Math.max(0, Math.floor((z - minZ) / bucketSize)));
      let closestIndex = 0;
      let closestDistance = Number.POSITIVE_INFINITY;
      for (let ring = 0; ring <= Math.max(bucketsX, bucketsZ); ring += 1) {
        let examined = false;
        for (let dz = -ring; dz <= ring; dz += 1) {
          for (let dx = -ring; dx <= ring; dx += 1) {
            if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
            const cx = bx + dx;
            const cz = bz + dz;
            if (cx < 0 || cz < 0 || cx >= bucketsX || cz >= bucketsZ) continue;
            for (const index of buckets[cz * bucketsX + cx]) {
              examined = true;
              const ddx = worldPositions[index * 2] - x;
              const ddz = worldPositions[index * 2 + 1] - z;
              const distance = ddx * ddx + ddz * ddz;
              if (distance < closestDistance) {
                closestDistance = distance;
                closestIndex = index;
              }
            }
          }
        }
        if (examined && closestDistance < bucketSize * bucketSize) break;
      }
      heights[row * (resolution + 1) + column] = worldHeights[closestIndex];
    }
  }

  return heights;
}

function sampleGrid(grid: TerrainHeightGrid | null, x: number, z: number): number | null {
  if (!grid?.hasMesh) return null;
  if (x < grid.minX || x > grid.minX + grid.sizeX || z < grid.minZ || z > grid.minZ + grid.sizeZ) return null;
  if (grid.sampleDirect) {
    const direct = grid.sampleDirect(x, z);
    return typeof direct === 'number' && Number.isFinite(direct) ? direct : null;
  }
  if (grid.heights.length === 0) return null;

  const column = (x - grid.minX) / grid.sizeX * grid.resolution;
  const row = (z - grid.minZ) / grid.sizeZ * grid.resolution;
  const c0 = Math.max(0, Math.min(grid.resolution, Math.floor(column)));
  const r0 = Math.max(0, Math.min(grid.resolution, Math.floor(row)));
  const c1 = Math.min(grid.resolution, c0 + 1);
  const r1 = Math.min(grid.resolution, r0 + 1);
  const tx = smoothstep(column - c0);
  const tz = smoothstep(row - r0);
  const stride = grid.resolution + 1;
  const h00 = grid.heights[r0 * stride + c0];
  const h10 = grid.heights[r0 * stride + c1];
  const h01 = grid.heights[r1 * stride + c0];
  const h11 = grid.heights[r1 * stride + c1];
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
}
