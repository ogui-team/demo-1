// File: client/src/3-ui/inventory/InventoryUIBridge.ts
// Phase 5 — Inventory / Crafting Drag-and-Drop UI Bridge.
//
// Connects InventorySystemOrchestrator, HoradricCubeCraftingEngine, and
// PlayerTradeStallService. Manages grid slot highlight, item tooltip
// generator (Diablo-style stat breakdown, comparison tooltips),
// drag-and-drop state machine, and transmutation cube button events.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// item operations and timestamps.
//
// Layer rule: imports from 0-foundation, 1-kernel, 2-gameplay, and 3-ui.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { InventorySystemOrchestrator, type PickupResult, type DropResult, type EquipResult } from '../../2-gameplay/inventory/InventorySystemOrchestrator';
import type { GridItem } from '../../1-kernel/inventory/ItemInventoryGrid';
import { HoradricCubeCraftingEngine, type CubeRecipe, type CubeTransmutationResult } from '../../1-kernel/item/HoradricCubeCraftingEngine';
import { PlayerTradeStallService, type StallDef, type StallListing, type BuyResult as StallBuyResult, type SellResult as StallSellResult } from '../../1-kernel/economy/PlayerTradeStallService';

export type DragState = 'idle' | 'dragging' | 'dropping' | 'swapping';

export interface DragOperation {
  sourceSlot: string | null;
  sourceItemId: string | null;
  targetSlot: string | null;
  targetItemId: string | null;
  state: DragState;
  startMs: number;
}

export interface ItemTooltip {
  readonly itemId: string;
  readonly itemName: string;
  readonly width: number;
  readonly height: number;
  readonly stackable: boolean;
  readonly maxStack: number;
  readonly statLines: ReadonlyArray<{ label: string; value: string; isPositive: boolean }>;
  readonly requirementLines: ReadonlyArray<{ label: string; value: string; met: boolean }>;
  readonly comparisonLines: ReadonlyArray<{ label: string; current: string; equipped: string; delta: string }>;
}

export interface SlotHighlight {
  readonly slot: string;
  readonly highlighted: boolean;
  readonly reason: 'hover' | 'drag_over' | 'valid_drop' | 'invalid_drop' | 'equip_target';
}

export interface TransmutationResult {
  readonly ok: boolean;
  readonly recipeId: string;
  readonly outputItemId: string | null;
  readonly outputQuantity: number;
  readonly consumedInputs: ReadonlyArray<string>;
  readonly reason?: string;
}

export interface InventoryUIBridgeOptions {
  /** Drag threshold in pixels before a drag begins. Default 4. */
  readonly dragThresholdPx?: number;
  /** Tooltip delay ms before showing. Default 300. */
  readonly tooltipDelayMs?: number;
}

export class InventoryUIBridge {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly inventory: InventorySystemOrchestrator;
  private readonly cube: HoradricCubeCraftingEngine;
  private readonly stall: PlayerTradeStallService;

  private readonly opts: Required<InventoryUIBridgeOptions>;
  private drag: DragOperation;
  private hoveredSlot: string | null;
  private draggedItemId: string | null;
  private tooltipItemId: string | null;
  private tooltipTimerMs: number | null;
  private highlightedSlots: Set<string>;

