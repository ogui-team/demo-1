/**
 * CaravanSystem — Silkroad convoy management.
 *
 * Drives the convoy state machine (idle → moving → contested → broken | arrived),
 * waypoint chain progression, wagon HP/damage, contested-state tracking, and
 * loot spill on wagon destruction. Client-side prediction with server authority
 * via gameplay commands.
 *
 * Layer: 2-systems. Imports only from 1-kernel and @shared/contracts.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type {
  CaravanInstance,
  CaravanState,
  CaravanWaypoint,
  CaravanWagonStats,
} from '@shared/contracts';
import {
  CARAVAN_ATTACK_RANGE,
  CARAVAN_COMMANDS,
  DEFAULT_WAGON_STATS,
  CARAVAN_ROUTE_WAYPOINTS,
  isRouteComplete,
  isWithinBounds,
  resolveWaypointById,
  resolveNextWaypoint,
  distanceSquared,
} from '@shared/contracts';

interface CaravanWorldAdapter {
  /** Spawn the wagon mesh at (x, z). Returns the world-object id. */
  spawnWagon(convoyId: string, x: number, z: number): string;
  /** Move the wagon mesh. */
  moveWagon(worldObjectId: string, x: number, z: number): void;
  /** Remove the wagon mesh. */
  removeWagon(worldObjectId: string): void;
  /** Spawn a loot crate at (x, z). */
  spawnLootCrate(x: number, z: number, gold: number): void;
}

interface CaravanCombatAdapter {
  /** Apply damage to the wagon; returns remaining HP. */
  applyWagonDamage(convoyId: string, damage: number): number;
  /** Get player position for contested-range checks. */
  getPlayerPosition(playerId: string): { x: number; z: number } | undefined;
}

interface CaravanNetworkAdapter {
  /** Send a caravan command to the server. */
  sendCaravanCommand(command: string, data: Record<string, unknown>): void;
}

export interface CaravanDiagnostics {
  activeConvoys: number;
  totalStarted: number;
  totalArrived: number;
  totalBroken: number;
}

export class CaravanSystem {
  private readonly convoys = new Map<string, CaravanInstance>();
  private readonly worldObjectIds = new Map<string, string>(); // convoyId → worldObjectId
  private readonly world: CaravanWorldAdapter;
  private readonly combat: CaravanCombatAdapter;
  private readonly network: CaravanNetworkAdapter;
  private startedCount = 0;
  private arrivedCount = 0;
  private brokenCount = 0;
  private convoyGate: (() => boolean) | null = null;

  constructor(
    world: CaravanWorldAdapter,
    combat: CaravanCombatAdapter,
    network: CaravanNetworkAdapter,
  ) {
    this.world = world;
    this.combat = combat;
    this.network = network;
  }

  /** Set a gate function that must return true for startConvoy to proceed. */
  setConvoyGate(gate: () => boolean): void {
    this.convoyGate = gate;
  }

  /** Start a convoy at the given waypoint (defaults to castle_gate). */
  startConvoy(
    convoyId: string,
    ownerId: string,
    waypointId: string = 'castle_gate',
    stats: CaravanWagonStats = DEFAULT_WAGON_STATS,
  ): CaravanInstance | null {
    const waypoint = resolveWaypointById(waypointId);
    if (!waypoint) return null;
    if (!isWithinBounds(waypoint.x, waypoint.z)) return null;
    if (this.convoys.has(convoyId)) return null;
    if (this.convoyGate && !this.convoyGate()) return null;

    const convoy: CaravanInstance = {
      id: convoyId,
      ownerId,
      seats: { 0: ownerId },
      state: 'idle',
      currentWaypointIndex: 0,
      wagonHp: stats.maxHp,
      wagonMaxHp: stats.maxHp,
      contestedBy: null,
      contestedSince: null,
      x: waypoint.x,
      z: waypoint.z,
      vx: 0,
      vz: 0,
      updatedAt: Date.now(),
    };

    this.convoys.set(convoyId, convoy);
    const worldObjectId = this.world.spawnWagon(convoyId, waypoint.x, waypoint.z);
    this.worldObjectIds.set(convoyId, worldObjectId);
    this.startedCount += 1;

    gameBus.emit('CARAVAN_STATE_CHANGED', {
      convoyId,
      ownerId,
      state: 'idle',
      waypointId,
      wagonHp: convoy.wagonHp,
      wagonMaxHp: convoy.wagonMaxHp,
      x: convoy.x,
      z: convoy.z,
    });

    return convoy;
  }

