/**
 * Runtime state for the frontier's spawn zones.
 *
 * The zone table in `aurelia-zones` is static content. This class owns the
 * mutable half: which zones the player has discovered, how many enemies each
 * zone currently has alive, and the cooldown bookkeeping that keeps a zone from
 * topping itself back up to its cap every frame.
 *
 * It is intentionally free of engine imports so the rules are unit-testable.
 * The spawn system reads from it; it never reaches back into the scene.
 *
 * Lives in shared-contracts (not the client runtime) because the rules are pure
 * and both the client spawner and any headless consumer need the same answer.
 */

import {
  AURELIA_SPAWN_ZONES,
  getInitiallyDiscoveredZoneIds,
  pickZoneEnemy,
  rollZoneLevel,
  type AureliaSpawnZone,
  type AureliaZoneEnemy,
  type AureliaZoneId,
  type AureliaZoneState,
} from './aurelia-zones';
import type { EnemyVariantId } from '../gameplay/enemy-variants';

/** A resolved spawn decision: which enemy, at what level, and as what. */
export interface AureliaZoneSpawnRoll {
  zoneId: AureliaZoneId;
  enemyType: 'default' | 'flyingMask';
  variantId: EnemyVariantId;
  level: number;
  /**
   * What the enemy is FOR. Travels with the pick because it is part of the same
   * decision — a shaman's body and its behaviour are one roster entry, not two
   * independent rolls that could disagree.
   */
  packRole?: number | undefined;
}

/**
 * The discovery-radius membership test, as a pure function.
 *
 * `discoverNear` below is STATEFUL (it marks zones discovered), which makes it
 * the wrong tool for a server that only needs "is this player's reported
 * position inside this zone's discovery disc" — and a fresh registry would
 * skip initially-discovered zones entirely. This is the same test extracted:
 * the disc is `discoveryRadius` when authored, else the spawn `radius`.
 * Two consumers (client discovery, server `quest_reach_zone` adjudication)
 * must agree on what "inside" means, so the rule lives here once.
 */
export function isInsideZoneDiscoveryRadius(
  zone: AureliaSpawnZone,
  playerX: number,
  playerZ: number,
): boolean {
  const radius = zone.discoveryRadius > 0 ? zone.discoveryRadius : zone.radius;
  const dx = playerX - zone.x;
  const dz = playerZ - zone.z;
  return dx * dx + dz * dz <= radius * radius;
}

export class AureliaZoneRegistry {
  private readonly states = new Map<AureliaZoneId, AureliaZoneState>();
  /** Per-zone spawn cooldown in seconds. */
  private readonly cooldowns = new Map<AureliaZoneId, number>();

  constructor(zones: readonly AureliaSpawnZone[] = AURELIA_SPAWN_ZONES) {
    const initial = new Set<AureliaZoneId>(getInitiallyDiscoveredZoneIds());
    for (const zone of zones) {
      this.states.set(zone.id, {
        id: zone.id,
        discovered: initial.has(zone.id),
        alive: 0,
      });
      this.cooldowns.set(zone.id, 0);
    }
  }

  getZone(zoneId: AureliaZoneId): AureliaSpawnZone | null {
    return AURELIA_SPAWN_ZONES.find((zone) => zone.id === zoneId) ?? null;
  }

  isDiscovered(zoneId: AureliaZoneId): boolean {
    return this.states.get(zoneId)?.discovered ?? false;
  }

  getAliveCount(zoneId: AureliaZoneId): number {
    return this.states.get(zoneId)?.alive ?? 0;
  }

  getDiscoveredZoneIds(): AureliaZoneId[] {
    const ids: AureliaZoneId[] = [];
    for (const state of this.states.values()) {
      if (state.discovered) ids.push(state.id);
    }
    return ids;
  }

  /**
   * Reset every zone back to its authored starting state.
   *
   * Called when a fresh frontier play session begins. Without this, unlocking
   * zones would leak across P-toggle cycles: the second cycle would start with
   * everything already discovered and the whole progression would be skipped.
   */
  reset(): void {
    const initial = new Set<AureliaZoneId>(getInitiallyDiscoveredZoneIds());
    for (const state of this.states.values()) {
      state.discovered = initial.has(state.id);
      state.alive = 0;
    }
    // Clear cooldowns outright. Carrying a partially-elapsed cooldown across a
    // session boundary would make the first spawn after resuming feel late for
    // no legible reason.
    for (const zoneId of this.cooldowns.keys()) {
      this.cooldowns.set(zoneId, 0);
    }
  }

  /** Advance every zone cooldown. */
  tick(dt: number): void {
    for (const [zoneId, value] of this.cooldowns) {
      this.cooldowns.set(zoneId, Math.max(0, value - dt));
    }
  }

  /**
   * Discover any zone the player has walked into.
   *
   * Returns the zones newly discovered on this call, so the caller can raise a
   * notification exactly once per unlock. Returns an empty array in the common
   * case, which is why the caller should reuse the array rather than allocate.
   */
  discoverNear(playerX: number, playerZ: number): AureliaZoneId[] {
    const newlyDiscovered: AureliaZoneId[] = [];
    for (const zone of AURELIA_SPAWN_ZONES) {
      const state = this.states.get(zone.id);
      if (!state || state.discovered) continue;
      // A zone with no discovery radius is open from the start; `locked`
      // already covered that, so a zero radius here means "arriving is enough".
      if (!isInsideZoneDiscoveryRadius(zone, playerX, playerZ)) continue;
      state.discovered = true;
      newlyDiscovered.push(zone.id);
    }
    return newlyDiscovered;
  }

