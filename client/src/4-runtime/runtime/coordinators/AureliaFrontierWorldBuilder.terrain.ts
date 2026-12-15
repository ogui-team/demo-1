/**
 * Terrain mesh component: 16×16 chunk lattice, computed off-main-thread in
 * TerrainWorker, then assembled as Three.js meshes on the main thread.
 */

import * as THREE from 'three';
import type { WorldBuildContext } from './AureliaFrontierWorldBuilderContext';
import { AURELIA_TERRAIN_CHUNKS_PER_SIDE, AURELIA_WORLD_HALF, AURELIA_WORLD_SIZE } from './AureliaFrontierTerrain';
import { setRaycastLayers } from '@engine/1-kernel/core/public-api';
import { TerrainWorkerClient } from '../../../workers/TerrainWorkerClient';

const TERRAIN_SEGMENTS = 512;
// Sourced from AureliaFrontierTerrain (the one definition the prop terrain
// gate also reads) — a second literal here is how the two lattices drift.
const TERRAIN_CHUNKS = AURELIA_TERRAIN_CHUNKS_PER_SIDE;

export function buildTerrain(ctx: WorldBuildContext): Promise<void> {
  const terrainMaterial = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
    side: THREE.DoubleSide,
    map: ctx.terrainTex,
  });

  const terrainWorker = new TerrainWorkerClient();
  return terrainWorker.init({
    seed: 0xa17e11a,
    worldHalf: AURELIA_WORLD_HALF,
    worldSize: AURELIA_WORLD_SIZE,
    terrainSegments: TERRAIN_SEGMENTS,
    terrainChunks: TERRAIN_CHUNKS,
    seaLevel: -1.6,
  }).then(() => terrainWorker.buildAllChunks()).then((chunkData) => {
    terrainWorker.dispose();
    for (const chunk of chunkData) {
      const { chunkX, chunkZ, positions, colors, uvs, indices } = chunk;
      const terrainChunkSegments = TERRAIN_SEGMENTS / TERRAIN_CHUNKS;
      const terrainChunkVerts = terrainChunkSegments + 1;
      const terrainChunkMetres = AURELIA_WORLD_SIZE / TERRAIN_CHUNKS;
      const worldHalf = AURELIA_WORLD_HALF;
      const vertexCount = terrainChunkVerts * terrainChunkVerts;
      const centreX = -worldHalf + (chunkX + 0.5) * terrainChunkMetres;
      const centreZ = -worldHalf + (chunkZ + 0.5) * terrainChunkMetres;

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();

      const chunkMesh = new THREE.Mesh(geometry, terrainMaterial);
      chunkMesh.name = `aurelia_terrain_${chunkX}_${chunkZ}`;
      chunkMesh.userData.isStaticLevelGround = true;
      chunkMesh.userData.aureliaTerrain = true;
      chunkMesh.userData.staticLevelCategory = 'Terrain';
      chunkMesh.rotation.x = -Math.PI / 2;
      chunkMesh.position.set(centreX, 0, centreZ);
      chunkMesh.receiveShadow = true;
      setRaycastLayers(chunkMesh, ['world', 'noninteractive']);
      ctx.root.add(chunkMesh);
    }
  });
}
