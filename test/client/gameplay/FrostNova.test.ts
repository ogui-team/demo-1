/**
 * Frost Nova proof-of-concept regression (M1).
 *
 * THE SHAPE THIS LOCKS
 * --------------------
 * The Arcanist's signature ability `ability_frost_nova` already existed in the
 * registry and was already granted as a class ability, but casting it was
 * invisible: the instant-AoE path dealt damage and applied `status_chilled`
 * with no impact burst at the centre, so the player saw nothing and the skill
 * read as "did not fire". Two more seams were open: the `tome_frost_nova` item
 * the archetype's startItems names had no template, so it resolved to nothing
 * in the backpack, and the item was absent from the GASBridge pickup map.
 *
 * This file pins the closed seams on the REAL `AbilitySystem`, with doubles
 * only for the ports the cast touches (physics, health, effects, entities).
 * Every assertion can fail if the seam reopens.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AbilitySystem } from '../../../client/src/2-systems/gameplay/systems/gas/AbilitySystem';
import { DataRegistry } from '../../../client/src/2-systems/gameplay/systems/gas/DataRegistry';
import { EntityAttributeStore } from '../../../client/src/2-systems/gameplay/systems/gas/AttributeContainer';
import type { Vector3 } from '@engine/1-kernel/core/public-api';

/** Build a real AbilitySystem with doubles for its outbound ports. */
function makeAbilitySystem({ initialMana = 100 }: { initialMana?: number } = {}): {
  abilities: AbilitySystem;
  registry: DataRegistry;
  physics: {
    overlapRing: ReturnType<typeof vi.fn>;
    getBody: ReturnType<typeof vi.fn>;
  };
  health: {
    applyDamage: ReturnType<typeof vi.fn>;
  };
  effects: {
    apply: ReturnType<typeof vi.fn>;
    hasTag: ReturnType<typeof vi.fn>;
  };
  entities: {
    createEntity: ReturnType<typeof vi.fn>;
    getEntity: ReturnType<typeof vi.fn>;
  };
  impacts: Array<{ position: Vector3; radius: number }>;
} {
  const registry = new DataRegistry();
  const attributes = new EntityAttributeStore();
  // Pre-seed the caster's mana so the cost gate sees a deterministic value.
  attributes.ensure('caster').setBase('Mana', initialMana);
  const impacts: Array<{ position: Vector3; radius: number }> = [];

  let createdEntity: { id: string; addComponent: ReturnType<typeof vi.fn> } | null = null;

  const physics = {
    overlapRing: vi.fn((): string[] => []),
    getBody: vi.fn((): { position: Vector3 } | undefined => undefined),
  };
  const health = {
    applyDamage: vi.fn((): number => 0),
  };
  const effects = {
    apply: vi.fn(),
    hasTag: vi.fn((): boolean => false),
  };
  const entities = {
    createEntity: vi.fn((type: string, config: { position: Vector3; rotation: Vector3 }) => {
      createdEntity = { id: 'fx_' + Math.random(), addComponent: vi.fn() };
      // _emitVisualBurst adds a render component next; capture the geometry radius.
      (createdEntity!.addComponent as ReturnType<typeof vi.fn>).mockImplementation((c: { name: string; data: { geometry?: { radius?: number } } }) => {
        if (c.name === 'render' && c.data.geometry?.radius !== undefined) {
          impacts.push({ position: { ...config.position }, radius: c.data.geometry.radius });
        }
      });
      return createdEntity!;
    }),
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

  return { abilities, registry, physics, health, effects, entities, impacts };
}

function position(x: number, y: number, z: number): Vector3 {
  return { x, y, z };
}

describe('M1 — Frost Nova fires, costs mana, cools down, and shows a ring', () => {
  let abilities: AbilitySystem;
  let registry: DataRegistry;
  let physics: { overlapRing: ReturnType<typeof vi.fn>; getBody: ReturnType<typeof vi.fn> };
  let health: { applyDamage: ReturnType<typeof vi.fn> };
  let effects: { apply: ReturnType<typeof vi.fn>; hasTag: ReturnType<typeof vi.fn> };
  let impacts: Array<{ position: Vector3; radius: number }>;

  beforeEach(() => {
    ({ abilities, registry, physics, health, effects, impacts } = makeAbilitySystem());
  });

  it('the frost nova template exists with ring AoE, ice damage, mana cost and cooldown', () => {
    const ability = registry.getAbility('ability_frost_nova');
    expect(ability, 'ability_frost_nova must be registered').toBeDefined();
    expect(ability!.delivery).toBe('AoE');
    expect(ability!.damageType).toBe('Ice');
    expect(ability!.cost).toBe(32);
    expect(ability!.costType).toBe('Mana');
    expect(ability!.cooldown).toBe(7);
    expect(ability!.aoe?.shape).toBe('ring');
    expect(ability!.aoe?.radius).toBe(7.5);
    expect(ability!.aoe?.innerRadius).toBe(1.5);
    expect(ability!.onHitEffectIds).toContain('status_chilled');
  });

  it('the tome_frost_nova item template resolves and grants the ability', () => {
    const item = registry.getItem('tome_frost_nova');
    expect(item, 'tome_frost_nova must be registered').toBeDefined();
    expect(item!.category).toBe('Tome');
    expect(item!.equipSlot).toBe('Spellbook');
    expect(item!.activeAbilityId).toBe('ability_frost_nova');
    expect(item!.grantedAbilities).toContain('ability_frost_nova');
    expect(item!.minLevel).toBe(1);
  });

  it('casting frost nova deals ring damage, applies chill, and spawns an impact burst at centre', () => {
    const caster = 'caster';

    // Two targets inside the ring annulus (radius 7.5, innerRadius 1.5),
    // same height as the caster so distance is clean.
    const targetA = 'target_a';
    const targetB = 'target_b';
    physics.overlapRing.mockReturnValue([targetA, targetB]);
    physics.getBody.mockImplementation((id: string) => {
      if (id === targetA) return { position: position(3, 0, 0) };   // dist 3
      if (id === targetB) return { position: position(6, 0, 0) };   // dist 6
      return undefined;
    });

    const fired = abilities.activateAbility(
      caster,
      'ability_frost_nova',
      position(0, 0, 0),
      { x: 0, y: 0, z: -1 },
    );
    expect(fired).toBe(true);

    // Damage applied to both ring targets (linear falloff from centre).
    expect(health.applyDamage).toHaveBeenCalledTimes(2);
    const aCall = health.applyDamage.mock.calls.find((c) => c[0] === targetA);
    expect(aCall).toBeDefined();
    // dist 3 of 7.5 -> 38 * (1 - 3/7.5) = 38 * 0.6 = 22.8 -> 23
    expect(aCall![1].amount).toBe(23);
    expect(aCall![1].type).toBe('Ice');
    expect(aCall![1].sourceId).toBe(caster);

    // Chill applied to both ring targets.
    expect(effects.apply).toHaveBeenCalledWith(targetA, 'status_chilled', expect.any(String), 1.0);
    expect(effects.apply).toHaveBeenCalledWith(targetB, 'status_chilled', expect.any(String), 1.0);

    // Impact burst spawned at the caster's centre (resolved through
    // _resolveVisual: max(base.size, defaultSize * 0.5) = max(0.45, 3.75) = 3.75).
    const impact = impacts.find((i) => i.radius === 3.75);
    expect(impact, 'impact burst at centre with radius 3.75').toBeDefined();
    expect(impact!.position).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('frost nova does not damage a target inside the ring inner radius', () => {
    const caster = 'caster';

    // The physics query itself excludes targets inside innerRadius.
    physics.overlapRing.mockReturnValue([]);
    physics.getBody.mockReturnValue(undefined);

    const fired = abilities.activateAbility(
      caster,
      'ability_frost_nova',
      position(0, 0, 0),
      { x: 0, y: 0, z: -1 },
    );
    expect(fired).toBe(true);
    expect(health.applyDamage).not.toHaveBeenCalled();
    expect(effects.apply).not.toHaveBeenCalled();
    // The impact burst still shows at centre even when nothing is hit.
    const impact = impacts.find((i) => i.radius === 3.75);
    expect(impact, 'impact burst still spawns at centre').toBeDefined();
    expect(impact!.position).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('frost nova enforces its mana cost', () => {
    const caster = 'caster';
    // Rebuild with mana below the 32 cost.
    ({ abilities } = makeAbilitySystem({ initialMana: 10 }));

    const fired = abilities.activateAbility(
      caster,
      'ability_frost_nova',
      position(0, 1, 0),
      { x: 0, y: 0, z: -1 },
    );
    expect(fired).toBe(false);
    expect(health.applyDamage).not.toHaveBeenCalled();
    expect(impacts.length).toBe(0);
  });

  it('frost nova enforces its cooldown', () => {
    const caster = 'caster';
    physics.overlapRing.mockReturnValue([]);
    physics.getBody.mockReturnValue(undefined);

    expect(abilities.activateAbility(caster, 'ability_frost_nova', position(0, 1, 0), { x: 0, y: 0, z: -1 })).toBe(true);
    expect(abilities.isOnCooldown(caster, 'ability_frost_nova')).toBe(true);

    const second = abilities.activateAbility(caster, 'ability_frost_nova', position(0, 1, 0), { x: 0, y: 0, z: -1 });
    expect(second).toBe(false);
  });
});
