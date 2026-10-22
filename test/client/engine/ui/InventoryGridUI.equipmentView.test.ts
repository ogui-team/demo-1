// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { InventoryCharacterView } from '@engine/ui/InventoryCharacterView';
import { InventoryGridUI } from '@engine/ui/InventoryGridUI';
import type { WeaponInventoryState } from '@engine/2-systems/gameplay/systems/combat/WeaponSystemTypes';
import { createEffectiveWeaponStats } from '@engine/2-systems/gameplay/systems/combat/WeaponStatCalculator';

vi.mock('@engine/2-systems/render/ui/GeneratedItemTextures', () => ({
  getGeneratedItemIconUrl: () => 'data:image/svg+xml,test',
}));

describe('InventoryGridUI equipment view', () => {
  afterEach(() => {
    for (const el of Array.from(document.querySelectorAll('#inv-panel'))) el.remove();
    for (const id of ['inv-info-name', 'inv-info-desc', 'inv-info-stats']) document.getElementById(id)?.remove();
    vi.restoreAllMocks();
  });

  it('omits the weapon slot without changing equipped weapon state', () => {
    vi.spyOn(Engine, 'getRuntimePlayerId').mockReturnValue('player-1');
    vi.spyOn(InventoryCharacterView, 'create').mockReturnValue(null);
    const inventory = {
      playerId: 'player-1',
      cols: 10,
      rows: 6,
      items: [
        { instanceId: 'staff-instance', itemId: 'spirit_staff', gridX: 0, gridY: 0, quantity: 1, equipped: true },
        { instanceId: 'helm-instance', itemId: 'iron_helm', gridX: 1, gridY: 0, quantity: 1, equipped: true },
      ],
      equipment: { weapon: 'staff-instance', helm: 'helm-instance' },
      equippedWeapon: 'staff-instance',
      equippedArmor: null,
      toolbarPins: {},
      gold: 0,
    };
    const itemInfo = (id: string) => ({
      id,
      label: id,
      type: id === 'spirit_staff' ? 'weapon' : 'helm',
      gridW: 1,
      gridH: 1,
      maxStack: 1,
      description: '',
      color: '#fff',
      symbol: 'IT',
      equipment: id === 'spirit_staff' ? 'weapon' : 'helm',
    });
    const manager = {
      getInventory: () => inventory,
      onChange: () => () => {},
      getItemInfo: itemInfo,
      equipItem: vi.fn(),
    };
    const ui = new InventoryGridUI(manager as never);
    ui.open();

    const equipment = document.querySelector<HTMLElement>('#inv-equip-panel');
    expect(equipment?.querySelector('[data-slot="weapon"]')).toBeNull();
    expect(equipment?.querySelector('[data-slot="helm"]')).not.toBeNull();
    expect(inventory.equipment.weapon).toBe('staff-instance');

    ui.destroy();
  });

  it('shows live weapon durability and enhancement in the item tooltip', () => {
    vi.spyOn(Engine, 'getRuntimePlayerId').mockReturnValue('player-1');
    const weaponState: WeaponInventoryState = {
      instanceId: 'staff-instance',
      itemDefId: 'spirit_staff',
      stats: createEffectiveWeaponStats(),
      enhancementLevel: 3,
      isCorrupted: false,
      baseDurability: 20,
      currentDurability: 12,
      currentAmmo: 0,
      reserveAmmo: 0,
      fireCooldown: 0,
      isReloading: false,
      reloadTimer: 0,
      burstRemaining: 0,
      burstTimer: 0,
      equippedAt: 0,
    };
    vi.spyOn(Engine, 'getSystemContext').mockReturnValue({
      systems: {
        weaponSystem: {
          getInventoryEntry: () => weaponState,
        },
      },
    } as never);
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div id="inv-info-name"></div><div id="inv-info-desc"></div><div id="inv-info-stats"></div>',
    );

    const ui = new InventoryGridUI({ onChange: () => () => {} } as never);
    ui.showItemTooltip(
      {
        instanceId: 'staff-instance',
        itemId: 'spirit_staff',
        gridX: 0,
        gridY: 0,
        quantity: 1,
        equipped: true,
        metadata: { enhancementLevel: 3 },
      },
      {
        id: 'spirit_staff',
        label: 'Spirit Staff',
        type: 'weapon',
        gridW: 1,
        gridH: 1,
        maxStack: 1,
        description: '',
        color: '#fff',
        symbol: 'ST',
      },
    );

    expect(document.getElementById('inv-info-name')?.textContent).toContain('+3');
    expect(document.getElementById('inv-info-stats')?.textContent).toContain('DURABILITY 12/20');
    expect(document.getElementById('inv-info-stats')?.textContent).toContain('ENHANCEMENT +3');
    ui.destroy();
  });
});
