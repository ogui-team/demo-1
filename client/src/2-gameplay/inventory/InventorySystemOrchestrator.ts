// File: client/src/2-gameplay/inventory/InventorySystemOrchestrator.ts
// Phase 4 & 5 — Inventory System Orchestration & Integration.
//
// Connects ItemInventoryGrid, VendorTradingEngine, PlayerTradeStallService,
// and AccountSaveStateSerializer. Manages item pickups, equipment slot swaps,
// item drops, and trade transactions.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// item operations and timestamps.
//
// Layer rule: imports from 0-foundation, 1-kernel, and within 2-gameplay.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { ItemInventoryGrid, type GridItem, type PlaceResult } from '@engine/1-kernel/inventory/ItemInventoryGrid';
import { VendorTradingEngine, type VendorDef, type VendorItemDef, type BuyResult, type SellResult } from '@engine/1-kernel/vendor/VendorTradingEngine';
import { PlayerTradeStallService, type StallDef, type StallListing, type BuyResult as StallBuyResult, type SellResult as StallSellResult } from '@engine/1-kernel/economy/PlayerTradeStallService';
import { AccountSaveStateSerializer, type AccountSaveState, type AccountCurrencyWallet, type CurrencyType } from '@engine/1-kernel/save/AccountSaveStateSerializer';
import { GameplayTagSystem } from '@engine/1-kernel/gameplay/GameplayTagSystem';

export interface InventoryItem {
  readonly id: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly stackable: boolean;
  readonly maxStack: number;
}

export interface EquipmentSlotAssignment {
  readonly slot: string;
  readonly itemId: string | null;
}

export interface InventoryOrchestratorOptions {
  /** Inventory grid dimensions. Default 10x6. */
  readonly gridWidth?: number;
  readonly gridHeight?: number;
  /** Account id for save state. */
  readonly accountId: string;
}

export interface PickupResult {
  readonly ok: boolean;
  readonly itemId: string | null;
  readonly placedAt: { x: number; y: number } | null;
  readonly reason?: string;
}

export interface DropResult {
  readonly ok: boolean;
  readonly itemId: string | null;
  readonly reason?: string;
}

export interface EquipResult {
  readonly ok: boolean;
  readonly slot: string;
  readonly itemId: string | null;
  readonly reason?: string;
}

export interface InventorySnapshot {
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly itemCount: number;
  readonly emptyCellCount: number;
  readonly items: ReadonlyArray<GridItem>;
  readonly currency: AccountCurrencyWallet;
}

export class InventorySystemOrchestrator {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly grid: ItemInventoryGrid;
  private readonly vendorEngine: VendorTradingEngine;
  private readonly stallService: PlayerTradeStallService;
  private readonly saveSerializer: AccountSaveStateSerializer;
  private readonly accountId: string;

  /** Equipment slot assignments. */
  private readonly equipment = new Map<string, string | null>();

  constructor(options: InventoryOrchestratorOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.accountId = options.accountId;
    this.grid = new ItemInventoryGrid({
      width: options.gridWidth ?? 10,
      height: options.gridHeight ?? 6,
    });
    this.vendorEngine = new VendorTradingEngine();
    this.stallService = new PlayerTradeStallService(
      new GameplayTagSystem(),
    );
    this.saveSerializer = new AccountSaveStateSerializer();
  }

  /** Subscribe to inventory events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit an inventory event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Inventory grid. */
  getInventoryGrid(): ItemInventoryGrid {
    return this.grid;
  }

  /** Vendor engine. */
  getVendorEngine(): VendorTradingEngine {
    return this.vendorEngine;
  }

  /** Stall service. */
  getStallService(): PlayerTradeStallService {
    return this.stallService;
  }

  /** Save serializer. */
  getSaveSerializer(): AccountSaveStateSerializer {
    return this.saveSerializer;
  }

  /** Equipment slot assignments. */
  getEquipment(): ReadonlyArray<EquipmentSlotAssignment> {
    return [...this.equipment.entries()].map(([slot, itemId]) => ({ slot, itemId }));
  }

  /** Get equipment item in a slot. */
  getEquipmentItem(slot: string): string | null {
    return this.equipment.get(slot) ?? null;
  }

  /** Get account currency wallet. */
  getCurrency(): AccountCurrencyWallet {
    return this.saveSerializer.getCurrencyWallet(this.accountId);
  }

  /** Add currency to account wallet. */
  addCurrency(type: CurrencyType, amount: number): { readonly ok: boolean; readonly newBalance: number; readonly reason?: string } {
    return this.saveSerializer.addCurrency(this.accountId, type, amount);
  }

  /** Spend currency from account wallet. */
  spendCurrency(type: CurrencyType, amount: number): { readonly ok: boolean; readonly newBalance: number; readonly reason?: string } {
    return this.saveSerializer.spendCurrency(this.accountId, type, amount);
  }

