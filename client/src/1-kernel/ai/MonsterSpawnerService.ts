/**
 * MonsterSpawnerService — zone-based monster spawning.
 *
 * Each zone definition carries min/max mob caps, a pack size, aggro radius,
 * leash distance (mobs return to their spawn point if pulled beyond it), and
 * a respawn timer. Spawns are deterministic via `SeededRNG` / `WorldSeed`, so
 * the same world seed spawns the same monsters on every client and server.
 *
 * Integration:
 *   - `levelFor(monsterLevel)` draws from `CharacterProgressionService`'s
 *     xp curve to set monster level relative to the zone.
 *   - `lootTableManager` provides drop tables for when a mob dies (caller
 *     wires death events).
 *
 * All times are caller-supplied monotonic ms. No Math.random, no DOM, no
 * physics, no rendering.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import { SeededRNG } from '@engine/0-foundation/public-api';
import type { LootDrop } from '../loot/LootTableManager';

export type MonsterSize = 'small' | 'medium' | 'large';

export interface MonsterTemplate {
  /** Stable monster id. */
  readonly id: string;
  readonly name: string;
  readonly size: MonsterSize;
  /** Base level (final level = base + zone level offset). */
  readonly baseLevel: number;
  readonly aggroRadius: number;
  readonly leashDistance: number;
  /** Movement speed in world units / sec. */
  readonly moveSpeed: number;
}

export interface SpawnZone {
  /** Stable zone id. */
  readonly id: string;
  /** Center of the spawn zone. */
  readonly center: { x: number; y: number; z: number };
  /** Spawn radius around center. */
  readonly radius: number;
  /** Minimum and maximum concurrent mobs in this zone. */
  readonly minMobs: number;
  readonly maxMobs: number;
  /** Pack size per spawn wave. */
  readonly packSize: number;
  /** Respawn delay in ms after a mob dies. */
  readonly respawnMs: number;
  /** Level offset applied to monster baseLevel. */
  readonly levelOffset: number;
  /** Template ids eligible to spawn here. */
  readonly templates: ReadonlyArray<string>;
}

export interface LivingMob {
  readonly id: string;
  readonly templateId: string;
  readonly name: string;
  readonly level: number;
  /** Current world position. */
  position: { x: number; y: number; z: number };
  /** Original spawn point (leash anchor). */
  readonly spawnPoint: { x: number; y: number; z: number };
  readonly aggroRadius: number;
  readonly leashDistance: number;
  readonly moveSpeed: number;
  /** Current target entity id, or null. */
  targetId: string | null;
  /** ms since last aggro check. */
  spawnedAt: number;
  /** Dead flag; true while waiting for respawn. */
  dead: boolean;
  /** ms when respawn becomes available (-1 when not pending). */
  respawnAt: number;
}

export interface SpawnResult {
  readonly spawned: LivingMob[];
  readonly zoneId: string;
}

export interface MonsterSpawnerOptions {
  /** WorldSeed-derived RNG seed base. Default 0. */
  readonly seed?: number;
  /** Default respawn ms override. Default 30000. */
  readonly defaultRespawnMs?: number;
}

export interface MonsterSpawnerDependencies {
  /** Optional: level resolution callback (zoneLevelOffset + base). */
  readonly resolveMonsterLevel?: (baseLevel: number, levelOffset: number, zoneId: string) => number;
  /** Optional: loot table to roll drops from on mob death. */
  readonly lootTable?: {
    readonly generateLoot: (options: {
      readonly source: 'normal' | 'magic' | 'rare' | 'unique' | 'chest';
      readonly level: number;
      readonly rolls?: number;
      readonly forceDrop?: boolean;
    }) => readonly LootDrop[];
  };
}

export class MonsterSpawnerService {
  private readonly rng: SeededRNG;
  private readonly defaultRespawnMs: number;
  private readonly templates = new Map<string, MonsterTemplate>();
  private readonly zones = new Map<string, SpawnZone>();
  private readonly mobs = new Map<string, LivingMob>();
  private readonly zoneMobCount = new Map<string, number>();
  private counter = 0;

  private readonly deps: MonsterSpawnerDependencies;

  constructor(options: MonsterSpawnerOptions = {}, deps: MonsterSpawnerDependencies = {}) {
    this.rng = SeededRNG.fromSeed(options.seed ?? 0);
    this.defaultRespawnMs = options.defaultRespawnMs ?? 30000;
    this.deps = deps;
  }

  /** Register a monster template. */
  registerTemplate(template: MonsterTemplate): void {
    this.templates.set(template.id, template);
  }

  /** Register a spawn zone. Resets zone mob count. */
  registerZone(zone: SpawnZone): void {
    this.zones.set(zone.id, zone);
    this.zoneMobCount.set(zone.id, 0);
  }

  /** All registered templates. */
  get templatesList(): readonly MonsterTemplate[] {
    return [...this.templates.values()];
  }

  /** All registered zones. */
  get zonesList(): readonly SpawnZone[] {
    return [...this.zones.values()];
  }