  /** Record that an enemy belonging to `zoneId` is now alive. */
  noteSpawn(zoneId: AureliaZoneId): void {
    const state = this.states.get(zoneId);
    if (state) state.alive += 1;
  }

  /** Record that an enemy belonging to `zoneId` has died or despawned. */
  noteDeath(zoneId: AureliaZoneId): void {
    const state = this.states.get(zoneId);
    if (state && state.alive > 0) state.alive -= 1;
  }

  /** Re-sync the alive count from the live enemy list. Cheaper than events. */
  syncAliveCounts(aliveByZone: ReadonlyMap<AureliaZoneId, number>): void {
    for (const state of this.states.values()) {
      state.alive = aliveByZone.get(state.id) ?? 0;
    }
  }

  /**
   * Recomputes every zone's live count from actual enemy positions.
   *
   * This exists because `alive` was a one-way counter. `markSpawned` increments
   * it when an enemy is created and `noteDeath` was written to decrement it, but
   * nothing in the runtime ever calls `noteDeath` — so the count only ever
   * climbed. Once a zone had spawned `populationCap` enemies CUMULATIVELY it was
   * finished for the whole session, even with all of them long dead. In the
   * opening meadow that surfaces as "I walk around and don't see any enemies"
   * the moment the player kills the first couple: the cap is spent, the zone
   * goes permanently quiet, and nothing in the UI says so.
   *
   * Bucketing live positions by the zone disc that contains them avoids having
   * to thread a zone id onto every dummy. An enemy outside every disc (a
   * hand-placed spawner, an admin-panel spawn) counts for nothing, which is
   * correct: it was never charged against a zone's cap.
   *
   * WHERE A MOB IS OVERLAPPED, THE NEAREST ZONE CENTRE WINS
   * ------------------------------------------------------
   * This used to break on the FIRST zone whose disc contained the position.
   * With the authored radii that was mostly harmless, and the comment claimed
   * it "only affects which of two zones is charged".
   *
   * It was not harmless once the discs were doubled, and the failure is not a
   * cosmetic mislabel — it moves a real gate. `isReadyToSpawn` refuses to
   * spawn a zone whose `alive` is at `populationCap`, and `alive` is exactly
   * what this loop writes. `sunwell-meadow` is index 0 in the table, so once
   * its disc grew to 128 m it began swallowing the inner region of
   * `verdant-hollow` 242 m away. Every mob in that overlap was charged to
   * Sunwell Meadow, Verdant Hollow's `alive` read 0 while it was full of mobs,
   * and Verdant Hollow — the level-12 endgame district — therefore never hit
   * its cap and kept spawning past it. Four zone pairs newly overlapped under
   * the doubling; this is a pre-existing flaw that the doubling made reachable,
   * not a new one.
   *
   * NEAREST CENTRE AMONG THE CONTAINING DISCS, not nearest zone overall. The
   * distinction is the "counts for nothing" invariant above: an admin-spawned
   * mob far outside every district must still be charged to nothing, and a
   * blanket nearest-zone rule would quietly start charging it to whichever
   * district happened to be geographically closest.
   */
  syncAliveCountsByPosition(entries: ReadonlyArray<{ x: number; z: number }>): void {
    const counts = new Map<AureliaZoneId, number>();
    for (const entry of entries) {
      let bestZone: AureliaZoneId | null = null;
      let bestDistanceSq = Infinity;
      for (const zone of AURELIA_SPAWN_ZONES) {
        const dx = entry.x - zone.x;
        const dz = entry.z - zone.z;
        const distanceSq = dx * dx + dz * dz;
        if (distanceSq > zone.radius * zone.radius) continue;
        // Strict `<`, so an exact tie still resolves to the earlier table
        // entry. Overlap resolution stays deterministic either way; what changed
        // is that distance, not iteration order, decides it.
        if (distanceSq >= bestDistanceSq) continue;
        bestDistanceSq = distanceSq;
        bestZone = zone.id;
      }
      if (!bestZone) continue;
      counts.set(bestZone, (counts.get(bestZone) ?? 0) + 1);
    }
    for (const zone of AURELIA_SPAWN_ZONES) {
      const state = this.states.get(zone.id);
      if (state) state.alive = counts.get(zone.id) ?? 0;
    }
  }

  isReadyToSpawn(zone: AureliaSpawnZone): boolean {
    if (zone.locked && !this.isDiscovered(zone.id)) return false;
    if (this.getAliveCount(zone.id) >= zone.populationCap) return false;
    return (this.cooldowns.get(zone.id) ?? 0) <= 0;
  }

  markSpawned(zone: AureliaSpawnZone, respawnDelaySeconds: number): void {
    this.noteSpawn(zone.id);
    this.cooldowns.set(zone.id, Math.max(0.25, respawnDelaySeconds));
  }

  /** Roll which enemy to spawn and at what level. */
  roll(zone: AureliaSpawnZone, random01: number): AureliaZoneSpawnRoll {
    const enemy: AureliaZoneEnemy = pickZoneEnemy(zone, random01);
    return {
      zoneId: zone.id,
      enemyType: enemy.enemyType,
      variantId: enemy.variantId,
      level: rollZoneLevel(zone, random01),
      // Left undefined on purpose when the roster entry declares no role: the
      // spawner reads that as a plain swarmer, which is what every zone entry
      // meant before roles existed in the roster at all.
      packRole: enemy.packRole,
    };
  }
}