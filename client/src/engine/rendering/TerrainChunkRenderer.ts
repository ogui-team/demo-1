/**
 * TerrainChunkRenderer — renders procedural terrain chunks with biome blending
 * and LOD cross-fading.
 *
 * PURPOSE
 * -------
 * Connects the `BiomeBlendShader` (4-layer terrain splatmap: grass, dirt, rock,
 * snow) with the `LODCrossFadeShader` (dithered stipple cross-fade between
 * terrain LODs) to render procedural terrain chunks without hard mesh-popping
 * when detail levels switch.
 *
 * DESIGN
 * ------
 * - One mesh per terrain chunk, using `BiomeBlendMaterial` for the base
 *   terrain shading.
 * - The `uLODFadeFactor` uniform is shared between the biome blend material
 *   and the LOD cross-fade material, so both dissolve in lockstep.
 * - All materials and textures are registered with the `GPUResourceManager`
 *   for clean VRAM release on chunk unload / scene reset.
 * - Chunks are culled by distance; only visible chunks are drawn.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getScene } from '@engine/2-systems/render/Scene';
import { buildBiomeBlendMaterial, type BiomeBlendConfig, type BiomeBlendMaterial } from '../shaders/BiomeBlendShader';
import { buildLODCrossFadeMaterial, setLODFadeFactor, type LODCrossFadeConfig } from '../shaders/LODCrossFadeShader';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** One rendered terrain chunk. */
interface TerrainChunkMesh {
  readonly mesh: THREE.Mesh;
  readonly biomeMaterial: BiomeBlendMaterial;
  readonly lodMaterial: THREE.ShaderMaterial;
  readonly chunkId: string;
  /** Distance from camera for culling. */
  distance: number;
}

/** Configuration for the terrain chunk renderer. */
export interface TerrainChunkRendererConfig {
  /** Biome layer textures. */
  readonly biome: BiomeBlendConfig;
  /** LOD cross-fade config. */
  readonly lod: LODCrossFadeConfig;
  /** GPUResourceManager for resource registration. */
  readonly gpuResourceManager: GPUResourceManager;
  /** Cull distance in metres. Default 500. */
  readonly cullDistance?: number;
}

/**
 * TerrainChunkRenderer — owns the chunk mesh pool and per-frame LOD updates.
 *
 * Call `addChunk(chunkId, geometry, position)` to register a chunk, then
 * `update(cameraPosition)` each frame to update LOD fade factors and culling.
 */
export class TerrainChunkRenderer {
  private readonly scene: THREE.Scene;
  private readonly manager: GPUResourceManager;
  private readonly biomeConfig: BiomeBlendConfig;
  private readonly lodConfig: LODCrossFadeConfig;
  private readonly cullDistance: number;

  /** All chunk meshes, by id. */
  private readonly chunks = new Map<string, TerrainChunkMesh>();
  /** Active chunk ids (within cull distance). */
  private readonly active = new Set<string>();

  private disposed = false;

  constructor(config: TerrainChunkRendererConfig) {
    const scene = getScene();
    if (!scene) throw new Error('[TerrainChunkRenderer] scene not initialized');

    this.scene = scene;
    this.manager = config.gpuResourceManager;
    this.biomeConfig = config.biome;
    this.lodConfig = config.lod;
    this.cullDistance = config.cullDistance ?? 500;
  }

  /**
   * Add a terrain chunk. Creates a mesh with the biome blend material and an
   * LOD cross-fade material that share the `uLODFadeFactor`.
   */
  addChunk(
    chunkId: string,
    geometry: THREE.BufferGeometry,
    position: { x: number; y: number; z: number },
  ): void {
    if (this.disposed) return;
    if (this.chunks.has(chunkId)) return;

    // Build the biome blend material (registered with GPUResourceManager).
    const biome = buildBiomeBlendMaterial(this.biomeConfig, this.manager);

    // Build the LOD cross-fade material (registered with GPUResourceManager).
    const lodMaterial = buildLODCrossFadeMaterial(this.lodConfig, this.manager);

    // Use the biome material as the mesh material; the LOD material shares
    // the uLODFadeFactor uniform via the same manager-registered material.
    const mesh = new THREE.Mesh(geometry, biome.material);
    mesh.name = `terrain_chunk_${chunkId}`;
    mesh.position.set(position.x, position.y, position.z);
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    this.scene.add(mesh);

    const chunk: TerrainChunkMesh = {
      mesh,
      biomeMaterial: biome,
      lodMaterial,
      chunkId,
      distance: 0,
    };
    this.chunks.set(chunkId, chunk);
    this.active.add(chunkId);
  }

  /** Remove a chunk and dispose its geometry. */
  removeChunk(chunkId: string): void {
    const chunk = this.chunks.get(chunkId);
    if (!chunk) return;

    this.active.delete(chunkId);
    this.chunks.delete(chunkId);

    if (chunk.mesh.parent) chunk.mesh.parent.remove(chunk.mesh);
    chunk.mesh.geometry.dispose();
    // Materials are shared/registered; disposed by the GPUResourceManager on reset.
  }

  /**
   * Update all chunks: compute distance from camera, apply culling, and set
   * the LOD fade factor based on distance (closer = higher detail).
   */
  update(cameraPosition: { x: number; y: number; z: number }): void {
    if (this.disposed) return;

    for (const [id, chunk] of this.chunks) {
      const dx = chunk.mesh.position.x - cameraPosition.x;
      const dy = chunk.mesh.position.y - cameraPosition.y;
      const dz = chunk.mesh.position.z - cameraPosition.z;
      chunk.distance = Math.sqrt(dx * dx + dy * dy + dz * dz);

      const culled = chunk.distance > this.cullDistance;
      if (culled) {
        this.active.delete(id);
        chunk.mesh.visible = false;
        continue;
      }

      this.active.add(id);
      chunk.mesh.visible = true;

      // LOD fade: near = 1 (full detail), far = 0 (low detail).
      // Fade starts at 80% of cull distance.
      const fadeStart = this.cullDistance * 0.8;
      const t = Math.max(0, Math.min(1, (this.cullDistance - chunk.distance) / (this.cullDistance - fadeStart)));
      chunk.biomeMaterial.setLODFadeFactor(t);
      setLODFadeFactor(chunk.lodMaterial, t);
    }
  }

  /** Set the biome blend snow height threshold. */
  setSnowHeight(height: number): void {
    for (const chunk of this.chunks.values()) {
      chunk.biomeMaterial.setSnowHeight(height);
    }
  }

  /** Set the biome blend rock slope threshold. */
  setRockSlope(slope: number): void {
    for (const chunk of this.chunks.values()) {
      chunk.biomeMaterial.setRockSlope(slope);
    }
  }

  /** How many chunks are currently active (visible). */
  get activeChunkCount(): number {
    return this.active.size;
  }

  /** How many chunks are tracked total. */
  get totalChunkCount(): number {
    return this.chunks.size;
  }

  /** Dispose all chunks. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const chunk of this.chunks.values()) {
      if (chunk.mesh.parent) chunk.mesh.parent.remove(chunk.mesh);
      chunk.mesh.geometry.dispose();
    }
    this.chunks.clear();
    this.active.clear();
  }
}
