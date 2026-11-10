/**
 * Props component: scattered props, trees (forest + open-land), boulders,
 * floating islands, and ambient props.
 */

import * as THREE from 'three';
import type { WorldBuildContext } from './AureliaFrontierWorldBuilderContext';
import {
  AURELIA_FOREST_EDGE,
  AURELIA_ISLANDS,
  AURELIA_PLAYABLE_HALF,
  AURELIA_WORLD_HALF,
  AURELIA_WORLD_SIZE,
  getAureliaForestDensity,
  isAureliaDeepForest,
  isAureliaOceanAt,
} from './AureliaFrontierTerrain';
import { getQualityTier, getQualityTierProfile, QUALITY_TIER_PROFILES } from '@engine/2-systems/render/QualityTier';
import { setRaycastLayers } from '@engine/1-kernel/core/public-api';
import { seededRandom } from './AureliaFrontierWorldBuilder.shared';

export function buildProps(ctx: WorldBuildContext): void {
  buildTreesAroundCamp(ctx);
  buildForest(ctx);
  buildBoulders(ctx);
  buildOpenLandTrees(ctx);
  buildFloatingIslands(ctx);
  buildAmbientProps(ctx);
}

// ── Trees around the Sunwell camp ─────────────────────────────────────────

function buildTreesAroundCamp(ctx: WorldBuildContext): void {
  const campRand = seededRandom(0xc3a1f2b);
  const cx = 178;
  const cz = 128;
  const innerRadius = 18;
  const outerRadius = 52;
  const count = 36;

  for (let i = 0; i < count; i += 1) {
    const angle = campRand() * Math.PI * 2;
    const r = Math.sqrt(campRand()) * (outerRadius - innerRadius) + innerRadius;
    const x = cx + Math.cos(angle) * r;
    const z = cz + Math.sin(angle) * r;
    if (!isPlacementClear(ctx, x, z, 5)) continue;
    const y = ctx.groundAt(x, z);
    const density = getAureliaForestDensity(x, z);
    const verdant = x > AURELIA_FOREST_EDGE - 120;
    const trunkMaterial = verdant ? ctx.verdantBarkMaterial : ctx.barkMaterial;
    const canopyMaterial = verdant ? ctx.verdantLeafMaterial : ctx.leafMaterial;
    const height = 6 + campRand() * 8 + density * 3;
    const trunkRadius = 0.4 + campRand() * 0.3;
    ctx.instancedProps.addCylinder(
      `camp_tree_trunk_${i}`,
      ctx.unitCylinderGeometry,
      trunkMaterial,
      x,
      y + height / 2,
      z,
      trunkRadius,
      height,
    );
    const layers = 2 + Math.floor(campRand() * 3);
    for (let layer = 0; layer < layers; layer += 1) {
      const layerHeight = y + height * (0.62 + campRand() * 0.28) + layer * (1.8 + campRand() * 1.2);
      const layerRadius = 2.2 + campRand() * 1.6;
      ctx.instancedProps.addCone(
        `camp_tree_canopy_${i}_${layer}`,
        ctx.unitConeGeometry,
        layer % 2 === 0 ? canopyMaterial : ctx.leafDarkMaterial,
        x,
        layerHeight,
        z,
        layerRadius,
        3.2 + campRand() * 2.0,
      );
    }
    if (height > 14 && !isAureliaDeepForest(x, z)) ctx.addBlocker(x, y + 3, z, trunkRadius * 2.6, 6, trunkRadius * 2.6);
  }
}

// ── Forest ────────────────────────────────────────────────────────────────

function buildForest(ctx: WorldBuildContext): void {
  const TREE_COUNT = 20000;
  for (let index = 0; index < TREE_COUNT; index += 1) {
    const x = ctx.random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const z = ctx.random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const density = getAureliaForestDensity(x, z);
    if (isAureliaOceanAt(x, z)) continue;
    const verdant = x > AURELIA_FOREST_EDGE - 120;
    const bushRolls = density > 0.35 ? 2 : 1;
    for (let bush = 0; bush < bushRolls; bush += 1) {
      if (ctx.random() > Math.max(0.05, density * 0.75)) continue;
      const bx = x + (ctx.random() - 0.5) * 14;
      const bz = z + (ctx.random() - 0.5) * 14;
      if (!isPlacementClear(ctx, bx, bz, 3)) continue;
      const by = ctx.groundAt(bx, bz);
      const bushMaterial = verdant ? ctx.verdantLeafMaterial : (ctx.random() < 0.5 ? ctx.leafMaterial : ctx.leafDarkMaterial);
      const scale = 0.7 + ctx.random() * 1.4;
      ctx.instancedProps.addRock(
        'bush-blob',
        ctx.unitRockGeometry,
        bushMaterial,
        bx,
        by + scale * 0.35,
        bz,
        scale * (1.1 + ctx.random() * 0.5),
        ctx.random() * Math.PI,
        ctx.random() * Math.PI,
        ctx.random() * Math.PI,
      );
    }
    const treeChance = Math.max(0.04, density * 0.8);
    if (ctx.random() > treeChance) continue;
    if (!isPlacementClear(ctx, x, z, 6)) continue;

    const y = ctx.groundAt(x, z);
    const trunkMaterial = verdant ? ctx.verdantBarkMaterial : ctx.barkMaterial;
    const canopyMaterial = verdant ? ctx.verdantLeafMaterial : ctx.leafMaterial;
    const height = 8 + ctx.random() * 9 + density * 4;
    generateProceduralTree(ctx, x, y, z, trunkMaterial, canopyMaterial, height, 0.55 + ctx.random() * 0.2, `forest_tree_${index}`);
    if (height > 16 && !isAureliaDeepForest(x, z)) ctx.addBlocker(x, y + 3, z, 1.3, 6, 1.3);
    if ((index + 1) % 3000 === 0) {
      void ctx.report('Growing the Verdant Deep', 0.84 + 0.03 * (index / TREE_COUNT));
    }
  }
}

