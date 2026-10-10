/**
 * Frontier waypoints — the Diablo-2-style teleport network.
 *
 * WHAT A WAYPOINT IS
 * -------------------
 * A fixed place on the map that, once DISCOVERED (walked to and
 * activated), joins the player's teleport network. From any active
 * waypoint the player may OPEN THE MAP and INSTANTLY TELEPORT to any
 * other discovered waypoint.
 *
 * DISCOVERY
 * ---------
 * A waypoint is discovered when the player enters its interaction ring
 * and presses E. This is a ONE-TIME action per waypoint per character.
 * Discovered waypoints are account-wide (or character-wide, depending
 * on the backend) and persist across sessions.
 *
 * TELEPORT RULES
 * --------------
 * - Only FROM a discovered waypoint TO a discovered waypoint.
 * - The player must be STANDING AT a waypoint to open the teleport UI.
 * - Teleport is instant (loading screen in multiplayer, camera lerp in
 *   singleplayer). No cooldown, no cost — the pacing is the DISCOVERY
 *   walk, not the teleport itself.
 * - Cannot teleport while in combat (combat lock checks on both ends).
 *
 * WHY THE TABLE IS HERE AND NOT IN THE CLIENT
 * -------------------------------------------
 * The waypoints are world content, exactly like `AURELIA_SPAWN_ZONES`,
 * `FRONTIER_SMITH_ANCHORS`, and `FRONTIER_SOULSTONE_STATIONS`: the
 * server has to validate "is this player at this waypoint" and "has
 * this player discovered this waypoint". A client that could edit the
 * table could teleport anywhere.
 */

/** One waypoint, as authored content. */
export interface FrontierWaypoint {
  readonly id: string;
  readonly name: string;
  /** Map coordinates (x, z). Y is derived from terrain. */
  readonly x: number;
  readonly z: number;
  /** Interaction radius in metres. */
  readonly radius: number;
  /** Model key for the visual (registered in ModelRegistry). */
  readonly modelKey: string;
}

/**
 * The waypoint network.
 *
 * Core waypoints:
 *   1. Sunwell Meadow — right next to the smith + soulstone station.
 *      Starts DISCOVERED so the player has a home anchor immediately.
 *   2. Crownspire Citadel — in the castle courtyard.
 *      Must be discovered by walking there.
 *
 * Town waypoints (major hubs with NPCs, soulstones, vendors):
 *   3. Willowmere — northern town, near Willowmere Soulstone.
 *   4. Emberfall — eastern town, near Ashen Soulstone.
 *   5. Greenford — north-central town.
 *
 * Outpost / landmark waypoints (progression anchors):
 *   6. Verdant Hollow — fort outpost, dungeon entrance.
 *   7. Bergkloster — iconic mountain monastery, far north.
 *   8. Elder Reach — far north, near Elder Soulstone.
 *   9. Grey Harbour — far west coast, near Harbour Soulstone.
 *
 * Coordinates use the same convention as `AURELIA_SPAWN_ZONES` (flat x,z).
 * Y will be resolved from terrain at build time.
 */
export const FRONTIER_WAYPOINTS: readonly FrontierWaypoint[] = [
  {
    id: 'waypoint_sunwell_meadow',
    name: 'Sunwell Meadow',
    // Right at the spawn: AURELIA_STARTING_SPAWN is { x: 178, z: 128 }.
    // The smith is at (168, 138), soulstone at (178, 128).
    // Put the waypoint between them.
    x: 173,
    z: 133,
    radius: 5,
    modelKey: 'model_prop_obelisk_obsidian',
  },
  {
    id: 'waypoint_crownspire_citadel',
    name: 'Crownspire Citadel',
    // Crownspire anchor is at (0, 96). The citadel courtyard is nearby.
    // Place it at the terrace near the keep entrance.
    x: 0,
    z: 60,
    radius: 6,
    modelKey: 'model_prop_obelisk_obsidian',
  },
  // Town waypoints — major hubs with NPCs, soulstones, vendors.
  {
    id: 'waypoint_willowmere',
    name: 'Willowmere',
    // Town at (-318, 268). Soulstone at (-180, 120).
    // Place waypoint in town centre.
    x: -318,
    z: 268,
    radius: 6,
    modelKey: 'model_prop_obelisk_obsidian',
  },
  {
    id: 'waypoint_emberfall',
    name: 'Emberfall',
    // Town at (296, -262). Ashen Soulstone at (-142, -236).
    // Place waypoint in town centre.
    x: 296,
    z: -262,
    radius: 6,
    modelKey: 'model_prop_obelisk_obsidian',
  },
  {
    id: 'waypoint_greenford',
    name: 'Greenford',
    // Town at (-58, 316).
    x: -58,
    z: 316,
    radius: 6,
    modelKey: 'model_prop_obelisk_obsidian',
  },
  // Outpost / landmark waypoints — progression anchors.
  {
    id: 'waypoint_verdant_hollow',
    name: 'Verdant Hollow',
    // Fort at (356, 292), platform height 8.
    // Place waypoint at fort entrance.
    x: 356,
    z: 292,
    radius: 6,
    modelKey: 'model_prop_obelisk_obsidian',
  },
  {
    id: 'waypoint_bergkloster',
    name: 'Bergkloster',
    // Mountain monastery at (170, -3640).
    // Place waypoint at shrine approach.
    x: 170,
    z: -3640,
    radius: 8,
    modelKey: 'model_prop_obelisk_obsidian',
  },
  {
    id: 'waypoint_elder_reach',
    name: 'Elder Reach',
    // Elder Soulstone at (1950, 330).
    // Far north progression anchor.
    x: 1950,
    z: 330,
    radius: 8,
    modelKey: 'model_prop_obelisk_obsidian',
  },
  {
    id: 'waypoint_grey_harbour',
    name: 'Grey Harbour',
    // Harbour Soulstone at (-3150, 150).
    // Far west coast anchor.
    x: -3150,
    z: 150,
    radius: 8,
    modelKey: 'model_prop_obelisk_obsidian',
  },
];

