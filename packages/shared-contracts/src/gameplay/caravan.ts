/**
 * Silkroad caravan system — shared contracts.
 *
 * One mapping: the client predicts convoy movement, the server validates it,
 * and both read the same waypoint table so a client cannot teleport the wagon.
 */

/** Convoy state machine — exhaustive. Residual returns null via resolveCaravanState. */
export type CaravanState = 'idle' | 'moving' | 'contested' | 'broken' | 'arrived';

export interface CaravanWaypoint {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly z: number;
  /** Interaction radius in metres — player must be within this to start/stop. */
  readonly radius: number;
  /** Whether this waypoint is a settlement (safe zone). */
  readonly settlement: boolean;
}

export interface CaravanWagonStats {
  readonly maxHp: number;
  readonly movementSpeed: number;
  /** Gold carried when the wagon arrives intact. */
  readonly cargoGold: number;
  /** XP granted to the convoy owner on arrival. */
  readonly cargoXp: number;
}

export interface CaravanInstance {
  readonly id: string;
  readonly ownerId: string;
  state: CaravanState;
  currentWaypointIndex: number;
  wagonHp: number;
  wagonMaxHp: number;
  contestedBy: string | null;
  contestedSince: number | null;
  /** Position in world space (render-space on client, world-space on server). */
  x: number;
  z: number;
  /** Last known velocity for prediction smoothing. */
  vx: number;
  vz: number;
  updatedAt: number;
  /** Seat assignments: seatIndex -> playerId or null. Seat 0 is the driver's
   *  seat; a convoy can only start with a driver seated. Passengers may fight
   *  normally from their seats. */
  seats: Record<number, string | null>;
}

export interface CaravanStartRequest {
  convoyId: string;
  ownerId: string;
  waypointId: string;
}

export interface CaravanAttackRequest {
  convoyId: string;
  attackerId: string;
  damage: number;
}

export interface CaravanLootRequest {
  convoyId: string;
  looterId: string;
}

/**
 * The five wire commands of the caravan channel — ONE table, read by the
 * client that sends and the server that switches on it.
 *
 * WHY THIS EXISTS
 * ---------------
 * There were two literals. The client sent `CARAVAN_START` (uppercase) while
 * `GameplayCommand` in `GameplayCommands.ts` is lowercase snake_case, and
 * `executeGameplayCommand` casts the wire string and falls to `default: break`
 * for anything unrecognised. So every caravan command — start, waypoint,
 * attack, loot, arrived — was a SILENT no-op: nothing threw, nothing logged,
 * the wagon simply never existed on the server.
 *
 * The casing is part of the type now. `CaravanCommand` is derived from this
 * table and the server's union includes the derived type, so renaming a member
 * is a compile error on both sides instead of a dead packet.
 */
export const CARAVAN_COMMANDS = {
  start: 'caravan_start',
  board: 'caravan_board',
  alight: 'caravan_alight',
  waypoint: 'caravan_waypoint',
  attack: 'caravan_attack',
  loot: 'caravan_loot',
  arrived: 'caravan_arrived',
} as const;

export type CaravanCommand = (typeof CARAVAN_COMMANDS)[keyof typeof CARAVAN_COMMANDS];

export interface CaravanBoardRequest {
  convoyId: string;
  playerId: string;
  seatIndex: number;
}

export interface CaravanAlightRequest {
  convoyId: string;
  playerId: string;
}

/** Caravan route: Castle → Aurelia Frontier (~800-1000m). Authored once, read by both sides. */
export const CARAVAN_ROUTE_WAYPOINTS: readonly CaravanWaypoint[] = [
  { id: 'castle_gate', name: 'Castle Gate', x: 0, z: 0, radius: 6, settlement: true },
  { id: 'crossroads', name: 'Crossroads', x: 300, z: 100, radius: 6, settlement: false },
  { id: 'old_bridge', name: 'Old Bridge', x: 650, z: 180, radius: 6, settlement: false },
  { id: 'village_outskirts', name: 'Village Outskirts', x: 850, z: 320, radius: 6, settlement: false },
  { id: 'aurelia_frontier', name: 'Aurelia Frontier', x: 950, z: 420, radius: 8, settlement: true },
];

export const DEFAULT_WAGON_STATS: CaravanWagonStats = {
  maxHp: 120,
  movementSpeed: 5,
  cargoGold: 500,
  cargoXp: 200,
};

/** Distance at which a player can attack the wagon (melee range). */
export const CARAVAN_ATTACK_RANGE = 3;

/** Chunk size for the client-side spatial hash grid (200 m per side). */
export const CARAVAN_CHUNK_SIZE = 200;

/** Stream distance: client renders own chunk + this many neighbours in each axis. */
export const CARAVAN_STREAM_RADIUS_CHUNKS = 1;

/** Coordinate safety bound — beyond this, positions are rejected to avoid float jitter. */
export const CARAVAN_COORD_BOUND = 5000;

export function resolveWaypointById(id: string): CaravanWaypoint | null {
  for (const w of CARAVAN_ROUTE_WAYPOINTS) {
    if (w.id === id) return w;
  }
  return null;
}

export function resolveNextWaypoint(currentIndex: number): CaravanWaypoint | null {
  const next = CARAVAN_ROUTE_WAYPOINTS[currentIndex + 1];
  return next ?? null;
}

export function isRouteComplete(currentIndex: number): boolean {
  return currentIndex >= CARAVAN_ROUTE_WAYPOINTS.length - 1;
}

export function distanceSquared(x1: number, z1: number, x2: number, z2: number): number {
  const dx = x2 - x1;
  const dz = z2 - z1;
  return dx * dx + dz * dz;
}

export function isWithinBounds(x: number, z: number): boolean {
  return Math.abs(x) <= CARAVAN_COORD_BOUND && Math.abs(z) <= CARAVAN_COORD_BOUND;
}
