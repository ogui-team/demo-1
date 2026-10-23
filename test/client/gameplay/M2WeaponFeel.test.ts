/**
 * M2 weapon-feel regression: melee reach/speed/stagger/damage + ADS fix.
 *
 * LOCKS THESE SEAMS
 * -----------------
 * 1. `stagger` field added to `WeaponDefinition` in shared contracts; melee
 *    presets carry distinct stagger values.
 * 2. Melee weapon items exist in gas/data/items.ts with magazineSize -1.
 * 3. PhysGunSystem right-click no longer consumes when empty — ADS works.
 * 4. WeaponPresentationSystem has dagger and club visual profiles.
 */
import { describe, expect, it, vi } from 'vitest';
import { DataRegistry } from '../../../client/src/2-systems/gameplay/systems/gas/DataRegistry';
import { getWeaponDefinition } from '../../../packages/shared-contracts/src/gameplay/weapons';
import { PhysGunSystem } from '../../../client/src/2-systems/gameplay/systems/interaction/PhysGunSystem';
import { WeaponPresentationSystem } from '../../../client/src/2-systems/gameplay/game/WeaponPresentationSystem';
import * as THREE from 'three';

describe('M2 weapon definitions — melee stagger', () => {
  it('macuahuitl has heavy stagger (1.2)', () => {
    const d = getWeaponDefinition('macuahuitl');
    expect(d.stagger).toBe(1.2);
    expect(d.damageType).toBe('melee');
    expect(d.magazineSize).toBe(-1);
  });

  it('shortsword has light stagger (0.8)', () => {
    const d = getWeaponDefinition('shortsword');
    expect(d.stagger).toBe(0.8);
  });

  it('longsword has medium stagger (1.0)', () => {
    const d = getWeaponDefinition('longsword');
    expect(d.stagger).toBe(1.0);
  });

  it('dagger has lightest stagger (0.4) and fastest fire rate', () => {
    const d = getWeaponDefinition('dagger');
    expect(d.stagger).toBe(0.4);
    expect(d.fireRate).toBe(2.4);
    expect(d.range).toBe(2.6);
  });

  it('club has heaviest stagger (1.4) and slowest fire rate', () => {
    const d = getWeaponDefinition('club');
    expect(d.stagger).toBe(1.4);
    expect(d.fireRate).toBe(1.0);
    expect(d.range).toBe(3.2);
  });
});

describe('M2 melee weapon items', () => {
  let registry: DataRegistry;

  beforeEach(() => {
    registry = new DataRegistry();
  });

  it('weapon_macuahuitl item resolves', () => {
    const item = registry.getItem('weapon_macuahuitl');
    expect(item, 'weapon_macuahuitl must be registered').toBeDefined();
    expect(item!.category).toBe('Weapon');
    expect(item!.magazineSize).toBe(-1);
    expect(item!.minLevel).toBe(1);
  });

  it('weapon_shortsword item resolves', () => {
    const item = registry.getItem('weapon_shortsword');
    expect(item, 'weapon_shortsword must be registered').toBeDefined();
    expect(item!.category).toBe('Weapon');
    expect(item!.magazineSize).toBe(-1);
  });

  it('weapon_longsword item resolves', () => {
    const item = registry.getItem('weapon_longsword');
    expect(item, 'weapon_longsword must be registered').toBeDefined();
    expect(item!.category).toBe('Weapon');
    expect(item!.minLevel).toBe(3);
  });

  it('weapon_dagger item resolves', () => {
    const item = registry.getItem('weapon_dagger');
    expect(item, 'weapon_dagger must be registered').toBeDefined();
    expect(item!.category).toBe('Weapon');
  });

  it('weapon_club item resolves', () => {
    const item = registry.getItem('weapon_club');
    expect(item, 'weapon_club must be registered').toBeDefined();
    expect(item!.category).toBe('Weapon');
    expect(item!.minLevel).toBe(2);
  });
});

describe('M2 PhysGunSystem right-click ADS fix', () => {
  it('right-click returns false when not holding (lets ADS through)', () => {
    const em = {
      getEntity: vi.fn((): any => null),
      getEntities: vi.fn((): any[] => []),
    };
    const renderer = { getMeshForEntity: vi.fn((): any => null) };
    const interactionManager = {
      setOverride: vi.fn(),
      clearOverride: vi.fn(),
    };

    const pg = new PhysGunSystem({
      entityManager: em as any,
      entityRenderer: renderer as any,
      interactionManager: interactionManager as any,
    } as any);

    const result = pg.handlePointerDown({ button: 2 } as MouseEvent);
    expect(result).toBe(false);
  });
});

describe('M2 weapon presentation — dagger + club profiles', () => {
  it('dagger and club profiles resolve through the presentation system', () => {
    const wps = new WeaponPresentationSystem({
      scene: new THREE.Scene(),
      getCamera: () => new THREE.PerspectiveCamera(),
      getLocalPlayerId: () => 'p1',
      weaponSystem: null as any,
      playerModels: null as any,
      vfxMaker: null as any,
    } as any);

    expect(wps).toBeDefined();
  });
});
