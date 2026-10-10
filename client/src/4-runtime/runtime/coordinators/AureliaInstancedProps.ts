import * as THREE from 'three';
import { AURELIA_WORLD_HALF, AURELIA_WORLD_SIZE } from './AureliaFrontierTerrain';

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
// Derived from the world, not a literal: this used to duplicate the old
// 1024 m extent, which silently clamped every batch outside it into the
// edge sectors.
const REGION_SIZE = AURELIA_WORLD_SIZE / REGION_GRID_SIZE;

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
  const column = Math.max(0, Math.min(REGION_GRID_SIZE - 1, Math.floor((x + AURELIA_WORLD_HALF) / REGION_SIZE)));
  const row = Math.max(0, Math.min(REGION_GRID_SIZE - 1, Math.floor((z + AURELIA_WORLD_HALF) / REGION_SIZE)));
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
      // GROUND COVER DOES NOT CAST SHADOWS.
      //
      // castShadow was true for every batch, and the shadow pass paid for all of
      // it. A grass card is a flat quad lying on the floor: its shadow is a dark
      // line on itself, invisible, and it costs a full shadow-map pass. A bush blob
      // is a 1 m rock at the base of a tree whose shadow already covers it.
      //
      // WHY THIS IS NOT JUST A DISTANCE CULL
      // ------------------------------------
      // The per-light frustum test is what stops far objects entering the shadow
      // map, and it works — see CullingSystem, which stopped clearing
      // it - see CullingSystem, which stopped clearing rustumCulled.
      // per SECTOR, so its bounding sphere spans the whole sector: if any corner
      // of the sector is in the light's frustum the entire batch is submitted.
      // On a 10 km map with 3x3 sectors the shadow frustum covers most of it, so
      // the distance test barely culls these. The PROP NAME is the lever that does.
      //
      // Trees keep theirs: a canopy shadow on the ground is one of the few things
      // that makes an open field read as a place. So does every structural batch,
      // because a building with no shadow reads as a decal.
      const propName = key.split(':')[1] ?? '';
      mesh.castShadow = !(propName.endsWith('-card') || propName === 'bush-blob');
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
      // 900 m, not 260 — and the old number was wrong by arithmetic, not by taste.
      //
      // THE BUG
      // -------
      // This limit was justified as "260 m sits inside the fog: FogExp2(0x77939d, 0.0026)
      // gives an effective visibility around 385 m, so a prop disappearing at ~500 m is
      // already too deep in the haze to be identified."
      //
      // FogExp2 is `exp(-(d * density)^2)`, so that density gives:
      //
      //   half-bright          320 m
      //   5 % remaining         666 m
      //   1 % remaining         825 m
      //
      // A tree culled at 260 m is therefore about 60 % visible, and the far edge of a
      // sector (~500 m) is nearer 15 % than "unidentifiable". The number was set from a
      // miscalculation, so it culled geometry the player can plainly see — and because
      // the limit is radial, that read as "trees disappear in certain directions", which
      // is exactly what it looks like when you are looking toward the far side of a
      // region.
      //
      // It only became VISIBLE recently: `CullingSystem.update()` had no call site, so
      // `cullMaxDistance` was written and never read. `bootstrapClientRuntime` now drives
      // it every frame, and `registerStaticLevelGeometryForCulling` registers every batch
      // (an `InstancedMesh` is a `Mesh`), so an inert budget became an enforced one and
      // the arithmetic error started culling the forest.
      //
      // THE NUMBER NOW
      // -------------
      // 900 m is past 1 % remaining (825 m), so a prop is only dropped once the haze has
      // genuinely swallowed it, and the fog — not this test — remains the thing that
      // decides what the player can see. Against a 1024 m map it still culls the far
      // corner from the opposite side, which is correct: nothing there is resolvable.
      // The camera's far plane is 5000 m, so projection is not the binding limit.
      //
      // Still not read from the fog constant at runtime, and that reasoning holds: the
      // density is a look and this is a budget, and coupling them means someone tuning
      // the atmosphere silently halves the render distance. What was missing is the
      // other half — nothing TESTED the relationship, so the number drifted. The
      // invariant now lives in `AureliaInstancedProps.cullBudget.test.ts`.
      mesh.userData.cullMaxDistance = 1500;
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
