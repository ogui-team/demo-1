/**
 * Paths component: stone road ribbons with stepping stones, field pads, and
 * rock prefabs at steep path spots.
 */

import * as THREE from 'three';
import type { WorldBuildContext } from './AureliaFrontierWorldBuilderContext';
import {
  AURELIA_ROADS,
  AURELIA_FOREST_EDGE,
  getAureliaTerrainHeight,
  isAureliaOceanAt,
  isAureliaDeepForest,
  isOutsideAureliaBounds,
} from './AureliaFrontierTerrain';
import { setRaycastLayers } from '@engine/1-kernel/core/public-api';
import {
  ROAD_STYLES,
  buildRoadStripGeometry,
  mergeRoadStripGeometries,
  type RoadSample,
} from '../../../assets/models/road_kit';
import { getTiledSurfaceTexture } from '@engine/2-systems/render/textures/SurfaceTextureLibrary';

export async function buildPaths(ctx: WorldBuildContext): Promise<void> {
  await ctx.report('Laying the stone paths', 0.34);

  const pathMaterial = new THREE.MeshLambertMaterial({
    map: getTiledSurfaceTexture({ family: 'stone_path', variant: 'cobble' }, 4, 4),
    color: 0xffffff,
    vertexColors: true,
    flatShading: true,
  });

  const ribbonParts: THREE.BufferGeometry[] = [];
  const stones: Array<{ x: number; y: number; z: number; radius: number; height: number }> = [];

  for (const road of AURELIA_ROADS) {
    const length = Math.hypot(road.b.x - road.a.x, road.b.z - road.a.z);
    const dx = (road.b.x - road.a.x) / length;
    const dz = (road.b.z - road.a.z) / length;
    const halfWidth = (road.width * 0.5) * 1.35;
    const heading = Math.atan2(dx, dz);
    const steps = Math.max(8, Math.ceil(length / 2));

    const style = {
      ...ROAD_STYLES.cobble,
      halfWidth,
      shoulder: 0.55,
    };
    const samples: RoadSample[] = [];
    for (let step = 0; step <= steps; step += 1) {
      const t = step / steps;
      const x = road.a.x + (road.b.x - road.a.x) * t;
      const z = road.a.z + (road.b.z - road.a.z) * t;
      samples.push({ x, z, y: ctx.groundAt(x, z), heading });
    }
    ribbonParts.push(buildRoadStripGeometry(samples, style, { groundAt: ctx.groundAt }));

    const stoneCount = Math.max(2, Math.floor(length / 12));
    for (let s = 0; s < stoneCount; s += 1) {
      const st = (s + 0.5) / stoneCount;
      const sx = road.a.x + (road.b.x - road.a.x) * st;
      const sz = road.a.z + (road.b.z - road.a.z) * st;
      stones.push({
        x: sx,
        y: ctx.groundAt(sx, sz) - 0.05,
        z: sz,
        radius: 0.5 + Math.random() * 0.4,
        height: 0.25 + Math.random() * 0.35,
      });
    }
  }

  for (const stone of stones) {
    const stepping = new THREE.Mesh(
      new THREE.CylinderGeometry(stone.radius, stone.radius * 0.9, stone.height, 6),
      ctx.stoneMaterial,
    );
    stepping.position.set(stone.x, stone.y + stone.height / 2, stone.z);
    stepping.rotation.x = (Math.random() - 0.5) * 0.2;
    stepping.rotation.z = (Math.random() - 0.5) * 0.2;
    stepping.castShadow = false;
    stepping.receiveShadow = true;
    setRaycastLayers(stepping, ['world', 'noninteractive']);
    ctx.root.add(stepping);
  }

  const paths = new THREE.Mesh(mergeRoadStripGeometries(ribbonParts), pathMaterial);
  paths.name = 'stone_paths';
  ctx.tagStaticLevelCategory(paths, 'Roads');
  paths.receiveShadow = true;
  paths.userData.isStonePath = true;
  setRaycastLayers(paths, ['world', 'noninteractive']);
  ctx.root.add(paths);

  // Rock prefabs at steep spots along the path.
  for (const road of AURELIA_ROADS) {
    const length = Math.hypot(road.b.x - road.a.x, road.b.z - road.a.z);
    const steps = Math.max(8, Math.ceil(length / 10));
    const dx = (road.b.x - road.a.x) / length;
    const dz = (road.b.z - road.a.z) / length;
    const px = -dz;
    const pz = dx;
    for (let step = 0; step <= steps; step += 1) {
      const t = step / steps;
      const cx = road.a.x + (road.b.x - road.a.x) * t;
      const cz = road.a.z + (road.b.z - road.a.z) * t;
      const halfWidth = (road.width * 0.5) * 1.35 + 2.2;
      for (const side of [-1, 1]) {
        const rx = cx + px * halfWidth * side;
        const rz = cz + pz * halfWidth * side;
        const ry = ctx.groundAt(rx, rz);
        const slope =
          Math.abs(ctx.groundAt(rx + px * 1, rz + pz * 1) - ry) +
          Math.abs(ctx.groundAt(rx - px * 1, rz - pz * 1) - ry);
        if (slope > 0.5 && Math.random() < 0.4) {
          const rock = new THREE.Mesh(
            new THREE.BoxGeometry(0.7, 0.5, 0.9),
            ctx.stoneMaterial,
          );
          rock.position.set(rx, ry + 0.25, rz);
          rock.rotation.y = Math.random() * Math.PI;
          rock.castShadow = false;
          rock.receiveShadow = true;
          setRaycastLayers(rock, ['world', 'noninteractive']);
          ctx.root.add(rock);
        }
      }
    }
  }

  // ── Fields ────────────────────────────────────────────────────────────────
  await ctx.report('Sowing the lowland fields', 0.38);
  const fields = [
    { x: -128, z: 178, w: 74, d: 44, rotation: 0.1 },
    { x: -196, z: 6, w: 62, d: 38, rotation: -0.22 },
    { x: 118, z: 208, w: 68, d: 40, rotation: 0.32 },
    { x: 168, z: 44, w: 58, d: 36, rotation: -0.12 },
    { x: -58, z: -104, w: 66, d: 38, rotation: 0.18 },
    { x: 236, z: -168, w: 60, d: 40, rotation: -0.28 },
  ];

  for (const field of fields) {
    const cos = Math.cos(field.rotation);
    const sin = Math.sin(field.rotation);
    for (let row = 0; row < 6; row += 1) {
      const offsetZ = -field.d / 2 + (row + 0.5) * (field.d / 6);
      const wx = field.x + offsetZ * sin;
      const wz = field.z - offsetZ * cos;
      const width = field.w - row * 3;
      const stripDepth = field.d / 7;
      ctx.addBox('field_strip', wx, ctx.groundAt(wx, wz) + 0.06, wz, width, 0.12, stripDepth,
        row % 2 === 0 ? ctx.fieldAMaterial : ctx.fieldBMaterial, field.rotation);
    }
    for (const side of [-1, 1]) {
      const fx = field.x + side * field.w * 0.5 * cos;
      const fz = field.z - side * field.w * 0.5 * sin;
      ctx.addBox('field_fence', fx, ctx.groundAt(fx, fz) + 0.9, fz, 0.28, 1.8, field.d + 4, ctx.woodMaterial, field.rotation);
    }

    // Hay bales at field edges — visual dressing, no colliders.
    for (let i = 0; i < 4; i += 1) {
      const bx = field.x + (i % 2 === 0 ? -field.w * 0.45 : field.w * 0.45);
      const bz = field.z + (i < 2 ? -field.d * 0.45 : field.d * 0.45);
      const hay = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.7, 8), ctx.fieldBMaterial);
      hay.name = `field_hay_bale_${i}`;
      hay.position.set(bx, ctx.groundAt(bx, bz) + 0.35, bz);
      hay.rotation.x = Math.PI / 2;
      hay.castShadow = false;
      hay.receiveShadow = true;
      setRaycastLayers(hay, ['world', 'noninteractive']);
      ctx.root.add(hay);
    }
  }
}