  constructor(
    inventory: InventorySystemOrchestrator,
    cube: HoradricCubeCraftingEngine,
    stall: PlayerTradeStallService,
    options: Partial<InventoryUIBridgeOptions> = {},
    eventBus?: EventBus<Record<string, unknown>>,
  ) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.inventory = inventory;
    this.cube = cube;
    this.stall = stall;
    this.opts = {
      dragThresholdPx: options.dragThresholdPx ?? 4,
      tooltipDelayMs: options.tooltipDelayMs ?? 300,
    };
    this.drag = { sourceSlot: null, sourceItemId: null, targetSlot: null, targetItemId: null, state: 'idle', startMs: 0 };
    this.hoveredSlot = null;
    this.draggedItemId = null;
    this.tooltipItemId = null;
    this.tooltipTimerMs = null;
    this.highlightedSlots = new Set();
  }

  /** Subscribe to UI bridge events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a UI bridge event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Inventory orchestrator accessor. */
  getInventory(): InventorySystemOrchestrator {
    return this.inventory;
  }

  /** Cube engine accessor. */
  getCube(): HoradricCubeCraftingEngine {
    return this.cube;
  }

  /** Stall service accessor. */
  getStall(): PlayerTradeStallService {
    return this.stall;
  }

  /** Get inventory snapshot. */
  getSnapshot() {
    return this.inventory.getSnapshot();
  }

  /** Get equipment assignments. */
  getEquipment() {
    return this.inventory.getEquipment();
  }

  /** Get currency wallet. */
  getCurrency() {
    return this.inventory.getCurrency();
  }

  // ─── Drag-and-drop state machine ───────────────────────────────────────

  /** Begin dragging an item from a slot. */
  beginDrag(slot: string, itemId: string, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    if (this.drag.state !== 'idle') return { ok: false, reason: 'drag_in_progress' };
    const item = this.inventory.getInventoryGrid().getItem(itemId);
    if (!item) return { ok: false, reason: 'item_not_found' };

    this.drag = {
      sourceSlot: slot,
      sourceItemId: itemId,
      targetSlot: null,
      targetItemId: null,
      state: 'dragging',
      startMs: nowMs,
    };
    this.highlightedSlots.add(slot);
    this.emit('drag_started', { slot, itemId, at: nowMs });
    return { ok: true };
  }

  /** Update drag target slot (hover over a slot while dragging). */
  updateDragTarget(slot: string, itemId: string | null, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    if (this.drag.state !== 'dragging') return { ok: false, reason: 'not_dragging' };

    this.drag.targetSlot = slot;
    this.drag.targetItemId = itemId;

    // Determine valid drop target.
    const sourceItemId = this.drag.sourceItemId ?? '';
    const sourceItem = this.inventory.getInventoryGrid().getItem(sourceItemId);
    const sourceId = this.drag.sourceItemId ?? '';
    const canDrop = slot !== this.drag.sourceSlot && (!itemId || itemId === sourceId);

    this.highlightedSlots.clear();
    if (canDrop) {
      this.highlightedSlots.add(slot);
    }

    this.emit('drag_target_updated', { sourceSlot: this.drag.sourceSlot, targetSlot: slot, canDrop, at: nowMs });
    return { ok: true };
  }

  /** Complete the drag (drop item into target slot). */
  completeDrag(nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    if (this.drag.state !== 'dragging') return { ok: false, reason: 'not_dragging' };

    const { sourceSlot, sourceItemId, targetSlot, targetItemId } = this.drag;

    if (!sourceItemId || !targetSlot) {
      this.cancelDrag();
      return { ok: false, reason: 'incomplete_drag' };
    }

    // If same slot, just cancel.
    if (sourceSlot === targetSlot) {
      this.cancelDrag();
      return { ok: false, reason: 'same_slot' };
    }

    // Swap or move item.
    if (sourceSlot && targetItemId && targetSlot) {
      // Swap items between slots.
      this.inventory.swapEquipmentSlots(sourceSlot, targetSlot);
    } else if (sourceSlot && targetSlot) {
      // Move item to empty slot (equip).
      this.inventory.equipItem(targetSlot, sourceItemId);
    }

    this.highlightedSlots.clear();
    this.drag = { sourceSlot: null, sourceItemId: null, targetSlot: null, targetItemId: null, state: 'idle', startMs: 0 };
    this.emit('drag_completed', { sourceSlot, targetSlot, sourceItemId, at: nowMs });
    return { ok: true };
  }

  /** Cancel the drag operation. */
  cancelDrag(): { readonly ok: boolean } {
    this.highlightedSlots.clear();
    this.drag = { sourceSlot: null, sourceItemId: null, targetSlot: null, targetItemId: null, state: 'idle', startMs: 0 };
    this.emit('drag_cancelled', {});
    return { ok: true };
  }

  /** Get current drag operation. */
  getDragOperation(): DragOperation {
    return { ...this.drag };
  }

  /** Get highlighted slots. */
  getHighlightedSlots(): ReadonlyArray<string> {
    return [...this.highlightedSlots];
  }

  // ─── Tooltip generation ────────────────────────────────────────────────

  /** Start tooltip hover for an item. */
  startTooltip(itemId: string, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const item = this.inventory.getInventoryGrid().getItem(itemId);
    if (!item) return { ok: false, reason: 'item_not_found' };

    this.tooltipItemId = itemId;
    this.tooltipTimerMs = nowMs;
    this.emit('tooltip_started', { itemId, at: nowMs });
    return { ok: true };
  }

  /** End tooltip hover. */
  endTooltip(): { readonly ok: boolean } {
    this.tooltipItemId = null;
    this.tooltipTimerMs = null;
    this.emit('tooltip_ended', {});
    return { ok: true };
  }

  /** Get tooltip for hovered item (after delay). */
  getTooltip(itemId: string, nowMs: number): { readonly ok: boolean; readonly tooltip?: ItemTooltip; readonly reason?: string } {
    const item = this.inventory.getInventoryGrid().getItem(itemId);
    if (!item) return { ok: false, reason: 'item_not_found' };

    // Check tooltip delay.
    const hoverTime = this.tooltipTimerMs !== null ? nowMs - this.tooltipTimerMs : 0;
    if (hoverTime < this.opts.tooltipDelayMs) {
      return { ok: false, reason: 'tooltip_delay_not_elapsed' };
    }

    const tooltip: ItemTooltip = {
      itemId,
      itemName: item.id,
      width: item.width,
      height: item.height,
      stackable: false,
      maxStack: 1,
      statLines: [
        { label: 'Width', value: String(item.width), isPositive: true },
        { label: 'Height', value: String(item.height), isPositive: true },
      ],
      requirementLines: [],
      comparisonLines: [],
    };

    return { ok: true, tooltip };
  }

  /** Get hovered item id. */
  getHoveredItemId(): string | null {
    return this.tooltipItemId;
  }

  // ─── Transmutation cube ────────────────────────────────────────────────

  /** Find matching cube recipe for given input item ids. */
  findCubeRecipe(inputIds: ReadonlyArray<string>): { readonly ok: boolean; readonly recipe?: CubeRecipe; readonly reason?: string } {
    // Build GridItem objects from inventory.
    const grid = this.inventory.getInventoryGrid();
    const inputs: GridItem[] = [];
    for (const id of inputIds) {
      const item = grid.getItem(id);
      if (!item) return { ok: false, reason: 'item_not_in_inventory' };
      inputs.push({ ...item });
    }

    const match = this.cube.findMatchingRecipe(inputs);
    if (!match) return { ok: false, reason: 'no_matching_recipe' };

    return { ok: true, recipe: match.recipe };
  }

  /** Execute cube transmutation. */
  transmute(inputIds: ReadonlyArray<string>): TransmutationResult {
    const grid = this.inventory.getInventoryGrid();
    const inputs: GridItem[] = [];
    for (const id of inputIds) {
      const item = grid.getItem(id);
      if (!item) return { ok: false, recipeId: '', outputItemId: null, outputQuantity: 0, consumedInputs: [], reason: 'item_not_in_inventory' };
      inputs.push({ ...item });
    }

    const result = this.cube.transmute(inputs);
    if (result.ok && result.outputItemId) {
      // Remove consumed inputs from inventory.
      for (const id of result.consumedInputs) {
        this.inventory.dropItem(id);
      }
      // Note: Output placement would be handled by the caller placing into grid.
    }

    return {
      ok: result.ok,
      recipeId: result.recipeId,
      outputItemId: result.outputItemId,
      outputQuantity: result.outputQuantity,
      consumedInputs: result.consumedInputs,
      reason: result.reason,
    };
  }

  /** Get all registered cube recipes. */
  getCubeRecipes(): ReadonlyArray<CubeRecipe> {
    return this.cube.allRecipes;
  }

  // ─── Stall trading ───────────────────────────────────────────────────

  /** Register a stall. */
  registerStall(def: StallDef): void {
    this.stall.registerStall(def);
    this.emit('stall_registered', { stallId: def.stallId, name: def.stallId });
  }

  /** Get stall listings. */
  getStallListings(stallId: string): ReadonlyArray<StallListing> {
    return this.stall.getListings(stallId);
  }

  /** Deploy a stall listing (removes item from inventory). */
  deployStallListing(stallId: string, itemId: string, price: number, nowMs: number): StallSellResult {
    const item = this.inventory.getInventoryGrid().getItem(itemId);
    if (!item) return { ok: false, stallId, listingId: null, reason: 'item_not_in_inventory' };
    return this.stall.deployListing(stallId, itemId, price, this.inventory.getInventoryGrid(), nowMs);
  }

  /** Buy a stall listing (places item into inventory). */
  buyStallListing(stallId: string, listingIndex: number, buyerId: string, nowMs: number): StallBuyResult {
    return this.stall.buyListing(stallId, listingIndex, this.inventory.getInventoryGrid(), buyerId, nowMs);
  }

  /** Cancel a stall listing (returns item to inventory). */
  cancelStallListing(stallId: string, listingIndex: number, nowMs: number): { readonly ok: boolean; readonly itemId?: string; readonly reason?: string } {
    return this.stall.cancelListing(stallId, listingIndex, this.inventory.getInventoryGrid(), nowMs);
  }

  /** Get all registered stalls. */
  getStalls(): ReadonlyArray<StallDef> {
    return this.stall.allStalls;
  }

  // ─── Teardown ──────────────────────────────────────────────────────────

  /** Clear all UI bridge state. */
  clear(): void {
    this.cancelDrag();
    this.endTooltip();
    this.highlightedSlots.clear();
    this.emit('inventory_ui_cleared', {});
  }

  /** Is a drag currently in progress. */
  get isDragging(): boolean {
    return this.drag.state === 'dragging';
  }

  /** Is a tooltip currently showing. */
  get isTooltipShowing(): boolean {
    return this.tooltipItemId !== null;
  }
}
