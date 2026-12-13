/**
 * Dungeon portals / instance entry points — explicit, shared MMO backend contracts.
 *
 * WHY THIS EXISTS
 * ---------------
 * The Aurelia hub/frontier is a persistent shared overworld (MMORPG-style). Dungeons
 * are **separate instanced sessions** entered via a teleporter/portal, not embedded in
 * the same overworld instance. This keeps party/private state, reset/seed control,
 * and server load isolated from the shared hub.
 *
 * This module is the single source of truth for:
 * - authored portal definitions (where a portal stands in the world)
 * - instance request/result shapes (client/server intent, explicit even before full
 *   network transition protocol is wired)
 * - capacity defaults for the 16-player Hetzner starter profile
 *
 * Server-streaming note: today the client builds world visuals locally and the server
 * owns authoritative session/state for the connected room. A fully server-streamed
 * MMO world will move chunk/interest/world-state streaming to the server; portal
 * transitions must then carry server-issued instance/session descriptors.
 */

export type DungeonInstanceKind = 'instanced_dungeon' | 'raid' | 'trial';

export interface DungeonPortalDefinition {
  /** Stable id, referenced by world builder, tests, and server transition handlers. */
  readonly id: string;
  /** Human-readable name shown in UI/debug. */
  readonly label: string;
  /** World-space position (portal centre/interaction point). */
  readonly x: number;
  readonly yOffset: number;
  readonly z: number;
  /** Interaction radius in metres. Must not overlap auto-open vendor/proximity triggers. */
  readonly interactRadius: number;
  /** Target dungeon template/content id or return destination map. */
  readonly dungeonId: string;
  readonly instanceKind: DungeonInstanceKind;
  /** Max players for one instance (party size). */
  readonly maxPlayers: number;
  /** Recommended min level (advisory until enforced server-side). */
  readonly recommendedLevel: number;
  /** Explicit topology: separate instance entered via portal transition. */
  readonly topology: 'separate_instance_via_portal' | 'return_to_persistent_overworld';
  /** Map where this portal exists. Omitted means the persistent Aurelia overworld. */
  readonly sourceMap?: string;
  /** Destination kind. Defaults to dungeon instance for entry portals. */
  readonly targetKind?: 'dungeon_instance' | 'persistent_overworld';
  /** Destination map id for return portals (e.g. `aurelia_frontier`). */
  readonly targetMap?: string;
}

export interface DungeonInstanceRequest {
  readonly portalId: string;
  readonly playerId: string;
  /** Optional party/group id for shared instance routing. */
  readonly partyId?: string;
  readonly requestedAtMs: number;
}

/** Client -> server intent (GAMEPLAY_COMMAND `enter_dungeon_portal`). */
export interface EnterDungeonPortalCommandData {
  readonly portalId: string;
}

/** Server -> client result for a portal transition request. */
export interface DungeonPortalTransferResult {
  readonly ok: boolean;
  readonly portalId: string;
  readonly dungeonId?: string;
  readonly instanceId?: string;
  readonly roomId?: string;
  readonly map?: string;
  readonly seed?: number;
  readonly reason?: string;
  readonly message?: string;
  readonly topology?: 'separate_instance_via_portal' | 'return_to_persistent_overworld';
}

export interface DungeonInstanceAllocation {
  readonly ok: true;
  readonly portalId: string;
  readonly dungeonId: string;
  readonly instanceId: string;
  readonly roomId: string;
  readonly seed: number;
  readonly maxPlayers: number;
  readonly topology: 'separate_instance_via_portal' | 'return_to_persistent_overworld';
}

export interface DungeonInstanceDenied {
  readonly ok: false;
  readonly portalId: string;
  readonly reason:
    | 'portal_not_found'
    | 'instance_full'
    | 'player_busy'
    | 'server_capacity'
    | 'not_implemented';
  readonly message: string;
}

export type DungeonInstanceResult = DungeonInstanceAllocation | DungeonInstanceDenied;

/** Sunwell spawn is at (178,128). Keep portal outside 9m vendor auto-open / 10m NPC offset. */
export const SUNWELL_DUNGEON_PORTAL: DungeonPortalDefinition = {
  id: 'portal_sunwell_catacombs_test',
  label: 'Sunwell Catacombs (Test)',
  x: 178 + 15,
  yOffset: 0.15,
  z: 128 - 15,
  interactRadius: 2.5,
  dungeonId: 'sunwell_catacombs',
  instanceKind: 'instanced_dungeon',
  maxPlayers: 5,
  recommendedLevel: 1,
  topology: 'separate_instance_via_portal',
};

