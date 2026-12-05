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

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { ToolbarSystem } from '@engine/gameplay/systems/inventory/ToolbarSystem';
import type { InventoryGridManager } from '@engine/gameplay/systems/inventory/InventoryGridManager';

/**
 * M4 — hotkey debounce.
 *
 * Tapping the same digit rapidly must not flip the same slot on and off in
 * consecutive frames. One debounce window per slot; different slots stay
 * independent.
 */

const isActionBindingActive = vi.hoisted(() => vi.fn());

vi.mock('@engine/0-foundation/foundation/KeybindingStore', () => ({
  isActionBindingActive: (event: KeyboardEvent, actionId: string) => isActionBindingActive(event, actionId),
}));

function fakeManager(): InventoryGridManager {
  const inventory = {
    playerId: 'player-1',
    cols: 10,
    rows: 6,
    items: [],
    equipment: {},
    equippedWeapon: null,
    equippedArmor: null,
    toolbarPins: {},
    version: 1,
  };
  const catalog = new Map<string, { type: string }>([
    ['weapon_pistol', { type: 'weapon' }],
    ['weapon_sniper_rifle', { type: 'weapon' }],
  ]);
  return {
    getInventory: () => inventory,
    getCatalog: () => catalog,
    sendToolbarPins: () => true,
    getItem: () => null,
    onChange: () => () => undefined,
    onCatalogReady: () => undefined,
  } as unknown as InventoryGridManager;
}

describe('M4 — toolbar hotkey debounce', () => {
  let toolbar: ToolbarSystem;
  let now = 0;

  beforeEach(() => {
    document.body.innerHTML = '';
    isActionBindingActive.mockClear();
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    toolbar = new ToolbarSystem(fakeManager());
    (toolbar as unknown as { enabled: boolean }).enabled = true;
    // Populate slots directly without building DOM (avoids item atlas canvas)
    const slots = toolbar as unknown as { slots: Array<{ index: number; instanceId: string | null; itemId: string | null }> };
    slots.slots[0].itemId = 'weapon_pistol';
    slots.slots[1].itemId = 'weapon_sniper_rifle';
    // No-op the render path so handleKeyDown does not reach the item atlas
    vi.spyOn(toolbar as unknown as { _renderCells: () => void }, '_renderCells').mockImplementation(() => {});
  });

  afterEach(() => {
    toolbar.destroy();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const press = (key: string) => {
    isActionBindingActive.mockImplementation((_e, actionId) => actionId === `slot_${key}`);
    toolbar.handleKeyDown(new KeyboardEvent('keydown', { key }));
  };

  it('activates a slot on the first press of its digit', () => {
    press('1');
    expect(toolbar.getActiveSlot().itemId).toBe('weapon_pistol');
  });

  it('ignores a second press of the same digit within the debounce window', () => {
    press('1');
    const first = toolbar['activeIndex'];

    now += 100; // 100ms < 150ms debounce
    press('1');
    expect(toolbar['activeIndex']).toBe(first); // unchanged — debounced

    now += 200; // past the window
    press('2'); // different slot — should register now that the window expired
    expect(toolbar['activeIndex']).not.toBe(first);
    expect(toolbar.getActiveSlot().itemId).toBe('weapon_sniper_rifle');
  });

  it('does not debounce a different slot pressed immediately after', () => {
    isActionBindingActive.mockImplementation((_e, actionId) => actionId === 'slot_1' || actionId === 'slot_2');

    press('1');
    press('2');

    expect(toolbar.getActiveSlot().itemId).toBe('weapon_sniper_rifle');
  });

  it('ignores a press of the key for the already-active slot', () => {
    isActionBindingActive.mockImplementation((_e, actionId) => actionId === 'slot_1');

    press('1');
    const first = toolbar['activeIndex'];

    now += 300; // well past the debounce window
    press('1');
    expect(toolbar['activeIndex']).toBe(first); // unchanged — slot already active
  });
});
