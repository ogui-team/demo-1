// File: client/src/1-kernel/entity/EntityPrefabRegistry.ts
// Phase 3 & 4 — Entity Prefab & Archetype Registry.
//
// Central registration engine for pre-configured entity archetypes (Players,
// Skeleton Warriors, Bosses, Breakable Barrels, Projectiles, Chests).
// Instantiates entities with pre-baked GameplayTag bitmasks, base stats,
// inventory setups, and collision layers.
//
// Pure data; no render/DOM/three.js imports. Deterministic: same archetype +
// seed → same entity blueprint.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type EntityArchetypeId = string;
export type PrefabInstanceId = string;

export interface BaseStats {
  readonly strength: number;
  readonly dexterity: number;
  readonly vitality: number;
  readonly energy: number;
  readonly maxHealth: number;
  readonly maxMana: number;
  readonly maxStamina: number;
}

export interface CollisionLayer {
  readonly layer: number;
  readonly mask: number; // bitmask of layers this entity collides with
}

export interface InventorySetup {
  readonly itemIds: ReadonlyArray<string>;
  readonly equipSlots: ReadonlyArray<{ readonly slot: string; readonly itemId: string }>;
}

export interface EntityArchetypeDef {
  readonly id: EntityArchetypeId;
  readonly name: string;
  readonly tags: TagMask;
  readonly stats: BaseStats;
  readonly collision: CollisionLayer;
  readonly inventory: InventorySetup;
  /** Components to attach (name -> data). */
  readonly components: ReadonlyArray<{ readonly name: string; readonly data: Record<string, unknown> }>;
}

export interface EntityBlueprint {
  readonly id: PrefabInstanceId;
  readonly archetypeId: EntityArchetypeId;
  readonly name: string;
  readonly tags: TagMask;
  readonly stats: BaseStats;
  readonly collision: CollisionLayer;
  readonly inventory: InventorySetup;
  readonly components: ReadonlyArray<{ readonly name: string; readonly data: Record<string, unknown> }>;
  readonly spawnedAt: number;
}

export interface EntityPrefabRegistryOptions {
  /** Tag system used to validate tag masks. */
  readonly tagSystem: GameplayTagSystem;
  /** Event bus for prefab events (archetype registered, entity instantiated). */
  readonly eventBus?: EventBus<Record<string, unknown>>;
}

export class EntityPrefabRegistry {
  private readonly tagSystem: GameplayTagSystem;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly archetypes = new Map<EntityArchetypeId, EntityArchetypeDef>();
  private readonly instances = new Map<PrefabInstanceId, EntityBlueprint>();
  private instanceCounter = 0;

  constructor(options: EntityPrefabRegistryOptions) {
    this.tagSystem = options.tagSystem;
    this.eventBus = options.eventBus ?? new EventBus<Record<string, unknown>>();
  }

  /** Subscribe to registry events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Register an archetype. Re-registering overwrites the previous definition. */
  registerArchetype(def: EntityArchetypeDef): void {
    this.archetypes.set(def.id, def);
    this.eventBus.emit('prefab_registered', {
      archetypeId: def.id,
      name: def.name,
      tags: def.tags,
    });
  }

  /** Get an archetype by id. */
  getArchetype(id: EntityArchetypeId): EntityArchetypeDef | null {
    return this.archetypes.get(id) ?? null;
  }

  /** All registered archetype ids. */
  get archetypeIds(): ReadonlyArray<EntityArchetypeId> {
    return [...this.archetypes.keys()];
  }

  /** Whether an archetype is registered. */
  hasArchetype(id: EntityArchetypeId): boolean {
    return this.archetypes.has(id);
  }

