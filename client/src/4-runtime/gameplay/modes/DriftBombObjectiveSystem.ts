/**
 * DRIFT BOMB OBJECTIVE SYSTEM
 * Bomb sites, drift routes, spawn locations, map logic
 */

import type {
  BombSite,
  DriftRoute,
  SpawnZone,
  MapObjectives,
} from './DriftDefusalModeDefinition';
export type {
  BombSite,
  DriftRoute,
  SpawnZone,
  MapObjectives,
} from './DriftDefusalModeDefinition';
import {
  DRIFT_DEFUSAL_DEFAULT_OBJECTIVES,
  DRIFT_DEFUSAL_DEBUG_OBJECTIVES,
} from './DriftDefusalModeDefinition';

export class DriftBombObjectiveSystem {
  private objectives: MapObjectives;
  private selectedSite: BombSite | null = null;
  private selectedRoute: DriftRoute | null = null;
  private plantedSiteId: string | null = null;

  constructor(objectives: MapObjectives) {
    this.objectives = objectives;
  }

  /**
   * Get all bomb sites for this map
   */
  getBombSites(): readonly BombSite[] {
    return [...this.objectives.bombSites];
  }

  /**
   * Get all drift routes
   */
  getDriftRoutes(): readonly DriftRoute[] {
    return [...this.objectives.driftRoutes];
  }

  /**
   * Get routes that start from a specific bomb site
   */
  getRoutesForSite(siteId: string): DriftRoute[] {
    return this.objectives.driftRoutes.filter((route) => route.startSite === siteId);
  }

  /**
   * Get all spawn zones
   */
  getSpawnZones(): readonly SpawnZone[] {
    return [...this.objectives.spawnZones];
  }

  /**
   * Get spawn zones for a specific team
   */
  getSpawnZonesForTeam(team: 'attackers' | 'defenders'): SpawnZone[] {
    return this.objectives.spawnZones.filter((zone) => zone.team === team);
  }

  /**
   * Get buy zones
   */
  getBuyZones(): readonly SpawnZone[] {
    return [...this.objectives.buyZones];
  }

  /**
   * Attempt to plant bomb at a site
   */
  canPlantAtSite(siteId: string, playerPos: { x: number; y: number; z: number }): boolean {
    const site = this.objectives.bombSites.find((s) => s.id === siteId);
    if (!site) return false;

    // Check if player is within plant radius
    const distance = this.calculateDistance(playerPos, site.position);
    return distance <= site.radius;
  }

  /**
   * Plant bomb at a site, select a drift route
   */
  plantBomb(siteId: string): DriftRoute | null {
    const site = this.objectives.bombSites.find((s) => s.id === siteId);
    if (!site) return null;

    this.selectedSite = site;
    this.plantedSiteId = siteId;

    // Get available routes from this site
    const routes = this.getRoutesForSite(siteId);
    if (routes.length === 0) return null;

    // Randomize route selection so bomb drift feels different each round.
    const selectedIndex = Math.floor(Engine.random.next() * routes.length);
    this.selectedRoute = routes[selectedIndex];
    return this.selectedRoute;
  }

  /**
   * Get planted site info
   */
  getPlantedSiteId(): string | null {
    return this.plantedSiteId;
  }

  /**
   * Get selected drift route
   */
  getSelectedRoute(): DriftRoute | null {
    return this.selectedRoute;
  }

  /**
   * Get waypoints for current route as array suitable for bomb movement
   */
  getRouteWaypoints(): Array<{ position: { x: number; y: number; z: number }; order: number; epoch: number }> {
    if (!this.selectedRoute) return [];

    return this.selectedRoute.waypoints.map((wp) => ({
      position: wp,
      order: wp.order,
      epoch: this.selectedRoute!.epoch,
    }));
  }

  /**
   * Get random spawn position for a team
   */
  getRandomSpawnPosition(team: 'attackers' | 'defenders'): { x: number; y: number; z: number } {
    const zones = this.getSpawnZonesForTeam(team);
    if (zones.length === 0) {
      // Fallback spawn
      return { x: 0, y: 0, z: 0 };
    }

    // Select random zone
    const zone = zones[Math.floor(Engine.random.next() * zones.length)];

    // Select random position within zone radius
    const angle = Engine.random.next() * Math.PI * 2;
    const radius = Engine.random.next() * zone.radius;

    return {
      x: zone.position.x + Math.cos(angle) * radius,
      y: zone.position.y,
      z: zone.position.z + Math.sin(angle) * radius,
    };
  }

  /**
   * Check if player is in a buy zone
   */
  isInBuyZone(playerPos: { x: number; y: number; z: number }): boolean {
    for (const zone of this.objectives.buyZones) {
      const distance = this.calculateDistance(playerPos, zone.position);
      if (distance <= zone.radius) {
        return true;
      }
    }
    return false;
  }

  /**
   * Get default map objectives (training map)
   */
  static createDefaultMap(): MapObjectives {
    return DRIFT_DEFUSAL_DEFAULT_OBJECTIVES;
  }

  /**
   * Compact verification map tuned for rapid offline gameplay validation.
   */
  static createDebugMap(): MapObjectives {
    return DRIFT_DEFUSAL_DEBUG_OBJECTIVES;
  }

  private calculateDistance(
    pos1: { x: number; y: number; z: number },
    pos2: { x: number; y: number; z: number },
  ): number {
    const dx = pos2.x - pos1.x;
    const dy = pos2.y - pos1.y;
    const dz = pos2.z - pos1.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
}