  /** Get inventory snapshot. */
  getSnapshot(): InventorySnapshot {
    const state = this.saveSerializer.getAccountState(this.accountId);
    return {
      gridWidth: this.grid.gridWidth,
      gridHeight: this.grid.gridHeight,
      itemCount: this.grid.itemCount,
      emptyCellCount: this.grid.emptyCellCount,
      items: this.grid.itemsPlaced,
      currency: state.currencyWallet,
    };
  }

  // ─── Item Pickup / Placement ───────────────────────────────────────────

  /**
   * Pick up an item into the inventory grid. Finds an empty spot and places it.
   */
  pickupItem(item: GridItem): PickupResult {
    const spot = this.grid.findEmptySpot(item.width, item.height, true);
    if (!spot) {
      return { ok: false, itemId: null, placedAt: null, reason: 'inventory_full' };
    }

    const result = this.grid.placeAt(item.id, spot.x, spot.y, item.rotation);
    if (!result.ok) {
      return { ok: false, itemId: null, placedAt: null, reason: result.reason };
    }

    this.emit('item_picked_up', { itemId: item.id, x: result.x, y: result.y, at: Date.now() });
    return { ok: true, itemId: item.id, placedAt: { x: result.x, y: result.y } };
  }

  /**
   * Drop an item from the inventory grid (removes from grid, returns item for
   * world placement by the caller).
   */
  dropItem(itemId: string): DropResult {
    const item = this.grid.remove(itemId);
    if (!item) {
      return { ok: false, itemId: null, reason: 'item_not_in_inventory' };
    }

    // Also unequip if equipped.
    for (const [slot, equippedId] of this.equipment) {
      if (equippedId === itemId) {
        this.equipment.set(slot, null);
        this.emit('item_unequipped', { slot, itemId, at: Date.now() });
      }
    }

    this.emit('item_dropped', { itemId, at: Date.now() });
    return { ok: true, itemId };
  }

  // ─── Equipment Slots ───────────────────────────────────────────────────

  /** Assign an item to an equipment slot. */
  equipItem(slot: string, itemId: string): EquipResult {
    const item = this.grid.getItem(itemId);
    if (!item) {
      return { ok: false, slot, itemId: null, reason: 'item_not_in_inventory' };
    }

    const previous = this.equipment.get(slot) ?? null;
    this.equipment.set(slot, itemId);
    this.emit('item_equipped', { slot, itemId, previousItemId: previous, at: Date.now() });
    return { ok: true, slot, itemId };
  }

  /** Unequip an item from a slot (returns to inventory if space allows). */
  unequipItem(slot: string): EquipResult {
    const itemId = this.equipment.get(slot) ?? null;
    if (!itemId) {
      return { ok: false, slot, itemId: null, reason: 'slot_empty' };
    }

    const item = this.grid.getItem(itemId);
    if (!item) {
      // Item not in grid; just clear the slot.
      this.equipment.set(slot, null);
      return { ok: true, slot, itemId: null, reason: 'item_not_in_grid' };
    }

    // Try to place back in grid at a free spot.
    const spot = this.grid.findEmptySpot(item.width, item.height, true);
    if (!spot) {
      return { ok: false, slot, itemId, reason: 'inventory_full' };
    }

    const placeResult = this.grid.placeAt(item.id, spot.x, spot.y, item.rotation);
    if (!placeResult.ok) {
      return { ok: false, slot, itemId, reason: placeResult.reason };
    }

    this.equipment.set(slot, null);
    this.emit('item_unequipped', { slot, itemId, at: Date.now() });
    return { ok: true, slot, itemId: null };
  }

  /** Swap two equipment slots. */
  swapEquipmentSlots(slotA: string, slotB: string): { readonly ok: boolean; readonly reason?: string } {
    const a = this.equipment.get(slotA) ?? null;
    const b = this.equipment.get(slotB) ?? null;
    this.equipment.set(slotA, b);
    this.equipment.set(slotB, a);
    this.emit('equipment_swapped', { slotA, slotB, itemIdA: a, itemIdB: b, at: Date.now() });
    return { ok: true };
  }

  // ─── Vendor Trading ────────────────────────────────────────────────────

  /** Register a vendor. */
  registerVendor(def: VendorDef): void {
    this.vendorEngine.registerVendor(def);
  }

  /** Register a vendor item for sale. */
  registerVendorItem(vendorId: string, def: VendorItemDef): void {
    // Vendor items are stocked via vendorEngine.setStock; this is a helper
    // to track the item definition. Stock is managed separately.
    this.emit('vendor_item_registered', { vendorId, itemId: def.itemId, at: Date.now() });
  }