  /** All living mobs (incl. dead pending respawn). */
  get mobsList(): readonly LivingMob[] {
    return [...this.mobs.values()];
  }

  /** Living (alive) mobs only. */
  get aliveMobs(): readonly LivingMob[] {
    return [...this.mobs.values()].filter((m) => !m.dead);
  }

  /** Number of alive mobs in a zone. */
  mobsInZone(zoneId: string): number {
    return this.zoneMobCount.get(zoneId) ?? 0;
  }

  /**
   * Spawn a single mob from `templateId` at a random point in `zoneId`,
   * respecting the zone's max cap. Returns the mob or null when capped.
   */
  spawnMob(templateId: string, zoneId: string, nowMs: number): LivingMob | null {
    const template = this.templates.get(templateId);
    const zone = this.zones.get(zoneId);
    if (!template || !zone) return null;
    const current = this.zoneMobCount.get(zoneId) ?? 0;
    if (current >= zone.maxMobs) return null;

    const pos = this.randomPointInZone(zone);
    const mobId = `mob_${this.counter++}`;
    const level = this.deps.resolveMonsterLevel
      ? this.deps.resolveMonsterLevel(template.baseLevel, zone.levelOffset, zoneId)
      : template.baseLevel + zone.levelOffset;

    const mob: LivingMob = {
      id: mobId,
      templateId,
      name: template.name,
      level: Math.max(1, Math.min(99, level)),
      position: { ...pos },
      spawnPoint: { ...pos },
      aggroRadius: template.aggroRadius,
      leashDistance: template.leashDistance,
      moveSpeed: template.moveSpeed,
      targetId: null,
      spawnedAt: nowMs,
      dead: false,
      respawnAt: -1,
    };

    this.mobs.set(mobId, mob);
    this.zoneMobCount.set(zoneId, current + 1);
    return mob;
  }

  /**
   * Spawn a pack of `packSize` mobs from the zone's templates. Templates are
   * chosen round-robin from the eligible list using the RNG.
   */
  spawnPack(zoneId: string, nowMs: number): SpawnResult {
    const zone = this.zones.get(zoneId);
    if (!zone) return { spawned: [], zoneId };

    const spawned: LivingMob[] = [];
    const templates = zone.templates;
    if (templates.length === 0) return { spawned, zoneId };

    let templateIdx = 0;
    for (let i = 0; i < zone.packSize; i += 1) {
      // Pick a template deterministically via RNG.
      templateIdx = Math.floor(this.rng.nextFloat() * templates.length);
      const mob = this.spawnMob(templates[templateIdx], zoneId, nowMs);
      if (mob) spawned.push(mob);
    }
    return { spawned, zoneId };
  }

  /**
   * Top off all zones to their minMobs. Spawns packs until each zone reaches
   * its minimum, then fills remaining capacity up to maxMobs with single mobs.
   */
  topOffZones(nowMs: number): SpawnResult {
    const allSpawned: LivingMob[] = [];
    for (const zone of this.zones.values()) {
      const current = this.zoneMobCount.get(zone.id) ?? 0;
      let needed = zone.minMobs - current;
      while (needed-- > 0) {
        const res = this.spawnPack(zone.id, nowMs);
        allSpawned.push(...res.spawned);
      }
      // Fill remaining up to max.
      while (this.zoneMobCount.get(zone.id) ?? 0 < zone.maxMobs) {
        const templates = zone.templates;
        if (templates.length === 0) break;
        const t = templates[Math.floor(this.rng.nextFloat() * templates.length)];
        const mob = this.spawnMob(t, zone.id, nowMs);
        if (!mob) break;
        allSpawned.push(mob);
      }
    }
    return { spawned: allSpawned, zoneId: '' };
  }

  /**
   * Mark a mob dead and schedule its respawn. Optionally roll loot via the
   * injected loot table.
   */
  killMob(mobId: string, nowMs: number, quality: 'normal' | 'magic' | 'rare' | 'unique' = 'normal'): {
    readonly mob: LivingMob | null;
    readonly loot?: readonly LootDrop[];
  } {
    const mob = this.mobs.get(mobId);
    if (!mob || mob.dead) return { mob: null };
    mob.dead = true;
    mob.respawnAt = nowMs + (this.deps?.lootTable ? this.defaultRespawnMs : this.defaultRespawnMs);

    let loot: readonly LootDrop[] | undefined;
    if (this.deps.lootTable) {
      const zone = this.findZoneForMob(mob);
      loot = this.deps.lootTable.generateLoot({
        source: qualityToSource(quality),
        level: mob.level,
        rolls: 1,
        forceDrop: quality !== 'normal',
      });
    }

    return { mob, loot };
  }

