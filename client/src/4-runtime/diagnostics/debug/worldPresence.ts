/**
 * E6/P6: active-world presence checker + F8 dev overlay (logic).
 *
 * The F8 overlay reports what the current active world actually contains, so
 * "why is the hub empty / why is X missing" is answerable at runtime without
 * guessing. This module is the pure presence logic (a snapshot of booleans /
 * counts); the runtime feeds it a `WorldPresenceSnapshot` from live systems.
 *
 * Expected frontier-hub presence (per P4): city buildings, the lake water body,
 * hub NPCs, and the mount/glider/mob-mesh factories being wired.
 */

export interface WorldPresenceSnapshot {
  readonly cityBuildings: number;
  readonly waterBodies: number;
  readonly npcs: number;
  readonly mountsAvailable: boolean;
  readonly gliderAvailable: boolean;
  readonly mobMeshFactory: boolean;
  readonly crossOriginIsolated: boolean;
}

export interface WorldPresenceExpectation {
  readonly minCityBuildings: number;
  readonly minWaterBodies: number;
  readonly minNpcs: number;
  readonly requireMount: boolean;
  readonly requireGlider: boolean;
  readonly requireMobMeshFactory: boolean;
}

export const DEFAULT_FRONTIER_HUB_EXPECTATIONS: WorldPresenceExpectation = {
  minCityBuildings: 1,
  minWaterBodies: 1,
  minNpcs: 1,
  requireMount: true,
  requireGlider: true,
  requireMobMeshFactory: true,
};

export interface WorldPresenceReport {
  readonly ok: boolean;
  readonly missing: string[];
  readonly snapshot: WorldPresenceSnapshot;
}

/** Checks a snapshot against expectations; missing items are named, not silent. */
export function checkWorldPresence(
  snapshot: WorldPresenceSnapshot,
  expectation: WorldPresenceExpectation = DEFAULT_FRONTIER_HUB_EXPECTATIONS,
): WorldPresenceReport {
  const missing: string[] = [];
  if (snapshot.cityBuildings < expectation.minCityBuildings) missing.push(`cityBuildings(${snapshot.cityBuildings}<${expectation.minCityBuildings})`);
  if (snapshot.waterBodies < expectation.minWaterBodies) missing.push(`waterBodies(${snapshot.waterBodies}<${expectation.minWaterBodies})`);
  if (snapshot.npcs < expectation.minNpcs) missing.push(`npcs(${snapshot.npcs}<${expectation.minNpcs})`);
  if (expectation.requireMount && !snapshot.mountsAvailable) missing.push('mountsAvailable');
  if (expectation.requireGlider && !snapshot.gliderAvailable) missing.push('gliderAvailable');
  if (expectation.requireMobMeshFactory && !snapshot.mobMeshFactory) missing.push('mobMeshFactory');
  return { ok: missing.length === 0, missing, snapshot };
}
