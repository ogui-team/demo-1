// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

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
    vi.spyOn(Engine, 'getRuntimePlayerId').mockReturnValue('player-1');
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

  // ── M4: inventory size display ──────────────────────────────────────────

  it('shows inventory size X / Y when backpack has items', async () => {
    vi.spyOn(Engine, 'getRuntimePlayerId').mockReturnValue('player-1');
    const ui = new InventoryGridUI({ getInventory: () => null, onChange: () => () => {}, getItemInfo: () => null } as never);
    (ui as any)._satchelResolver = () => portWithInventory({
      equipped: {},
      backpack: ['uuid-a', 'uuid-b', 'uuid-c'],
      maxBackpackSize: 10,
    });
    ui.open();
    const sizeLine = document.querySelector<HTMLElement>('.inv-satchel-size');
    expect(sizeLine).not.toBeNull();
    expect(sizeLine!.textContent).toBe('3 / 10');
  });

  it('shows 0 / Y when backpack is empty', async () => {
    vi.spyOn(Engine, 'getRuntimePlayerId').mockReturnValue('player-1');
    const ui = new InventoryGridUI({ getInventory: () => null, onChange: () => () => {}, getItemInfo: () => null } as never);
    (ui as any)._satchelResolver = () => portWithInventory({
      equipped: {},
      backpack: [],
      maxBackpackSize: 20,
    });
    ui.open();
    const sizeLine = document.querySelector<HTMLElement>('.inv-satchel-size');
    expect(sizeLine).not.toBeNull();
    expect(sizeLine!.textContent).toBe('0 / 20');
  });

  it('shows X / 0 when maxBackpackSize is 0', async () => {
    vi.spyOn(Engine, 'getRuntimePlayerId').mockReturnValue('player-1');
    const ui = new InventoryGridUI({ getInventory: () => null, onChange: () => () => {}, getItemInfo: () => null } as never);
    (ui as any)._satchelResolver = () => portWithInventory({
      equipped: {},
      backpack: ['uuid-a'],
      maxBackpackSize: 0,
    });
    ui.open();
    const sizeLine = document.querySelector<HTMLElement>('.inv-satchel-size');
    expect(sizeLine).not.toBeNull();
    expect(sizeLine!.textContent).toBe('1 / 0');
  });
});
