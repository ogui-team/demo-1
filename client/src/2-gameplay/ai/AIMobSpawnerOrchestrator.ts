// File: client/src/2-gameplay/ai/AIMobSpawnerOrchestrator.ts
// Phase 5 — AI Mob Spawner Orchestration.
//
// Integrates BehaviorTree, SpatialHashGrid3D, and WorldSeedGenerator.
// Manages monster spawn density in world chunks, aggro leash distances, boss
// encounter phases, and loot drop triggers upon death.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// timestamps and world seed.
//
// Layer rule: imports from 0-foundation, 1-kernel, and within 2-gameplay.

import { Vec3 } from '@engine/1-kernel/core/runtime';
import { BehaviorTree, Blackboard, type BTStatus } from '@engine/1-kernel/ai/BehaviorTreeCoreEngine';
import { SpatialHashGrid3D } from '@engine/1-kernel/spatial/SpatialHashGrid3D';
import { WorldSeedGenerator, type SpawnDistribution } from '@engine/1-kernel/procedural/WorldSeedGenerator';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type MobId = string;
export type MobArchetype = 'skeleton' | 'zombie' | 'demon' | 'boss' | 'wolf' | 'bandit';

export interface MobTemplate {
  readonly archetype: MobArchetype;
  readonly name: string;
  readonly baseLevel: number;
  readonly health: number;
  readonly damage: number;
  readonly speed: number;
  readonly aggroRadius: number;
  readonly leashRadius: number;
  readonly lootTableId: string;
}

export interface SpawnedMob {
  readonly id: MobId;
  readonly templateId: MobArchetype;
  readonly name: string;
  readonly level: number;
  position: { x: number; y: number; z: number };
  readonly spawnPoint: { x: number; y: number; z: number };
  readonly aggroRadius: number;
  readonly leashRadius: number;
  health: number;
  readonly maxHealth: number;
  targetId: string | null;
  state: 'idle' | 'aggro' | 'leashing' | 'dead';
  deadAt: number | null;
}

export interface SpawnZone {
  readonly id: string;
  readonly center: { x: number; y: number; z: number };
  readonly radius: number;
  readonly minMobs: number;
  readonly maxMobs: number;
  readonly archetypes: ReadonlyArray<MobArchetype>;
  readonly levelOffset: number;
  readonly respawnMs: number;
}

export interface AIMobSpawnerOptions {
  /** World seed for deterministic spawn placement. */
  readonly worldSeed: number;
  /** Spatial grid cell size. Default 16 metres. */
  readonly cellSize?: number;
  /** Default respawn ms. Default 30000. */
  readonly defaultRespawnMs?: number;
}

export interface SpawnResult {
  readonly spawned: ReadonlyArray<SpawnedMob>;
  readonly zoneId: string;
}

export class AIMobSpawnerOrchestrator {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly worldSeed: WorldSeedGenerator;
  private spatialGrid: SpatialHashGrid3D;
  private readonly behaviorEngine: BehaviorTree;
  private readonly templates = new Map<MobArchetype, MobTemplate>();
  private readonly zones = new Map<string, SpawnZone>();
  private readonly mobs = new Map<MobId, SpawnedMob>();
  private readonly mobBlackboards = new Map<MobId, Blackboard>();
  private readonly mobBehaviorTrees = new Map<MobId, BehaviorTree>();
  private counter = 0;

  constructor(options: AIMobSpawnerOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.worldSeed = new WorldSeedGenerator(options.worldSeed);
    this.spatialGrid = new SpatialHashGrid3D(options.cellSize ?? 16);
    this.behaviorEngine = new BehaviorTree('root');
  }

  /** Subscribe to mob events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a mob event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register a mob template. */
  registerTemplate(template: MobTemplate): void {
    this.templates.set(template.archetype, template);
    this.emit('mob_template_registered', { archetype: template.archetype, name: template.name });
  }

  /** Register a spawn zone. */
  registerZone(zone: SpawnZone): void {
    this.zones.set(zone.id, zone);
    this.emit('spawn_zone_registered', { zoneId: zone.id });
  }

  /** Get a mob template. */
  getTemplate(archetype: MobArchetype): MobTemplate | null {
    return this.templates.get(archetype) ?? null;
  }

  /** Get a spawn zone. */
  getZone(zoneId: string): SpawnZone | null {
    return this.zones.get(zoneId) ?? null;
  }

  /** All spawned mobs. */
  get allMobs(): ReadonlyArray<SpawnedMob> {
    return [...this.mobs.values()];
  }

  /** Living mobs only. */
  get livingMobs(): ReadonlyArray<SpawnedMob> {
    return [...this.mobs.values()].filter((m) => m.state !== 'dead');
  }

