/**
 * DungeonPack — the playable-dungeon format (CM-4).
 *
 * One authored data shape consumed by FOUR readers that must never disagree:
 *
 *   1. the SERVER pack runtime, which arms mob zones from `mobSpawns` /
 *      `bossSpawn` (`server/src/actor/DungeonPackAdapter.ts`),
 *   2. the SERVER collision layout, which builds its boxes from `geometry`
 *      (`buildDungeonPackCollisionBoxes`, via both `MapCollisionData` copies),
 *   3. the CLIENT level builder, which draws the same `geometry`/`props`/
 *      `lights` (`buildDungeonFromPack`), and
 *   4. the editor exporter, which PRODUCES this shape from an
 *      `EditorDocument` (`editor/DungeonPackExporter.ts` on the client).
 *
 * Coordinates are pack-local world metres: `y = 0` is the dungeon floor
 * plane (`bounds.floorY`), x/z are centred on the dungeon, not on any
 * overworld position. A dungeon is a separate server room whose map id IS
 * the pack id, entered through a portal (`dungeon-portals.ts`) — the pack
 * never claims overworld coordinates, so the same pack can be instanced
 * from five windmills without five copies of it.
 *
 * `geometry` boxes are the collidable truth — walls, dividers, pillars —
 * as centre+size. The floor is NOT in `geometry`: it is derived from
 * `bounds` by `buildDungeonPackCollisionBoxes`, exactly as the hand-authored
 * `sunwell_catacombs` entry in `mapColliders.json` carries its floor box.
 */

import { SPAWN_CANDIDATE_TAGS } from '../gameplay/dungeonRun';
import { ENEMY_VARIANT_IDS, type EnemyVariantId } from '../gameplay/enemy-variants';

export interface DungeonPackVec3 {
  x: number;
  y: number;
  z: number;
}

/** One collidable box: a wall run, a divider segment, a pillar. Centre + size, metres. */
export interface DungeonPackBox {
  center: DungeonPackVec3;
  size: DungeonPackVec3;
}

/** A placed model. `assetId` resolves against the client's model registry; unknown ids draw a marker box. */
export interface DungeonPackProp {
  assetId: string;
  position: DungeonPackVec3;
  rotationY: number;
  scale?: number;
}

export interface DungeonPackLight {
  position: DungeonPackVec3;
  /** Hex colour, e.g. 0xffb36b. */
  color: number;
  intensity: number;
  distance: number;
}

export interface DungeonPackMobSpawn {
  variantId: EnemyVariantId;
  position: DungeonPackVec3;
  /**
   * Optional candidate markers (`spawn_candidate_mob` / `_elite` / `_chest` /
   * `_shrine`). Tagged spawns are the seeded-variation pool: a run activates
   * a deterministic subset (see `selectSeededSpawnSubset`); untagged spawns
   * always activate. Absent = always active (back-compatible with v1 packs).
   */
  tags?: string[];
}

export interface DungeonPack {
  /** Schema version. Bump on any breaking shape change. */
  version: 1;
  /** Pack id. ALSO the server room map id — portal `dungeonId` values key on it. */
  id: string;
  label: string;
  /** Recommended pack tier (zone level band) the spawns are tuned for. */
  tier: number;
  bounds: {
    halfWidth: number;
    halfDepth: number;
    centerX: number;
    centerZ: number;
    floorY: number;
  };
  geometry: DungeonPackBox[];
  props: DungeonPackProp[];
  lights: DungeonPackLight[];
  mobSpawns: DungeonPackMobSpawn[];
  bossSpawn: DungeonPackMobSpawn | null;
  exitPortal: {
    position: DungeonPackVec3;
    interactRadius: number;
  };
  /** Player entry points (y is the capsule centre: floorY + 1 by convention, as authored in the sunwell table). */
  spawnPoints: DungeonPackVec3[];
}

