/**
 * Barrier component: level boundary rock wall along the playable edge.
 */

import * as THREE from 'three';
import type { WorldBuildContext } from './AureliaFrontierWorldBuilderContext';
import { AURELIA_PLAYABLE_HALF, isAureliaOceanAt } from './AureliaFrontierTerrain';
import { setRaycastLayers } from '@engine/1-kernel/core/public-api';

export function buildBarrier(ctx: WorldBuildContext): void {
  for (let index = 0; index < 340; index += 1) {
    const angle = (index / 340) * Math.PI * 2;
    const radius = AURELIA_PLAYABLE_HALF + 8 + (ctx.random() - 0.5) * 16;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    if (isAureliaOceanAt(x, z)) continue;
    const scale = 10 + ctx.random() * 9;
    ctx.instancedProps.addRock(
      'rampart-rock',
      ctx.unitRockGeometry,
      ctx.stoneDarkMaterial,
      x,
      ctx.groundAt(x, z) + scale * 0.3,
      z,
      scale,
      ctx.random() * Math.PI,
      ctx.random() * Math.PI,
      ctx.random() * Math.PI,
    );
  }
}
