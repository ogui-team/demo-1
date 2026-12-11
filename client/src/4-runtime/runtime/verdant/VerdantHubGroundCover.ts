// File: client/src/4-runtime/runtime/verdant/VerdantHubGroundCover.ts
//
// GRASS THAT FOLLOWS THE PLAYER
// -----------------------------
// The hub's terrain is a heightfield with 20k trees and no ground cover. The
// demo's forest floor is a dense population of ferns and leaf cards; this module
// brings that population to the hub without rebuilding the world.
//
// It is a MOVING PATCH, not a world-space field: a fixed set of instanced grass
// tufts is rebuilt around the camera whenever the player has walked far enough.
// The patch is 90 m across and the rebuild is 12k samples of the shared frontier
// height function, which is the same function the terrain mesh uses — so the
// grass stands on the visible ground rather than on an approximation of it.
//
// WHY NOT A SHADER-WRAPPED FIELD
// ------------------------------
// A wrapping vertex shader would avoid the rebuild, but it cannot sample the
// terrain height without a height texture, and a flat patch would float over the
// hub's hills. The CPU rebuild is a bounded, occasional cost; the visual is
// correct on every slope.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getEngineLogger } from '@engine/0-foundation/logging';
import {
  KEMNADER_AURELIA_OFFSET_X,
  KEMNADER_AURELIA_OFFSET_Z,
  KEMNADER_LAKE_RADIUS,
  KEMNADER_WATER_Y,
} from '@shared/contracts';
import { createSeededRandom } from '@engine/2-systems/render/cinematic/ShowcaseNoise';
import { getQualityTierProfile } from '@engine/2-systems/render/QualityTier';
import { getAureliaWalkableSurfaceHeightAt } from '../coordinators/AureliaFrontierTerrain';

// 330 m square (was 110) with the SAME tier-scaled count → density 1/3: "spread
// 3× wider over 3× the space". The 110 m patch left a visible grass ring; 330 m
// pushes the edge past ground-level view, and the same count is a perf win (same
// tris, less overdraw). Cell-anchored to a 330 m grid so clients in one cell agree.
const PATCH_SIZE = 330;
const TUFT_COUNT = 16_000;
const LITTER_COUNT = 3_000;
const SAPLING_COUNT = 450;

/**
 * THE GRASS IS THE ONE FOLIAGE POPULATION THAT IGNORED THE QUALITY TIER.
 *
 * `QualityTierProfile.foliageDensityMultiplier` is documented to scale
 * "foliage / prop instance counts", and the world builder and the ambient
 * scatter both read it — but this module hardcoded 16,000 DoubleSide tufts,
 * 3,000 leaf cards and 450 saplings, all `frustumCulled = false`, so the
 * forced `low` tier (0.35) thinned everything EXCEPT the hub's ground cover.
 * A settings control whose value nothing reads is a field that lies: the
 * player picks Low and the densest, most overdraw-heavy population in the
 * world is the one thing that does not change.
 *
 * The tufts are flat cards drawn DoubleSide with a per-vertex wind shader, so
 * they are pure fill-rate cost — and the hub is the only mode that pays it.
 * Scaling the counts by the tier is the lever the tier already promises: at
 * `low` the patch drops to ~5,600 tufts / ~1,050 leaves / ~158 saplings, a
 * ~2.9× cut in ground-cover fill, while `high` keeps the authored density.
 */
function scaledCount(base: number): number {
  const density = getQualityTierProfile().foliageDensityMultiplier * zoneDensity;
  return Math.max(1, Math.round(base * density));
}

/**
 * Zone density (0..1+) set by the atmosphere from {@link resolveZoneStyle}: the
 * castle is sparse, the mountains treeless, the deep forest dense. Defaults to 1
 * (meadow) so a caller that never sets it is unchanged.
 */
let zoneDensity = 1;

export function setVerdantZoneDensity(multiplier: number): void {
  zoneDensity = Math.max(0, Number.isFinite(multiplier) ? multiplier : 1);
}

