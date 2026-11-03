/**
 * World regions — the world's map at the act / region / connection level.
 *
 * WHAT THIS FILE IS
 * -----------------
 * Authored CONTENT, not behaviour. It names the four acts, the eight regions
 * inside them, and the eight connections between regions, each with flat world
 * XZ coordinates so the server and client can talk about "where" without one
 * side guessing.
 *
 * Everything here is PLACEHOLDER content: the `placeholder` flag is set on
 * every row and every table is marked as authored-but-not-yet-wired. The
 * systems that consume these tables (map screen, teleport, spawn gating) are
 * not in this package, and none of them reads this file yet. That is deliberate
 * — one table, one owner, and the consumers ask for it here rather than
 * maintaining a second copy that drifts.
 *
 * WHY IT LIVES IN shared-contracts
 * --------------------------------
 * The server must validate "is this player in this region" and "may they walk
 * that connection" — both are authority decisions. A region table the server
 * cannot read is a table the client gets to decide, which is the authority
 * inversion AGENTS.md §5 forbids. A second copy in `server/src` would drift
 * the first time a region boundary moves.
 *
 * Zero engine imports. No THREE. Pure types and data.
 */

export type WorldActId = string;
export type WorldRegionId = string;
export type ConnectionId = string;

/**
 * One act — a chapter of the world, shown on the map screen as a section.
 */
export interface WorldAct {
  readonly id: WorldActId;
  readonly label: string;
  /** Display order on the map screen (0 = first act shown). */
  readonly order: number;
  /** Placeholder content — not yet consumed by any system. */
  readonly placeholder: boolean;
}

/**
 * One region inside an act — a named district with flat world XZ coordinates.
 *
 * Y is deliberately absent: region centres sit on terrain and the Y of any
 * point inside is sampled from the heightfield at load time, exactly like
 * `AURELIA_ANCHORS` and the waypoint table. A hardcoded Y drifts from the
 * terrain the moment a heightmap changes.
 */
export interface WorldRegion {
  readonly id: WorldRegionId;
  readonly actId: WorldActId;
  readonly label: string;
  /** Centre of the region in world XZ metres. */
  readonly x: number;
  readonly z: number;
  /** Radius in metres. The region disc for compass markers and discovery. */
  readonly radius: number;
  /** Base enemy / content level for this region. */
  readonly levelFloor: number;
  /** Distance from centre the player must reach to discover the region. */
  readonly discoveryRadius: number;
  /** Known from the start — no discovery walk required. */
  readonly knownFromStart: boolean;
  /** Placeholder content — not yet consumed by any system. */
  readonly placeholder: boolean;
}

/**
 * One connection between two regions — a traversable link on the map.
 */
export interface RegionConnection {
  readonly id: ConnectionId;
  readonly from: WorldRegionId;
  readonly to: WorldRegionId;
  /** One-way if true; traversable both directions if false. */
  readonly oneWay: boolean;
  /** Travel time in seconds, for the travel-time estimate on the map screen. */
  readonly travelTimeSec: number;
  /** Locked at start — requires a quest gate or act completion to open. */
  readonly locked: boolean;
  /** Placeholder content — not yet consumed by any system. */
  readonly placeholder: boolean;
}

/**
 * The complete world map: acts, regions, and the connections between them.
 *
 * One owner for this mapping. Any consumer that wants "which body does this
 * region draw" or "may the player walk this connection" reads this table and
 * nothing else.
 */
export interface WorldRegionTable {
  readonly acts: readonly WorldAct[];
  readonly regions: readonly WorldRegion[];
  readonly connections: readonly RegionConnection[];
}

/* ─────────────────────────────────────────────────────────────────────────
 * ACTS (4) — placeholder, authored for the wave-1 world skeleton.
 *
 * The acts are the top-level sections of the map screen. Order is the
 * intended play order: prologue → frontier → deep → epilogue.
 * ───────────────────────────────────────────────────────────────────────── */

export const WORLD_ACTS: readonly WorldAct[] = [
  {
    id: 'act_prologue',
    label: 'The Meadow',
    order: 0,
    placeholder: true,
  },
  {
    id: 'act_frontier',
    label: 'The Frontier',
    order: 1,
    placeholder: true,
  },
  {
    id: 'act_deep',
    label: 'The Deep',
    order: 2,
    placeholder: true,
  },
  {
    id: 'act_epilogue',
    label: 'The Keep',
    order: 3,
    placeholder: true,
  },
];

/* ─────────────────────────────────────────────────────────────────────────
 * REGIONS (8) — two per act, flat XZ in world metres.
 *
 * Coordinates sit inside AURELIA_PLAYABLE_HALF (4900) and are spaced far
 enough apart that no two region discs overlap at their discovery radius.
 * ───────────────────────────────────────────────────────────────────────── */

