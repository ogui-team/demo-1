/**
 * FlightMasterSystem — WoW-style flight paths between regions.
 *
 * Flight paths fast-travel between discovered regions, exactly like WoW flight
 * masters. A path is UNLOCKED when the player has discovered BOTH its origin
 * and its destination region. Discovery comes from waypoints: walking to a
 * waypoint and attuning to it discovers its region.
 *
 * The player can only fly FROM the region they are currently standing in. The
 * current region is determined by which region disc contains the player's
 * position.
 *
 * Layer: 2-systems. Imports only from @shared/contracts and 1-kernel.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import {
  type FlightPath,
  getAvailableFlights as getAllAvailableFlights,
  getFlightPath,
  FRONTIER_WAYPOINTS,
  getRegion,
  type WorldRegionId,
} from '@shared/contracts';

export interface FlightMasterPorts {
  /** Player's current world position. */
  getPlayerPosition: () => { x: number; z: number } | undefined;
  /** Set of discovered waypoint ids (from the waypoint system / server). */
  getDiscoveredWaypointIds: () => readonly string[];
  /** Teleport the player to a world position. Returns true on success. */
  teleportPlayer: (x: number, z: number) => boolean;
  /** Notify the player with a transient message. */
  notifyPlayer?: (text: string, seconds: number) => void;
}

/** Waypoint id → region id mapping. A waypoint "belongs" to the region whose
 * disc contains it. Authored by proximity: each waypoint is near exactly one
 * region centre. */
const WAYPOINT_REGION: ReadonlyMap<string, WorldRegionId> = new Map([
  ['waypoint_crownspire_citadel', 'region_crownspire_approach'],
  ['waypoint_willowmere', 'region_willowmere_orchard'],
  ['waypoint_greenford', 'region_greenford_fields'],
  ['waypoint_verdant_hollow', 'region_verdant_hollow'],
  ['waypoint_grey_harbour', 'region_grey_harbour'],
  ['waypoint_emberfall', 'region_ash_wastes'],
]);

/** Which region disc contains a world position. Null when nowhere. */
function regionAt(x: number, z: number): WorldRegionId | null {
  let best: { id: WorldRegionId; distSq: number } | null = null;
  for (const waypoint of FRONTIER_WAYPOINTS) {
    const regionId = WAYPOINT_REGION.get(waypoint.id);
    if (!regionId) continue;
    const region = getRegion(regionId);
    if (!region) continue;
    const dx = x - region.x;
    const dz = z - region.z;
    const distSq = dx * dx + dz * dz;
    const inside = distSq <= region.radius * region.radius;
    if (!inside) continue;
    if (!best || distSq < best.distSq) best = { id: regionId, distSq };
  }
  return best?.id ?? null;
}

/** Regions discovered by the player, derived from discovered waypoints. */
function discoveredRegions(discoveredWaypointIds: readonly string[]): Set<WorldRegionId> {
  const found = new Set<WorldRegionId>();
  for (const wpId of discoveredWaypointIds) {
    const regionId = WAYPOINT_REGION.get(wpId);
    if (regionId) found.add(regionId);
  }
  // Sunwell Meadow is known from the start — the player spawns there.
  found.add('region_sunwell_meadow');
  return found;
}

export interface FlightMasterDiagnostics {
  currentRegion: WorldRegionId | null;
  discoveredRegions: number;
  unlockedFlights: number;
}

export class FlightMasterSystem {
  private readonly ports: FlightMasterPorts;
  private discoveredRegionIds = new Set<WorldRegionId>(['region_sunwell_meadow']);
  private disposed = false;

  constructor(ports: FlightMasterPorts) {
    this.ports = ports;
  }

  /** Call when the player discovers a new waypoint. Marks its region discovered. */
  onWaypointDiscovered(waypointId: string): void {
    if (this.disposed) return;
    const regionId = WAYPOINT_REGION.get(waypointId);
    if (regionId && !this.discoveredRegionIds.has(regionId)) {
      this.discoveredRegionIds.add(regionId);
      this.ports.notifyPlayer?.(
        `Flight path unlocked: ${getRegion(regionId)?.label ?? regionId}`,
        4,
      );
    }
  }

  /** Replace the discovered waypoint set (e.g. from a server QUEST_STATE or
   * singleplayer restore). Call this whenever the discovered set changes. */
  setDiscoveredWaypointIds(ids: readonly string[]): void {
    if (this.disposed) return;
    this.discoveredRegionIds = discoveredRegions(ids);
  }

  /** The region the player is currently standing in, or null. */
  getCurrentRegion(): WorldRegionId | null {
    const pos = this.ports.getPlayerPosition();
    if (!pos) return null;
    return regionAt(pos.x, pos.z);
  }

  /** All flight paths departing from the current region whose destination is
   * discovered. This is what the "Fly to..." tab shows. */
  getAvailableFlights(): readonly FlightPath[] {
    const current = this.getCurrentRegion();
    if (!current) return [];
    const discovered = this.discoveredRegionIds;
    return getAllAvailableFlights(current).filter(
      (path) => discovered.has(path.to),
    );
  }

  /** Fly to the destination of the given flight path. Teleports the player.
   * Returns true on success. */
  flyTo(pathId: string): boolean {
    const path = getFlightPath(pathId);
    if (!path) return false;

    const current = this.getCurrentRegion();
    if (!current || path.from !== current) return false;
    if (!this.discoveredRegionIds.has(path.to)) return false;

    const region = getRegion(path.to);
    if (!region) return false;

    const ok = this.ports.teleportPlayer(region.x, region.z);
    if (ok && this.ports.notifyPlayer) {
      this.ports.notifyPlayer(
        `Flight master: arrived at ${region.label}.`,
        3,
      );
    }
    return ok;
  }

  /** Diagnostics. */
  getDiagnostics(): FlightMasterDiagnostics {
    return {
      currentRegion: this.getCurrentRegion(),
      discoveredRegions: this.discoveredRegionIds.size,
      unlockedFlights: this.getAvailableFlights().length,
    };
  }

  /** Dispose. */
  dispose(): void {
    this.disposed = true;
    this.discoveredRegionIds.clear();
  }
}

export function createFlightMasterSystem(ports: FlightMasterPorts): FlightMasterSystem {
  return new FlightMasterSystem(ports);
}
