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
  /** Target content id/map id (dungeon instance template or overworld return target). */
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

/** Return portal inside the Sunwell Catacombs test instance back to the shared overworld. */
export const SUNWELL_CATACOMBS_RETURN_PORTAL: DungeonPortalDefinition = {
  id: 'portal_sunwell_catacombs_return',
  label: 'Return to Aurelia Frontier',
  x: 0,
  yOffset: 0.03,
  z: 6,
  interactRadius: 2.0,
  dungeonId: 'aurelia_frontier',
  instanceKind: 'instanced_dungeon',
  maxPlayers: 16,
  recommendedLevel: 1,
  topology: 'return_to_persistent_overworld',
  sourceMap: 'sunwell_catacombs',
  targetKind: 'persistent_overworld',
  targetMap: 'aurelia_frontier',
};

/** Overworld entry portals placed in the persistent Aurelia frontier. */
export const AURELIA_DUNGEON_PORTALS: readonly DungeonPortalDefinition[] = Object.freeze([
  SUNWELL_DUNGEON_PORTAL,
]);

/** All known portal definitions (overworld entries + dungeon/interior return portals). */
export const ALL_DUNGEON_PORTALS: readonly DungeonPortalDefinition[] = Object.freeze([
  SUNWELL_DUNGEON_PORTAL,
  SUNWELL_CATACOMBS_RETURN_PORTAL,
]);

export function findDungeonPortalById(id: string): DungeonPortalDefinition | null {
  return ALL_DUNGEON_PORTALS.find((portal) => portal.id === id) ?? null;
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
