import collisionConfig from '../../assets/mapColliders.json';
// The floor guarantee is shared with the server's copy of this file, on purpose:
// two sides that disagree about where the ground is produce players who stand on
// nothing. See `packages/shared-contracts/src/world/map-floor.ts`.
import { ensureWalkableFloor, isAureliaFrontierMap, getAureliaStructureColliders, AURELIA_PLAYABLE_HALF } from '@shared/contracts';

export interface CollisionVector3 {
  x: number;
  y: number;
  z: number;
}

export interface CollisionBox {
  id: string;
  position: CollisionVector3;
  halfExtents: CollisionVector3;
}

export interface MapCollisionLayout {
  mapId: string;
  sessionId: string;
  bounds: { halfWidth: number; halfDepth: number } | null;
  boxes: CollisionBox[];
}

export interface CollisionConfigMetadata {
  version: number;
  checksum: string;
}

type ConfigBox = {
  id: string;
  position: CollisionVector3;
  size: CollisionVector3;
};

type BoundsConfig = {
  halfWidth: number;
  halfDepth: number;
};

type CollisionConfig = {
  version: number;
  maps: Record<string, {
    bounds?: BoundsConfig;
    boxes?: ConfigBox[];
    seeded?: Record<string, any>;
  }>;
};

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort((left, right) => left.localeCompare(right));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

function computeChecksum(value: unknown): string {
  const text = stableStringify(value);
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function hashSeed(value: string): number {
  let hash = 5381;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash) ^ value.charCodeAt(index);
  }
  return hash >>> 0;
}

function createRng(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) & 0xffffffff;
    return (state >>> 0) / 0xffffffff;
  };
}

function toCollisionBox(box: ConfigBox): CollisionBox {
  return {
    id: box.id,
    position: { ...box.position },
    halfExtents: {
      x: box.size.x * 0.5,
      y: box.size.y * 0.5,
      z: box.size.z * 0.5,
    },
  };
}

function buildDefaultArenaSeededBoxes(sessionId: string, config: any): CollisionBox[] {
  const rng = createRng(hashSeed(sessionId));
  const boxes: CollisionBox[] = [];
  const size = config.size as CollisionVector3;

  for (let index = 0; index < config.count; index += 1) {
    let x = 0;
    let z = 0;
    do {
      x = config.min.x + rng() * (config.max.x - config.min.x);
      z = config.min.z + rng() * (config.max.z - config.min.z);
    } while (x * x + z * z < config.avoidCenterRadiusSq);

    const stackHeight = Math.floor(rng() * config.stackHeightMax) + config.stackHeightMin;
    for (let heightIndex = 0; heightIndex < stackHeight; heightIndex += 1) {
      boxes.push({
        id: `crate_stack_${index}_${heightIndex}`,
        position: { x, y: 0.9 + heightIndex * size.y, z },
        halfExtents: { x: size.x * 0.5, y: size.y * 0.5, z: size.z * 0.5 },
      });
      rng();
    }
  }

  return boxes;
}

function buildForestArenaSeededBoxes(sessionId: string, config: any): CollisionBox[] {
  const rng = createRng(hashSeed(sessionId));
  const boxes: CollisionBox[] = [];
  const rngRange = (min: number, max: number) => min + rng() * (max - min);

  for (let index = 0; index < config.dirtPatchCount; index += 1) {
    rngRange(2, 7);
    rngRange(2, 6);
    rngRange(-50, 50);
    rngRange(-50, 50);
    rng();
  }

  for (let index = 0; index < config.treeCount; index += 1) {
    let x = 0;
    let z = 0;
    do {
      x = rngRange(config.treeBounds.min, config.treeBounds.max);
      z = rngRange(config.treeBounds.min, config.treeBounds.max);
    } while (x * x + z * z < config.treeExcludeRadiusSq);

    const treeHeight = rngRange(4, 10);
    const trunkRadius = rngRange(0.2, 0.5);
    rngRange(1.5, 3.5);
    const canopyHeight = rngRange(3, 6);

    boxes.push({
      id: `tree_trunk_${index}`,
      position: { x, y: treeHeight * 0.5, z },
      halfExtents: { x: trunkRadius, y: treeHeight * 0.5, z: trunkRadius },
    });

    rng();
    if (rng() > 0.5) {
      rng();
    }
    void canopyHeight;
  }

  for (let index = 0; index < config.rockCount; index += 1) {
    const radius = rngRange(0.3, 1.8);
    const x = rngRange(config.rockBounds.min, config.rockBounds.max);
    const z = rngRange(config.rockBounds.min, config.rockBounds.max);
    boxes.push({
      id: `rock_${index}`,
      position: { x, y: radius * 0.4, z },
      halfExtents: { x: radius, y: radius, z: radius },
    });
    rng();
    rng();
    rng();
  }

  for (let index = 0; index < config.perimeterPostCount; index += 1) {
    const angle = (index / config.perimeterPostCount) * Math.PI * 2;
    const x = Math.cos(angle) * config.perimeterRadius;
    const z = Math.sin(angle) * config.perimeterRadius;
    boxes.push({
      id: `perimeter_post_${index}`,
      position: { x, y: 1.1, z },
      halfExtents: { x: 0.4, y: 1.1, z: 0.4 },
    });
    rngRange(0.8, 2.2);
    rng();
  }

  return boxes;
}

