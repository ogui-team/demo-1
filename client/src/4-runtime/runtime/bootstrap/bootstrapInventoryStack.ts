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
import {
  InventoryPickupService,
  hudPickupFeedback,
} from '@engine/2-systems/gameplay/systems/inventory/InventoryPickupService';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { gameBus } from '@engine/1-kernel/core/public-api';

export interface GameplayInventoryStack {
  inventoryGridManager: InventoryGridManager;
  inventoryGridUI: InventoryGridUI;
  toolbarSystem: ToolbarSystem;
  /** Owns the E-press grant policy. Disposed with the stack. */
  pickupService: InventoryPickupService;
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
 * Attaches the pickup grant to the live `PickupSystem`.
 *
 * THE MISSING PIECE THIS WHOLE MODULE EXISTS FOR
 * ──────────────────────────────────────────────
 * `PickupSystem.onPickup` had no assignment on any reachable path. The only one in
 * the repo was in `EngineBootstrapper`, which `initCore` never calls. `PickupSystem`
 * destroyed the world entity and then called `this.onPickup?.(...)` — so pressing E
 * on loot DELETED IT AND GRANTED NOTHING. Inventory was not merely unwired; pickup
 * was an item-delete button.
 *
 * Here, and nowhere else, the E press gets an inventory to go into.
 *
 * `PickupSystem` can be null at this point in the bootstrap: it is constructed by
 * the core engine, and this stack is built later, so it normally exists — but
 * "normally" is not a reason to leave a pickup path half-wired. If the system is
 * absent there is nothing to attach to, and saying so beats a silent skip.
 */
type HealSystemLike = {
  heal(entityId: string, amount: number): number;
};

function resolveHealthSystem(): HealSystemLike | null {
  // Canonical corridor id. The registry writes spelling aliases for every
  // registration ('health' <-> 'healthSystem' <-> 'HealthSystem'), so this
  // resolves whichever door (phase loop or corridor manifest) registered the
  // health system. The heal-shape check stays: a resolved-but-wrong system
  // must not be callable blind.
  const sys = Engine.getKernelRegisteredSystem<HealSystemLike>('healthSystem');
  return sys && typeof sys.heal === 'function' ? sys : null;
}

/**
 * Applies consumable effects when the grid consumes an item.
 *
 * `InventoryGridManager.useItem()` is inventory-only by design: it decrements the
 * stack and emits `INVENTORY_ITEM_USED`. Without this listener the item was
 * consumed from the menu/grid but no health/effect was applied (silent no-op for
 * the player). Healing is applied to the local/runtime player when a health
 * system exists; other modes may have no health system and should no-op safely.
 */
function attachConsumableEffects(
  manager: InventoryGridManager,
  teardown: { register: (callback: () => void) => void },
): void {
  const marker = manager as InventoryGridManager & { __consumableEffectsAttached?: boolean };
  if (marker.__consumableEffectsAttached) return;
  marker.__consumableEffectsAttached = true;

  const off = gameBus.on('INVENTORY_ITEM_USED', (payload) => {
    const itemId = (payload as { itemId?: unknown } | null)?.itemId;
    if (typeof itemId !== 'string' || !itemId) return;

    const def = manager.getCatalog().get(itemId) as { stats?: Record<string, number> } | undefined;
    const healAmount = def?.stats?.heal;
    if (typeof healAmount !== 'number' || !Number.isFinite(healAmount) || healAmount <= 0) return;

    const playerId = Engine.getRuntimePlayerId?.() ?? null;
    if (!playerId) return;
    const health = resolveHealthSystem();
    if (!health) return;

    try {
      health.heal(playerId, healAmount);
    } catch (err) {
      console.warn('[GameplayInventoryStack] Failed to apply consumable heal', { itemId, healAmount, err });
    }
  });
  teardown.register(() => { try { off(); } catch { /* ignore */ } });
}

function attachPickupGrant(
  manager: InventoryGridManager,
  teardown: { register: (callback: () => void) => void },
): InventoryPickupService {
  const service = new InventoryPickupService({
    inventory: {
      addItemLocal: (itemId, quantity) => manager.addItemLocal(itemId, quantity),
    },
    // No intent port is wired here. `MultiplayerClient` is not guaranteed to exist
    // at this phase, and a server-registered drop needs a drop id the Frontier's
    // locally-spawned coin bags and chests do not carry. When a drop does carry
    // one, `InventoryPickupService` prefers the server path; until then every grant
    // is local, which is the same ceiling Frontier chests already have.
    intent: null,
    feedback: hudPickupFeedback(),
  });

  const pickup = Engine.getPickupSystem();
  if (pickup === null) {
    console.warn(
      '[GameplayInventoryStack] No PickupSystem to attach the inventory grant to. ' +
        'Loot cannot be collected this session; the grid is otherwise unaffected.',
    );
  } else {
    pickup.onPickup = service.handlePickup;
  }

  teardown.register(() => {
    // Detach before disposing, so a press that lands mid-teardown cannot reach a
    // service whose inventory is already gone. `PickupSystem` outlives the play
    // session, so a handler left on it is a handler onto a disposed stack.
    if (pickup !== null && pickup.onPickup === service.handlePickup) {
      pickup.onPickup = null;
    }
    service.dispose();
  });

  return service;
}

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
    attachConsumableEffects(existingManager, options.teardown);
    Engine.bindEngineInventoryStack({
      inventoryGridManager: existingManager,
      inventoryGridUI: existingUi,
      toolbarSystem: existingToolbar,
      inventoryPickupService: attachPickupGrant(existingManager, options.teardown),
    });
    return {
      inventoryGridManager: existingManager,
      inventoryGridUI: existingUi,
      toolbarSystem: existingToolbar,
      pickupService: Engine.getInventoryPickupService()!,
    };
  }

  const inventoryGridManager = new InventoryGridManager();
  const inventoryGridUI = new InventoryGridUI(inventoryGridManager);
  const toolbarSystem = new ToolbarSystem(inventoryGridManager, { startingToolItemIds });
  attachConsumableEffects(inventoryGridManager, options.teardown);
  const pickupService = attachPickupGrant(inventoryGridManager, options.teardown);

  // Context binding state transition (not lazy getter registration).
  Engine.bindEngineInventoryStack({
    inventoryGridManager,
    inventoryGridUI,
    toolbarSystem,
    inventoryPickupService: pickupService,
  });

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

  return { inventoryGridManager, inventoryGridUI, toolbarSystem, pickupService };
}
