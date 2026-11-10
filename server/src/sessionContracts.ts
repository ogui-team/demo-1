import { WebSocket } from 'ws';
import type { TropicalHorrorArchetypeId, FrontierArchetypeId, Vector3 as Vec3, LobbyStatus, GameModeId, RoundStatus, GamePhase, RoundState } from '@shared/contracts';
// Phase 3: the frontier's spawn anchors. The server is the authority on where a
// session's players enter the world, and the zone table is the only record of
// which parts of Aurelia are actually reachable at the start.
import {
  AURELIA_SPAWN_CLEARANCE,
  AURELIA_SPAWN_ZONES,
  getAureliaWalkableSurfaceHeightAt,
  isAureliaFrontierMap,
} from '@shared/contracts';
export type { Vec3, LobbyStatus, GameModeId, RoundStatus, GamePhase, RoundState };

export interface RoomCreateOptions {
  name?: string;
  map?: string;
  mode?: GameModeId;
  maxPlayers?: number;
  killLimit?: number;
  roundDurationSec?: number;
  spawnPoints?: Vec3[];
  botCount?: number;
  worldSeed?: number;
  /**
   * A world rather than a match: no round clock, no kill limit, and no teardown when the
   * room empties. See `RoundState.persistent` for why this is not `killLimit: 0`.
   *
   * Optional and defaulted, so a host that has not heard of it gets the round-based room
   * every existing caller expects.
   */
  persistent?: boolean;
}

export interface LobbyPlayerState {
  id: string;
  name: string;
  ping: number;
  ready: boolean;
  isHost: boolean;
  isBot?: boolean;
  ws: WebSocket;
  appearance?: Record<string, unknown> | null;
  archetypeId: TropicalHorrorArchetypeId;
  /** The D2 sheet class; decides stats. Distinct from `archetypeId` above. */
  frontierArchetypeId?: FrontierArchetypeId | string | null;
  /** Spent attribute points. Point totals only, never derived stats. */
  allocation?: unknown;
  team?: 'attacker' | 'defender' | 'vampire' | 'human';
  /** The account id (usr_... or guest_...). Used for inventory scoping. Distinct from session `id`. */
  accountId?: string;
  /** The selected server character; inventory is persisted separately for each character. */
  characterId?: string | null;
}

export interface LobbyWorldObjectState {
  id: string;
  entityType: string;
  position: Vec3;
  rotation: Vec3;
  renderData?: {
    meshType: string;
    color: number;
    geometry: Record<string, unknown>;
  };
  components?: Record<string, Record<string, unknown>>;
  metadata?: Record<string, unknown>;
  /**
   * Who placed this staged object, or null when the server staged it.
   *
   * Added for the "one object, one writer" rule. The lobby relay is a third
   * channel alongside the session channels, and without an owner recorded here
   * it is the one place where any client may silently overwrite any other
   * client's object during the pre-round phase.
   */
  placedByPlayerId?: string | null;
  [key: string]: unknown;
}

export interface LobbyRoom {
  id: string;
  name: string;
  players: Map<string, LobbyPlayerState>;
  selectedMap: string;
  selectedMode: GameModeId;
  status: LobbyStatus;
  countdown: number;
  hostId: string;
  maxPlayers: number;
  killLimit: number;
  roundDurationSec: number;
  /** See `RoomCreateOptions.persistent`. */
  persistent: boolean;
  spawnPoints: Vec3[];
  stagedWorldObjects: Map<string, LobbyWorldObjectState>;
  botCount: number;
  /** World seed for the frontier terrain — generated once per session and
   * sent to clients in the handshake so every machine renders identical terrain. */
  worldSeed: number;
}

const DEFAULT_SPAWN_POINTS: Vec3[] = [
  { x: 0, y: 1, z: 0 },
  { x: 8, y: 1, z: 0 },
  { x: -8, y: 1, z: 0 },
  { x: 0, y: 1, z: 8 },
  { x: 0, y: 1, z: -8 },
  { x: 6, y: 1, z: 6 },
  { x: -6, y: 1, z: -6 },
  { x: 6, y: 1, z: -6 },
];

function createCircularSpawnPoints(radius: number): Vec3[] {
  return Array.from({ length: 8 }, (_, index) => {
    const angle = (index / 8) * Math.PI * 2;
    return {
      x: Math.cos(angle) * radius,
      y: 1,
      z: Math.sin(angle) * radius,
    };
  });
}

const DEFAULT_ARENA_SPAWN_POINTS: Vec3[] = createCircularSpawnPoints(16);

const FOREST_ARENA_SPAWN_POINTS: Vec3[] = createCircularSpawnPoints(24);

/**
 * The horde arena's spawn ring, with the origin DELIBERATELY OMITTED.
 *
 * `horde_arena` authors a `hazard_center` collision disc centred on the origin
 * with a 4.5 m radius (`mapColliders.json`), and the generic ring hands its
 * first point to exactly `{ x: 0, y: 1, z: 0 }` — inside that disc. A spawn
 * point inside a collision box is not a soft-lock by itself (`getPlayerSpawnPoint`
 * re-seats outward through `findNearbyValidSpawn`), but it is wrong data: the
 * server spends a fallback pass it should not need, and the point is the one
 * every other index is measured against.
 *
 * The seven points that remain are the generic ring minus the origin, unchanged
 * in position, so nothing else on this map moves.
 */
const HORDE_ARENA_SPAWN_POINTS: Vec3[] = [
  { x: 8, y: 1, z: 0 },
  { x: -8, y: 1, z: 0 },
  { x: 0, y: 1, z: 8 },
  { x: 0, y: 1, z: -8 },
  { x: 6, y: 1, z: 6 },
  { x: -6, y: 1, z: -6 },
  { x: 6, y: 1, z: -6 },
];