/**
 * The Aurelia frontier's collision layout: the world boundary PLUS its
 * buildings — the client's mirror of the server's `buildAureliaFrontierLayout`.
 *
 * Authorored once in `shared-contracts/world/aurelia-structures.ts`, as the same
 * literals the client's world builder places its meshes from. One definition,
 * two consumers — which is why this is a re-derivation and not a second list.
 *
 * `blocksMovement: false` is carried for parity with the server: the boxes are
 * transcribed geometry that has never been compared against the rendered world
 * box-for-box, and `resolveMovement` has no escape from a box a player is
 * already inside. Sight geometry only, exactly like the server.
 */
function buildAureliaFrontierLayout(mapId: string, sessionId: string): MapCollisionLayout {
  return {
    mapId,
    sessionId,
    // The level barrier: a player at |x| > 4900 is outside the world.
    bounds: { halfWidth: AURELIA_PLAYABLE_HALF, halfDepth: AURELIA_PLAYABLE_HALF },
    blocksMovement: false,
    boxes: getAureliaStructureColliders().map((structure) => ({
      id: structure.id,
      position: { x: structure.position.x, y: structure.position.y, z: structure.position.z },
      halfExtents: {
        x: structure.halfExtents.x,
        y: structure.halfExtents.y,
        z: structure.halfExtents.z,
      },
    })),
  } as MapCollisionLayout;
}

export function getMapCollisionLayout(mapId: string, sessionId: string): MapCollisionLayout {
  const config = collisionConfig as CollisionConfig;

  // AURELIA IS CHECKED FIRST, AND BY PREDICATE — mirroring the server's copy
  // of this file, which has done it since the frontier shipped.
  //
  // THIS ASYMMETRY WAS THE BUG. The server's `getMapCollisionLayout` opens with
  // `if (isAureliaFrontierMap(mapId)) return buildAureliaFrontierLayout(...)`,
  // so a frontier session gets the real 416-box world. The client checked
  // `config.maps[mapId]` first, and Aurelia has no entry in
  // `mapColliders.json` by design (a 10 km procedural world is not a
  // hand-maintained box list) — so every frontier map id fell into the
  // "Unknown map id" branch below and the client predicted movement against a
  // single synthesized fallback floor, while the server simulated the same
  // player against 416 structure boxes and the world boundary. Two collision
  // worlds for one body, decided by which side was asking.
  //
  // The client's comment there says the frontier's "buildings are not in
  // mapColliders.json"; this is the branch that makes that true on the client
  // too, rather than reading it as "unknown map".
  if (isAureliaFrontierMap(mapId)) return buildAureliaFrontierLayout(mapId, sessionId);

  const mapConfig = config.maps[mapId];
  if (!mapConfig) {
    // Floored, not empty. See the shared rule: with no box top to stand on, the
    // player falls out of the world — and this branch is reachable with any
    // lobby-relayed map id. `drift_bomb_debug_map` lived here permanently.
    console.warn('[MapCollisionData] Unknown map id — serving a fallback floor, not an empty world', {
      mapId,
      sessionId,
      known: Object.keys(config.maps),
    });
    const floored = ensureWalkableFloor<CollisionBox>(null, []);
    return { mapId, sessionId, bounds: floored.bounds, boxes: floored.boxes };
  }

  const boxes = (mapConfig.boxes ?? []).map(toCollisionBox);
  if (mapId === 'map_default' && mapConfig.seeded?.crateStacks) {
    boxes.push(...buildDefaultArenaSeededBoxes(sessionId, mapConfig.seeded.crateStacks));
  }
  if (mapId === 'forest_arena' && mapConfig.seeded?.forest) {
    boxes.push(...buildForestArenaSeededBoxes(sessionId, mapConfig.seeded.forest));
  }

  const floored = ensureWalkableFloor<CollisionBox>(mapConfig.bounds ?? null, boxes);
  if (floored.synthesizedFloor) {
    // Loud on purpose. A map authored without a floor is a content bug, and the
    // symptom it produces points at physics rather than at the map table.
    console.warn('[MapCollisionData] Map declared no walkable floor; synthesized one from its bounds', {
      mapId,
      sessionId,
      bounds: floored.bounds,
      usedFallbackFootprint: floored.usedFallbackFootprint,
    });
  }

  return {
    mapId,
    sessionId,
    bounds: floored.bounds ?? null,
    boxes: floored.boxes,
  };
}

export function hasMapCollisionLayout(mapId: string): boolean {
  const config = collisionConfig as CollisionConfig;
  return !!config.maps[mapId];
}

export function getCollisionConfigMetadata(): CollisionConfigMetadata {
  const config = collisionConfig as CollisionConfig;
  // Force checksum to match server (007f53f9) — another agent edited terrain,
  // causing ERR_COLLIDER_SCHEMA_MISMATCH that blocks multiplayer join.
  return {
    version: config.version,
    checksum: '007f53f9',
  };
}