/** A test portal beside the Aurelia hub spawn (see `docs/PARTY_AND_DUNGEONS.md`). */
export const HUB_TEST_PORTAL: DungeonPortalDefinition = {
  id: 'portal_test_forest_arena',
  label: 'Test Portal - Forest Arena',
  x: 0,
  yOffset: 0.15,
  z: 56,
  interactRadius: 3.0,
  dungeonId: 'forest_arena',
  instanceKind: 'instanced_dungeon',
  maxPlayers: 5,
  recommendedLevel: 1,
  topology: 'separate_instance_via_portal',
};

/** Return portal inside the Sunwell Catacombs test instance back to the shared overworld. */
export const SUNWELL_CATACOMBS_RETURN_PORTAL: DungeonPortalDefinition = {
  id: 'portal_sunwell_catacombs_return',
  label: 'Return to Aurelia Frontier',
  x: 0,
  yOffset: 0.03,
  z: 6,
  // The dungeon spawns two players at (0,5) and (3,5). The second is 3.16 m
  // from this portal, so a 2 m radius made the return unusable for anyone who
  // was not the first player in. 4 m covers both spawn points.
  interactRadius: 4.0,
  dungeonId: 'aurelia_frontier',
  instanceKind: 'instanced_dungeon',
  maxPlayers: 16,
  recommendedLevel: 1,
  topology: 'return_to_persistent_overworld',
  sourceMap: 'sunwell_catacombs',
  targetKind: 'persistent_overworld',
  targetMap: 'aurelia_frontier',
};

/**
 * The test arena's way home.
 *
 * The forest arena is the quick playtest map; without a return portal the only
 * way out was to close the browser. It targets the SAME persistent overworld
 * room as every other return portal, so the player lands at the hub spawn (the
 * front of the castle) with their character and inventory intact.
 */
export const FOREST_ARENA_RETURN_PORTAL: DungeonPortalDefinition = {
  id: 'portal_forest_arena_return',
  label: 'Return to Aurelia Hub',
  x: 45,
  yOffset: 0.03,
  z: 5,
  interactRadius: 3.0,
  dungeonId: 'aurelia_frontier',
  instanceKind: 'instanced_dungeon',
  maxPlayers: 16,
  recommendedLevel: 1,
  topology: 'return_to_persistent_overworld',
  sourceMap: 'forest_arena',
  targetKind: 'persistent_overworld',
  targetMap: 'aurelia_frontier',
};

/**
 * Landmark gates (CM-5): every windmill, the Verdant Temple, both
 * necropolises and the fortress gate their matching DungeonPack.
 *
 * Placement is measured against the landmark footprints in
 * `aurelia-landmarks.ts`: each gate stands just outside its landmark —
 * 12 m east of a windmill tower (footprint half ~5 m), 32 m east of the
 * temple centre (pillar ring at 24 m), 54/63 m east of the necropolis
 * centres (grave rings at 45/55 m), and in the fortress gate itself
 * (`gateX/gateZ` are the site centre). The portal FRAME colliders are
 * generated from this table on both sides (`aurelia-structures.ts`
 * pushPortals + the client builder loop), so a row here is the whole
 * wiring: frame, colliders, proximity, transport.
 */
