/**
 * DRIFT BOMB CLASSIC MAP GENERATOR
 *
 * Builds the `drift_bomb_classic` layout as regular editor entities
 * (whitebox floor / walls / cover + team spawn markers). Every piece is a
 * normal `Whitebox`/`SpawnMarker` entity with render + collider +
 * editorPlacement components, so the author can select, move, rotate and
 * rescale anything with the editor gizmo, then Ctrl+S to persist.
 *
 * Pure over plain {x,y,z} data plus a small `build` entry that takes the
 * editor adapters (entityManager, entityRenderer) and stamps the geometry.
 *
 * Arena footprint: ~120 m × 120 m, centred on (0, 0), floor at y = 0.
 * Layout mirrors the classic defusal archetype:
 *   T Spawn (south)  -> Mid -> CT Spawn (north)
 *   Site A (east)    <- Clash -> Site B (west)
 */

import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { createRenderComponent } from '../../../2-systems/gameplay/game/components/RenderComponent';
import { createBoxCollider } from '../../../2-systems/gameplay/game/components/ColliderComponent';
import { createSpawnPointComponent } from '../../../2-systems/gameplay/game/components/SpawnPointComponent';

type SpawnTeam = 'attacker' | 'defender' | 'neutral';

interface EditorAdapters {
  entityManager: {
    createEntity(type: string, transform?: { position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number } }): {
      id: string;
      type: string;
      addComponent(component: { name: string; data: any }): void;
      getPosition(): { x: number; y: number; z: number };
    };
  };
  entityRenderer: {
    syncEntity(entity: { id: string }): void;
  };
}

interface BoxDef {
  position: { x: number; y: number; z: number };
  size: { x: number; y: number; z: number };
  rotation?: { x: number; y: number; z: number };
  color: number;
  label: string;
  static?: boolean;
}

interface SpawnMarkerDef {
  position: { x: number; y: number; z: number };
  team: SpawnTeam;
  label: string;
}

const WHITE = 0xf1f3f5;
const FLOOR = 0xe8e4d4;
const WALL = 0x9a917e;
const COVER = 0x8a7c6b;
const TEAM_ATTACKER = 0xf44336; // red
const TEAM_DEFENDER = 0x2196f3; // blue
const SITE = 0x4caf50; // green

const SIDE = 120;
const HALF = SIDE / 2;
const WALL_H = 4;
const WALL_T = 1;

/** Floor slab centred on origin. */
const FLOOR_DEF: BoxDef = {
  position: { x: 0, y: -0.5, z: 0 },
  size: { x: SIDE, y: 1, z: SIDE },
  color: FLOOR,
  label: 'Floor',
  static: true,
};

/** Perimeter walls (box keeps the floor inside). */
const WALL_DEFS: BoxDef[] = [
  { position: { x: 0, y: WALL_H / 2, z: -HALF }, size: { x: SIDE, y: WALL_H, z: WALL_T }, color: WALL, label: 'Wall South', static: true },
  { position: { x: 0, y: WALL_H / 2, z: HALF }, size: { x: SIDE, y: WALL_H, z: WALL_T }, color: WALL, label: 'Wall North', static: true },
  { position: { x: -HALF, y: WALL_H / 2, z: 0 }, size: { x: WALL_T, y: WALL_H, z: SIDE }, color: WALL, label: 'Wall West', static: true },
  { position: { x: HALF, y: WALL_H / 2, z: 0 }, size: { x: WALL_T, y: WALL_H, z: SIDE }, color: WALL, label: 'Wall East', static: true },
];

/** Mid cover: a few crates between the two spawns. */
const COVER_DEFS: BoxDef[] = [
  { position: { x: 0, y: 1, z: -14 }, size: { x: 8, y: 2, z: 8 }, color: COVER, label: 'Cover Mid South' },
  { position: { x: 0, y: 1, z: 14 }, size: { x: 8, y: 2, z: 8 }, color: COVER, label: 'Cover Mid North' },
  { position: { x: -14, y: 1, z: 0 }, size: { x: 8, y: 2, z: 8 }, color: COVER, label: 'Cover Mid West' },
  { position: { x: 14, y: 1, z: 0 }, size: { x: 8, y: 2, z: 8 }, color: COVER, label: 'Cover Mid East' },
];

/** Site A (east) and Site B (west) markers — flat green pads + raise. */
const SITE_DEFS: BoxDef[] = [
  { position: { x: 34, y: 0, z: 14 }, size: { x: 14, y: 0.4, z: 14 }, color: SITE, label: 'Site A (Spot 1)' },
  { position: { x: -34, y: 0, z: -14 }, size: { x: 14, y: 0.4, z: 14 }, color: SITE, label: 'Site B (Spot 2)' },
];

