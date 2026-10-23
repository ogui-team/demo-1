/**
 * M1 ability skills regression — fireball projectile + poison seed DoT +
 * mana cost scaling with MaxMana.
 *
 * LOCKS THESE SEAMS
 * -----------------
 * 1. `tome_fireball` / `tome_poison_seed` existed as inventory items
 *    (InventoryGridManager) but had NO GAS data template, so picking one up
 *    granted nothing and the skill never entered the actionbar. Added to
 *    `gas/data/items.ts` and `GASBridge.PICKUP_MAP`.
 * 2. Mana cost was a flat number pinned to a 100-mana floor. `costPctOfMaxMana`
 *    now lets a tome skill cost a fraction of the caster's actual MaxMana
 *    (INT-derived pool), so a high-INT character draws from a larger reservoir.
 * 3. `ability_poison_nova` opts into `costPctOfMaxMana: 0.25`.
 *
 * Drives the REAL `AbilitySystem` with doubles only for its outbound ports.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AbilitySystem } from '../../../client/src/2-systems/gameplay/systems/gas/AbilitySystem';
import { DataRegistry } from '../../../client/src/2-systems/gameplay/systems/gas/DataRegistry';
import { EntityAttributeStore } from '../../../client/src/2-systems/gameplay/systems/gas/AttributeContainer';
import type { Vector3 } from '@engine/1-kernel/core/public-api';

function makeAbilitySystem({ maxMana = 100 }: { maxMana?: number } = {}): {
  abilities: AbilitySystem;
  registry: DataRegistry;
  attributes: EntityAttributeStore;
  physics: {
    overlapSphereFiltered: ReturnType<typeof vi.fn>;
    getBody: ReturnType<typeof vi.fn>;
    raycastFirst: ReturnType<typeof vi.fn>;
  };
  health: { applyDamage: ReturnType<typeof vi.fn> };
  effects: { apply: ReturnType<typeof vi.fn>; hasTag: ReturnType<typeof vi.fn> };
  entities: { createEntity: ReturnType<typeof vi.fn>; getEntity: ReturnType<typeof vi.fn> };
} {
  const registry = new DataRegistry();
  const attributes = new EntityAttributeStore();
  attributes.ensure('caster').setBase('MaxMana', maxMana);
  attributes.ensure('caster').setBase('Mana', maxMana);

  const physics = {
    overlapSphereFiltered: vi.fn((): string[] => []),
    getBody: vi.fn((): { position: Vector3 } | undefined => undefined),
    raycastFirst: vi.fn((): { hit: boolean } | null => null),
  };
  const health = { applyDamage: vi.fn((): number => 0) };
  const effects = { apply: vi.fn(), hasTag: vi.fn((): boolean => false) };
  const entities = {
    createEntity: vi.fn((): { id: string; addComponent: ReturnType<typeof vi.fn> } => ({
      id: 'fx',
      addComponent: vi.fn(),
    })),
    getEntity: vi.fn((): { id: string } | null => ({ id: 'caster' })),
  };

  const abilities = new AbilitySystem({
    registry,
    attributes,
    effects: effects as never,
    items: {
      initPlayer: vi.fn(),
      getAllGrantedAbilities: vi.fn(() => []),
      getAllArmedAbilities: vi.fn(() => []),
    } as never,
    physics: physics as never,
    health: health as never,
    entityManager: entities as never,
    multiplayer: null,
    enableLogging: false,
    runtime: {
      getEntityRenderer: vi.fn((): { syncEntity: ReturnType<typeof vi.fn> } | null => ({
        syncEntity: vi.fn(),
      })),
    } as never,
  } as never);

  return { abilities, registry, attributes, physics, health, effects, entities };
}

function position(x: number, y: number, z: number): Vector3 {
  return { x, y, z };
}

describe('M1 ability skills — fireball + poison seed + mana scaling', () => {
  let abilities: AbilitySystem;
  let registry: DataRegistry;
  let attributes: EntityAttributeStore;

  beforeEach(() => {
    ({ abilities, registry, attributes } = makeAbilitySystem());
  });

  it('fireball template is a real projectile ability gated by HasFireball', () => {
    const fb = registry.getAbility('ability_fireball');
    expect(fb, 'ability_fireball must be registered').toBeDefined();
    expect(fb!.delivery).toBe('Projectile');
    expect(fb!.damageType).toBe('Fire');
    expect(fb!.cost).toBe(0);
    expect(fb!.costType).toBe('Mana');
    expect(fb!.cooldown).toBe(0.9);
    expect(fb!.requiredTags).toContain('HasFireball');
    expect(fb!.projectile?.speed).toBe(40);
    expect(fb!.projectile?.splashRadius).toBe(2.2);
  });

  it('poison seed template is an AoE DoT whose mana cost scales with MaxMana', () => {
    const ps = registry.getAbility('ability_poison_nova');
    expect(ps, 'ability_poison_nova must be registered').toBeDefined();
    expect(ps!.delivery).toBe('AoE');
    expect(ps!.damageType).toBe('Poison');
    expect(ps!.costPctOfMaxMana).toBe(0.25);
    expect(ps!.cooldown).toBe(7);
    expect(ps!.aoe?.tickInterval).toBe(1);
    expect(ps!.aoe?.duration).toBe(4);
    expect(ps!.onHitEffectIds).toContain('status_poisoned');
  });

  it('tome_fireball item template resolves and grants ability_fireball', () => {
    const item = registry.getItem('tome_fireball');
    expect(item, 'tome_fireball must be registered').toBeDefined();
    expect(item!.category).toBe('Tome');
    expect(item!.equipSlot).toBe('Spellbook');
    expect(item!.activeAbilityId).toBe('ability_fireball');
    expect(item!.grantedAbilities).toContain('ability_fireball');
    expect(item!.minLevel).toBe(3);
  });

  it('tome_poison_seed item template resolves and grants ability_poison_nova', () => {
    const item = registry.getItem('tome_poison_seed');
    expect(item, 'tome_poison_seed must be registered').toBeDefined();
    expect(item!.category).toBe('Tome');
    expect(item!.equipSlot).toBe('Spellbook');
    expect(item!.activeAbilityId).toBe('ability_poison_nova');
    expect(item!.grantedAbilities).toContain('ability_poison_nova');
    expect(item!.minLevel).toBe(3);
  });

  it('poison seed mana cost is 25 % of MaxMana, scaling with the caster pool', () => {
    const caster = 'caster';

    // MaxMana 100 -> cost 25
    attributes.ensure(caster).setBase('MaxMana', 100);
    attributes.ensure(caster).setBase('Mana', 100);
    const spent100 = abilities['_spendCost']?.(caster, {
      cost: 0,
      costType: 'Mana',
      costPctOfMaxMana: 0.25,
    } as never, 1);
    expect(spent100).toBe(true);
    expect(attributes.ensure(caster).get('Mana')).toBe(75);

    // MaxMana 200 -> cost 50
    attributes.ensure(caster).setBase('MaxMana', 200);
    attributes.ensure(caster).setBase('Mana', 200);
    const spent200 = abilities['_spendCost']?.(caster, {
      cost: 0,
      costType: 'Mana',
      costPctOfMaxMana: 0.25,
    } as never, 1);
    expect(spent200).toBe(true);
    expect(attributes.ensure(caster).get('Mana')).toBe(150);

    // Cannot afford: MaxMana 100, Mana 10 -> cost 25, refused
    attributes.ensure(caster).setBase('MaxMana', 100);
    attributes.ensure(caster).setBase('Mana', 10);
    const refused = abilities['_spendCost']?.(caster, {
      cost: 0,
      costType: 'Mana',
      costPctOfMaxMana: 0.25,
    } as never, 1);
    expect(refused).toBe(false);
    expect(attributes.ensure(caster).get('Mana')).toBe(10);
  });

  it('flat mana cost is unchanged when costPctOfMaxMana is absent', () => {
    const caster = 'caster';
    attributes.ensure(caster).setBase('MaxMana', 100);
    attributes.ensure(caster).setBase('Mana', 50);

    const spent = abilities['_spendCost']?.(caster, {
      cost: 20,
      costType: 'Mana',
    } as never, 1);
    expect(spent).toBe(true);
    expect(attributes.ensure(caster).get('Mana')).toBe(30);
  });
});
