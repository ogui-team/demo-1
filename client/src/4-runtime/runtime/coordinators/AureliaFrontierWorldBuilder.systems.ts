/**
 * Systems component: population zones (enemy spawners with gizmos) and
 * static collider registration with the collision authority.
 */

import * as THREE from 'three';
import type { WorldBuildContext } from './AureliaFrontierWorldBuilderContext';
import {
  AURELIA_PLAYABLE_HALF,
  AURELIA_SEA_LEVEL,
  isAureliaWalkable,
} from './AureliaFrontierTerrain';
import { AURELIA_SPAWN_ZONES } from '@shared/contracts';
import type { AureliaZoneEnemy } from '@shared/contracts';
import { EDITOR_OVERLAY_GROUP_NAME } from '../../editor/EditorOverlayVisibility';
import { distanceSquared } from './AureliaFrontierWorldBuilder.shared';
import { setRaycastLayers } from '@engine/1-kernel/core/public-api';

const AURELIA_MAX_LIVE_ENEMY_RIGS = 192;

export function buildSystems(ctx: WorldBuildContext): void {
  buildPopulationZones(ctx);
  buildStaticColliders(ctx);
}

// ── Population Zones ──────────────────────────────────────────────────────

function buildPopulationZones(ctx: WorldBuildContext): void {
  const RING_SEGMENTS = 48;
  const overlayRoot = new THREE.Group();
  overlayRoot.name = EDITOR_OVERLAY_GROUP_NAME;
  ctx.root.add(overlayRoot);

  const totalPopulationCap = AURELIA_SPAWN_ZONES.reduce(
    (sum: number, z: { populationCap: number }) => sum + z.populationCap,
    0,
  );

  for (const zone of AURELIA_SPAWN_ZONES) {
    const placedSites: { x: number; z: number }[] = [];
    for (let index = 0; index < zone.spawnerCount; index++) {
      for (let attempt = 0; attempt < 60; attempt++) {
        const angle = ctx.random() * Math.PI * 2;
        const distance = Math.sqrt(ctx.random()) * zone.radius;
        const x = zone.x + Math.cos(angle) * distance;
        const z = zone.z + Math.sin(angle) * distance;
        if (!isAureliaWalkable(x, z)) continue;
        const y = ctx.groundAt(x, z);
        if (y < AURELIA_SEA_LEVEL + 0.5) continue;
        const minSeparation = zone.spawnRadius * 2;
        if (placedSites.some((site) => distanceSquared(site, { x, z }) < minSeparation * minSeparation)) continue;
        placedSites.push({ x, z });

        const spawner = ctx.entityManager?.createEntity('AureliaEnemySpawner', {
          position: { x, y: y + 0.2, z },
          rotation: { x: 0, y: 0, z: 0 },
        });
        if (!spawner) break;
        spawner.addComponent({
          name: 'enemySpawner',
          data: {
            aureliaZoneId: zone.id,
            zone: zone.label,
            biome: zone.biome,
            zoneLevel: zone.level,
            levelVariance: zone.levelVariance,
            locked: zone.locked,
            maxAlive: Math.max(1, Math.floor(
              (AURELIA_MAX_LIVE_ENEMY_RIGS * (totalPopulationCap > 0
                ? zone.populationCap / totalPopulationCap
                : 1 / AURELIA_SPAWN_ZONES.length))
              / Math.max(1, placedSites.length),
            )),
            spawnRadius: zone.spawnRadius,
            spawnIntervalSec: 9,
            hideInPlay: false,
            enemyPool: zone.roster.map((entry: AureliaZoneEnemy) => ({
              enemyType: entry.enemyType,
              variantId: entry.variantId,
              weight: entry.weight,
              packRole: entry.packRole,
            })),
          },
        });

        const gizmo = new THREE.Group();
        gizmo.name = `aurelia_spawner_gizmo_${zone.id}`;

        const column = new THREE.Mesh(
          new THREE.CylinderGeometry(0.35, 0.35, 6, 8, 1, true),
          new THREE.MeshBasicMaterial({
            color: zone.locked ? 0xd08a5f : 0x5fd0c8,
            transparent: true,
            opacity: 0.28,
            depthTest: false,
            side: THREE.DoubleSide,
          }),
        );
        column.position.set(x, 3, z);
        gizmo.add(column);

        const makeRing = (radius: number, opacity: number): THREE.Line => {
          const positions = new Float32Array((RING_SEGMENTS + 1) * 3);
          for (let i = 0; i <= RING_SEGMENTS; i++) {
            const a = (i / RING_SEGMENTS) * Math.PI * 2;
            positions[i * 3] = x + Math.cos(a) * radius;
            positions[i * 3 + 1] = y + 0.35;
            positions[i * 3 + 2] = z + Math.sin(a) * radius;
          }
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
          const line = new THREE.Line(
            geometry,
            new THREE.LineBasicMaterial({
              color: zone.locked ? 0xd08a5f : 0x5fd0c8,
              transparent: true,
              opacity,
              depthTest: false,
            }),
          );
          line.renderOrder = 900;
          line.userData.editorNonPickable = true;
          return line;
        };

        gizmo.add(makeRing(zone.spawnRadius, 0.4));
        gizmo.add(makeRing(zone.radius, 0.7));
        gizmo.renderOrder = 900;
        overlayRoot.add(gizmo);

        break;
      }
    }
  }
}

