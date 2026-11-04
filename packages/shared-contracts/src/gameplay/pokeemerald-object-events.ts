/**
 * PokeEmerald Object Events — shared side of pokeemerald Phase 2 content.
 *
 * Object events are the NPCs and map objects that populate a pokeemerald map.
 * Each has a graphics id, a movement type, map coordinates, elevation, and
 * movement bounds. The server needs to validate "did the player walk to this
 * NPC" against the same table the client renders from, so this table lives
 * here — one owner of the mapping, not a client table and a server table that
 * can disagree about where an NPC stands.
 *
 * This file imports nothing — no engine, no THREE — which is what makes it
 * safe for both the server and the client to import in one piece.
 */

// ─────────────────────────────────────────────────────────────────────────────
// MovementType
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How an object event moves on the map. Mirrors pokeemerald's movement-type
 * constants as a string union so the server and client can compare by value
 * without importing each other's enums.
 *
 * `none` — completely stationary (the default for signs, objects, most NPCs).
 * `face-down/up/left/right` — stationary but facing a fixed direction.
 * `look-around` — stationary, rotates between the four cardinal directions.
 * `wander-around` — walks to a random adjacent tile within range bounds.
 * `wander-up-down` / `wander-left-right` — wanders along one axis only.
 * `face-player` — stationary, always faces the player.
 * `player` — the player object itself (never authored).
 * `berry-tree-growth` — stationary until the berry tree matures.
 * `hidden-item` — invisible until the player steps on the tile.
 * `face-initial-and-player` — faces its initial direction until the player
 *   approaches, then faces the player.
 */
export type MovementType =
  | 'none'
  | 'face-down'
  | 'face-up'
  | 'face-left'
  | 'face-right'
  | 'look-around'
  | 'wander-around'
  | 'wander-up-down'
  | 'wander-left-right'
  | 'face-player'
  | 'player'
  | 'berry-tree-growth'
  | 'hidden-item'
  | 'face-initial-and-player';

/** All movement types in canonical order — useful for UI lists and validation. */
export const ALL_MOVEMENT_TYPES: readonly MovementType[] = [
  'none',
  'face-down',
  'face-up',
  'face-left',
  'face-right',
  'look-around',
  'wander-around',
  'wander-up-down',
  'wander-left-right',
  'face-player',
  'player',
  'berry-tree-growth',
  'hidden-item',
  'face-initial-and-player',
] as const;

/** True when the value is a recognized MovementType. Unknown strings are not
 * coerced — the black-hole classifier rule applies here too. */
export function isMovementType(value: unknown): value is MovementType {
  return typeof value === 'string' && ALL_MOVEMENT_TYPES.includes(value as MovementType);
}