  /** Begin moving the convoy along the route. */
  beginMovement(convoyId: string): boolean {
    const convoy = this.convoys.get(convoyId);
    if (!convoy || convoy.state !== 'idle') return false;
    if (isRouteComplete(convoy.currentWaypointIndex)) return false;

    convoy.state = 'moving';
    convoy.contestedBy = null;
    convoy.contestedSince = null;
    convoy.updatedAt = Date.now();
    this.world.moveWagon(this.worldObjectIds.get(convoyId)!, convoy.x, convoy.z);

    gameBus.emit('CARAVAN_STATE_CHANGED', {
      convoyId,
      ownerId: convoy.ownerId,
      state: 'moving',
      waypointId: CARAVAN_ROUTE_WAYPOINTS[convoy.currentWaypointIndex].id,
      wagonHp: convoy.wagonHp,
      wagonMaxHp: convoy.wagonMaxHp,
      x: convoy.x,
      z: convoy.z,
    });

    this.network.sendCaravanCommand(CARAVAN_COMMANDS.start, {
      convoyId,
      ownerId: convoy.ownerId,
      waypointId: CARAVAN_ROUTE_WAYPOINTS[convoy.currentWaypointIndex].id,
    });

    return true;
  }

  /** Advance the convoy one step along the route (called per tick while moving). */
  advanceConvoy(convoyId: string, dt: number): void {
    const convoy = this.convoys.get(convoyId);
    if (!convoy || convoy.state !== 'moving') return;

    const waypoint = CARAVAN_ROUTE_WAYPOINTS[convoy.currentWaypointIndex];
    const next = resolveNextWaypoint(convoy.currentWaypointIndex);
    if (!next) return;

    const speed = DEFAULT_WAGON_STATS.movementSpeed;
    const dx = next.x - convoy.x;
    const dz = next.z - convoy.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    const step = speed * dt;

    if (dist <= step) {
      // Reached this waypoint.
      convoy.x = next.x;
      convoy.z = next.z;
      convoy.currentWaypointIndex += 1;
      convoy.vx = 0;
      convoy.vz = 0;
      convoy.updatedAt = Date.now();

      this.world.moveWagon(this.worldObjectIds.get(convoyId)!, convoy.x, convoy.z);

      gameBus.emit('CARAVAN_WAYPOINT_REACHED', {
        convoyId,
        ownerId: convoy.ownerId,
        state: convoy.state,
        waypointId: next.id,
        x: convoy.x,
        z: convoy.z,
      });

      // The server keeps the authoritative ledger, so a reached waypoint is
      // reported, not only announced on the local bus. `GameSession` has the
      // matching `caravan_waypoint` handler; without this send the server's
      // convoy stayed at the previous waypoint while the client's moved on.
      this.network.sendCaravanCommand(CARAVAN_COMMANDS.waypoint, {
        convoyId,
        waypointId: next.id,
      });

      if (isRouteComplete(convoy.currentWaypointIndex)) {
        this.resolveConvoy(convoyId, 'arrived');
      }
    } else {
      const nx = dx / dist;
      const nz = dz / dist;
      convoy.x += nx * step;
      convoy.z += nz * step;
      convoy.vx = nx * speed;
      convoy.vz = nz * speed;
      convoy.updatedAt = Date.now();

      this.world.moveWagon(this.worldObjectIds.get(convoyId)!, convoy.x, convoy.z);
    }
  }

