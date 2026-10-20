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

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { ToolbarSystem } from '@engine/gameplay/systems/inventory/ToolbarSystem'
import type { InventoryGridManager } from '@engine/gameplay/systems/inventory/InventoryGridManager'

/**
 * The toolbar's half of making pins a server fact.
 *
 * The failure this prevents is silent and looks like a rendering bug: the map was
 * written here and nowhere else, so the arrangement reset to inventory order on
 * every reconnect. "Cosmetic" is a funny word for the slot your best gun is on when
 * a fight starts.
 *
 * The two ways to get this wrong are symmetric, so both are tested: the toolbar can
 * IGNORE the server's map (the bug), and it can MERGE with its own — a pin the
 * server already dropped then comes back on every sync, forever, and the player
 * cannot clear a slot the server has no record of.
 */

/**
 * The slice of the grid manager the toolbar touches, with a catalog that answers.
 *
 * The catalog is not optional here: `isEligibleToolbarItem` reads `type` from it,
 * and an item with no catalog entry is not a hotbar citizen, so a pin for one is
 * dropped before anybody can assert on it.
 */
function fakeManager(inventory: unknown, sentPins?: Array<Record<string, string>>): InventoryGridManager {
  const state = { inventory };
  const catalog = new Map<string, { type: string }>([
    ['weapon_pistol', { type: 'weapon' }],
    ['weapon_sniper_rifle', { type: 'weapon' }],
    ['tome_fire_imp', { type: 'misc' }],
    ['gold_coin', { type: 'currency' }],
    ['health_small', { type: 'consumable' }],
  ]);
  return {
    getInventory: () => state.inventory,
    getCatalog: () => catalog,
    // The toolbar writes the arrangement into the document and the manager owns the
    // transport, so this is the seam the pins actually travel through.
    sendToolbarPins: (pins: Record<string, string>) => {
      sentPins?.push(pins);
      (state.inventory as { toolbarPins?: Record<string, string> }).toolbarPins = pins;
      return true;
    },
    getItem: (instanceId: string) => {
      const inv = state.inventory as {
        items: Array<{ instanceId: string; itemId: string }>;
      } | null;
      return inv?.items.find((i) => i.instanceId === instanceId) ?? null;
    },
    onChange: () => () => undefined,
    onCatalogReady: () => undefined,
  } as unknown as InventoryGridManager;
}

function inventory(toolbarPins?: Record<string, string>) {
  return {
    playerId: 'player-1',
    cols: 10,
    rows: 6,
    items: [
      { instanceId: 'usr_alpha', itemId: 'weapon_pistol', gridX: 0, gridY: 0, quantity: 1, equipped: false },
      { instanceId: 'usr_beta', itemId: 'weapon_sniper_rifle', gridX: 3, gridY: 0, quantity: 1, equipped: false },
      { instanceId: 'usr_gamma', itemId: 'tome_fire_imp', gridX: 6, gridY: 0, quantity: 1, equipped: false },
    ],
    equipment: {},
    equippedWeapon: null,
    equippedArmor: null,
    ...(toolbarPins ? { toolbarPins } : {}),
    version: 1,
  };
}

describe('ToolbarSystem — pins as a server fact', () => {
  let toolbar: ToolbarSystem | null = null

  beforeEach(() => {
    document.body.innerHTML = '';
  })

  afterEach(() => {
    toolbar?.destroy();
    toolbar = null;
    document.body.innerHTML = '';
  })

  /**
   * Construct and feed one inventory, WITHOUT `enable()`.
   *
   * `enable` builds the DOM, and the render path reaches the item icon atlas,
   * which needs a real 2d canvas � happy-dom has none, so that throws before any
   * assertion here runs. `_syncFromInventory` is the function that actually adopts
   * pins, and `_renderCells` returns early without a container, so this exercises
   * the pin logic and nothing else. It is a private call and that is a real
   * compromise: what is untested here is that `enable` calls it, which the dock
   * test's own fixtures already rely on.
   */
  function mount(source: unknown) {
    toolbar = new ToolbarSystem(fakeManager(source));
    (toolbar as unknown as { _syncFromInventory: (inv: unknown) => void })._syncFromInventory(source);
    return toolbar;
  }

  it('starts from the map the server sent, not from inventory order', () => {
    const system = mount(inventory({ '3': 'usr_beta', '0': 'usr_alpha' }))

    // The bug: the toolbar knew nothing about pins and rebuilt from the items array,
    // so this was the order the loot happened to arrive in.
    expect(system.getPins()).toEqual({ '3': 'usr_beta', '0': 'usr_alpha' })
  })

  it('writes the whole map into the document when a pin changes', () => {
    const sent: Array<Record<string, string>> = [];
    const manager = fakeManager(inventory({}), sent);
    toolbar = new ToolbarSystem(manager);
    (toolbar as unknown as { _syncFromInventory: (inv: unknown) => void })
      ._syncFromInventory(manager.getInventory());

    expect(toolbar.assignInstanceToSlot('usr_beta', 4)).toBe(true);

    // Into the DOCUMENT, not only into the toolbar's own map: `_syncFromInventory`
    // adopts `inv.toolbarPins`, so a pin that lived only in the toolbar would be
    // wiped by the re-sync that `assignInstanceToSlot` itself triggers.
    expect(toolbar.getPins()).toEqual({ '4': 'usr_beta' });
    expect(sent).toEqual([{ '4': 'usr_beta' }]);
  });

  it('drops the previous slot when an item is pinned elsewhere', () => {
    const system = mount(inventory({ '0': 'usr_alpha' }))

    // Slot 4 is the first ASSIGNABLE one � the low indices belong to the equipped
    // loadout and refuse a pin, which is the toolbar's business and not this test's.
    system.assignInstanceToSlot('usr_alpha', 4)

    // One item cannot be in two slots � the toolbar cannot draw that � so the old
    // entry goes rather than both being reported.
    expect(system.getPins()).toEqual({ '4': 'usr_alpha' })
  })

  it('adopts the server map on a later sync rather than merging with its own', () => {
    mount(inventory({ '0': 'usr_alpha' }))

    // A pin this client invented, standing in for one the server does not have.
    toolbar!.assignInstanceToSlot('usr_beta', 4)
    expect(toolbar!.getPins()).toEqual({ '4': 'usr_beta', '0': 'usr_alpha' })

    // The next sync is the server's answer. MERGING is the failure: the invented pin
    // would survive every sync forever, and the player could not clear a slot the
    // server has no record of.
    ;(toolbar as unknown as { _syncFromInventory: (inv: unknown) => void })
      ._syncFromInventory(inventory({ '0': 'usr_alpha' }))

    expect(toolbar!.getPins()).toEqual({ '0': 'usr_alpha' })
  })

  it('ignores a pin whose instance the inventory does not contain', () => {
    const system = mount(inventory({ '1': 'usr_long_gone' }))

    expect(system.getPins()).toEqual({})
  })

  it('works with no pins field at all, which is every pre-migration document', () => {
    const system = mount(inventory())

    expect(system.getPins()).toEqual({})
  })

  it('reports nothing and does not throw when no hook was supplied', () => {
    const system = mount(inventory({}))

    // The offline construction path passes no options, and a toolbar that threw here
    // would take the whole session down on that boot route.
    expect(() => system.assignInstanceToSlot('usr_beta', 4)).not.toThrow()
    expect(system.getPins()).toEqual({ '4': 'usr_beta' })
  })
})