function buildTuftGeometry(): THREE.BufferGeometry {
  const blades = 2;
  const segments = 3;
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const base = new THREE.Color(0x1f4a22);
  const tip = new THREE.Color(0x7fcf4a);
  const color = new THREE.Color();
  const matrix = new THREE.Matrix4();
  const euler = new THREE.Euler();
  const vertex = new THREE.Vector3();

  for (let b = 0; b < blades; b += 1) {
    const yaw = (b / blades) * Math.PI * 2 + b * 0.4;
    euler.set(0.12 + b * 0.08, yaw, 0);
    matrix.makeRotationFromEuler(euler);
    const start = positions.length / 3;
    for (let i = 0; i <= segments; i += 1) {
      const y = i / segments;
      const width = 0.09 * Math.pow(1 - y, 0.7) + 0.004;
      for (const side of [-1, 1]) {
        vertex.set(side * width, y, Math.sin(y * 1.4) * 0.04).applyMatrix4(matrix);
        positions.push(vertex.x, vertex.y, vertex.z);
        uvs.push(side < 0 ? 0 : 1, y);
        color.copy(base).lerp(tip, y);
        colors.push(color.r, color.g, color.b);
      }
    }
    for (let i = 0; i < segments; i += 1) {
      const a = start + i * 2;
      indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function buildLitterGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array([
    0, 0, 0,
    -0.5, 0.02, 0.18,
    0, 0.04, 0.62,
    0.5, 0.02, 0.18,
  ]);
  const colors = new Float32Array([
    0.45, 0.28, 0.1,
    0.65, 0.42, 0.12,
    0.85, 0.6, 0.2,
    0.65, 0.42, 0.12,
  ]);
  const uvs = new Float32Array([0.5, 0, 0, 0.3, 0.5, 1, 1, 0.3]);
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.computeVertexNormals();
  return geometry;
}

function buildSaplingGeometry(): THREE.BufferGeometry {
  const trunkIndexed = new THREE.CylinderGeometry(0.08, 0.16, 1, 5, 1, false);
  trunkIndexed.translate(0, 0.5, 0);
  const trunk = trunkIndexed.toNonIndexed();
  trunkIndexed.dispose();
  const bark = new THREE.Color(0x5a4632);
  const trunkColors = new Float32Array(trunk.getAttribute('position').count * 3);
  for (let i = 0; i < trunk.getAttribute('position').count; i += 1) {
    trunkColors[i * 3] = bark.r;
    trunkColors[i * 3 + 1] = bark.g;
    trunkColors[i * 3 + 2] = bark.b;
  }
  trunk.setAttribute('color', new THREE.BufferAttribute(trunkColors, 3));

  const canopyIndexed = new THREE.IcosahedronGeometry(0.62, 0);
  canopyIndexed.scale(1, 0.85, 1);
  canopyIndexed.translate(0, 1.05, 0);
  const canopy = canopyIndexed.toNonIndexed();
  canopyIndexed.dispose();
  const leaf = new THREE.Color(0x3f8a3a);
  const leafColors = new Float32Array(canopy.getAttribute('position').count * 3);
  for (let i = 0; i < canopy.getAttribute('position').count; i += 1) {
    leafColors[i * 3] = leaf.r;
    leafColors[i * 3 + 1] = leaf.g;
    leafColors[i * 3 + 2] = leaf.b;
  }
  canopy.setAttribute('color', new THREE.BufferAttribute(leafColors, 3));

  const merged = mergeGeometries([trunk, canopy]);
  trunk.dispose();
  canopy.dispose();
  return merged;
}

function applyGrassWind(material: THREE.MeshLambertMaterial, time: { value: number }): void {
  material.onBeforeCompile = (shader: THREE.Shader) => {
    shader.uniforms.uGrassTime = time;
    shader.vertexShader = `uniform float uGrassTime;\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
#ifdef USE_INSTANCING
  float grassPhase = instanceMatrix[3].x * 0.7 + instanceMatrix[3].z * 0.5;
#else
  float grassPhase = 0.0;
#endif
  float grassBend = pow(clamp(position.y, 0.0, 1.0), 1.4);
  transformed.x += sin(uGrassTime * 1.4 + grassPhase) * 0.09 * grassBend;
  transformed.z += cos(uGrassTime * 1.1 + grassPhase * 1.3) * 0.07 * grassBend;`,
    );
  };
  material.customProgramCacheKey = () => 'verdant-hub-grass-wind';
}

export interface VerdantGroundCover {
  readonly group: THREE.Group;
  update(camera: THREE.PerspectiveCamera, elapsed: number, originX?: number, originY?: number, originZ?: number): void;
  /** Force the next update to rebuild (e.g. after a zone-density change). */
  invalidate(): void;
  dispose(): void;
}

export function buildVerdantGroundCover(): VerdantGroundCover {
  const tuftCount = scaledCount(TUFT_COUNT);
  const litterCount = scaledCount(LITTER_COUNT);
  const saplingCap = scaledCount(SAPLING_COUNT);
  const group = new THREE.Group();
  group.name = 'verdant-ground-cover';
  const time = { value: 0 };
  const geometry = buildTuftGeometry();
  const material = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    emissive: new THREE.Color(0x06180a),
    emissiveIntensity: 0.3,
  });
  applyGrassWind(material, time);
  const mesh = new THREE.InstancedMesh(geometry, material, tuftCount);
  mesh.name = 'verdant-grass';
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(mesh);

  const litterGeometry = buildLitterGeometry();
  const litterMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    emissive: new THREE.Color(0x1a0f06),
    emissiveIntensity: 0.2,
  });
  const litter = new THREE.InstancedMesh(litterGeometry, litterMaterial, litterCount);
  litter.name = 'verdant-leaf-litter';
  litter.frustumCulled = false;
  litter.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(litter);
  // No matrices until the first rebuild around the player; a default-identity
  // batch would draw 14k tufts at the world origin for one frame.
  mesh.count = 0;
  litter.count = 0;

  const saplingGeometry = buildSaplingGeometry();
  const saplingMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    flatShading: true,
  });
  const saplings = new THREE.InstancedMesh(saplingGeometry, saplingMaterial, saplingCap);
  saplings.name = 'verdant-saplings';
  saplings.frustumCulled = false;
  saplings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  saplings.count = 0;
  group.add(saplings);

  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const euler = new THREE.Euler();
  const color = new THREE.Color();
  const dark = new THREE.Color(0x2f6a2a);
  const light = new THREE.Color(0x9ad14f);
  const litterDark = new THREE.Color(0x7a4a1e);
  const litterLight = new THREE.Color(0xd8a04a);
  let lastCellX = Number.POSITIVE_INFINITY;
  let lastCellZ = Number.POSITIVE_INFINITY;
  let logged = false;

  function rebuild(camera: THREE.PerspectiveCamera, originX: number, originY: number, originZ: number): void {
    // Deterministic per world cell: two clients standing in the same 110 m cell
    // generate the same grass, litter and saplings. A single RNG advanced by the
    // camera path would make each client's undergrowth different.
    const cellX = Math.floor((camera.position.x + originX) / PATCH_SIZE);
    const cellZ = Math.floor((camera.position.z + originZ) / PATCH_SIZE);
    const baseX = cellX * PATCH_SIZE;
    const baseZ = cellZ * PATCH_SIZE;
    const rng = createSeededRandom((cellX * 73856093) ^ (cellZ * 19349663) ^ 0x9a55);
    // The camera is in render space (world - origin); the grass lives in the
    // level group, which the same origin shifts. Convert the camera into world
    // space before sampling and placing, or the patch lands one origin away
    // after the first rebase.
    const cx = camera.position.x + originX;
    const cz = camera.position.z + originZ;
    const feetY = camera.position.y + originY - 1.7;
    const lakeDx = cx - KEMNADER_AURELIA_OFFSET_X;
    const lakeDz = cz - KEMNADER_AURELIA_OFFSET_Z;
    const inLakeArea = lakeDx * lakeDx + lakeDz * lakeDz < KEMNADER_LAKE_RADIUS * KEMNADER_LAKE_RADIUS;
    for (let i = 0; i < tuftCount; i += 1) {
      const x = baseX + (rng() - 0.5) * PATCH_SIZE;
      const z = baseZ + (rng() - 0.5) * PATCH_SIZE;
      let y = getAureliaWalkableSurfaceHeightAt(x, z);
      if (inLakeArea && y < KEMNADER_WATER_Y - 0.2) {
        // The lake bed is the kelp forest's job; grass does not grow underwater.
        y = -9999;
      } else if (Math.abs(y - feetY) > 1.5) {
        y = feetY;
      }
      const size = 0.22 + rng() * 0.38;
      position.set(x, y, z);
      euler.set(0, rng() * Math.PI * 2, 0);
      quaternion.setFromEuler(euler);
      scale.set(size, size * (0.7 + rng() * 0.9), size);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(i, matrix);
      color.copy(dark).lerp(light, rng());
      mesh.setColorAt(i, color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

    for (let i = 0; i < litterCount; i += 1) {
      const x = baseX + (rng() - 0.5) * PATCH_SIZE;
      const z = baseZ + (rng() - 0.5) * PATCH_SIZE;
      let y = getAureliaWalkableSurfaceHeightAt(x, z);
      if (inLakeArea && y < KEMNADER_WATER_Y - 0.2) y = -9999;
      else if (Math.abs(y - feetY) > 1.5) y = feetY;
      const size = 0.6 + rng() * 1.3;
      position.set(x, y + 0.03, z);
      euler.set((rng() - 0.5) * 0.2, rng() * Math.PI * 2, (rng() - 0.5) * 0.2);
      quaternion.setFromEuler(euler);
      scale.setScalar(size);
      matrix.compose(position, quaternion, scale);
      litter.setMatrixAt(i, matrix);
      color.copy(litterDark).lerp(litterLight, rng());
      litter.setColorAt(i, color);
    }
    litter.instanceMatrix.needsUpdate = true;
    if (litter.instanceColor) litter.instanceColor.needsUpdate = true;

    let saplingCount = 0;
    for (let i = 0; i < saplingCap; i += 1) {
      const x = baseX + (rng() - 0.5) * PATCH_SIZE;
      const z = baseZ + (rng() - 0.5) * PATCH_SIZE;
      const y = getAureliaWalkableSurfaceHeightAt(x, z);
      if (inLakeArea && y < KEMNADER_WATER_Y - 0.2) continue;
      // No trees on the plaza/pad: the feet-height fallback that grass uses
      // would put a trunk through the stone.
      if (Math.abs(y - feetY) > 1.5) continue;
      const size = 0.8 + rng() * 0.9;
      position.set(x, y, z);
      euler.set(0, rng() * Math.PI * 2, 0);
      quaternion.setFromEuler(euler);
      scale.set(size, size * (0.9 + rng() * 0.4), size);
      matrix.compose(position, quaternion, scale);
      saplings.setMatrixAt(saplingCount, matrix);
      saplingCount += 1;
    }
    saplings.count = saplingCount;
    saplings.instanceMatrix.needsUpdate = true;

    mesh.count = tuftCount;
    litter.count = litterCount;
    lastCellX = cellX;
    lastCellZ = cellZ;
    if (!logged) {
      logged = true;
      getEngineLogger().info(
        'VerdantGround',
        `Grass patch at ${cx.toFixed(0)},${cz.toFixed(0)} · feet ${feetY.toFixed(2)} · ` +
          `${tuftCount} tufts + ${litterCount} leaves`,
      );
    }
  }

  return {
    group,
    update(camera: THREE.PerspectiveCamera, elapsed: number, originX = 0, originY = 0, originZ = 0): void {
      time.value = elapsed;
      const cellX = Math.floor((camera.position.x + originX) / PATCH_SIZE);
      const cellZ = Math.floor((camera.position.z + originZ) / PATCH_SIZE);
      if (cellX === lastCellX && cellZ === lastCellZ) return;
      rebuild(camera, originX, originY, originZ);
    },
    /** Force the next update to rebuild (e.g. after a zone-density change). */
    invalidate(): void {
      lastCellX = Number.NaN;
      lastCellZ = Number.NaN;
    },
    dispose(): void {
      group.removeFromParent();
      mesh.dispose();
      litter.dispose();
      saplings.dispose();
      geometry.dispose();
      material.dispose();
      litterGeometry.dispose();
      litterMaterial.dispose();
      saplingGeometry.dispose();
      saplingMaterial.dispose();
      group.clear();
    },
  };
}