// ── Static Colliders ──────────────────────────────────────────────────────

function buildStaticColliders(ctx: WorldBuildContext): void {
  const collisionAuthority = ctx.collisionAuthority;

  const CHUNK_SIZE = 600;
  let batchedBoxes: Array<{
    id: string;
    position: { x: number; y: number; z: number };
    halfExtents: { x: number; y: number; z: number };
  }> = [];

  const boundaryHalf = AURELIA_PLAYABLE_HALF - 3;
  const boundaryThick = 6;
  const boundaryHeight = 40;
  const boundarySpan = AURELIA_PLAYABLE_HALF * 2;
  const boundaryY = boundaryHeight * 0.5;
  ctx.addBlocker(boundaryHalf, boundaryY, 0, boundaryThick, boundaryHeight, boundarySpan);
  ctx.addBlocker(-boundaryHalf, boundaryY, 0, boundaryThick, boundaryHeight, boundarySpan);
  ctx.addBlocker(0, boundaryY, boundaryHalf, boundarySpan, boundaryHeight, boundaryThick);
  ctx.addBlocker(0, boundaryY, -boundaryHalf, boundarySpan, boundaryHeight, boundaryThick);

  for (let start = 0; start < ctx.blockers.length; start += CHUNK_SIZE) {
    const slice = ctx.blockers.slice(start, start + CHUNK_SIZE);
    if (collisionAuthority !== undefined) {
      for (let i = 0; i < slice.length; i += 1) {
        const blocker = slice[i];
        if (!blocker) continue;
        batchedBoxes.push({
          id: `aurelia-blocker-${start + i}`,
          position: { x: blocker.x, y: blocker.y, z: blocker.z },
          halfExtents: {
            x: blocker.width * 0.5,
            y: blocker.height * 0.5,
            z: blocker.depth * 0.5,
          },
        });
      }
    } else {
      for (const blocker of slice) {
        const entity = ctx.entityManager?.createEntity('AureliaStaticCollider', {
          position: { x: blocker.x, y: blocker.y, z: blocker.z },
          rotation: { x: 0, y: 0, z: 0 },
        });
        if (!entity) continue;
        entity.addComponent({
          name: 'collider',
          data: {
            shape: 'box',
            size: { width: blocker.width, height: blocker.height, depth: blocker.depth },
            isTrigger: false,
          },
        });
        ctx.tagGeneratedBoundsEntity(entity, 'static-world-bounds');
      }
    }
    void ctx.report(
      'Settling the foundations',
      0.95 + 0.04 * (start / Math.max(1, ctx.blockers.length)),
    );
  }

  if (collisionAuthority !== undefined && batchedBoxes.length > 0) {
    const registered = collisionAuthority.batchRegisterStaticColliders(batchedBoxes);
    collisionAuthority.setDeclaredStructureColliders(ctx.structureBoxes);
    console.log(
      `[Aurelia] Frontier geometry BUILT: ${ctx.structureBoxes.length} structure boxes, `
      + `checksum ${collisionAuthority.getLocalColliderChecksum()}. `
      + `Server advertises ${collisionAuthority.getRemoteColliderChecksum() ?? '(none)'} `
      + `for '${collisionAuthority.getRemoteColliderMapId()}'.`,
    );
    const fingerprint = collisionAuthority.verifyRemoteColliderChecksum();
    if (fingerprint === 'unavailable') {
      console.warn(
        '[Aurelia] Frontier geometry was NOT verified against the server: no collider '
        + 'checksum was delivered. Either the server is too old to send one, or this '
        + 'builder and the network client hold different collision-authority instances. '
        + 'Line-of-sight geometry is unverified for this session.',
      );
    }
    const broadphase = collisionAuthority.getBroadphaseDebugState();
    console.log(
      `[Aurelia] Batched ${registered} static colliders in one pass — `
      + `no ECS entities. Broadphase: ${(broadphase['boxes'] as number)} boxes in `
      + `${(broadphase['cells'] as number)} cells of `
      + `${(broadphase['cellSizeMeters'] as number)}m. `
      + `Built geometry: ${ctx.structureBoxes.length} boxes, checksum `
      + `${collisionAuthority.getLocalColliderChecksum()} (${fingerprint} vs server).`,
    );
    batchedBoxes = [];
  } else if (collisionAuthority === undefined) {
    console.warn(
      '[Aurelia] No collision authority on the builder context — falling back to '
      + 'one ECS entity per static collider. The load will be slow. '
      + 'Check that getLevelBuilderContext() passes `collisionAuthority`.',
    );
  }
}
