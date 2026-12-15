/**
 * FoliageRenderer — high-performance GPU InstancedMesh renderer for foliage.
 *
 * PURPOSE
 * -------
 * Renders grass clumps, bushes, coniferous/deciduous trees, and rock scatter as
 * GPU-instanced meshes. Instances are distributed per terrain chunk based on
 * the BiomeBlendShader splatmap weights (grass grows on the grass layer, rocks
 * on the rock layer, etc.), with distance-based density reduction and frustum
 * culling for maximum framerates at tens of thousands of instances.
 *
 * DESIGN
 * ------
 * - One InstancedMesh per foliage type (grass, bush, tree, rock), each with its
 *   own geometry and the shared FoliageWindMaterial.
 * - `scatter(chunkId, chunkCenter, biomeWeights, instanceCount)` distributes
 *   instances within a chunk's bounding box, weighted by the biome splatmap
 *   weights so grass only appears on grassy terrain.
 * - Distance-based density: far chunks get fewer instances (LOD by count).
 * - Frustum culling via three.js's built-in `frustumCulled`.
 * - All geometries, materials, and textures registered with the GPUResourceManager.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getScene } from '@engine/2-systems/render/Scene';
import { buildFoliageWindMaterial, type FoliageWindMaterial } from '../shaders/FoliageWindShader';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** Foliage type. */
export type FoliageType = 'grass' | 'bush' | 'tree' | 'rock';

/** Per-type instance data. */
interface FoliageInstances {
  readonly mesh: THREE.InstancedMesh;
  readonly material: FoliageWindMaterial;
  /** Per-instance: [x, y, z, scale, typeOffset] × capacity. */
  readonly data: Float32Array;
  readonly capacity: number;
  activeCount: number;
}

/** Biome splatmap weights (from BiomeBlendShader). */
export interface BiomeWeights {
  grass: number;
  dirt: number;
  rock: number;
  snow: number;
}

/** Configuration for the foliage renderer. */
export interface FoliageRendererConfig {
  /** Max instances per type. Default 40000. */
  readonly maxInstancesPerType?: number;
  /** Base density per type (instances per chunk area). */
  readonly baseDensity?: Partial<Record<FoliageType, number>>;
  /** Distance at which density starts reducing. Default 100. */
  readonly densityFadeStart?: number;
  /** Distance at which density is zero. Default 400. */
  readonly densityFadeEnd?: number;
  /** GPUResourceManager for resource registration. */
  readonly gpuResourceManager: GPUResourceManager | null;
}

/**
 * FoliageRenderer — owns the foliage InstancedMeshes and per-frame updates.
 *
 * Call `scatter()` per chunk to (re)distribute instances, then `update()`
 * each frame to advance wind time.
 */
export class FoliageRenderer {
  private readonly scene: THREE.Scene;
  private readonly manager: GPUResourceManager | null;
  private readonly maxInstancesPerType: number;
  private readonly baseDensity: Record<FoliageType, number>;
  private readonly densityFadeStart: number;
  private readonly densityFadeEnd: number;

  /** One InstancedMesh per foliage type. */
  private readonly foliage = new Map<FoliageType, FoliageInstances>();

  /** Scratch vector, reused every frame. */
  private readonly v = new THREE.Vector3();

  private disposed = false;

  constructor(config: FoliageRendererConfig) {
    const scene = getScene();
    if (!scene) throw new Error('[FoliageRenderer] scene not initialized');

    this.scene = scene;
    this.manager = config.gpuResourceManager;
    this.maxInstancesPerType = config.maxInstancesPerType ?? 40000;
    this.baseDensity = {
      grass: config.baseDensity?.grass ?? 8,
      bush: config.baseDensity?.bush ?? 2,
      tree: config.baseDensity?.tree ?? 0.5,
      rock: config.baseDensity?.rock ?? 1,
    };
    this.densityFadeStart = config.densityFadeStart ?? 100;
    this.densityFadeEnd = config.densityFadeEnd ?? 400;

    this.buildFoliageType('grass', new THREE.SphereGeometry(0.15, 6, 6), 0x4a7c59);
    this.buildFoliageType('bush', new THREE.SphereGeometry(0.6, 8, 8), 0x3a5a45);
    this.buildFoliageType('tree', new THREE.ConeGeometry(0.8, 3, 8), 0x2d4a35);
    this.buildFoliageType('rock', new THREE.BoxGeometry(1, 1, 1), 0x7a7a7a);
  }

