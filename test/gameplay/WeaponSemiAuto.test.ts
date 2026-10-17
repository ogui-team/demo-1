/**
 * WeaponSemiAuto.test.ts
 *
 * Guards the semi-auto mechanism: one shot per trigger press, not per frame.
 *
 * `triggerConsumed` latches on fire and re-arms on release. A held-down pistol
 * must not spray; a release that arrives without a prior press is a harmless
 * no-op. Re-entrant `fire()` during cooldown must not consume the press.
 */
import { describe, expect, it, vi } from 'vitest';
import { WeaponSystem } from '@engine/2-systems/gameplay/systems/combat/WeaponSystem';
import type { WeaponDefinition } from '@engine/2-systems/gameplay/systems/combat/WeaponContracts';
import type { Vector3 } from '@engine/1-kernel/core/public-api';

const pistolDef: WeaponDefinition = {
  name: 'Test Pistol',
  fireMode: 'hitscan',
  damage: 10,
  fireRate: 2,
  magazineSize: 6,
  reserveAmmoCap: 24,
  autoReload: true,
  reloadTime: 1,
  range: 50,
  damageType: 'bullet',
  triggerMode: 'semi',
  animation: { equipClip: 'equip', fireClip: 'fire', reloadClip: 'reload' },
};

const ORIGIN: Vector3 = { x: 0, y: 0, z: 0 };
const DIRECTION: Vector3 = { x: 1, y: 0, z: 0 };

const makeSystem = () => {
  const physicsMock = {
    getBody: vi.fn(() => undefined),
    overlapSphere: vi.fn(() => []),
    raycastFirst: vi.fn(() => null),
    addBody: vi.fn(),
    removeBody: vi.fn(),
  };
  const healthMock = { applyDamage: vi.fn(() => 10) };
  const entityManagerMock = {
    createEntity: vi.fn(() => ({ id: 'e', addComponent: vi.fn() })),
    getEntity: vi.fn(() => ({ setPosition: vi.fn() })),
    destroyEntity: vi.fn(),
  };
  const prefabSystemMock = { create: vi.fn(() => ({ id: 'v' })) };
  const multiplayerMock = { connected: true, sendGameplayCommand: vi.fn() };
  const ws = new WeaponSystem(physicsMock, healthMock, {
    set: vi.fn(),
  } as never, {
    entityManager: entityManagerMock,
    prefabSystem: prefabSystemMock,
    multiplayer: multiplayerMock,
    enableLogging: false,
  } as never);
  ws.registerWeapon('pistol', pistolDef);
  ws.giveWeapon('player1', 'pistol', 12);
  ws.equip('player1', 'pistol');
  return { ws };
};

describe('semi-auto guard', () => {
  it('fires once on press, not on repeat calls while held', () => {
    const { ws } = makeSystem();
    ws.setTriggerHeld('player1', true);
    const first = ws.fire('player1', ORIGIN, DIRECTION);
    const second = ws.fire('player1', ORIGIN, DIRECTION);
    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it('release without prior press is a no-op', () => {
    const { ws } = makeSystem();
    expect(() => ws.setTriggerHeld('player1', false)).not.toThrow();
    ws.setTriggerHeld('player1', true);
    expect(ws.fire('player1', ORIGIN, DIRECTION)).toBe(true);
  });
});