/** Team spawn zones. */
const SPAWN_MARKERS: SpawnMarkerDef[] = [
  { position: { x: 0, y: 0, z: -44 }, team: 'attacker', label: 'T Spawn' },
  { position: { x: 0, y: 0, z: -38 }, team: 'attacker', label: 'T Spawn' },
  { position: { x: 0, y: 0, z: -32 }, team: 'attacker', label: 'T Spawn' },
  { position: { x: 0, y: 0, z: 44 }, team: 'defender', label: 'CT Spawn' },
  { position: { x: 0, y: 0, z: 38 }, team: 'defender', label: 'CT Spawn' },
  { position: { x: 0, y: 0, z: 32 }, team: 'defender', label: 'CT Spawn' },
];

function stampBox(adapters: EditorAdapters, def: BoxDef): void {
  const entity = adapters.entityManager.createEntity('Whitebox', {
    position: def.position,
    rotation: def.rotation ?? { x: 0, y: 0, z: 0 },
  });
  entity.addComponent({
    name: 'render',
    data: createRenderComponent('box', def.color, {
      width: def.size.x,
      height: def.size.y,
      depth: def.size.z,
    }, { flatShading: true, textureMode: 'prototypeGrid' }),
  });
  entity.addComponent({
    name: 'collider',
    data: createBoxCollider(def.size.x, def.size.y, def.size.z, {
      isStatic: def.static ?? true,
      showDebug: false,
    }),
  });
  entity.addComponent({
    name: 'editorPlacement',
    data: {
      serialize: true,
      kind: 'whitebox',
      entityType: 'Whitebox',
      isWhitebox: true,
      paintable: true,
      label: def.label,
      buildMode: 'stamp',
    },
  });
  adapters.entityRenderer.syncEntity(entity);
  gameBus.emit('EDITOR_WHITEBOX_CREATED', {
    entityId: entity.id,
    center: def.position,
    size: def.size,
    timestamp: Engine.time.now(),
  });
}

function stampSpawnMarker(adapters: EditorAdapters, def: SpawnMarkerDef): void {
  const entity = adapters.entityManager.createEntity('SpawnMarker', {
    position: def.position,
    rotation: { x: 0, y: 0, z: 0 },
  });
  entity.addComponent({
    name: 'render',
    data: createRenderComponent('box', def.team === 'attacker' ? TEAM_ATTACKER : TEAM_DEFENDER, {
      width: 2,
      height: 2,
      depth: 2,
    }, { flatShading: true, transparent: true, opacity: 0.5 }),
  });
  entity.addComponent({
    name: 'collider',
    data: createBoxCollider(2, 2, 2, { isStatic: true, isTrigger: true, showDebug: false }),
  });
  entity.addComponent({
    name: 'spawnPoint',
    data: createSpawnPointComponent({
      team: def.team,
      weight: 1,
      radius: 1.5,
      enabled: true,
      modeFilter: ['drift_bomb'],
    }),
  });
  entity.addComponent({
    name: 'editorPlacement',
    data: {
      serialize: true,
      kind: 'spawnMarker',
      entityType: 'SpawnMarker',
      isWhitebox: false,
      paintable: true,
      label: def.label,
      buildMode: 'stamp',
    },
  });
  adapters.entityRenderer.syncEntity(entity);
  gameBus.emit('EDITOR_WHITEBOX_CREATED', {
    entityId: entity.id,
    center: def.position,
    size: { x: 2, y: 2, z: 2 },
    timestamp: Engine.time.now(),
  });
}

/**
 * Stamp the complete classic layout into the live editor scene.
 *
 * Safe to call repeatedly: each call adds a fresh copy. Authors are expected
 * to Clear Level first when they want a clean regeneration, then Save World.
 */
export function buildDriftBombClassicMap(adapters: EditorAdapters): { entityCount: number } {
  let count = 0;
  stampBox(adapters, FLOOR_DEF);
  count += 1;
  for (const def of WALL_DEFS) {
    stampBox(adapters, def);
    count += 1;
  }
  for (const def of COVER_DEFS) {
    stampBox(adapters, def);
    count += 1;
  }
  for (const def of SITE_DEFS) {
    stampBox(adapters, def);
    count += 1;
  }
  for (const def of SPAWN_MARKERS) {
    stampSpawnMarker(adapters, def);
    count += 1;
  }
  return { entityCount: count };
}