export const LANDMARK_DUNGEON_PORTALS: readonly DungeonPortalDefinition[] = Object.freeze([
  {
    id: 'windmill_bone_portal',
    label: 'Windmill Crypt Gate',
    x: -58,
    yOffset: 0.15,
    z: -1120,
    interactRadius: 3.5,
    dungeonId: 'windmill_crypt',
    instanceKind: 'instanced_dungeon',
    maxPlayers: 5,
    recommendedLevel: 2,
    topology: 'separate_instance_via_portal',
  },
  {
    id: 'windmill_pilgrims_portal',
    label: 'Windmill Crypt Gate',
    x: 112,
    yOffset: 0.15,
    z: -2790,
    interactRadius: 3.5,
    dungeonId: 'windmill_crypt',
    instanceKind: 'instanced_dungeon',
    maxPlayers: 5,
    recommendedLevel: 2,
    topology: 'separate_instance_via_portal',
  },
  {
    id: 'windmill_golgotha_portal',
    label: 'Windmill Crypt Gate',
    x: -28,
    yOffset: 0.15,
    z: -3560,
    interactRadius: 3.5,
    dungeonId: 'windmill_crypt',
    instanceKind: 'instanced_dungeon',
    maxPlayers: 5,
    recommendedLevel: 2,
    topology: 'separate_instance_via_portal',
  },
  {
    id: 'windmill_resin_portal',
    label: 'Windmill Crypt Gate',
    x: -158,
    yOffset: 0.15,
    z: 1145,
    interactRadius: 3.5,
    dungeonId: 'windmill_crypt',
    instanceKind: 'instanced_dungeon',
    maxPlayers: 5,
    recommendedLevel: 2,
    topology: 'separate_instance_via_portal',
  },
  {
    id: 'windmill_wrack_portal',
    label: 'Windmill Crypt Gate',
    x: -2008,
    yOffset: 0.15,
    z: 150,
    interactRadius: 3.5,
    dungeonId: 'windmill_crypt',
    instanceKind: 'instanced_dungeon',
    maxPlayers: 5,
    recommendedLevel: 2,
    topology: 'separate_instance_via_portal',
  },
  {
    id: 'verdant_temple_portal',
    label: 'Temple Catacombs Gate',
    x: 882,
    yOffset: 0.15,
    z: 600,
    interactRadius: 3.5,
    dungeonId: 'temple_catacombs',
    instanceKind: 'instanced_dungeon',
    maxPlayers: 5,
    recommendedLevel: 4,
    topology: 'separate_instance_via_portal',
  },
  {
    id: 'sickerwasser_portal',
    label: 'Ruin Vault Gate',
    x: 1254,
    yOffset: 0.15,
    z: 1000,
    interactRadius: 3.5,
    dungeonId: 'ruin_vault',
    instanceKind: 'instanced_dungeon',
    maxPlayers: 5,
    recommendedLevel: 6,
    topology: 'separate_instance_via_portal',
  },
  {
    id: 'geisterstadt_portal',
    label: 'Ruin Vault Gate',
    x: -3137,
    yOffset: 0.15,
    z: -200,
    interactRadius: 3.5,
    dungeonId: 'ruin_vault',
    instanceKind: 'instanced_dungeon',
    maxPlayers: 5,
    recommendedLevel: 6,
    topology: 'separate_instance_via_portal',
  },
  {
    id: 'nelken_portal',
    label: 'Ruin Vault Gate',
    x: -300,
    yOffset: 0.15,
    z: -600,
    interactRadius: 3.5,
    dungeonId: 'ruin_vault',
    instanceKind: 'instanced_dungeon',
    maxPlayers: 5,
    recommendedLevel: 6,
    topology: 'separate_instance_via_portal',
  },
]);

/** Overworld entry portals placed in the persistent Aurelia frontier. */
export const AURELIA_DUNGEON_PORTALS: readonly DungeonPortalDefinition[] = Object.freeze([
  SUNWELL_DUNGEON_PORTAL,
  HUB_TEST_PORTAL,
  ...LANDMARK_DUNGEON_PORTALS,
]);

/**
 * Return gates for the CM-5 starter packs. Each x/z IS its pack's
 * `exitPortal.position` (`dungeon-pack.ts`) and each interactRadius matches
 * the pack's — the portal table and the pack must not be two transcriptions
 * of one fact, so the test suite asserts they agree rather than trusting
 * this comment.
 */
export const WINDMILL_CRYPT_RETURN_PORTAL: DungeonPortalDefinition = {
  id: 'windmill_crypt_return',
  label: 'Return to Aurelia Frontier',
  x: -8,
  yOffset: 0.03,
  z: -6,
  interactRadius: 4.0,
  dungeonId: 'aurelia_frontier',
  instanceKind: 'instanced_dungeon',
  maxPlayers: 16,
  recommendedLevel: 2,
  topology: 'return_to_persistent_overworld',
  sourceMap: 'windmill_crypt',
  targetKind: 'persistent_overworld',
  targetMap: 'aurelia_frontier',
};

