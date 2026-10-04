import * as THREE from 'three';

interface InstanceTransform {
  x: number;
  y: number;
  z: number;
  rotationX: number;
  rotationY: number;
  rotationZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

interface BatchDefinition {
  regionId: string;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  transforms: InstanceTransform[];
}

const REGION_GRID_SIZE = 3;
const REGION_SIZE = 1024 / REGION_GRID_SIZE;

/**
 * Map an instanced batch's authored prop name onto an editor Scene Hierarchy
 * category.
 *
 * Batches are keyed `${regionId}:${name}:${geometry.uuid}:${material.uuid}`, so
 * segment 1 is the authored name. Raw names like `tree-trunk` and
 * `fern-card` are meaningless as folder names, so they are grouped into
 * readable buckets. Order matters: the first matching prefix wins, so more
 * specific patterns must come before broader ones.
 */
function classifyPropBatch(batchKey: string): string {
  const name = batchKey.split(':')[1] ?? '';
  if (name.startsWith('rampart')) return 'Boundary Rampart';
  if (name.startsWith('tree-')) return 'Trees';
  if (name === 'rock' || name.startsWith('rock-')) return 'Rocks';
  if (name.endsWith('-card')) return 'Foliage';
  if (name.startsWith('bridge')) return 'Bridges';
  if (name.startsWith('field_')) return 'Farmland';
  if (name.endsWith('_foundation') || name.endsWith('_body')) return 'Buildings';
  if (name.startsWith('shattered_column')) return 'Ruins';
  return 'Structures';
}

function regionForPosition(x: number, z: number): string {
  const column = Math.max(0, Math.min(REGION_GRID_SIZE - 1, Math.floor((x + 512) / REGION_SIZE)));
  const row = Math.max(0, Math.min(REGION_GRID_SIZE - 1, Math.floor((z + 512) / REGION_SIZE)));
  return `sector_${row}_${column}`;
}

/**
 * Collects repeated props into four world quadrants. Each geometry/material pair
 * becomes one InstancedMesh per region, reducing thousands of renderer nodes to
 * a small fixed number of draw calls without flattening the world hierarchy.
 */
export class AureliaInstancedProps {
  private readonly batches = new Map<string, BatchDefinition>();
  private readonly meshes: THREE.InstancedMesh[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly position = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  /**
   * Scratch rotation for the instance loop. See `build` — it is the difference
   * between twenty-five thousand objects per world load and none.
   */
  private readonly euler = new THREE.Euler();
  private built = false;

  addBox(
    regionId: string,
    name: string,
    geometry: THREE.BoxGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    rotationY = 0,
  ): void {
    this.add(regionId, `${name}:box`, geometry, material, {
      x,
      y,
      z,
      rotationX: 0,
      rotationY,
      rotationZ: 0,
      scaleX: width,
      scaleY: height,
      scaleZ: depth,
    });
  }

  addCylinder(
    regionId: string,
    name: string,
    geometry: THREE.CylinderGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    radius: number,
    height: number,
    rotationY = 0,
  ): void {
    this.add(regionId, `${name}:cylinder`, geometry, material, {
      x,
      y,
      z,
      rotationX: 0,
      rotationY,
      rotationZ: 0,
      scaleX: radius,
      scaleY: height,
      scaleZ: radius,
    });
  }

  addCone(
    regionId: string,
    name: string,
    geometry: THREE.ConeGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    radius: number,
    height: number,
    rotationY = 0,
  ): void {
    this.add(regionId, `${name}:cone`, geometry, material, {
      x,
      y,
      z,
      rotationX: 0,
      rotationY,
      rotationZ: 0,
      scaleX: radius,
      scaleY: height,
      scaleZ: radius,
    });
  }

  addRock(
    regionId: string,
    name: string,
    geometry: THREE.IcosahedronGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    scale: number,
    rotationX: number,
    rotationY: number,
    rotationZ: number,
  ): void {
    this.add(regionId, `${name}:rock`, geometry, material, {
      x,
      y,
      z,
      rotationX,
      rotationY,
      rotationZ,
      scaleX: scale,
      scaleY: scale,
      scaleZ: scale,
    });
  }

  /**
   * Places a crossed-quad foliage card. Cards are instanced like every other
   * prop, so thousands of grass tufts still cost one draw call per sector.
   */
  addFoliageCard(
    regionId: string,
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    rotationY = 0,
  ): void {
    this.add(regionId, `${name}:card`, geometry, material, {
      x,
      y,
      z,
      rotationX: 0,
      rotationY,
      rotationZ: 0,
      // The unit cross-quad spans x/z in [-0.5, 0.5] and y in [0, 1], so width
      // must scale both horizontal axes and height scales y.
      scaleX: width,
      scaleY: height,
      scaleZ: width,
    });
  }

  build(parent: THREE.Group): void {
    if (this.built) return;
    this.built = true;

    for (const [key, batch] of this.batches) {
      const mesh = new THREE.InstancedMesh(batch.geometry, batch.material, batch.transforms.length);
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let minZ = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      let maxZ = Number.NEGATIVE_INFINITY;

      batch.transforms.forEach((transform, index) => {
        this.position.set(transform.x, transform.y, transform.z);
        // A REUSED scratch Euler, not `new THREE.Euler(...)` per instance.
        //
        // This is the single hottest line in the whole world build: five thousand
        // two hundred trees at four instances each, plus nine thousand grass cards
        // and nine hundred boulders, is roughly twenty-five thousand calls. Each
        // `new` here is a fresh object plus a garbage-collection slot, and the
        // values are overwritten immediately below — there is nothing to preserve
        // between iterations.
        //
        // `setFromEuler` reads the three fields and returns; it keeps no reference
        // to the object. A scratch declared OUTSIDE the loop and reset per
        // iteration is therefore exactly equivalent and allocates nothing.
        this.euler.set(transform.rotationX, transform.rotationY, transform.rotationZ);
        this.quaternion.setFromEuler(this.euler);
        this.scale.set(transform.scaleX, transform.scaleY, transform.scaleZ);
        this.matrix.compose(this.position, this.quaternion, this.scale);
        mesh.setMatrixAt(index, this.matrix);

        const radius = Math.max(Math.abs(transform.scaleX), Math.abs(transform.scaleY), Math.abs(transform.scaleZ));
        minX = Math.min(minX, transform.x - radius);
        minY = Math.min(minY, transform.y - radius);
        minZ = Math.min(minZ, transform.z - radius);
        maxX = Math.max(maxX, transform.x + radius);
        maxY = Math.max(maxY, transform.y + radius);
        maxZ = Math.max(maxZ, transform.z + radius);
      });

      mesh.name = `aurelia_instanced_${key}`;
      // Feed the editor's Scene Hierarchy. The batch key is
      // `${regionId}:${name}:${geometry.uuid}:${material.uuid}`, so the human
      // readable part we care about is segment 1.
      mesh.userData.staticLevelCategory = classifyPropBatch(key);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();

      const center = new THREE.Vector3(
        (minX + maxX) / 2,
        (minY + maxY) / 2,
        (minZ + maxZ) / 2,
      );
      const radius = center.distanceTo(new THREE.Vector3(minX, minY, minZ)) + 3;
      mesh.userData.cullCenter = { x: center.x, y: center.y, z: center.z };
      mesh.userData.cullRadius = radius;
      // 260 m, not 420.
      //
      // A batch is a SECTOR, and with `REGION_GRID_SIZE = 3` a sector is ~341 m
      // across. The culling test is `distance(camera, center) <= cullMaxDistance +
      // cullRadius`, and a sector's own radius is roughly 240 m — so a 420 m limit
      // evaluates to a ~660 m threshold against a 1024 m map. No sector was ever
      // far enough to cull, and the number was decorative.
      //
      // 260 m sits INSIDE the fog: `FogExp2(0x77939d, 0.0026)` gives an effective
      // visibility around 385 m, so a prop disappearing at ~500 m (260 + radius)
      // is already too deep in the haze to be identified. Anything further out
      // costs a shadow-map pass and a draw call to produce a silhouette nobody can
      // resolve.
      //
      // Not derived from the fog constant at runtime, which would be tidier and
      // wrong: the fog density is a look and this is a budget, and coupling them
      // means someone tuning the atmosphere silently halves the render distance.
      mesh.userData.cullMaxDistance = 260;
      mesh.userData.aureliaInstanced = true;
      mesh.userData.instanceCount = batch.transforms.length;
      parent.add(mesh);
      this.meshes.push(mesh);
    }
  }

  /**
   * Detaches and disposes the built instanced meshes. Call this when the world
   * root is torn down, not immediately after `build()`.
   */
  dispose(): void {
    for (const mesh of this.meshes) {
      mesh.removeFromParent();
      mesh.dispose();
    }
    this.meshes.length = 0;
    this.batches.clear();
    this.built = false;
  }

  /**
   * Drops the collected batch definitions while leaving the built meshes
   * attached to the world. Geometries and materials are intentionally kept
   * alive because the built InstancedMeshes still reference them and other
   * world meshes share the same materials.
   */
  releaseSources(): void {
    this.batches.clear();
  }

  private add(
    regionId: string,
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    transform: InstanceTransform,
  ): void {
    const key = `${regionId}:${name}:${geometry.uuid}:${material.uuid}`;
    const batch = this.batches.get(key) ?? {
      regionId,
      geometry,
      material,
      transforms: [],
    };
    batch.transforms.push({ ...transform });
    this.batches.set(key, batch);
  }
}

export function getAureliaRegionId(x: number, z: number): string {
  return regionForPosition(x, z);
}