/** Waypoint ids, for the guard that wants the list, not the rows. */
export const FRONTIER_WAYPOINT_IDS: readonly string[] =
  FRONTIER_WAYPOINTS.map((wp) => wp.id);

/** Is this a waypoint id? */
export function isWaypointId(id: string): boolean {
  return (FRONTIER_WAYPOINT_IDS as readonly string[]).includes(id);
}

/**
 * The waypoint closest to a map position, or null when none is within
 * its own interaction radius.
 */
export function nearestWaypoint(
  x: number,
  z: number,
): FrontierWaypoint | null {
  let nearest: FrontierWaypoint | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const wp of FRONTIER_WAYPOINTS) {
    const dx = x - wp.x;
    const dz = z - wp.z;
    const distanceSquared = dx * dx + dz * dz;
    if (distanceSquared > wp.radius * wp.radius) continue;
    if (distanceSquared < nearestDistance) {
      nearestDistance = distanceSquared;
      nearest = wp;
    }
  }
  return nearest;
}

/**
 * Player's discovered waypoints.
 *
 * Stored as a Map<playerId, Set<waypointId>>.
 * In singleplayer this is localStorage; in multiplayer it's the server's
 * authoritative store. The shape is the same either way.
 */
export interface WaypointDiscoveryState {
  readonly discovered: Map<string, Set<string>>;
}

/** An empty discovery state. */
export function createWaypointDiscoveryState(): WaypointDiscoveryState {
  return { discovered: new Map() };
}

/** Check if a player has discovered a waypoint. */
export function hasDiscoveredWaypoint(
  state: WaypointDiscoveryState,
  playerId: string,
  waypointId: string,
): boolean {
  return state.discovered.get(playerId)?.has(waypointId) ?? false;
}

/**
 * Mark a waypoint as discovered for a player.
 * Returns true if this was a NEW discovery (false if already known).
 */
export function discoverWaypoint(
  state: WaypointDiscoveryState,
  playerId: string,
  waypointId: string,
): boolean {
  if (!isWaypointId(waypointId)) return false;
  let set = state.discovered.get(playerId);
  if (!set) {
    set = new Set();
    state.discovered.set(playerId, set);
  }
  if (set.has(waypointId)) return false;
  set.add(waypointId);
  return true;
}

/** Get all discovered waypoint ids for a player. */
export function getDiscoveredWaypoints(
  state: WaypointDiscoveryState,
  playerId: string,
): readonly string[] {
  return Array.from(state.discovered.get(playerId) ?? []);
}

/** Get all discovered waypoint DEFINITIONS for a player. */
export function getDiscoveredWaypointDefs(
  state: WaypointDiscoveryState,
  playerId: string,
): readonly FrontierWaypoint[] {
  const ids = getDiscoveredWaypoints(state, playerId);
  return FRONTIER_WAYPOINTS.filter((wp) => ids.includes(wp.id));
}

/**
 * Teleport request validation result.
 */
export type WaypointTeleportResult =
  | { readonly ok: true; readonly targetWaypoint: FrontierWaypoint }
  | {
      readonly ok: false;
      readonly reason:
        | 'not-at-waypoint'
        | 'target-not-discovered'
        | 'in-combat'
        | 'invalid-target';
      readonly message: string;
    };

/**
 * Validate a teleport request.
 *
 * Rules:
 * 1. Player must be at a discovered waypoint (source).
 * 2. Target waypoint must be discovered.
 * 3. Player must not be in combat (checked by caller).
 * 4. Source != target.
 */
export function validateWaypointTeleport(
  discoveryState: WaypointDiscoveryState,
  playerId: string,
  playerX: number,
  playerZ: number,
  targetWaypointId: string,
  isInCombat: boolean,
): WaypointTeleportResult {
  if (isInCombat) {
    return {
      ok: false,
      reason: 'in-combat',
      message: 'Cannot teleport while in combat.',
    };
  }

  // Must be at a discovered waypoint.
  const source = nearestWaypoint(playerX, playerZ);
  if (!source) {
    return {
      ok: false,
      reason: 'not-at-waypoint',
      message: 'You must stand at a waypoint to teleport.',
    };
  }
  if (!hasDiscoveredWaypoint(discoveryState, playerId, source.id)) {
    return {
      ok: false,
      reason: 'not-at-waypoint',
      message: 'This waypoint is not yet attuned to you.',
    };
  }

  // Target must be a valid, discovered waypoint.
  if (!isWaypointId(targetWaypointId)) {
    return { ok: false, reason: 'invalid-target', message: 'Unknown waypoint.' };
  }
  if (!hasDiscoveredWaypoint(discoveryState, playerId, targetWaypointId)) {
    return {
      ok: false,
      reason: 'target-not-discovered',
      message: 'You have not yet discovered that waypoint.',
    };
  }
  if (targetWaypointId === source.id) {
    return {
      ok: false,
      reason: 'invalid-target',
      message: 'You are already at that waypoint.',
    };
  }

  const target = FRONTIER_WAYPOINTS.find((wp) => wp.id === targetWaypointId)!;
  return { ok: true, targetWaypoint: target };
}