  /** Buy an item from a vendor. */
  buyFromVendor(vendorId: string, itemId: string, quantity: number, nowMs: number): BuyResult {
    return this.vendorEngine.buyItem(vendorId, itemId, quantity, nowMs);
  }

  /** Sell an item to a vendor (adds to buyback buffer). */
  sellToVendor(
    vendorId: string,
    itemId: string,
    itemName: string,
    basePrice: number,
    quantity: number,
    nowMs: number,
  ): SellResult {
    // Remove from inventory first.
    const item = this.grid.getItem(itemId);
    if (!item) {
      return { ok: false, vendorId, itemId, payout: 0, reason: 'item_not_in_inventory' };
    }
    const dropResult = this.dropItem(itemId);
    if (!dropResult.ok) {
      return { ok: false, vendorId, itemId, payout: 0, reason: dropResult.reason };
    }

    return this.vendorEngine.sellItem(vendorId, itemId, itemName, basePrice, quantity, nowMs);
  }

  /** Repurchase from vendor buyback. */
  repurchaseFromVendor(
    vendorId: string,
    buybackIndex: number,
    nowMs: number,
  ): { readonly ok: boolean; readonly itemId: string; readonly cost: number; readonly reason?: string } {
    const result = this.vendorEngine.repurchaseFromBuyback(vendorId, buybackIndex, nowMs);
    if (!result.ok) {
      return { ok: false, itemId: '', cost: 0, reason: result.reason };
    }

    // Re-add item to inventory.
    const item: GridItem = {
      id: result.itemId,
      width: 1,
      height: 1,
      rotation: 0,
      x: -1,
      y: -1,
    };
    const pickup = this.pickupItem(item);
    if (!pickup.ok) {
      return { ok: false, itemId: '', cost: result.cost, reason: 'inventory_full' };
    }

    return { ok: true, itemId: result.itemId, cost: result.cost };
  }

  /** Get vendor snapshot. */
  getVendorSnapshot(vendorId: string, nowMs: number): import('@engine/1-kernel/vendor/VendorTradingEngine').VendorSnapshot | null {
    return this.vendorEngine.getVendorSnapshot(vendorId, nowMs);
  }

  // ─── Stall / Auction Trading ───────────────────────────────────────────

  /** Register a trade stall. */
  registerStall(def: StallDef): void {
    this.stallService.registerStall(def);
  }

  /** Deploy a listing to a stall (removes item from inventory). */
  deployStallListing(
    stallId: string,
    itemId: string,
    price: number,
    nowMs: number,
  ): StallSellResult {
    const item = this.grid.getItem(itemId);
    if (!item) {
      return { ok: false, stallId, listingId: null, reason: 'item_not_in_inventory' };
    }
    const result = this.stallService.deployListing(stallId, itemId, price, this.grid, nowMs);
    if (result.ok) {
      this.emit('stall_listing_deployed', { stallId, itemId, price, at: nowMs });
    }
    return result;
  }

  /** Buy a stall listing (places item into inventory). */
  buyStallListing(
    stallId: string,
    listingIndex: number,
    buyerId: string,
    nowMs: number,
  ): StallBuyResult {
    const result = this.stallService.buyListing(stallId, listingIndex, this.grid, buyerId, nowMs);
    if (result.ok && result.listing) {
      this.emit('stall_listing_bought', { stallId, itemId: result.listing.itemId, buyerId, at: nowMs });
    }
    return result;
  }

  /** Cancel a stall listing (returns item to inventory). */
  cancelStallListing(
    stallId: string,
    listingIndex: number,
    nowMs: number,
  ): { readonly ok: boolean; readonly itemId?: string; readonly reason?: string } {
    const result = this.stallService.cancelListing(stallId, listingIndex, this.grid, nowMs);
    if (result.ok && result.itemId) {
      this.emit('stall_listing_cancelled', { stallId, itemId: result.itemId, at: nowMs });
    }
    return result;
  }

  // ─── Save / Load ───────────────────────────────────────────────────────

  /** Serialize account save state. */
  saveAccount(): import('@engine/1-kernel/save/AccountSaveStateSerializer').SaveResult {
    return this.saveSerializer.serialize(this.accountId);
  }

  /** Load account save state from blob. */
  loadAccount(blob: Uint8Array | ArrayBuffer): import('@engine/1-kernel/save/AccountSaveStateSerializer').LoadResult {
    return this.saveSerializer.deserialize(blob);
  }

  /** Get account save state. */
  getAccountState(): AccountSaveState {
    return this.saveSerializer.getAccountState(this.accountId);
  }

  /** Unlock a transmog skin on the account. */
  unlockTransmogSkin(skinId: string, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    return this.saveSerializer.unlockTransmogSkin(this.accountId, skinId, nowMs);
  }

  /** Teardown. */
  destroy(): void {
    this.grid.clear();
    this.equipment.clear();
  }
}