// ── Boulders ──────────────────────────────────────────────────────────────

function buildBoulders(ctx: WorldBuildContext): void {
  const ROCK_COUNT = 2500;
  for (let index = 0; index < ROCK_COUNT; index += 1) {
    const x = ctx.random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const z = ctx.random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    if (!isPlacementClear(ctx, x, z, 5)) continue;
    const y = ctx.groundAt(x, z);
    if (y < 16 && ctx.random() > 0.25) continue;
    const scale = 0.8 + ctx.random() * 2.6;
    ctx.instancedProps.addRock(
      index % 3 === 0 ? 'rock-dark' : 'rock-light',
      ctx.unitRockGeometry,
      index % 3 === 0 ? ctx.stoneDarkMaterial : ctx.stoneMaterial,
      x,
      y + scale * 0.4,
      z,
      scale,
      ctx.random() * Math.PI,
      ctx.random() * Math.PI,
      ctx.random() * Math.PI,
    );
    if (scale > 2) ctx.addBlocker(x, y + scale * 0.4, z, scale * 1.6, scale, scale * 1.6);
    if ((index + 1) % 300 === 0) {
      void ctx.report('Scattering boulders', 0.9 + 0.03 * (index / ROCK_COUNT));
    }
  }
}

// ── Open-land trees ───────────────────────────────────────────────────────

function buildOpenLandTrees(ctx: WorldBuildContext): void {
  const OPEN_LAND_TREE_COUNT = 500;
  for (let index = 0; index < OPEN_LAND_TREE_COUNT; index += 1) {
    const x = ctx.random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const z = ctx.random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const density = getAureliaForestDensity(x, z);
    if (isAureliaOceanAt(x, z)) continue;
    if (density > 0.15) continue;
    const verdant = x > AURELIA_FOREST_EDGE - 120;
    if (!isPlacementClear(ctx, x, z, 7)) continue;
    const y = ctx.groundAt(x, z);
    const trunkMaterial = verdant ? ctx.verdantBarkMaterial : ctx.barkMaterial;
    const canopyMaterial = verdant ? ctx.verdantLeafMaterial : ctx.leafMaterial;
    generateProceduralTree(ctx, x, y, z, trunkMaterial, canopyMaterial, 5 + ctx.random() * 6, 0.35 + ctx.random() * 0.2, `open_tree_${index}`);
    if ((index + 1) % 2000 === 0) {
      void ctx.report('Scattering open-land trees', 0.93 + 0.02 * (index / OPEN_LAND_TREE_COUNT));
    }
  }
}

// ── Floating islands ──────────────────────────────────────────────────────