export const WORLD_REGIONS: readonly WorldRegion[] = [
  // Act 1 — The Meadow
  {
    id: 'region_sunwell_meadow',
    actId: 'act_prologue',
    label: 'Sunwell Meadow',
    x: 178,
    z: 128,
    radius: 120,
    levelFloor: 1,
    discoveryRadius: 40,
    knownFromStart: true,
    placeholder: true,
  },
  {
    id: 'region_willowmere_orchard',
    actId: 'act_prologue',
    label: 'Willowmere Orchard',
    x: -318,
    z: 268,
    radius: 120,
    levelFloor: 3,
    discoveryRadius: 60,
    knownFromStart: false,
    placeholder: true,
  },
  // Act 2 — The Frontier
  {
    id: 'region_greenford_fields',
    actId: 'act_frontier',
    label: 'Greenford Fields',
    x: -96,
    z: 420,
    radius: 120,
    levelFloor: 5,
    discoveryRadius: 60,
    knownFromStart: false,
    placeholder: true,
  },
  {
    id: 'region_crownspire_approach',
    actId: 'act_frontier',
    label: 'Crownspire Approach',
    x: 0,
    z: 66,
    radius: 120,
    levelFloor: 6,
    discoveryRadius: 60,
    knownFromStart: false,
    placeholder: true,
  },
  // Act 3 — The Deep
  {
    id: 'region_verdant_hollow',
    actId: 'act_deep',
    label: 'Verdant Hollow',
    x: 420,
    z: 180,
    radius: 120,
    levelFloor: 8,
    discoveryRadius: 80,
    knownFromStart: false,
    placeholder: true,
  },
  {
    id: 'region_ash_wastes',
    actId: 'act_deep',
    label: 'Ash Wastes',
    x: 178,
    z: -236,
    radius: 120,
    levelFloor: 9,
    discoveryRadius: 80,
    knownFromStart: false,
    placeholder: true,
  },
  // Act 4 — The Keep
  {
    id: 'region_grey_harbour',
    actId: 'act_epilogue',
    label: 'Grey Harbour',
    x: -860,
    z: -420,
    radius: 120,
    levelFloor: 11,
    discoveryRadius: 80,
    knownFromStart: false,
    placeholder: true,
  },
  {
    id: 'region_high_kirk',
    actId: 'act_epilogue',
    label: 'The High Kirk',
    x: 170,
    z: -3250,
    radius: 120,
    levelFloor: 13,
    discoveryRadius: 80,
    knownFromStart: false,
    placeholder: true,
  },
];

/* ─────────────────────────────────────────────────────────────────────────
 * CONNECTIONS (8) — the walkable links between regions.
 *
 * One connection per adjacent region pair plus one locked shortcut from the
 * meadow to the citadel approach. The shortcut is the "gate" that quest
 * progression can open later.
 * ───────────────────────────────────────────────────────────────────────── */

export const WORLD_CONNECTIONS: readonly RegionConnection[] = [
  { id: 'conn_sunwell_to_willowmere', from: 'region_sunwell_meadow', to: 'region_willowmere_orchard', oneWay: false, travelTimeSec: 45, locked: false, placeholder: true },
  { id: 'conn_willowmere_to_greenford', from: 'region_willowmere_orchard', to: 'region_greenford_fields', oneWay: false, travelTimeSec: 60, locked: false, placeholder: true },
  { id: 'conn_greenford_to_crownspire', from: 'region_greenford_fields', to: 'region_crownspire_approach', oneWay: false, travelTimeSec: 55, locked: false, placeholder: true },
  { id: 'conn_crownspire_to_verdant', from: 'region_crownspire_approach', to: 'region_verdant_hollow', oneWay: false, travelTimeSec: 70, locked: false, placeholder: true },
  { id: 'conn_verdant_to_ash', from: 'region_verdant_hollow', to: 'region_ash_wastes', oneWay: false, travelTimeSec: 65, locked: false, placeholder: true },
  { id: 'conn_ash_to_grey_harbour', from: 'region_ash_wastes', to: 'region_grey_harbour', oneWay: false, travelTimeSec: 90, locked: false, placeholder: true },
  { id: 'conn_grey_to_high_kirk', from: 'region_grey_harbour', to: 'region_high_kirk', oneWay: false, travelTimeSec: 110, locked: false, placeholder: true },
  { id: 'conn_sunwell_to_crownspire_shortcut', from: 'region_sunwell_meadow', to: 'region_crownspire_approach', oneWay: false, travelTimeSec: 120, locked: true, placeholder: true },
];

/** The authored world region table. Placeholder content — not yet wired. */
export const WORLD_REGION_TABLE: WorldRegionTable = {
  acts: WORLD_ACTS,
  regions: WORLD_REGIONS,
  connections: WORLD_CONNECTIONS,
};

/** Act lookup by id. Null when no act matches. */
export function getAct(actId: WorldActId): WorldAct | null {
  return WORLD_ACTS.find((act) => act.id === actId) ?? null;
}

/** Region lookup by id. Null when no region matches. */
export function getRegion(regionId: WorldRegionId): WorldRegion | null {
  return WORLD_REGIONS.find((region) => region.id === regionId) ?? null;
}

/** All regions belonging to an act, in table order. Empty array when unknown act. */
export function getRegionsInAct(actId: WorldActId): readonly WorldRegion[] {
  return WORLD_REGIONS.filter((region) => region.actId === actId);
}

/** Connection lookup by id. Null when no connection matches. */
export function getConnection(connectionId: ConnectionId): RegionConnection | null {
  return WORLD_CONNECTIONS.find((conn) => conn.id === connectionId) ?? null;
}

/** All connections that touch a given region (either end). */
export function getConnectionsForRegion(regionId: WorldRegionId): readonly RegionConnection[] {
  return WORLD_CONNECTIONS.filter(
    (conn) => conn.from === regionId || conn.to === regionId,
  );
}

/** Is this a valid region id? */
export function isRegionId(id: string): id is WorldRegionId {
  return WORLD_REGIONS.some((region) => region.id === id);
}

/** Is this a valid act id? */
export function isActId(id: string): id is WorldActId {
  return WORLD_ACTS.some((act) => act.id === id);
}