  /** Build the InstancedMesh and material for one foliage type. */
  private buildFoliageType(
    type: FoliageType,
    geometry: THREE.BufferGeometry,
    color: number,
  ): void {
    const capacity = this.maxInstancesPerType;
    const material = buildFoliageWindMaterial({ color }, this.manager);

    const data = new Float32Array(capacity * 5);
    const dataAttr = new THREE.InstancedBufferAttribute(data, 5);
    dataAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceData', dataAttr);

    const mesh = new THREE.InstancedMesh(geometry, material.material, capacity);
    mesh.frustumCulled = true;
    mesh.visible = false;
    mesh.count = 0;
    this.scene.add(mesh);

    const instances: FoliageInstances = {
      mesh,
      material,
      data,
      capacity,
      activeCount: 0,
    };
    this.foliage.set(type, instances);
  }

  /**
   * Scatter instances for one terrain chunk.
   *
   * @param chunkId — unique chunk identifier.
   * @param chunkCenter — chunk centre in world space.
   * @param chunkSize — chunk half-size in metres.
   * @param biomeWeights — splatmap weights from BiomeBlendShader.
   * @param cameraPosition — for distance-based density reduction.
   */
  scatter(
    chunkId: string,
    chunkCenter: { x: number; y: number; z: number },
    chunkSize: number,
    biomeWeights: BiomeWeights,
    cameraPosition: { x: number; y: number; z: number },
  ): void {
    if (this.disposed) return;

    // Distance-based density multiplier.
    const dx = chunkCenter.x - cameraPosition.x;
    const dz = chunkCenter.z - cameraPosition.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    let densityMult = 1;
    if (dist > this.densityFadeStart) {
      densityMult = Math.max(0, 1 - (dist - this.densityFadeStart) / (this.densityFadeEnd - this.densityFadeStart));
    }

    // For each foliage type, compute instance count from biome weight.
    const typeCounts: Record<FoliageType, number> = {
      grass: Math.floor(this.baseDensity.grass * biomeWeights.grass * densityMult),
      bush: Math.floor(this.baseDensity.bush * biomeWeights.dirt * densityMult),
      tree: Math.floor(this.baseDensity.tree * (biomeWeights.dirt + biomeWeights.grass) * densityMult),
      rock: Math.floor(this.baseDensity.rock * biomeWeights.rock * densityMult),
    };

    for (const [type, instances] of this.foliage) {
      const count = Math.min(typeCounts[type], instances.capacity);
      instances.mesh.count = count;
      instances.mesh.visible = count > 0;
      instances.activeCount = count;

      const data = instances.data;
      for (let i = 0; i < count; i++) {
        const o = i * 5;
        // Random position within the chunk's bounding box.
        const rx = (Math.random() - 0.5) * 2 * chunkSize;
        const ry = 0;
        const rz = (Math.random() - 0.5) * 2 * chunkSize;
        const scale = 0.8 + Math.random() * 0.4;
        const typeOffset = Math.random(); // per-instance variation for wind phase

        data[o] = chunkCenter.x + rx;
        data[o + 1] = chunkCenter.y + ry;
        data[o + 2] = chunkCenter.z + rz;
        data[o + 3] = scale;
        data[o + 4] = typeOffset;
      }

      const attr = instances.mesh.geometry.attributes.instanceData as THREE.InstancedBufferAttribute;
      attr.needsUpdate = true;
    }
  }

  /** Remove all instances for a chunk (called on chunk unload). */
  clearChunk(): void {
    if (this.disposed) return;
    for (const instances of this.foliage.values()) {
      instances.mesh.count = 0;
      instances.mesh.visible = false;
      instances.activeCount = 0;
    }
  }

  /** Advance wind time on all foliage materials. Call once per frame. */
  update(dt: number): void {
    if (this.disposed) return;
    for (const instances of this.foliage.values()) {
      instances.material.advanceTime(dt);
    }
  }

  /** Set wind direction for all foliage. */
  setWindDirection(x: number, z: number): void {
    for (const instances of this.foliage.values()) {
      instances.material.setWindDirection(x, z);
    }
  }

  /** Set wind strength for all foliage. */
  setWindStrength(strength: number): void {
    for (const instances of this.foliage.values()) {
      instances.material.setWindStrength(strength);
    }
  }

  /** Set wind speed for all foliage. */
  setWindSpeed(speed: number): void {
    for (const instances of this.foliage.values()) {
      instances.material.setWindSpeed(speed);
    }
  }

  /** Total active instances across all types. */
  get totalInstanceCount(): number {
    let n = 0;
    for (const instances of this.foliage.values()) n += instances.activeCount;
    return n;
  }

  /** Dispose all foliage. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const instances of this.foliage.values()) {
      if (instances.mesh.parent) instances.mesh.parent.remove(instances.mesh);
      instances.mesh.geometry.dispose();
      instances.material.material.dispose();
    }
    this.foliage.clear();
  }
}
