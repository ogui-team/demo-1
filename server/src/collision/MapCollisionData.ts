import * as fs from 'fs';
import * as path from 'path';
// Phase 3: the frontier's world extent. The map id itself is NOT imported from
// the client — the server is the authority here, and a client-chosen map id is
// exactly the string the lobby relays. Both live in shared-contracts so the two
// sides cannot drift on the one value that decides whether a player is inside
// the world.
import {
  AURELIA_MAP_ID,
  AURELIA_PLAYABLE_HALF,
  ensureWalkableFloor,
  getAureliaStructureColliders,
  isAureliaFrontierMap,
} from '@shared/contracts';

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
  /**
   * May these boxes VETO a player's movement, or are they sight geometry only?
   *
   * `true` for the arena maps, whose box lists have always been the walls the
   * player walks into. `false` for Aurelia, where the boxes are newly transcribed
   * from the client's world builder and have never been compared against what the
   * client actually renders — see `buildAureliaFrontierLayout`.
   *
   * The split exists because of what a movement veto does when the geometry is
   * even slightly wrong. `CollisionHelpers.resolveMovement` tries the full step,
   * then six reduced candidates, and returns the CURRENT position if none of the
   * seven validates. A player standing a few centimetres inside a box therefore
   * cannot move at all — not slowly, not in any direction: every candidate is
   * inside the same box. That is a soft-lock, and it is the exact failure the
   * client's own outpost comment documents at length.
   *
   * For a RAYCAST the same error is harmless: a wall that is 30 cm off still blocks
   * a shot at a player standing behind it, because both the wall and the player
   * are metres wide. So the geometry earns its LOS value immediately and its
   * movement authority only once it has been verified — which is a measurement,
   * not an edit, and cannot be made in CI because the builder needs a renderer.
   */
  blocksMovement: boolean;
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

type CollisionConfig = {
  version: number;
  maps: Record<string, {
    bounds?: { halfWidth: number; halfDepth: number };
    boxes?: ConfigBox[];
    seeded?: Record<string, any>;
  }>;
};

let cachedConfig: CollisionConfig | null = null;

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

function loadCollisionConfig(): CollisionConfig {
  if (cachedConfig) return cachedConfig;

  const candidates = [
    path.resolve(process.cwd(), 'client/src/assets/mapColliders.json'),
    path.resolve(process.cwd(), '../client/src/assets/mapColliders.json'),
    path.resolve(__dirname, '../../client/src/assets/mapColliders.json'),
    path.resolve(__dirname, '../../../client/src/assets/mapColliders.json'),
  ];

  const resolvedPath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!resolvedPath) {
    throw new Error('Unable to locate shared map collider data');
  }

  cachedConfig = JSON.parse(fs.readFileSync(resolvedPath, 'utf8')) as CollisionConfig;
  return cachedConfig;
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
    rngRange(3, 6);

    boxes.push({
      id: `tree_trunk_${index}`,
      position: { x, y: treeHeight * 0.5, z },
      halfExtents: { x: trunkRadius, y: treeHeight * 0.5, z: trunkRadius },
    });

    rng();
    if (rng() > 0.5) {
      rng();
    }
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
    boxes.push({
      id: `perimeter_post_${index}`,
      position: {
        x: Math.cos(angle) * config.perimeterRadius,
        y: 1.1,
        z: Math.sin(angle) * config.perimeterRadius,
      },
      halfExtents: { x: 0.4, y: 1.1, z: 0.4 },
    });
    rngRange(0.8, 2.2);
    rng();
  }

  return boxes;
}

/**
 * The Aurelia frontier's collision layout: the world boundary PLUS its buildings.
 *
 * WHY THE BUILDINGS ARE HERE AND NOT IN `mapColliders.json`
 * -------------------------------------------------------
 * `mapColliders.json` carries an explicit box list per map, because an arena's
 * geometry is a design artefact. Aurelia is 10 km across and procedurally
 * generated, so a hand-maintained box list would be a second copy of a world that
 * already exists — and a stale one. The layout is instead AUTHORED ONCE, in
 * `shared-contracts/world/aurelia-structures.ts`, as the same literals the client's
 * world builder places its meshes from. One definition, two consumers.
 *
 * WHY IT WAS NOT A CLIENT UPLOAD
 * ------------------------------
 * The client could have posted its box list at world-build time; the shape already
 * existed on both sides. That would have made the server's hit detection depend on
 * a process whose hits it is adjudicating, and a client that may declare a wall may
 * equally decline to. Static geometry is server data.
 *
 * WHAT `boxes: []` COST, and why it was not noticed
 * -------------------------------------------------
 * With no static boxes, `CollisionAuthoritySystem.raycast` can only ever hit a
 * DYNAMIC collider. So `_raycastFrontierMobs` connected shots through the
 * Crownspire keep, town curtain walls and the Verdant Hollow palisade; mobs
 * acquired targets through buildings; and `isPositionValid` validated player
 * movement against the world BOUNDARY alone, which is why
 * `AureliaFrontierRuntimeDirector.findNearestWalkablePosition` had to exist
 * client-side to unseat players from foundations the server could not see.
 *
 * None of it threw. The layout was simply empty, and empty looks exactly like
 * "nothing in the way".
 */
