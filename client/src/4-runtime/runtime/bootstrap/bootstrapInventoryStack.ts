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
 *   - ToolbarSystem       (hotbar slots; slot 0 = physgun)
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
}

/**
 * Construct and bind the gameplay inventory stack. Idempotent: if the engine
 * already exposes a live manager (e.g., full bootstrap ran first), the
 * existing stack is returned and nothing new is constructed.
 */
export function bootstrapGameplayInventoryStack(options: BootstrapInventoryStackOptions): GameplayInventoryStack {
  const existingManager = Engine.getInventoryGridManager();
  if (existingManager) {
    const existingUi = Engine.getInventoryGridUI() ?? new InventoryGridUI(existingManager);
    const existingToolbar = Engine.getToolbarSystem() ?? new ToolbarSystem(existingManager);
    Engine.bindEngineInventoryStack({
      inventoryGridManager: existingManager,
      inventoryGridUI: existingUi,
      toolbarSystem: existingToolbar,
    });
    return { inventoryGridManager: existingManager, inventoryGridUI: existingUi, toolbarSystem: existingToolbar };
  }

  const inventoryGridManager = new InventoryGridManager();
  const inventoryGridUI = new InventoryGridUI(inventoryGridManager);
  const toolbarSystem = new ToolbarSystem(inventoryGridManager);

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