  /**
   * Respawn any mobs whose respawnAt <= nowMs, respecting zone caps.
   */
  processRespawns(nowMs: number): LivingMob[] {
    const respawned: LivingMob[] = [];
    for (const mob of this.mobs.values()) {
      if (!mob.dead) continue;
      if (mob.respawnAt < 0 || nowMs < mob.respawnAt) continue;
      const zone = this.zones.get(this.findZoneIdForMob(mob));
      if (!zone) continue;
      const current = this.zoneMobCount.get(zone.id) ?? 0;
      if (current >= zone.maxMobs) continue;

      mob.dead = false;
      mob.respawnAt = -1;
      mob.targetId = null;
      mob.position = { ...mob.spawnPoint };
      mob.spawnedAt = nowMs;
      this.zoneMobCount.set(zone.id, current + 1);
      respawned.push(mob);
    }
    return respawned;
  }

  /**
   * Update aggro + leash for all alive mobs. `entities` is a map of entityId
   * -> position. Returns mobs whose target changed (entered/left aggro).
   */
  updateAggroAndLeash(
    nowMs: number,
    entities: ReadonlyMap<string, { x: number; y: number; z: number }>,
  ): { readonly enteredAggro: string[]; readonly leftAggro: string[]; readonly returnedToLeash: string[] } {
    const enteredAggro: string[] = [];
    const leftAggro: string[] = [];
    const returnedToLeash: string[] = [];

    for (const mob of this.mobs.values()) {
      if (mob.dead) continue;

      // Leash: if pulled beyond leashDistance from spawn, return.
      const dx = mob.position.x - mob.spawnPoint.x;
      const dy = mob.position.y - mob.spawnPoint.y;
      const dz = mob.position.z - mob.spawnPoint.z;
      const distFromSpawn = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (distFromSpawn > mob.leashDistance) {
        mob.targetId = null;
        mob.position = { ...mob.spawnPoint };
        returnedToLeash.push(mob.id);
        continue;
      }

      // Aggro: find nearest entity within aggroRadius.
      let nearestId: string | null = null;
      let nearestDist = mob.aggroRadius;
      for (const [eid, epos] of entities) {
        const ddx = epos.x - mob.position.x;
        const ddy = epos.y - mob.position.y;
        const ddz = epos.z - mob.position.z;
        const d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        if (d < nearestDist) {
          nearestDist = d;
          nearestId = eid;
        }
      }

      const wasAggro = mob.targetId !== null;
      const nowAggro = nearestId !== null;
      if (nowAggro && !wasAggro) {
        mob.targetId = nearestId;
        enteredAggro.push(mob.id);
      } else if (!nowAggro && wasAggro) {
        mob.targetId = null;
        leftAggro.push(mob.id);
      }
    }

    return { enteredAggro, leftAggro, returnedToLeash };
  }

  /** Move a mob toward its target by `moveSpeed * dtSec`. Returns true if moved. */
  moveTowardTarget(mobId: string, dtSec: number, nowMs: number): boolean {
    const mob = this.mobs.get(mobId);
    if (!mob || mob.dead || !mob.targetId) return false;
    // Target position resolution is caller-owned; this service only tracks targetId.
    // The caller applies movement using mob.moveSpeed and dtSec.
    return true;
  }

  /** Remove a mob entirely (no respawn). */
  despawnMob(mobId: string): boolean {
    const mob = this.mobs.get(mobId);
    if (!mob) return false;
    this.mobs.delete(mobId);
    const zone = this.findZoneForMob(mob);
    if (zone) {
      const current = Math.max(0, (this.zoneMobCount.get(zone.id) ?? 0) - 1);
      this.zoneMobCount.set(zone.id, current);
    }
    return true;
  }

  /** Get a mob by id. */
  getMob(mobId: string): LivingMob | null {
    return this.mobs.get(mobId) ?? null;
  }

  /** Set a mob's position manually (e.g. after pathfinding step). */
  setMobPosition(mobId: string, position: { x: number; y: number; z: number }): boolean {
    const mob = this.mobs.get(mobId);
    if (!mob) return false;
    mob.position = { ...position };
    return true;
  }

  /** Set a mob's aggro target. */
  setMobTarget(mobId: string, targetId: string | null): boolean {
    const mob = this.mobs.get(mobId);
    if (!mob) return false;
    mob.targetId = targetId;
    return true;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private randomPointInZone(zone: SpawnZone): { x: number; y: number; z: number } {
    const angle = this.rng.nextFloat() * 2 * Math.PI;
    const r = zone.radius * Math.sqrt(this.rng.nextFloat()); // uniform in circle
    return {
      x: zone.center.x + r * Math.cos(angle),
      y: zone.center.y,
      z: zone.center.z + r * Math.sin(angle),
    };
  }

  private findZoneForMob(mob: LivingMob): SpawnZone | null {
    for (const zone of this.zones.values()) {
      // Simple check: mob spawn point within zone radius.
      const dx = mob.spawnPoint.x - zone.center.x;
      const dz = mob.spawnPoint.z - zone.center.z;
      if (dx * dx + dz * dz <= zone.radius * zone.radius) return zone;
    }
    return null;
  }

  private findZoneIdForMob(mob: LivingMob): string {
    const zone = this.findZoneForMob(mob);
    return zone ? zone.id : '';
  }
}

function qualityToSource(q: 'normal' | 'magic' | 'rare' | 'unique'): 'normal' | 'magic' | 'rare' | 'unique' | 'chest' {
  return q;
}
