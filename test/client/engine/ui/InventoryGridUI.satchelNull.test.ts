import { describe, expect, it, afterEach, vi } from 'vitest';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { InventoryGridUI } from '@engine/ui/InventoryGridUI';

/**
 * M1 P0 — satchel null-check.
 *
 * The satchel renders from the GAS port's `getInventory()`, which the port
 * contract types as `{ backpack; equipped; maxBackpackSize } | undefined`.
 * Types are not runtime guarantees: a resolver that returns a partial object
 * (missing `equipped`, `backpack`, or `maxBackpackSize`, or returning `null`)
 * must not crash the panel. These tests assert the defensive defaults.
 */

async function makePanel() {
  vi.stubGlobal('window', window);
  const manager = { getInventory: () => null, onChange: () => () => {}, getItemInfo: () => null };
  const ui = new InventoryGridUI(manager as never);
  ui.open();
  const satchel = document.querySelector<HTMLElement>('#inv-satchel');
  expect(satchel).not.toBeNull();
  return { ui, satchel: satchel! };
}

function portWithInventory(inventory: { backpack?: string[]; equipped?: Record<string, string>; maxBackpackSize?: number } | null) {
  return {
    initPlayer: vi.fn(),
    getInventory: () => inventory,
    getInstance: vi.fn(),
    equip: vi.fn(() => true),
    unequip: vi.fn(() => true),
  };
}

describe('M1 — satchel null-check', () => {
  afterEach(() => {
    for (const el of Array.from(document.querySelectorAll('#inv-panel'))) el.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does not crash when getInventory returns null', async () => {
    const getPlayerId = vi.spyOn(Engine, 'getRuntimePlayerId').mockReturnValue('player-1');
    const manager = {
      getInventory: () => null,
      onChange: () => () => {},
      getItemInfo: () => null,
    };
    const ui = new InventoryGridUI(manager as never);
    (ui as any)._satchelResolver = () => null;
    ui.open();
    const slots = document.querySelector<HTMLElement>('#inv-satchel-slots');
    expect(slots).not.toBeNull();
    expect(slots!.textContent).toContain('No satchel in this mode.');
    getPlayerId.mockRestore();
  });

  it('does not crash when inventory is missing equipped', async () => {
    vi.spyOn(Engine, 'getRuntimePlayerId').mockReturnValue('player-1');
    const ui = new InventoryGridUI({ getInventory: () => null, onChange: () => () => {}, getItemInfo: () => null } as never);
    (ui as any)._satchelResolver = () => portWithInventory({ backpack: [], maxBackpackSize: 0 });
    ui.open();
    const slots = document.querySelector<HTMLElement>('#inv-satchel-slots');
    expect(slots).not.toBeNull();
    expect(slots!.querySelectorAll('.inv-satchel-slot')).toHaveLength(3);
  });

  it('does not crash when inventory is missing backpack', async () => {
    vi.spyOn(Engine, 'getRuntimePlayerId').mockReturnValue('player-1');
    const ui = new InventoryGridUI({ getInventory: () => null, onChange: () => () => {}, getItemInfo: () => null } as never);
    (ui as any)._satchelResolver = () => portWithInventory({ equipped: {}, maxBackpackSize: 0 });
    ui.open();
    const slots = document.querySelector<HTMLElement>('#inv-satchel-slots');
    expect(slots).not.toBeNull();
    expect(slots!.querySelectorAll('.inv-satchel-slot')).toHaveLength(3);
  });

  it('does not crash when inventory is missing maxBackpackSize', async () => {
    vi.spyOn(Engine, 'getRuntimePlayerId').mockReturnValue('player-1');
    const ui = new InventoryGridUI({ getInventory: () => null, onChange: () => () => {}, getItemInfo: () => null } as never);
    (ui as any)._satchelResolver = () => portWithInventory({ equipped: {}, backpack: [] });
    ui.open();
    const slots = document.querySelector<HTMLElement>('#inv-satchel-slots');
    expect(slots).not.toBeNull();
    expect(slots!.querySelectorAll('.inv-satchel-slot')).toHaveLength(3);
  });

  it('renders equipped slots when equipped is present', async () => {
    vi.spyOn(Engine, 'getRuntimePlayerId').mockReturnValue('player-1');
    const ui = new InventoryGridUI({ getInventory: () => null, onChange: () => () => {}, getItemInfo: () => null } as never);
    (ui as any)._satchelResolver = () => portWithInventory({
      equipped: { Primary: 'uuid-1' },
      backpack: [],
      maxBackpackSize: 0,
    });
    ui.open();
    const slots = document.querySelector<HTMLElement>('#inv-satchel-slots');
    expect(slots).not.toBeNull();
    expect(slots!.querySelectorAll('.inv-satchel-slot')).toHaveLength(3);
    const first = slots!.querySelector('.inv-satchel-slot.equipped');
    expect(first).not.toBeNull();
  });
});
