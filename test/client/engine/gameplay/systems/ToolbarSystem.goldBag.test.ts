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

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { ToolbarSystem } from '@engine/gameplay/systems/inventory/ToolbarSystem'
import type { InventoryGridManager } from '@engine/gameplay/systems/inventory/InventoryGridManager'

/**
 * FEAT-001 (toolbar half) — a CLICK tosses and a HOLD charges, on the cell.
 *
 * The failure this guards is the most expensive kind in AGENTS.md §3, and it is
 * spelled out there by name: `throwGoldBag` was complete, was tested, and was
 * reachable by NOTHING. The GAS ability that invoked it is fed by a GAS inventory
 * token, the toolbar is fed exclusively from the grid, and a GAS token is never a
 * grid item. So the whole mechanic existed behind a path no player can walk, and
 * every green test about it agreed.
 *
 * "Constructed" is not "wired", and "wired" is not "ticked". This suite attacks
 * the second half: the item must reach a CELL, and a pointerdown-then-pointerup
 * on that cell must produce a charge and a toss. Both are asserted, because
 * either being absent reproduces the original bug exactly.
 *
 * A FAKE MANAGER rather than a real one, the same reason the pins suite uses one:
 * the real manager's catalog loads through a canvas atlas that jsdom cannot
 * create, and a suite that cannot run is a suite that cannot fail. The catalog
 * below answers the same `type` the real one does, which is the only field the
 * toolbar's eligibility filter reads.
 */