function buildFloatingIslands(ctx: WorldBuildContext): void {
  for (const island of AURELIA_ISLANDS) {
    const { x, z, radius, y, rootDepth } = island;

    const capGeometry = new THREE.CylinderGeometry(radius, radius * 0.98, 3.2, 22, 1);
    const cap = new THREE.Mesh(capGeometry, ctx.islandRockMaterial);
    cap.position.set(x, y + 1.6, z);
    cap.castShadow = true;
    cap.receiveShadow = true;
    cap.userData.isLevelGeometry = true;
    ctx.tagStaticLevelCategory(cap, 'Floating Islands');
    setRaycastLayers(cap, ['world', 'noninteractive']);
    ctx.root.add(cap);

    const rootGeometry = new THREE.ConeGeometry(radius * 0.98, rootDepth, 20, 3);
    const rootMesh = new THREE.Mesh(rootGeometry, ctx.islandRockMaterial);
    rootMesh.position.set(x, y - rootDepth * 0.5, z);
    rootMesh.rotation.x = Math.PI;
    rootMesh.castShadow = true;
    rootMesh.userData.isLevelGeometry = true;
    ctx.tagStaticLevelCategory(rootMesh, 'Floating Islands');
    setRaycastLayers(rootMesh, ['world', 'noninteractive']);
    ctx.root.add(rootMesh);

    for (let stone = 0; stone < 10; stone += 1) {
      const angle = (stone / 10) * Math.PI * 2 + ctx.random() * 0.4;
      const distance = ctx.random() * (radius - 5);
      ctx.instancedProps.addRock(
        'island-stone',
        ctx.unitRockGeometry,
        ctx.islandRockMaterial,
        x + Math.cos(angle) * distance,
        y + 3.2 + ctx.random() * 1.2,
        z + Math.sin(angle) * distance,
        0.7 + ctx.random() * 1.6,
        ctx.random() * Math.PI,
        ctx.random() * Math.PI,
        ctx.random() * Math.PI,
      );
    }
  }
}

// ── Ambient world props ───────────────────────────────────────────────────

function buildAmbientProps(ctx: WorldBuildContext): void {
  const healthSystem = ctx.healthSystem;
  void healthSystem;

  const qualityTier = (globalThis as any).getQualityTier?.() ?? 'medium';
  const qualityProfile = (globalThis as any).getQualityTierProfile?.() ?? QUALITY_TIER_PROFILES.medium;
  const entityScale = qualityProfile.foliageDensityMultiplier;
  void qualityTier;
  void qualityProfile;
  void entityScale;
}

// ── Helpers ───────────────────────────────────────────────────────────────

function isPlacementClear(ctx: WorldBuildContext, x: number, z: number, roadClearance: number): boolean {
  if (x < -AURELIA_PLAYABLE_HALF + 6 || x > AURELIA_PLAYABLE_HALF - 6) return false;
  if (z < -AURELIA_PLAYABLE_HALF + 6 || z > AURELIA_PLAYABLE_HALF - 6) return false;
  if (isAureliaOceanAt(x, z)) return false;
  return true;
}

function generateProceduralTree(
  ctx: WorldBuildContext,
  x: number,
  y: number,
  z: number,
  trunkMat: THREE.Material,
  canopyMat: THREE.Material,
  height: number,
  trunkRadius: number,
  name: string,
): void {
  // Deterministic per-tree seed from name + position.
  let seed = 0;
  for (let i = 0; i < name.length; i += 1) {
    seed = (seed * 31 + name.charCodeAt(i)) | 0;
  }
  seed = (seed * 31 + ((x * 1000) | 0)) | 0;
  seed = (seed * 31 + ((z * 1000) | 0)) | 0;
  const treeRand = seededRandom(seed >>> 0);
  const curveSegments = 2 + Math.floor(treeRand() * 2);

  // Trunk: stacked cylinders with slight random offsets for a natural curve.
  let cumY = 0;
  const segHeight = height / curveSegments;
  for (let s = 0; s < curveSegments; s += 1) {
    const segR = trunkRadius * (0.85 + treeRand() * 0.2);
    const segH = segHeight * (0.8 + treeRand() * 0.4);
    const ox = (treeRand() - 0.5) * 0.3;
    const oz = (treeRand() - 0.5) * 0.3;
    ctx.instancedProps.addCylinder(
      'tree_trunk',
      ctx.unitCylinderGeometry,
      trunkMat,
      x + ox * (s + 1) * 0.5,
      y + cumY + segH / 2,
      z + oz * (s + 1) * 0.5,
      segR,
      segH,
    );
    cumY += segH;
  }

  // Canopy: 1-2 layers.
  const canopyLayers = 1 + Math.floor(treeRand() * 2);
  for (let layer = 0; layer < canopyLayers; layer += 1) {
    const layerHeight = y + height * (0.65 + treeRand() * 0.25) + layer * (2.0 + treeRand() * 1.5);
    const layerRadius = 2.4 + treeRand() * 1.4;
    const layerHeightCone = 3.0 + treeRand() * 2.0;
    const ox = (treeRand() - 0.5) * layerRadius * 0.5;
    const oz = (treeRand() - 0.5) * layerRadius * 0.5;
    ctx.instancedProps.addCone(
      'tree_canopy',
      ctx.unitConeGeometry,
      layer === 0 ? canopyMat : ctx.leafDarkMaterial,
      x + ox,
      layerHeight,
      z + oz,
      layerRadius,
      layerHeightCone,
    );
  }

  // Collider only on taller trees outside deep forest.
  if (height > 16 && !isAureliaDeepForest(x, z)) {
    ctx.addBlocker(x, y + height * 0.5, z, trunkRadius * 2.2, height * 0.6, trunkRadius * 2.2);
  }
}