  /**
   * Instantiate an entity from an archetype. Returns a blueprint that the
   * entity/component layer can consume to build a live entity.
   */
  instantiate(
    archetypeId: EntityArchetypeId,
    instanceId: PrefabInstanceId,
    nowMs: number,
    overrides?: Partial<{
      readonly stats: BaseStats;
      readonly tags: TagMask;
      readonly collision: CollisionLayer;
      readonly inventory: InventorySetup;
    }>,
  ): EntityBlueprint | null {
    const arch = this.archetypes.get(archetypeId);
    if (!arch) return null;

    const base = overrides?.stats ?? arch.stats;
    const tags = overrides?.tags ?? arch.tags;
    const collision = overrides?.collision ?? arch.collision;
    const inventory = overrides?.inventory ?? arch.inventory;

    const blueprint: EntityBlueprint = {
      id: instanceId,
      archetypeId: arch.id,
      name: arch.name,
      tags,
      stats: base,
      collision,
      inventory,
      components: [...arch.components],
      spawnedAt: nowMs,
    };

    this.instances.set(instanceId, blueprint);
    this.eventBus.emit('prefab_instantiated', {
      instanceId,
      archetypeId,
      tags,
      at: nowMs,
    });
    return blueprint;
  }

  /** Get a previously instantiated blueprint by instance id. */
  getBlueprint(instanceId: PrefabInstanceId): EntityBlueprint | null {
    return this.instances.get(instanceId) ?? null;
  }

  /** All instantiated blueprints. */
  get allBlueprints(): ReadonlyArray<EntityBlueprint> {
    return [...this.instances.values()];
  }

  /** Remove a blueprint (e.g. when the entity is destroyed). */
  release(instanceId: PrefabInstanceId): boolean {
    const had = this.instances.delete(instanceId);
    if (had) {
      this.eventBus.emit('prefab_released', { instanceId, at: Date.now() });
    }
    return had;
  }

  /** Clear all blueprints (archetypes retained). */
  releaseAll(): void {
    for (const id of this.instances.keys()) {
      this.eventBus.emit('prefab_released', { instanceId: id, at: Date.now() });
    }
    this.instances.clear();
  }

  /** Generate a unique instance id. */
  nextInstanceId(prefix = 'ent'): PrefabInstanceId {
    return `${prefix}_${this.instanceCounter++}`;
  }

  /** Number of registered archetypes. */
  get archetypeCount(): number {
    return this.archetypes.size;
  }

  /** Number of live blueprints. */
  get blueprintCount(): number {
    return this.instances.size;
  }

  // ─── Factory helpers ───────────────────────────────────────────────────

  /**
   * Build a stats object from level + attribute allocation (D2-style).
   * 5 attribute points per level distributed across STR/DEX/VIT/ENERGY.
   */
  static buildStats({
    level = 1,
    strength = 15,
    dexterity = 15,
    vitality = 15,
    energy = 15,
    healthPerVit = 2,
    manaPerEnergy = 2,
    staminaPerVit = 1,
  }: {
    readonly level?: number;
    readonly strength?: number;
    readonly dexterity?: number;
    readonly vitality?: number;
    readonly energy?: number;
    readonly healthPerVit?: number;
    readonly manaPerEnergy?: number;
    readonly staminaPerVit?: number;
  } = {}): BaseStats {
    const maxHealth = 100 + vitality * healthPerVit + (level - 1) * 10;
    const maxMana = 100 + energy * manaPerEnergy + (level - 1) * 5;
    const maxStamina = 100 + vitality * staminaPerVit + (level - 1) * 5;
    return {
      strength,
      dexterity,
      vitality,
      energy,
      maxHealth,
      maxMana,
      maxStamina,
    };
  }
}

/** Pre-defined tag bit for common archetypes (registered lazily). */
export const ARCHETYPE_TAGS: ReadonlyMap<string, string> = new Map([
  ['player', 'Player'],
  ['skeleton_warrior', 'Monster'],
  ['skeleton_warrior', 'Undead'],
  ['boss', 'Boss'],
  ['boss', 'Monster'],
  ['breakable_barrel', 'Breakable'],
  ['breakable_barrel', 'Prop'],
  ['projectile', 'Projectile'],
  ['chest', 'Container'],
  ['chest', 'Interactable'],
]);

/**
 * Create a tag mask from tag names using the given tag system.
 * Registers any tag names not yet known.
 */
export function makeTagMask(tagSystem: GameplayTagSystem, tags: ReadonlyArray<string>): TagMask {
  let mask = 0n;
  for (const tag of tags) {
    mask |= tagSystem.tagToMask(tag);
  }
  return mask;
}