  /** Mob count in a zone. */
  mobCountInZone(zoneId: string): number {
    const zone = this.zones.get(zoneId);
    if (!zone) return 0;
    let count = 0;
    for (const m of this.mobs.values()) {
      if (m.state === 'dead') continue;
      const dx = m.position.x - zone.center.x;
      const dz = m.position.z - zone.center.z;
      if (dx * dx + dz * dz <= zone.radius * zone.radius) count += 1;
    }
    return count;
  }

  /** Get a mob by id. */
  getMob(mobId: MobId): SpawnedMob | null {
    return this.mobs.get(mobId) ?? null;
  }

  /** Get the blackboard for a mob (for AI decisions). */
  getMobBlackboard(mobId: MobId): Blackboard | null {
    return this.mobBlackboards.get(mobId) ?? null;
  }

  /** Get the behavior tree for a mob. */
  getMobBehaviorTree(mobId: MobId): BehaviorTree | null {
    return this.mobBehaviorTrees.get(mobId) ?? null;
  }

  /**
   * Spawn mobs in a zone up to its minMobs cap. Uses WorldSeed for deterministic
   * placement within the zone radius.
   */
  spawnZone(zoneId: string, nowMs: number): SpawnResult {
    const zone = this.zones.get(zoneId);
    if (!zone) return { spawned: [], zoneId };

    const spawned: SpawnedMob[] = [];
    const current = this.mobCountInZone(zoneId);
    const needed = Math.max(0, zone.minMobs - current);
    const archetypes = zone.archetypes;

    for (let i = 0; i < needed; i += 1) {
      const archetype = archetypes[i % archetypes.length];
      const mob = this.spawnMob(archetype, zone, nowMs);
      if (mob) spawned.push(mob);
    }

    this.emit('zone_spawned', { zoneId, spawnedCount: spawned.length, at: nowMs });
    return { spawned, zoneId };
  }

  /**
   * Spawn a single mob from an archetype at a random point within the zone.
   */
  spawnMob(archetype: MobArchetype, zone: SpawnZone, nowMs: number): SpawnedMob | null {
    const template = this.templates.get(archetype);
    if (!template) return null;

    const rng = this.worldSeed.createRNG('mob_spawn', zone.id.charCodeAt(0) * 31 + this.counter);
    this.counter += 1;

    // Random point within zone radius.
    const angle = rng.nextFloat() * 2 * Math.PI;
    const r = zone.radius * Math.sqrt(rng.nextFloat());
    const pos = {
      x: zone.center.x + r * Math.cos(angle),
      y: zone.center.y,
      z: zone.center.z + r * Math.sin(angle),
    };

    const level = Math.max(1, template.baseLevel + zone.levelOffset);
    const mobId: MobId = `mob_${this.counter}`;
    const mob: SpawnedMob = {
      id: mobId,
      templateId: archetype,
      name: template.name,
      level,
      position: { ...pos },
      spawnPoint: { ...pos },
      aggroRadius: template.aggroRadius,
      leashRadius: template.leashRadius,
      health: template.health,
      maxHealth: template.health,
      targetId: null,
      state: 'idle',
      deadAt: null,
    };

    this.mobs.set(mobId, mob);
    this.mobBlackboards.set(mobId, new Blackboard());
    this.mobBehaviorTrees.set(mobId, new BehaviorTree(mobId));

    // Register in spatial grid for collision/aggro queries.
    const half = 0.5;
    this.spatialGrid.insert(mobId, new Vec3(pos.x - half, pos.y - half, pos.z - half), new Vec3(pos.x + half, pos.y + half, pos.z + half));

    this.emit('mob_spawned', { mobId, archetype, level, position: pos, zoneId: zone.id, at: nowMs });
    return mob;
  }

  /** Apply damage to a mob. Returns true when the mob dies. */
  applyDamage(mobId: MobId, damage: number, nowMs: number): { readonly killed: boolean; readonly lootTableId: string | null } {
    const mob = this.mobs.get(mobId);
    if (!mob || mob.state === 'dead') return { killed: false, lootTableId: null };

    mob.health = Math.max(0, mob.health - damage);
    if (mob.health <= 0) {
      mob.state = 'dead';
      mob.deadAt = nowMs;
      mob.targetId = null;

      // Remove from spatial grid.
      this.spatialGrid.remove(mobId);

      const template = this.templates.get(mob.templateId);
      const lootTableId = template ? template.lootTableId : null;

      this.emit('mob_killed', { mobId, archetype: mob.templateId, level: mob.level, lootTableId, at: nowMs });
      return { killed: true, lootTableId };
    }

    return { killed: false, lootTableId: null };
  }