  /** Attack the wagon. Applies damage and transitions to contested if not already. */
  attackWagon(convoyId: string, attackerId: string, damage: number): boolean {
    const convoy = this.convoys.get(convoyId);
    if (!convoy) return false;

    const attackerPos = this.combat.getPlayerPosition(attackerId);
    if (!attackerPos) return false;
    if (distanceSquared(attackerPos.x, attackerPos.z, convoy.x, convoy.z) > CARAVAN_ATTACK_RANGE * CARAVAN_ATTACK_RANGE) {
      return false;
    }

    const remainingHp = this.combat.applyWagonDamage(convoyId, damage);
    convoy.wagonHp = remainingHp;
    convoy.updatedAt = Date.now();

    gameBus.emit('CARAVAN_WAGON_DAMAGED', {
      convoyId,
      ownerId: convoy.ownerId,
      wagonHp: convoy.wagonHp,
      wagonMaxHp: convoy.wagonMaxHp,
      x: convoy.x,
      z: convoy.z,
    });

    if (remainingHp <= 0) {
      this.resolveConvoy(convoyId, 'broken');
      return true;
    }

    if (convoy.state !== 'contested') {
      convoy.state = 'contested';
      convoy.contestedBy = attackerId;
      convoy.contestedSince = Date.now();
      gameBus.emit('CARAVAN_CONTESTED', {
        convoyId,
        ownerId: convoy.ownerId,
        state: 'contested',
        contestedBy: attackerId,
        x: convoy.x,
        z: convoy.z,
      });
      this.network.sendCaravanCommand(CARAVAN_COMMANDS.attack, {
        convoyId,
        attackerId,
        damage,
      });
    }

    return true;
  }

  /** Loot the wagon after it breaks. Spawns crates and clears the convoy. */
  lootWagon(convoyId: string, looterId: string): boolean {
    const convoy = this.convoys.get(convoyId);
    if (!convoy || convoy.state !== 'broken') return false;

    const worldObjectId = this.worldObjectIds.get(convoyId);
    if (worldObjectId) {
      this.world.removeWagon(worldObjectId);
      this.worldObjectIds.delete(convoyId);
    }

    const gold = Math.floor(convoy.wagonMaxHp * 4); // cargo value scales with wagon HP
    this.world.spawnLootCrate(convoy.x, convoy.z, gold);

    gameBus.emit('CARAVAN_LOOT_SPAWNED', {
      convoyId,
      ownerId: convoy.ownerId,
      state: 'broken',
      gold,
      x: convoy.x,
      z: convoy.z,
    });

    this.network.sendCaravanCommand(CARAVAN_COMMANDS.loot, {
      convoyId,
      looterId,
    });

    this.convoys.delete(convoyId);
    this.brokenCount += 1;
    return true;
  }

  /** Resolve a convoy (arrived or broken). */
  private resolveConvoy(convoyId: string, state: CaravanState): void {
    const convoy = this.convoys.get(convoyId);
    if (!convoy) return;

    convoy.state = state;
    convoy.updatedAt = Date.now();

    if (state === 'arrived') {
      this.arrivedCount += 1;
      gameBus.emit('CARAVAN_RESOLVED', {
        convoyId,
        ownerId: convoy.ownerId,
        state: 'arrived',
        wagonHp: convoy.wagonHp,
        wagonMaxHp: convoy.wagonMaxHp,
        x: convoy.x,
        z: convoy.z,
      });
      this.network.sendCaravanCommand(CARAVAN_COMMANDS.arrived, {
        convoyId,
        ownerId: convoy.ownerId,
      });
    } else if (state === 'broken') {
      this.brokenCount += 1;
      gameBus.emit('CARAVAN_RESOLVED', {
        convoyId,
        ownerId: convoy.ownerId,
        state: 'broken',
        wagonHp: convoy.wagonHp,
        wagonMaxHp: convoy.wagonMaxHp,
        x: convoy.x,
        z: convoy.z,
      });
    }

    // Keep broken convoys in the map for looting; remove arrived ones.
    if (state === 'arrived') {
      const worldObjectId = this.worldObjectIds.get(convoyId);
      if (worldObjectId) this.world.removeWagon(worldObjectId);
      this.worldObjectIds.delete(convoyId);
      this.convoys.delete(convoyId);
    }
  }

  /** Get a convoy by id. */
  getConvoy(convoyId: string): CaravanInstance | undefined {
    return this.convoys.get(convoyId);
  }

  /** List all active convoy ids. */
  listConvoys(): string[] {
    return [...this.convoys.keys()];
  }

  /** Get diagnostics. */
  getDiagnostics(): CaravanDiagnostics {
    return {
      activeConvoys: this.convoys.size,
      totalStarted: this.startedCount,
      totalArrived: this.arrivedCount,
      totalBroken: this.brokenCount,
    };
  }

  /** Clear all convoys (teardown). */
  clearAll(): void {
    for (const convoyId of this.convoys.keys()) {
      const worldObjectId = this.worldObjectIds.get(convoyId);
      if (worldObjectId) this.world.removeWagon(worldObjectId);
    }
    this.worldObjectIds.clear();
    this.convoys.clear();
  }
}
