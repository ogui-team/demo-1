/**
 * Water component: the full-world ocean surface and the scoped Kemnader Stausee
 * lake surface, plus the Kemnader lakeside district (whitebox village, trees,
 * pier). All additive — nothing outside the Kemnader region is affected.
 */

import * as THREE from 'three';
import type { WorldBuildContext } from './AureliaFrontierWorldBuilderContext';
import {
  AURELIA_SEA_LEVEL,
  KEMNADER_AURELIA_OFFSET_X,
  KEMNADER_AURELIA_OFFSET_Z,
  KEMNADER_LAKE_FEATHER,
  KEMNADER_LAKE_RADIUS,
  KEMNADER_WATER_Y,
} from '@shared/contracts';
import { setRaycastLayers } from '@engine/1-kernel/core/public-api';

export function buildWater(ctx: WorldBuildContext): void {
  // ── Ocean ─────────────────────────────────────────────────────────────────
  const sea = new THREE.Mesh(
    new THREE.PlaneGeometry(10000, 10000, 1, 1),
    ctx.waterMaterial,
  );
  sea.name = 'aurelia_ocean';
  sea.userData.isAureliaWater = true;
  sea.userData.staticLevelCategory = 'Ocean';
  sea.rotation.x = -Math.PI / 2;
  sea.position.y = AURELIA_SEA_LEVEL;
  sea.renderOrder = 1;
  sea.onBeforeRender = () => {
    const time = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
    ctx.waterTex.offset.set((time * 0.02) % 1, (time * 0.011) % 1);
  };
  setRaycastLayers(sea, ['world', 'noninteractive']);
  ctx.root.add(sea);

  // ── Kemnader lake water surface ───────────────────────────────────────────
  const lakeOuterRadius = KEMNADER_LAKE_RADIUS + KEMNADER_LAKE_FEATHER;
  const lakeWater = new THREE.Mesh(
    new THREE.CircleGeometry(lakeOuterRadius, 64),
    ctx.waterMaterial,
  );
  lakeWater.name = 'kemnader_lake_water';
  lakeWater.userData.isKemnaderWater = true;
  lakeWater.userData.staticLevelCategory = 'Ocean';
  lakeWater.rotation.x = -Math.PI / 2;
  lakeWater.position.set(KEMNADER_AURELIA_OFFSET_X, KEMNADER_WATER_Y, KEMNADER_AURELIA_OFFSET_Z);
  lakeWater.renderOrder = 2;
  lakeWater.onBeforeRender = () => {
    const time = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
    ctx.waterTex.offset.set((time * 0.03) % 1, (time * 0.015) % 1);
  };
  setRaycastLayers(lakeWater, ['world', 'noninteractive']);
  ctx.root.add(lakeWater);

  // ── Kemnader district: lakeside village + trees ──────────────────────────
  buildKemnaderDistrict(ctx);
}

function buildKemnaderDistrict(ctx: WorldBuildContext): void {
  const kemnaderStone = ctx.material(0x7a7872);
  const kemnaderStoneDark = ctx.material(0x5a5752);
  const kemnaderWood = ctx.material(0x6c462a);
  const kemnaderRoof = ctx.material(0x2b1b13);

  // ---- Kemnader houses (whitebox: foundation slab, walls, pitched roof) ----
  const kemnaderHouses: Array<{ x: number; z: number; w: number; h: number; d: number }> = [
    { x: 4650, z: -1550, w: 14, h: 8, d: 10 },
    { x: 4780, z: -1420, w: 12, h: 7, d: 14 },
    { x: 4900, z: -1580, w: 16, h: 9, d: 12 },
    { x: 4820, z: -1380, w: 10, h: 6, d: 10 },
  ];

  for (const house of kemnaderHouses) {
    const y = ctx.groundAt(house.x, house.z);
    ctx.addBox(
      `kemnader_house_body_${house.x}_${house.z}`,
      house.x,
      y - 0.6,
      house.z,
      house.w,
      1.2,
      house.d,
      kemnaderStoneDark,
    );
    ctx.addBox(
      `kemnader_house_walls_${house.x}_${house.z}`,
      house.x,
      y + 3.4,
      house.z,
      house.w,
      house.h,
      house.d,
      kemnaderStone,
    );
    const roofY = y + house.h + 1.2;
    ctx.addBox(
      `kemnader_house_roof_${house.x}_${house.z}`,
      house.x,
      roofY + 1.2,
      house.z,
      house.w * 1.25,
      2.4,
      house.d * 1.25,
      kemnaderRoof,
    );
    ctx.addCollider(house.x, y + house.h * 0.5, house.z, house.w, house.h, house.d);
  }

  // ---- Kemnader trees (conifer: trunk cylinder + cone canopy) ----
  const kemnaderTreeSites: Array<{ x: number; z: number }> = [
    { x: 4300, z: -1200 },
    { x: 4400, z: -1000 },
    { x: 4100, z: -1700 },
    { x: 4000, z: -2000 },
    { x: 3900, z: -800 },
    { x: 4500, z: -1650 },
    { x: 4600, z: -1300 },
    { x: 4950, z: -1600 },
    { x: 5050, z: -1400 },
    { x: 5150, z: -1500 },
  ];

  for (const site of kemnaderTreeSites) {
    const y = ctx.groundAt(site.x, site.z);
    const trunkH = 2.5 + ctx.random() * 1.5;
    ctx.instancedProps.addCylinder(
      'kemnader_tree_trunk',
      ctx.unitCylinderGeometry,
      ctx.barkMaterial,
      site.x,
      y + trunkH * 0.5,
      site.z,
      0.45,
      trunkH,
    );
    ctx.instancedProps.addCone(
      'kemnader_tree_canopy',
      ctx.unitConeGeometry,
      ctx.verdantLeafMaterial,
      site.x,
      y + trunkH + 1.5,
      site.z,
      2.2,
      4.5,
    );
  }

  // ---- Kemnader pier (extends from east shore into the lake) ----
  const pierBaseX = 4500;
  const pierBaseZ = -1500;
  const pierSegments = 5;
  for (let i = 0; i < pierSegments; i += 1) {
    const px = pierBaseX + i * 6;
    const pz = pierBaseZ + i * -2;
    const py = Math.max(ctx.groundAt(px, pz), KEMNADER_WATER_Y - 0.8);
    ctx.addBox(`kemnader_pier_${i}`, px, py + 0.5, pz, 4, 1, 3, kemnaderWood);
    ctx.addBlocker(px, py + 0.5, pz, 4, 1, 3);
  }
}