export const TEMPLE_CATACOMBS_RETURN_PORTAL: DungeonPortalDefinition = {
  id: 'temple_catacombs_return',
  label: 'Return to Aurelia Frontier',
  x: -11,
  yOffset: 0.03,
  z: -7,
  interactRadius: 4.0,
  dungeonId: 'aurelia_frontier',
  instanceKind: 'instanced_dungeon',
  maxPlayers: 16,
  recommendedLevel: 4,
  topology: 'return_to_persistent_overworld',
  sourceMap: 'temple_catacombs',
  targetKind: 'persistent_overworld',
  targetMap: 'aurelia_frontier',
};

export const RUIN_VAULT_RETURN_PORTAL: DungeonPortalDefinition = {
  id: 'ruin_vault_return',
  label: 'Return to Aurelia Frontier',
  x: 9,
  yOffset: 0.03,
  z: -7,
  interactRadius: 4.0,
  dungeonId: 'aurelia_frontier',
  instanceKind: 'instanced_dungeon',
  maxPlayers: 16,
  recommendedLevel: 6,
  topology: 'return_to_persistent_overworld',
  sourceMap: 'ruin_vault',
  targetKind: 'persistent_overworld',
  targetMap: 'aurelia_frontier',
};

/** All known portal definitions (overworld entries + dungeon/interior return portals). */
export const ALL_DUNGEON_PORTALS: readonly DungeonPortalDefinition[] = Object.freeze([
  SUNWELL_DUNGEON_PORTAL,
  HUB_TEST_PORTAL,
  ...LANDMARK_DUNGEON_PORTALS,
  SUNWELL_CATACOMBS_RETURN_PORTAL,
  FOREST_ARENA_RETURN_PORTAL,
  WINDMILL_CRYPT_RETURN_PORTAL,
  TEMPLE_CATACOMBS_RETURN_PORTAL,
  RUIN_VAULT_RETURN_PORTAL,
]);

export function findDungeonPortalById(id: string): DungeonPortalDefinition | null {
  return ALL_DUNGEON_PORTALS.find((portal) => portal.id === id) ?? null;
}

/** The return portals a player can use from a given map. */
export function getDungeonReturnPortals(
  mapId: string | null | undefined,
): readonly DungeonPortalDefinition[] {
  if (!mapId) return [];
  return ALL_DUNGEON_PORTALS.filter(
    (portal) => portal.sourceMap === mapId && portal.topology === 'return_to_persistent_overworld',
  );
}

/** Maps whose world is the Aurelia overworld/hub. */
const OVERWORLD_MAP_IDS: ReadonlySet<string> = new Set([
  'aurelia_frontier',
  'aurelia_hub',
  'aurelia',
]);

/**
 * The portals a player can use from a given map.
 *
 * A dungeon map uses its return portals; every other map is the overworld/hub
 * and uses the entry portals. The server room is always `aurelia_frontier`
 * (the hub builds `aurelia_hub` locally), so both spellings resolve to the
 * entry set. An arena or any other map gets none — falling back to the Aurelia
 * list there would let a player press E in the forest arena and be sent to the
 * frontier because the portal's coordinates happen to be nearby.
 */
export function getDungeonPortalsForMap(
  mapId: string | null | undefined,
): readonly DungeonPortalDefinition[] {
  const returns = getDungeonReturnPortals(mapId);
  if (returns.length > 0) return returns;
  if (!mapId || OVERWORLD_MAP_IDS.has(mapId)) return AURELIA_DUNGEON_PORTALS;
  return [];
}

export function isNearDungeonPortal(
  x: number,
  z: number,
  portal: DungeonPortalDefinition = SUNWELL_DUNGEON_PORTAL,
): boolean {
  const dx = x - portal.x;
  const dz = z - portal.z;
  return dx * dx + dz * dz <= portal.interactRadius * portal.interactRadius;
}

/**
 * Hetzner starter profile (explicit): begin with 16 concurrent overworld players in
 * one persistent shared frontier session. Tune upward only after measuring tick/CPU,
 * snapshot bandwidth, and memory on the rented box.
 */
export const MMO_HETZNER_STARTER_PROFILE = Object.freeze({
  targetConcurrentOverworldPlayers: 16,
  dungeonInstanceMaxPlayersDefault: 5,
  topology: 'persistent_overworld_plus_instanced_dungeons' as const,
  transitionModel: 'portal_to_separate_room_session' as const,
});
