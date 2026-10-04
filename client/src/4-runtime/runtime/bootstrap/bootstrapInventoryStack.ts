/**
 * Gameplay Inventory Stack Bootstrap (Hazard C topology)
 *
 * The minimal kernel bootstrap (bootstrapCoreEngine) is mode-agnostic and
 * leaves inventoryGridManager / inventoryGridUI / toolbarSystem null — the
 * InventoryGridManager was ONLY constructed on the never-called full path
 * (EngineBootstrapper.ts:213), so every Engine.getInventoryGridManager() call
 * in the live coordinators returned null and inventory was silently dead.
 *
 * This module runs during the extended gameplay bootstrap (the mode-aware
 * boundary) and constructs + binds the inventory stack:
 *   - InventoryGridManager (backend state; also feeds WeaponSystem equip flow)
 *   - InventoryGridUI     ('i' toggles the grid panel)
 *   - ToolbarSystem       (5 equal hotbar slots; the Gravity Gun is one
 *                          ordinary item, declared below like any other)
 *
 * Registration happens through Engine.bindEngineInventoryStack() — a context
 * binding state transition, never a lazy getter (Constraint 2). Teardown is
 * registered symmetrically (Constraint 6).
 */

import { InventoryGridManager } from '@engine/4-runtime/runtime/BootstrapKit';
import { InventoryGridUI } from '@engine/4-runtime/ui/InventoryGridUI';
import { ToolbarSystem } from '@engine/2-systems/gameplay/systems/inventory/ToolbarSystem';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';

export interface GameplayInventoryStack {
  inventoryGridManager: InventoryGridManager;
  inventoryGridUI: InventoryGridUI;
  toolbarSystem: ToolbarSystem;
}

export interface BootstrapInventoryStackOptions {
  /** Registry that deterministically releases inventory resources. */
  teardown: { register: (callback: () => void) => void };
  /**
   * Item ids every session starts with, granted into the grid on toolbar enable.
   *
   * This is where the Gravity Gun's guaranteed presence now lives. The toolbar
   * used to paint `physgun_tool` into slot 0 whether the player owned it or not,
   * which meant the item could not be dropped, could not be missing, and could
   * not be filtered out of a mode that has no such tool. Declaring it here makes
   * it an ordinary inventory item that the toolbar happens to grant, which is
   * the only form of "always available" that is also truthful.
   *
   * Overridable because a mode that does not want a physgun (a horde mode, a
   * pure melee loadout) should pass an empty list rather than have one
   * subtracted afterwards.
   */
  startingToolItemIds?: readonly string[];
}

/**
 * The default kit: NOTHING.
 *
 * The Gravity Gun used to be granted here, and `ToolbarSystem` accepted it
 * because it is a `type: 'misc'` grid item. Every session therefore opened with
 * a tool already bound to the hotbar that the player neither chose nor wanted,
 * and it could not be dropped or replaced because slot 0 was effectively
 * reserved for it. The toolbar now rejects it outright as a hotbar citizen
 * (`isEligibleToolbarItem`), so granting it would only place an item in the bag
 * that can never be used from a keybind.
 *
 * It stays in `FALLBACK_ITEM_CATALOG`, so it is still obtainable from loot and
 * vendor for the modes that use it. "Not a hotbar item" is not "removed from the
 * game" — conflating those two is what produced the reserved slot.
 */
const DEFAULT_STARTING_TOOL_ITEM_IDS: readonly string[] = [];

/**
 * Construct and bind the gameplay inventory stack. Idempotent: if the engine
 * already exposes a live manager (e.g., full bootstrap ran first), the
 * existing stack is returned and nothing new is constructed.
 */
export function bootstrapGameplayInventoryStack(options: BootstrapInventoryStackOptions): GameplayInventoryStack {
  const startingToolItemIds = options.startingToolItemIds ?? DEFAULT_STARTING_TOOL_ITEM_IDS;
  const existingManager = Engine.getInventoryGridManager();
  if (existingManager) {
    const existingUi = Engine.getInventoryGridUI() ?? new InventoryGridUI(existingManager);
    // Same options on the already-built toolbar as on a fresh one. This path is
    // taken when the full bootstrap ran first, and passing nothing would leave
    // that toolbar with an empty starting kit — so the same session would grant
    // a physgun on one boot route and not on the other.
    const existingToolbar = Engine.getToolbarSystem()
      ?? new ToolbarSystem(existingManager, { startingToolItemIds });
    Engine.bindEngineInventoryStack({
      inventoryGridManager: existingManager,
      inventoryGridUI: existingUi,
      toolbarSystem: existingToolbar,
    });
    return { inventoryGridManager: existingManager, inventoryGridUI: existingUi, toolbarSystem: existingToolbar };
  }

  const inventoryGridManager = new InventoryGridManager();
  const inventoryGridUI = new InventoryGridUI(inventoryGridManager);
  const toolbarSystem = new ToolbarSystem(inventoryGridManager, { startingToolItemIds });

  // Context binding state transition (not lazy getter registration).
  Engine.bindEngineInventoryStack({ inventoryGridManager, inventoryGridUI, toolbarSystem });

  // Constraint 6 — deterministic teardown: UI disables its key handlers and
  // closes the panel; toolbar disables slot interactions.
  options.teardown.register(() => {
    inventoryGridUI.disable();
    toolbarSystem.disable();
  });

  // Enable at construction so 'i' toggling works from gameplay immediately;
  // deeper enablement flows with play/editor lifecycle where applicable.
  inventoryGridUI.enable();
  toolbarSystem.enable();

  console.log('[GameplayInventoryStack] Bound InventoryGridManager + InventoryGridUI + ToolbarSystem at gameplay bootstrap phase');

  return { inventoryGridManager, inventoryGridUI, toolbarSystem };
}