// ─────────────────────────────────────────────────────────────────────────────
// ObjectEventDefinition
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One authored object event — an NPC, a signpost, a berry tree, a hidden
 * item, or any other map object that has a body in the world.
 *
 * Coordinates are in map tiles (pokeemerald's unit). `elevation` is the
 * map's vertical layer (0 for the base layer in most maps). `rangeX` and
 * `rangeY` bound wandering movement: a wanderer may not step more than
 * `rangeX` tiles horizontally or `rangeY` tiles vertically from its start
 * tile. Stationary types ignore them.
 */
export interface ObjectEventDefinition {
  /** Stable id of this object event. Content-owned; treated as opaque. */
  readonly id: string;
  /** Which graphics/sprite this object event draws. */
  readonly graphicsId: string;
  /** How it moves — see `MovementType`. */
  readonly movementType: MovementType;
  /** Map tile X coordinate. */
  readonly x: number;
  /** Map tile Y coordinate. */
  readonly y: number;
  /** Map elevation layer. */
  readonly elevation: number;
  /** Horizontal wandering bound, in tiles. Zero means no horizontal wandering. */
  readonly rangeX: number;
  /** Vertical wandering bound, in tiles. Zero means no vertical wandering. */
  readonly rangeY: number;
  /** Present when this object event is a trainer battle NPC. */
  readonly trainerType?: string;
  /** The trainer's line-of-sight range, in tiles. Defaults to 1. */
  readonly trainerSight?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Authored object event table (Phase 2 content)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Authored object events for a Littleroot Town / Route 101 style starting
 * area. Phase 2 content: the server reads this to validate player proximity
 * to NPCs, and the client reads it to render the same bodies at the same
 * coordinates. Both sides import this one table.
 *
 * The ids are stable content ids. Graphics ids name the sprite set the
 * client's object event renderer resolves. Movement types are the values the
 * server's movement evaluator and the client's sprite animator both honour.
 */
export const POKEEMERALD_OBJECT_EVENTS: readonly ObjectEventDefinition[] = [
  // ── Littleroot Town: the player's house ──
  {
    id: 'objevent_littleroot_players_house_mom',
    graphicsId: 'npc_mom',
    movementType: 'face-down',
    x: 7,
    y: 5,
    elevation: 0,
    rangeX: 0,
    rangeY: 0,
  },
  {
    id: 'objevent_littleroot_players_house_player_bed',
    graphicsId: 'object_bed',
    movementType: 'none',
    x: 6,
    y: 7,
    elevation: 0,
    rangeX: 0,
    rangeY: 0,
  },
  {
    id: 'objevent_littleroot_players_house_player_desk',
    graphicsId: 'object_desk',
    movementType: 'none',
    x: 4,
    y: 5,
    elevation: 0,
    rangeX: 0,
    rangeY: 0,
  },
  {
    id: 'objevent_littleroot_players_house_player_pc',
    graphicsId: 'object_pc',
    movementType: 'none',
    x: 5,
    y: 5,
    elevation: 0,
    rangeX: 0,
    rangeY: 0,
  },
  {
    id: 'objevent_littleroot_players_house_bookshelf_l',
    graphicsId: 'object_bookshelf',
    movementType: 'none',
    x: 2,
    y: 5,
    elevation: 0,
    rangeX: 0,
    rangeY: 0,
  },
  {
    id: 'objevent_littleroot_players_house_bookshelf_r',
    graphicsId: 'object_bookshelf',
    movementType: 'none',
    x: 3,
    y: 5,
    elevation: 0,
    rangeX: 0,
    rangeY: 0,
  },

  // ── Littleroot Town: outside ──
  {
    id: 'objevent_littleroot_town_brendan_may',
    graphicsId: 'npc_brendan',
    movementType: 'look-around',
    x: 11,
    y: 10,
    elevation: 0,
    rangeX: 2,
    rangeY: 1,
  },
  {
    id: 'objevent_littleroot_town_signpost',
    graphicsId: 'object_signpost',
    movementType: 'none',
    x: 13,
    y: 12,
    elevation: 0,
    rangeX: 0,
    rangeY: 0,
  },
  {
    id: 'objevent_littleroot_town_berry_tree',
    graphicsId: 'object_berry_tree',
    movementType: 'berry-tree-growth',
    x: 15,
    y: 8,
    elevation: 0,
    rangeX: 0,
    rangeY: 0,
  },

  // ── Route 101 ──
  {
    id: 'objevent_route101_patchy_npc',
    graphicsId: 'npc_patchy',
    movementType: 'wander-around',
    x: 40,
    y: 30,
    elevation: 0,
    rangeX: 3,
    rangeY: 3,
  },
  {
    id: 'objevent_route101_hidden_potion',
    graphicsId: 'object_hidden_item',
    movementType: 'hidden-item',
    x: 55,
    y: 42,
    elevation: 0,
    rangeX: 0,
    rangeY: 0,
  },
  {
    id: 'objevent_route101_berry_tree_north',
    graphicsId: 'object_berry_tree',
    movementType: 'berry-tree-growth',
    x: 62,
    y: 28,
    elevation: 0,
    rangeX: 0,
    rangeY: 0,
  },

  // ── Trainer object events ──
  {
    id: 'objevent_route101_youngster_joey',
    graphicsId: 'npc_youngster',
    movementType: 'face-down',
    x: 48,
    y: 35,
    elevation: 0,
    rangeX: 0,
    rangeY: 0,
    trainerType: 'youngster',
    trainerSight: 2,
  },
] as const;

/** Look up an authored object event by id. Returns null when unknown. */
export function findObjectEventById(id: string): ObjectEventDefinition | null {
  for (const event of POKEEMERALD_OBJECT_EVENTS) {
    if (event.id === id) return event;
  }
  return null;
}

/** Every object event id in the table, in table order. */
export function listObjectEventIds(): readonly string[] {
  return POKEEMERALD_OBJECT_EVENTS.map((event) => event.id);
}

/** True when the id names an authored object event. */
export function isKnownObjectEventId(id: string): boolean {
  return findObjectEventById(id) !== null;
}