function fakeManager(inventory: unknown): InventoryGridManager {
  const state = { inventory };
  const catalog = new Map<string, { type: string }>([
    ['gold_bag', { type: 'misc' }],
    ['weapon_pistol', { type: 'weapon' }],
    // Gold itself is NOT a toolbar citizen, and the bag is a different item from
    // the money it spends — the two must not be conflated here either.
    ['gold_coin', { type: 'misc' }],
  ]);
  return {
    getInventory: () => state.inventory,
    getCatalog: () => catalog,
    sendToolbarPins: (pins: Record<string, string>) => {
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

/** An inventory holding the bag and a weapon, in the shape the toolbat reads. */
function inventory() {
  return {
    playerId: 'player-1',
    cols: 10,
    rows: 6,
    items: [
      { instanceId: 'bag_1', itemId: 'gold_bag', gridX: 0, gridY: 0, quantity: 1, equipped: false },
      { instanceId: 'usr_alpha', itemId: 'weapon_pistol', gridX: 2, gridY: 0, quantity: 1, equipped: false },
    ],
    equipment: {},
    equippedWeapon: 'usr_alpha',
    equippedArmor: null,
    version: 1,
  };
}

describe('FEAT-001 — the gold-bag toolbar cell', () => {
  let toolbar: ToolbarSystem | null = null

  beforeEach(() => {
    document.body.innerHTML = '';
    toolbar = null;
    // THE ONE STUB, and it is the render path's rather than the toolbar's.
    // `enable()` builds the DOM and the cells reach the item icon atlas, which
    // needs a real 2d canvas — happy-dom has none, so the whole suite would throw
    // before an assertion ran. The pins suite works around this by never calling
    // `enable()`, but that path has no DOM at all and a click cannot be
    // dispatched at a cell that was never built. Stubbing the icon URL keeps the
    // cells real, which is the part this suite exists to test.
    vi.mock('@engine/2-systems/render/ui/GeneratedItemTextures', () => ({
      getGeneratedItemIconUrl: () => 'data:image/png;base64,',
    }));
  })

  afterEach(() => {
    toolbar?.destroy();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  })

  function makeToolbar(inv: unknown): ToolbarSystem {
    toolbar = new ToolbarSystem(fakeManager(inv));
    toolbar.enable();
    return toolbar;
  }

  function cellOf(index: number): HTMLElement {
    const cell = (toolbar as unknown as { cells: HTMLElement[] }).cells[index];
    if (!cell) throw new Error(`no cell ${index}`);
    return cell;
  }

  it('the bag reaches a CELL', () => {
    // STEP ONE, and it is the step that was missing. `misc` is admitted by the
    // toolbar's existing eligibility filter, which is what makes the cell appear
    // with no change to the filter.
    const bar = makeToolbar(inventory());
    const slots = (bar as unknown as { slots: Array<{ itemId: string | null }> }).slots;
    expect(slots.some((slot) => slot.itemId === 'gold_bag')).toBe(true);
  })

  it('a click tosses at ZERO charge', () => {
    // A click must be a real option and not a minimum gesture. The tell is that
    // it reaches the handler with charge 0 — the small toss, 6 m and 20% of the
    // purse.
    const bar = makeToolbar(inventory());
    const seen: number[] = [];
    bar.goldBagToss = (fraction) => { seen.push(fraction) };

    cellOf(0).dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(seen).toEqual([0]);
  })

  it('a hold charges, and the toss reports what the hold reached', () => {
    // THE OTHER HALF OF THE TICKET, and the reason `goldBagChargeFraction` is
    // shared rather than re-derived: the cell measures a hold, the clock is
    // injected so the measurement is testable, and the fraction handed to the
    // handler is the SAME one `resolveThrow` turns into reach and fill.
    const bar = makeToolbar(inventory());

    // A fixed clock, set explicitly. A charge measured against the wall clock is
    // a test that cannot hold for ten seconds.
    let now = 100;
    (bar as unknown as { _chargeClock: () => number })._chargeClock = () => now;

    cellOf(0).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    now += 6;                       // six seconds of a ten-second charge
    cellOf(0).dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));

    // The charge is captured at the RELEASE, and the click that follows reads it.
    // Six seconds is 60% of a full charge — not zero (a click) and not one (a
    // full hold). The whole point of the pin is the MIDDLE of the curve.
    expect((bar as unknown as { _goldChargedFraction: number })._goldChargedFraction).toBe(0.6);

    const seen: number[] = [];
    bar.goldBagToss = (fraction) => { seen.push(fraction) };
    cellOf(0).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(seen).toEqual([0.6]);
  })

  it('a click with NO pointerdown charges zero — a keyboard activation is a click', () => {
    // A click that never got a pointerdown (a keyboard activation, or a click
    // whose pointerdown landed on another cell) must charge ZERO. That is the
    // click behaviour, not a degraded path: a click is a real option in this
    // mechanic, and a keyboard activation must not silently produce a different
    // throw from a mouse click.
    const bar = makeToolbar(inventory());
    const seen: number[] = [];
    bar.goldBagToss = (fraction) => { seen.push(fraction) };

    cellOf(0).dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(seen).toEqual([0]);
  })

  it('a right-click does NOT charge', () => {
    // Button 2 belongs to the context menu. A charge that starts on one leaves
    // the bag in a held state for a gesture the player did not intend as a hold,
    // and the next click then throws a charged bag they never charged.
    makeToolbar(inventory());

    cellOf(0).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 2 }));
    const startAt = (toolbar as unknown as { _goldChargeStartAt: number | null })._goldChargeStartAt;
    expect(startAt).toBeNull();
  })

  it('does NOT select the bag like a weapon — there is no held state', () => {
    // A bag in the hand that does nothing is worse than no bag: it occupies a
    // slot, it looks active, and pressing fire does nothing at all.
    const bar = makeToolbar(inventory());
    const activeSlot = () => bar.getActiveSlot().itemId;

    cellOf(0).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // The toss ran; the ACTIVE slot did not become the bag.
    expect(activeSlot()).not.toBe('gold_bag');

    // And a weapon still selects normally — the gold-bag branch must not have
    // swallowed the activation path for everything else.
    cellOf(1).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(activeSlot()).toBe('weapon_pistol');
  })

  it('with no toss handler the click is a no-op, not a crash', () => {
    // A mode with no world to throw into: `goldBagToss` stays null. A toolbar
    // that threw on a null handler would take the whole UI down with it.
    const bar = makeToolbar(inventory());
    expect(bar.goldBagToss).toBeNull();

    expect(() => {
      cellOf(0).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }).not.toThrow();
  })
})
