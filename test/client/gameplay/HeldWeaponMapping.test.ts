// @vitest-environment happy-dom
//
// Held-weapon mapping — TWO readers of ONE question.
//
// THE QUESTION: "which weapon is the local player holding right now?"
//
// TWO READERS, each correct against its own store:
//   A. the TOOLBAR slot — authoritative. Read by HUDSystem._updateHeldItemLabel
//      and WeaponPresentationSystem.resolveHeldModelKey (the fixed owner, which
//      treats an empty active slot as "holding nothing").
//   B. the COMBAT cache — `weaponSystem.getEquipped()`. Read by the
//      CharacterStatsPanel via the `getEquippedWeaponKey` closure in
//      phase5-ui.ts (the Attack / Weapon / Damage rows).
//
// The toolbar changes the instant a slot is selected; the combat cache is a
// DERIVED copy updated only by events — `syncToolbarWeaponSelection` on
// fire/reload, and `removeWeapon` on a committed drop. The doctrine's
// DroppedWeaponStaysHeld bug was exactly this shape: drop the last weapon, the
// toolbar rebuilds and clears its active slot, but the cache still returns the
// dropped pistol — so the stats panel and the HUD label disagree for the same
// frame, with no error anywhere.
//
// THE INVARIANT THIS PINS: while a weapon is held both readers name the SAME
// weapon (compared through the shared `resolveCombatWeaponKey` normaliser,
// because the toolbar carries catalog ids like `weapon_pistol` and the cache
// carries def keys like `pistol`); and after the reconciliation both readers
// report the SAME absence — "nothing".
//
// MUTATION-CHECKED: deleting the `removeWeapon()` reconciliation from the drop
// step (the un-wired combat layer — `removeWeapon` with zero call sites, the
// doctrine's "a correct function, never reached") fails the "dropped" case:
// reader B still returns 'pistol' while reader A returns null.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToolbarSystem } from '@engine/gameplay/systems/inventory/ToolbarSystem';
import { InventoryGridManager } from '@engine/gameplay/systems/inventory/InventoryGridManager';
import { WeaponSystem } from '@engine/gameplay/systems/combat/WeaponSystem';
import { resolveCombatWeaponKey, WEAPON_PRESETS } from '@engine/gameplay/systems/combat/WeaponContracts';

const PLAYER = 'player_1';
const CATALOG_ID = 'weapon_pistol'; // what the toolbar slot holds
const INSTANCE_ID = 'inst_pistol_1'; // the grid identity the smith writes to

function makeWeaponSystem(): WeaponSystem {
  const physicsMock = {
    getBody: vi.fn(() => undefined),
    overlapSphere: vi.fn(() => []),
    raycastFirst: vi.fn(() => null),
    addBody: vi.fn(),
    removeBody: vi.fn(),
  };
  const healthMock = { applyDamage: vi.fn(() => 10) };
  const entityManagerMock = {
    createEntity: vi.fn(() => ({ id: 'proj-1', addComponent: vi.fn() })),
    getEntity: vi.fn(() => ({ setPosition: vi.fn() })),
    destroyEntity: vi.fn(),
  };
  const prefabSystemMock = { create: vi.fn(() => ({ id: 'visual-1' })) };
  const multiplayerMock = { connected: true, sendGameplayCommand: vi.fn() };
  const system = new WeaponSystem(physicsMock, healthMock, { set: vi.fn() }, {
    entityManager: entityManagerMock,
    prefabSystem: prefabSystemMock,
    multiplayer: multiplayerMock,
    enableLogging: false,
  });
  // The real preset table, so `weapon_pistol` and `pistol` both resolve to the
  // same key through the same normaliser the HUD, panel and view model use.
  system.registerWeapon('pistol', WEAPON_PRESETS.pistol);
  return system;
}

// The two production readers, isolated so the comparison is explicit.
function heldByToolbar(toolbar: ToolbarSystem): string | null {
  return toolbar.getActiveSlot()?.itemId ?? null;
}
function heldByWeaponCache(system: WeaponSystem): string | null {
  return system.getEquipped(PLAYER) ?? null;
}

function setToolbarSlot(toolbar: ToolbarSystem, itemId: string | null, instanceId: string | null): void {
  const state = toolbar as unknown as {
    slots: Array<{ itemId: string | null; instanceId: string | null }>;
  };
  state.slots[0].itemId = itemId;
  state.slots[0].instanceId = instanceId;
}

describe('held-weapon mapping — toolbar vs combat cache', () => {
  let manager: InventoryGridManager;
  let toolbar: ToolbarSystem;
  let weapons: WeaponSystem;

  beforeEach(() => {
    document.body.innerHTML = '';
    manager = new InventoryGridManager();
    toolbar = new ToolbarSystem(manager);
    weapons = makeWeaponSystem();
    // The player owns and holds the pistol; the toolbar slot mirrors it.
    weapons.giveWeapon(PLAYER, CATALOG_ID, 12, INSTANCE_ID);
    setToolbarSlot(toolbar, CATALOG_ID, INSTANCE_ID);
  });

  afterEach(() => {
    toolbar.destroy();
    document.body.innerHTML = '';
  });

  it('both readers agree on the held weapon (catalog id vs def key normalised)', () => {
    const byToolbar = heldByToolbar(toolbar);
    const byCache = heldByWeaponCache(weapons);
    // Each reader names the same weapon in its own vocabulary...
    expect(resolveCombatWeaponKey(byToolbar)).toBe('pistol');
    expect(resolveCombatWeaponKey(byCache)).toBe('pistol');
    // ...and the two vocabularies normalise to one key — no drift.
    expect(resolveCombatWeaponKey(byToolbar)).toBe(resolveCombatWeaponKey(byCache));
  });

  it('after dropping the last weapon both readers agree on "nothing"', () => {
    // The toolbar rebuilds and clears its active slot...
    setToolbarSlot(toolbar, null, null);
    // ...and the reconciliation tells the combat layer the instance is gone.
    // THIS is the call the doctrine's bug was missing: without it the cache
    // keeps returning the dropped pistol and the two readers disagree.
    weapons.removeWeapon(PLAYER, INSTANCE_ID);

    const byToolbar = heldByToolbar(toolbar);
    const byCache = heldByWeaponCache(weapons);
    expect(byToolbar).toBeNull();
    expect(byCache).toBeNull();
    expect(resolveCombatWeaponKey(byToolbar)).toBe(resolveCombatWeaponKey(byCache));
  });
});