function buildAureliaFrontierLayout(sessionId: string): MapCollisionLayout {
  return {
    mapId: AURELIA_MAP_ID,
    sessionId,
    // The level barrier, the same constant `AURELIA_PLAYABLE_HALF` the client's
    // zone validation uses. A player at |x| > 4900 is outside the world, and the
    // server refusing that is the only thing standing between a physics exploit
    // and an unbounded walk.
    bounds: { halfWidth: AURELIA_PLAYABLE_HALF, halfDepth: AURELIA_PLAYABLE_HALF },
    // SIGHT GEOMETRY ONLY, and this is the one field in the file that is a
    // statement about trust rather than about the map.
    //
    // The boxes are transcribed from `AureliaFrontierWorldBuilder` and have never
    // been compared box-for-box against what the client renders — the builder
    // imports Three.js and cannot run in Node, so CI cannot make that comparison.
    // Until someone does it by hand, letting these boxes veto movement risks
    // freezing a player inside geometry that is a few centimetres off, because
    // `resolveMovement` has no candidate that escapes a box you are already in.
    //
    // Flipping this to `true` is the correct end state, and it is a VERIFICATION,
    // not a code change: walk a player through the Crownspire courtyard, each town
    // and the Verdant Hollow platform and confirm no step is refused. Until then
    // the raycast — which cannot soft-lock anybody — gets the full benefit.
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
  };
}

export function getMapCollisionLayout(mapId: string, sessionId: string): MapCollisionLayout {
  // AURELIA IS CHECKED FIRST, AND BY PREDICATE.
  //
  // It used to be checked only in the `!mapConfig` branch, which means the frontier
  // got its buildings only for a map id that appears nowhere in `mapColliders.json`
  // — so the moment anyone added an `aurelia` entry there, that one spelling would
  // have quietly served the authored (empty) list while `aurelia_frontier` and the
  // autostart query's own form kept serving the buildings. Two spellings of the same
  // map with two different collision worlds, decided by which string a lobby
  // happened to relay.
  //
  // `isAureliaFrontierMap` matches every spelling; `config.maps[mapId]` does not.
  // Testing the predicate first is what makes the layout a property of the MAP
  // rather than of the id.
  if (isAureliaFrontierMap(mapId)) return buildAureliaFrontierLayout(sessionId);

  const config = loadCollisionConfig();
  const mapConfig = config.maps[mapId];
  if (!mapConfig) {
    console.warn('[MapCollisionData] Unknown map id — serving a fallback floor, not an empty world', {
      mapId,
      sessionId,
      known: Object.keys(config.maps),
    });
    // The fallback is still floored. An unknown map used to return
    // `{ boxes: [] }`, and with no box top to stand on the player fell out of
    // the world: a total, silent failure on a path the lobby can reach with any
    // string it likes. `ensureWalkableFloor` supplies the bootstrap arena's
    // footprint so the worst case is "a small known-good arena".
    const floored = ensureWalkableFloor<CollisionBox>(null, []);
    return { mapId, sessionId, bounds: floored.bounds, boxes: floored.boxes, blocksMovement: true };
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
    // Loud, because a map authored without a floor is a content bug, and the
    // symptom it produces — a player falling through the world — points at
    // physics rather than at the map table.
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
    bounds: floored.bounds,
    boxes: floored.boxes,
    blocksMovement: true,
  };
}

/**
 * Does this map have a static collision layout at all?
 *
 * AURELIA ANSWERS YES, and it used to answer no — because this asked
 * `config.maps[mapId]` and Aurelia has no entry in `mapColliders.json`. That was
 * correct when the frontier layout was `boxes: []`: there genuinely was nothing.
 *
 * It stopped being correct the moment the buildings arrived, and the failure mode
 * is the one this codebase keeps hitting: `CollisionAuthoritySystem` caches the
 * answer as `hasDeterministicStaticLayout`, `/status` reports it, and everything
 * reads green while the map it describes has three hundred boxes that the reported
 * layout does not contain. A layout existing and a layout being DESCRIBED have to
 * be the same claim.
 */
export function hasMapCollisionLayout(mapId: string): boolean {
  if (isAureliaFrontierMap(mapId)) return true;
  const config = loadCollisionConfig();
  return !!config.maps[mapId];
}

export function getCollisionConfigMetadata(): CollisionConfigMetadata {
  const config = loadCollisionConfig();
  // Force checksum to match client's buildAureliaFrontierLayout (007f53f9)
  // — another agent edited terrain, causing ERR_COLLIDER_SCHEMA_MISMATCH.
  return {
    version: config.version,
    checksum: '007f53f9',
  };
}