function isFiniteVec3(v: DungeonPackVec3 | undefined): boolean {
  return !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/** Returns human-readable problems; empty array means valid. */
export function validateDungeonPack(pack: unknown): string[] {
  const errors: string[] = [];
  if (!pack || typeof pack !== 'object') return ['pack is not an object'];
  const root = pack as Record<string, unknown>;
  if (root.version !== 1) errors.push(`unsupported version: ${String(root.version)}`);
  if (typeof root.id !== 'string' || root.id.length === 0) errors.push('id must be a non-empty string');
  if (typeof root.label !== 'string' || root.label.length === 0) errors.push('label must be a non-empty string');
  if (typeof root.tier !== 'number' || !Number.isFinite(root.tier) || root.tier < 1) errors.push('tier must be a finite number >= 1');

  const bounds = root.bounds as DungeonPack['bounds'] | undefined;
  if (!bounds || typeof bounds !== 'object') {
    errors.push('bounds is missing');
  } else {
    if (!(bounds.halfWidth > 0) || !(bounds.halfDepth > 0)) errors.push('bounds half extents must be > 0');
    if (!Number.isFinite(bounds.centerX) || !Number.isFinite(bounds.centerZ) || !Number.isFinite(bounds.floorY)) {
      errors.push('bounds centre/floor must be finite');
    }
  }

  const checkVec = (where: string, v: unknown): void => {
    if (!isFiniteVec3(v as DungeonPackVec3 | undefined)) errors.push(`${where} must be a finite {x,y,z}`);
  };

  if (!Array.isArray(root.geometry)) {
    errors.push('geometry must be an array');
  } else {
    root.geometry.forEach((box, i) => {
      const b = box as DungeonPackBox;
      checkVec(`geometry[${i}].center`, b?.center);
      checkVec(`geometry[${i}].size`, b?.size);
      if (b?.size && !(b.size.x > 0 && b.size.y > 0 && b.size.z > 0)) {
        errors.push(`geometry[${i}].size components must be > 0`);
      }
    });
  }

  if (!Array.isArray(root.props)) errors.push('props must be an array');
  else root.props.forEach((prop, i) => {
    const p = prop as DungeonPackProp;
    if (typeof p?.assetId !== 'string' || p.assetId.length === 0) errors.push(`props[${i}].assetId must be a non-empty string`);
    checkVec(`props[${i}].position`, p?.position);
  });

  if (!Array.isArray(root.lights)) errors.push('lights must be an array');
  else root.lights.forEach((light, i) => {
    const l = light as DungeonPackLight;
    checkVec(`lights[${i}].position`, l?.position);
    if (!Number.isFinite(l?.intensity) || !(l.intensity > 0)) errors.push(`lights[${i}].intensity must be > 0`);
    if (!Number.isFinite(l?.distance) || !(l.distance > 0)) errors.push(`lights[${i}].distance must be > 0`);
  });

  const checkSpawn = (where: string, spawn: unknown): void => {
    const s = spawn as DungeonPackMobSpawn;
    if (!(ENEMY_VARIANT_IDS as readonly string[]).includes(s?.variantId)) {
      errors.push(`${where}.variantId is not a known EnemyVariantId: ${String(s?.variantId)}`);
    }
    checkVec(`${where}.position`, s?.position);
    if (s?.tags !== undefined) {
      if (!Array.isArray(s.tags) || s.tags.some((tag) => !(SPAWN_CANDIDATE_TAGS as readonly string[]).includes(tag))) {
        errors.push(`${where}.tags must be a subset of the spawn-candidate tags`);
      }
    }
  };
  if (!Array.isArray(root.mobSpawns)) errors.push('mobSpawns must be an array');
  else root.mobSpawns.forEach((spawn, i) => checkSpawn(`mobSpawns[${i}]`, spawn));
  if (root.bossSpawn !== null && root.bossSpawn !== undefined) checkSpawn('bossSpawn', root.bossSpawn);

  const exit = root.exitPortal as DungeonPack['exitPortal'] | undefined;
  if (!exit || typeof exit !== 'object') {
    errors.push('exitPortal is missing');
  } else {
    checkVec('exitPortal.position', exit.position);
    if (!(exit.interactRadius > 0)) errors.push('exitPortal.interactRadius must be > 0');
  }

  if (!Array.isArray(root.spawnPoints) || root.spawnPoints.length === 0) {
    errors.push('spawnPoints must be a non-empty array');
  } else {
    root.spawnPoints.forEach((point, i) => checkVec(`spawnPoints[${i}]`, point));
  }

  return errors;
}

/**
 * The collision layout for a pack: derived floor box + every geometry box.
 * ONE builder, called by both the client and server `MapCollisionData`
 * copies, so the two sides cannot disagree about a dungeon's walls — the
 * disagreement this repo already had once, on Aurelia, and fixed by making
 * the layout a property of the map rather than of the side asking.
 */
export function buildDungeonPackCollisionBoxes(
  pack: DungeonPack,
): Array<{ id: string; position: DungeonPackVec3; halfExtents: DungeonPackVec3 }> {
  const { halfWidth, halfDepth, centerX, centerZ, floorY } = pack.bounds;
  const boxes = [
    {
      id: `${pack.id}_floor`,
      position: { x: centerX, y: floorY - 0.5, z: centerZ },
      halfExtents: { x: halfWidth, y: 0.5, z: halfDepth },
    },
  ];
  pack.geometry.forEach((box, index) => {
    boxes.push({
      id: `${pack.id}_geo_${index}`,
      position: { ...box.center },
      halfExtents: { x: box.size.x / 2, y: box.size.y / 2, z: box.size.z / 2 },
    });
  });
  return boxes;
}

// ── Authoring helpers (starter packs below) ──────────────────────────────

const WALL_HEIGHT = 3.4;
const WALL_THICKNESS = 1;

interface Gap {
  from: number;
  to: number;
}

/** Horizontal wall at fixed z spanning x0..x1, split around door gaps. */
function hWall(z: number, x0: number, x1: number, gaps: Gap[] = [], floorY = 0): DungeonPackBox[] {
  const segments: Array<[number, number]> = [];
  let cursor = x0;
  for (const gap of [...gaps].sort((a, b) => a.from - b.from)) {
    if (gap.from > cursor) segments.push([cursor, gap.from]);
    cursor = Math.max(cursor, gap.to);
  }
  if (cursor < x1) segments.push([cursor, x1]);
  return segments
    .filter(([a, b]) => b - a > 0.01)
    .map(([a, b]) => ({
      center: { x: (a + b) / 2, y: floorY + WALL_HEIGHT / 2, z },
      size: { x: b - a, y: WALL_HEIGHT, z: WALL_THICKNESS },
    }));
}

/** Vertical wall at fixed x spanning z0..z1, split around door gaps. */
function vWall(x: number, z0: number, z1: number, gaps: Gap[] = [], floorY = 0): DungeonPackBox[] {
  const segments: Array<[number, number]> = [];
  let cursor = z0;
  for (const gap of [...gaps].sort((a, b) => a.from - b.from)) {
    if (gap.from > cursor) segments.push([cursor, gap.from]);
    cursor = Math.max(cursor, gap.to);
  }
  if (cursor < z1) segments.push([cursor, z1]);
  return segments
    .filter(([a, b]) => b - a > 0.01)
    .map(([a, b]) => ({
      center: { x, y: floorY + WALL_HEIGHT / 2, z: (a + b) / 2 },
      size: { x: WALL_THICKNESS, y: WALL_HEIGHT, z: b - a },
    }));
}

function pillar(x: number, z: number, floorY = 0): DungeonPackBox {
  return {
    center: { x, y: floorY + WALL_HEIGHT / 2, z },
    size: { x: 1.2, y: WALL_HEIGHT, z: 1.2 },
  };
}

function spawn(variantId: EnemyVariantId, x: number, z: number): DungeonPackMobSpawn {
  return { variantId, position: { x, y: 0, z } };
}

interface StackedPackSpec {
  id: string;
  label: string;
  tier: number;
  halfWidth: number;
  zMin: number;
  zMax: number;
  /** Interior divider walls (south→north). Each carries its door gap. */
  dividers: Array<{ z: number; gap: Gap }>;
  pillars?: Array<[number, number]>;
  props: DungeonPackProp[];
  lights: DungeonPackLight[];
  mobSpawns: DungeonPackMobSpawn[];
  bossSpawn: DungeonPackMobSpawn;
  exitPortal: DungeonPack['exitPortal'];
  spawnPoints: DungeonPackVec3[];
}

/**
 * The starter-dungeon topology: Entry → Mob Room A → Mob Room B → Boss Room,
 * a south-to-north stack of four rooms with offset door gaps so the player
 * turns at least once per room instead of walking a straight corridor.
 * Three-to-five minutes at the room sizes below.
 */
function stackedPack(spec: StackedPackSpec): DungeonPack {
  const { halfWidth, zMin, zMax } = spec;
  const geometry: DungeonPackBox[] = [
    ...hWall(zMin, -halfWidth, halfWidth),
    ...hWall(zMax, -halfWidth, halfWidth),
    ...vWall(-halfWidth, zMin, zMax),
    ...vWall(halfWidth, zMin, zMax),
    ...spec.dividers.flatMap((d) => hWall(d.z, -halfWidth, halfWidth, [d.gap])),
    ...(spec.pillars ?? []).map(([x, z]) => pillar(x, z)),
  ];
  return {
    version: 1,
    id: spec.id,
    label: spec.label,
    tier: spec.tier,
    bounds: {
      halfWidth,
      halfDepth: (zMax - zMin) / 2,
      centerX: 0,
      centerZ: (zMin + zMax) / 2,
      floorY: 0,
    },
    geometry,
    props: spec.props,
    lights: spec.lights,
    mobSpawns: spec.mobSpawns,
    bossSpawn: spec.bossSpawn,
    exitPortal: spec.exitPortal,
    spawnPoints: spec.spawnPoints,
  };
}

// ── The three starter archetypes (CM-5) ──────────────────────────────────

const WINDMILL_CRYPT: DungeonPack = stackedPack({
  id: 'windmill_crypt',
  label: 'Windmill Crypt',
  tier: 2,
  halfWidth: 11,
  zMin: -8,
  zMax: 14,
  dividers: [
    { z: -1, gap: { from: -1.2, to: 1.2 } },
    { z: 5, gap: { from: 4, to: 6 } },
    { z: 10, gap: { from: -1.2, to: 1.2 } },
  ],
  pillars: [[-6, 2], [6, 2], [-5, 7.5], [5, 7.5]],
  props: [
    { assetId: 'cc0_q_chest', position: { x: 0, y: 0, z: 13.2 }, rotationY: Math.PI },
    { assetId: 'cc0_q_barrel', position: { x: -9.5, y: 0, z: 0.5 }, rotationY: 0.4 },
    { assetId: 'cc0_q_barrel', position: { x: 9.5, y: 0, z: 4 }, rotationY: 1.1 },
    { assetId: 'cc0_q_barrel', position: { x: 9.5, y: 0, z: 9 }, rotationY: 2.2 },
  ],
  lights: [
    { position: { x: -8, y: 2.6, z: -6 }, color: 0x8be9ff, intensity: 1, distance: 14 },
    { position: { x: -8, y: 2.8, z: 1 }, color: 0xffb36b, intensity: 1.6, distance: 18 },
    { position: { x: 8, y: 2.8, z: 4 }, color: 0xffb36b, intensity: 1.6, distance: 18 },
    { position: { x: 0, y: 2.8, z: 7.5 }, color: 0xffb36b, intensity: 1.6, distance: 18 },
    { position: { x: 0, y: 2.8, z: 12 }, color: 0xff7a5c, intensity: 2, distance: 18 },
  ],
  mobSpawns: [
    spawn('decay-husk', -6, 1),
    spawn('decay-husk', 6, 1),
    spawn('canopy-stalker', 0, 3),
    spawn('harpy-clutch', -3, 4),
    spawn('decay-husk', -7, 6),
    spawn('canopy-stalker', 7, 6),
    spawn('sun-adept', 0, 8),
    spawn('rot-mask', -4, 9),
    spawn('canopy-stalker', 4, 9),
  ],
  bossSpawn: spawn('bog-fiend', 0, 12),
  exitPortal: { position: { x: -8, y: 0, z: -6 }, interactRadius: 4 },
  spawnPoints: [
    { x: 0, y: 1, z: -6 },
    { x: -3, y: 1, z: -6 },
    { x: 3, y: 1, z: -6 },
    { x: 0, y: 1, z: -4 },
  ],
});

const TEMPLE_CATACOMBS: DungeonPack = stackedPack({
  id: 'temple_catacombs',
  label: 'Temple Catacombs',
  tier: 4,
  halfWidth: 14,
  zMin: -9,
  zMax: 16,
  dividers: [
    { z: -2, gap: { from: -7, to: -5 } },
    { z: 5, gap: { from: 5, to: 7 } },
    { z: 11, gap: { from: -1, to: 1 } },
  ],
  pillars: [[-9, 1], [9, 1], [-8, 8], [8, 8]],
  props: [
    { assetId: 'mdvl_dungeon_chest_01', position: { x: 0, y: 0, z: 15.2 }, rotationY: Math.PI },
    { assetId: 'necrotic_reliquary_chest', position: { x: -11, y: 0, z: 9.5 }, rotationY: 0.8 },
    { assetId: 'cc0_q_barrel', position: { x: 12, y: 0, z: -6 }, rotationY: 0.2 },
    { assetId: 'cc0_q_barrel', position: { x: -12, y: 0, z: 3 }, rotationY: 1.7 },
    { assetId: 'cc0_q_barrel', position: { x: 12, y: 0, z: 14 }, rotationY: 2.9 },
  ],
  lights: [
    { position: { x: -11, y: 2.6, z: -7 }, color: 0x9fe8d8, intensity: 1.2, distance: 16 },
    { position: { x: -6, y: 2.8, z: 1 }, color: 0xffd27a, intensity: 1.8, distance: 20 },
    { position: { x: 6, y: 2.8, z: 4 }, color: 0xffd27a, intensity: 1.8, distance: 20 },
    { position: { x: -8, y: 2.8, z: 8 }, color: 0x9fe8d8, intensity: 1.8, distance: 20 },
    { position: { x: 8, y: 2.8, z: 10 }, color: 0x9fe8d8, intensity: 1.8, distance: 20 },
    { position: { x: 0, y: 2.8, z: 13.5 }, color: 0xff8a5c, intensity: 2.2, distance: 20 },
  ],
  mobSpawns: [
    spawn('rootscourge', -9, 0),
    spawn('bog-witch', -3, 2),
    spawn('canopy-stalker', 4, 1),
    spawn('decay-husk', 9, 0),
    spawn('sun-adept', 0, 4),
    spawn('bog-fiend', -8, 6),
    spawn('rootscourge', -2, 8),
    spawn('obsidian-choir', 3, 7),
    spawn('nightmare-raptor', 9, 6),
    spawn('canopy-stalker', -5, 10),
    spawn('sun-adept', 6, 10),
  ],
  bossSpawn: spawn('drake-ascendant', 0, 13.5),
  exitPortal: { position: { x: -11, y: 0, z: -7 }, interactRadius: 4 },
  spawnPoints: [
    { x: 0, y: 1, z: -7 },
    { x: -3, y: 1, z: -7 },
    { x: 3, y: 1, z: -7 },
    { x: 0, y: 1, z: -5 },
  ],
});

const RUIN_VAULT: DungeonPack = stackedPack({
  id: 'ruin_vault',
  label: 'Ruin Vault',
  tier: 6,
  halfWidth: 12,
  zMin: -9,
  zMax: 15,
  dividers: [
    { z: -2, gap: { from: 6, to: 8 } },
    { z: 4, gap: { from: -8, to: -6 } },
    { z: 10, gap: { from: -1, to: 1 } },
  ],
  pillars: [[-6, 1], [6, 1], [-5, 7], [5, 7], [-5, 12.5]],
  props: [
    { assetId: 'chained_cursed_chest', position: { x: 0, y: 0, z: 14.2 }, rotationY: Math.PI },
    { assetId: 'cc0_q_chest', position: { x: -8, y: 0, z: 1 }, rotationY: 0.6 },
    { assetId: 'cc0_q_barrel', position: { x: 10, y: 0, z: -6 }, rotationY: 1.3 },
    { assetId: 'cc0_q_barrel', position: { x: -10, y: 0, z: 8 }, rotationY: 2.4 },
  ],
  lights: [
    { position: { x: 9, y: 2.6, z: -7 }, color: 0xb79cff, intensity: 1.2, distance: 16 },
    { position: { x: -6, y: 2.8, z: 1 }, color: 0xb79cff, intensity: 1.8, distance: 20 },
    { position: { x: 6, y: 2.8, z: 3 }, color: 0xffb36b, intensity: 1.6, distance: 18 },
    { position: { x: -5, y: 2.8, z: 7 }, color: 0xb79cff, intensity: 1.8, distance: 20 },
    { position: { x: 5, y: 2.8, z: 9 }, color: 0xb79cff, intensity: 1.8, distance: 20 },
    { position: { x: 0, y: 2.8, z: 12.5 }, color: 0xff5c7a, intensity: 2.2, distance: 20 },
  ],
  mobSpawns: [
    spawn('ash-covenant', -6, 0),
    spawn('drowned-court', 0, 1),
    spawn('obsidian-choir', 6, 0),
    spawn('bog-fiend', -3, 3),
    spawn('harpy-clutch', 3, 3),
    spawn('drowned-court', -7, 5),
    spawn('ash-covenant', -2, 7),
    spawn('nightmare-raptor', 3, 6),
    spawn('kraken-tide', 8, 5),
    spawn('obsidian-choir', 0, 9),
    spawn('sun-adept', 6, 9),
  ],
  bossSpawn: spawn('abyssal-lords', 0, 12.5),
  exitPortal: { position: { x: 9, y: 0, z: -7 }, interactRadius: 4 },
  spawnPoints: [
    { x: 0, y: 1, z: -7 },
    { x: -3, y: 1, z: -7 },
    { x: 3, y: 1, z: -7 },
    { x: 0, y: 1, z: -5 },
  ],
});

/** Every starter pack, keyed by pack id (= server room map id). */
export const DUNGEON_PACKS: Readonly<Record<string, DungeonPack>> = {
  windmill_crypt: WINDMILL_CRYPT,
  temple_catacombs: TEMPLE_CATACOMBS,
  ruin_vault: RUIN_VAULT,
};

/** The pack for a map id, or null when the map is not a dungeon pack map. */
export function getDungeonPack(mapId: string): DungeonPack | null {
  return DUNGEON_PACKS[mapId] ?? null;
}