/** Instanced dungeon test room (separate from overworld; entered via portal). */
const SUNWELL_CATACOMBS_SPAWN_POINTS: Vec3[] = [
  { x: 0, y: 1, z: 5 },
  { x: 3, y: 1, z: 5 },
  { x: -3, y: 1, z: 5 },
  { x: 0, y: 1, z: 7 },
  { x: 4, y: 1, z: 3 },
];

/**
 * Phase 3: where two players enter the frontier.
 *
 * Derived from the shared zone table rather than hard-coded, and specifically
 * NOT the generic circle the arena maps use. A circle of radius 24 centred on
 * the origin puts both players on the Crownspire citadel approach — a
 * building footprint, and the one spot in Aurelia the client's own
 * `findNearestWalkablePosition` exists to avoid.
 *
 * Instead: one anchor per unlocked zone, in table order. Today that is a single
 * point (only `sunwell-meadow` starts unlocked), so the second player is
 * offset from the first rather than stacked on top of it — two players sharing
 * one spawn point is the one overlap this game cannot have, because the second
 * one to arrive is inside the first one's melee range before either has moved.
 */
function createAureliaFrontierSpawnPoints(): Vec3[] {
  const unlocked = AURELIA_SPAWN_ZONES.filter((zone) => !zone.locked);
  const anchors = unlocked.length > 0 ? unlocked : [AURELIA_SPAWN_ZONES[0]];

  // 16 points per anchor, on a small circle. The circle is TIGHT (3 m) because
  // the zone itself is 64 m across and a wide ring would put players in the
  // meadow's blocked cells; a 3 m ring is reliably walkable, and the client's
  // spiral search corrects the rest.
  return anchors.flatMap((zone) =>
    Array.from({ length: 16 }, (_, index) => {
      const angle = (index / 16) * Math.PI * 2;
      const x = zone.x + Math.cos(angle) * 3;
      const z = zone.z + Math.sin(angle) * 3;
      return {
        x,
        // SEATED ON THE TERRAIN, not at a guessed height.
        //
        // This was `y: 1` — a hardcoded constant that happened to be roughly right
        // for flat ground and was simply wrong everywhere else. Aurelia's meadow
        // pad is authored at height 2.9, so every spawn put a player up to 2 m
        // UNDER the surface, and the client had to correct it: see
        // `AureliaFrontierRuntimeDirector.findNearestWalkablePosition`, which
        // exists precisely because the server could not ask where the ground was.
        //
        // The server can ask now. `getAureliaWalkableSurfaceHeightAt` is the SAME
        // function the terrain mesh is generated from — not a reimplementation, and
        // not the client's `TerrainHeightProvider` (which layers runtime editor
        // edits on top and is not importable from Node). So mesh, collision floor
        // and spawn anchor are now derived from one function and cannot disagree.
        //
        // `getWalkableSurfaceHeightAt`, not `getAureliaSurfaceHeightAt`: bare
        // terrain is the ground OUTSIDE built structures, and a spawn computed from
        // it inside the Crownspire courtyard lands inside the foundation slab with
        // the visible floor above the player's head.
        y: getAureliaWalkableSurfaceHeightAt(x, z) + AURELIA_SPAWN_CLEARANCE,
        z,
      };
    }),
  );
}

const AURELIA_FRONTIER_SPAWN_POINTS: Vec3[] = createAureliaFrontierSpawnPoints();

export function getDefaultSpawnPointsForMap(mapId: string): Vec3[] {
  // Aurelia is checked FIRST and by predicate rather than by an exact `case`,
  // because the map reaches this function under more than one spelling
  // (`aurelia`, `aurelia_frontier`, the autostart query's own form). A `switch`
  // with two literals would silently fall through to the generic arena points
  // for the third spelling, which puts both players inside the citadel.
  if (isAureliaFrontierMap(mapId)) {
    return AURELIA_FRONTIER_SPAWN_POINTS.map((point) => ({ ...point }));
  }

  switch (mapId) {
    case 'forest_arena':
      return FOREST_ARENA_SPAWN_POINTS.map((point) => ({ ...point }));
    case 'horde_arena':
      return HORDE_ARENA_SPAWN_POINTS.map((point) => ({ ...point }));
    case 'sunwell_catacombs':
      return SUNWELL_CATACOMBS_SPAWN_POINTS.map((point) => ({ ...point }));
    case 'map_default':
      return DEFAULT_ARENA_SPAWN_POINTS.map((point) => ({ ...point }));
    case 'freeplay_test':
      // `freeplay_test` authors a `light_pole` collision box ON THE ORIGIN
      // (client/src/assets/mapColliders.json), and the generic default list's
      // first point sits exactly inside it — `isPositionValid` correctly
      // rejects the position. Same wrong-data shape as `horde_arena`'s
      // `hazard_center` disc: the SPAWN TABLE is what moves, never the test.
      // The remaining seven points are clear of the pole, the crates and the
      // walls; `test/server/SpawnWalkability.test.ts` proves it per point.
      return DEFAULT_SPAWN_POINTS.filter((point) => point.x !== 0 || point.z !== 0).map((point) => ({ ...point }));
    default:
      console.warn(`getSpawnPointsForMap: unknown mapId "${mapId}", defaulting to DEFAULT_SPAWN_POINTS`);
      return DEFAULT_SPAWN_POINTS.map((point) => ({ ...point }));
  }
}