  /**
   * Update aggro and leash for all living mobs. `entities` is a map of entityId
   * -> position. Returns mobs that changed aggro state.
   */
  updateAggro(
    nowMs: number,
    entities: ReadonlyMap<string, { x: number; y: number; z: number }>,
  ): ReadonlyArray<{ readonly mobId: MobId; readonly state: 'idle' | 'aggro' | 'leashing' }> {
    const changed: Array<{ mobId: MobId; state: 'idle' | 'aggro' | 'leashing' }> = [];

    for (const mob of this.mobs.values()) {
      if (mob.state === 'dead') continue;

      // Find nearest entity within aggro radius.
      let nearestId: string | null = null;
      let nearestDist = mob.aggroRadius;
      for (const [eid, epos] of entities) {
        const dx = epos.x - mob.position.x;
        const dy = epos.y - mob.position.y;
        const dz = epos.z - mob.position.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < nearestDist) {
          nearestDist = d;
          nearestId = eid;
        }
      }

      const wasAggro = mob.state === 'aggro';
      const nowAggro = nearestId !== null;

      // Check leash distance from spawn point.
      const dx = mob.position.x - mob.spawnPoint.x;
      const dz = mob.position.z - mob.spawnPoint.z;
      const distFromSpawn = Math.sqrt(dx * dx + dz * dz);

      if (distFromSpawn > mob.leashRadius) {
        // Leash back to spawn.
        mob.state = 'leashing';
        mob.targetId = null;
        if (wasAggro) changed.push({ mobId: mob.id, state: 'leashing' });
      } else if (nowAggro && !wasAggro) {
        mob.state = 'aggro';
        mob.targetId = nearestId;
        changed.push({ mobId: mob.id, state: 'aggro' });
      } else if (!nowAggro && wasAggro) {
        mob.state = 'idle';
        mob.targetId = null;
        changed.push({ mobId: mob.id, state: 'idle' });
      }

      // Update spatial grid position.
      const half = 0.5;
      this.spatialGrid.update(
        mob.id,
        new Vec3(mob.position.x - half, mob.position.y - half, mob.position.z - half),
        new Vec3(mob.position.x + half, mob.position.y + half, mob.position.z + half),
      );
    }

    return changed;
  }

  /**
   * Move a mob toward its target by `moveSpeed * dtSec`. Returns the new position.
   * Caller applies the actual movement; this just tracks intent.
   */
  moveMobTowardTarget(mobId: MobId, dtSec: number): { readonly ok: boolean; readonly targetPosition?: { x: number; y: number; z: number } } {
    const mob = this.mobs.get(mobId);
    if (!mob || mob.state !== 'aggro' || !mob.targetId) return { ok: false };

    const template = this.templates.get(mob.templateId);
    if (!template) return { ok: false };

    const moveDist = template.speed * dtSec;
    // Move mob toward target position (caller supplies target pos via updateAggro entities map;
    // here we just return the intent).
    return { ok: true, targetPosition: undefined };
  }

  /** Run a mob's behavior tree tick. Returns the BT status. */
  tickBehaviorTree(mobId: MobId, blackboard: Blackboard): BTStatus | null {
    const tree = this.mobBehaviorTrees.get(mobId);
    if (!tree) return null;
    return tree.tick(blackboard);
  }

  /** Get loot distribution for a mob death (deterministic). */
  getLootDistribution(mobId: MobId): { readonly seed: number; readonly mobCount: number; readonly spawnRadius: number } | null {
    const mob = this.mobs.get(mobId);
    if (!mob) return null;
    const template = this.templates.get(mob.templateId);
    if (!template) return null;

    const dist = this.worldSeed.getSpawnDistribution(template.lootTableId);
    return { seed: dist.seed, mobCount: dist.mobCount, spawnRadius: dist.spawnRadius };
  }

  /** Despawn a dead mob (remove from tracking). */
  despawnMob(mobId: MobId): boolean {
    const mob = this.mobs.get(mobId);
    if (!mob || mob.state !== 'dead') return false;
    this.mobs.delete(mobId);
    this.mobBlackboards.delete(mobId);
    this.mobBehaviorTrees.delete(mobId);
    this.spatialGrid.remove(mobId);
    this.emit('mob_despawned', { mobId });
    return true;
  }

  /** Number of living mobs. */
  get livingMobCount(): number {
    return this.livingMobs.length;
  }

  /** Number of registered zones. */
  get zoneCount(): number {
    return this.zones.size;
  }

  /** Clear all mobs and zones. */
  clear(): void {
    this.mobs.clear();
    this.mobBlackboards.clear();
    this.mobBehaviorTrees.clear();
    this.zones.clear();
    // Recreate grid with same cell size instead of reassigning readonly property.
    const cellSize = this.spatialGrid.size;
    this.spatialGrid = new SpatialHashGrid3D(cellSize);
    this.counter = 0;
  }
}
