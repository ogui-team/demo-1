/**
 * VoxelInventory
 * ==============
 * Stack-based inventory: the slice's answer to "what is the player carrying",
 * and the substrate the crafting grid pulls from and pushes into.
 *
 * Engine-free by design. It knows nothing about THREE, the DOM or the engine
 * state — it is a list of stacks with add/remove semantics, which is exactly the
 * piece another world (Aurelia) needs in order to adopt the crafting loop
 * without adopting the slice.
 *
 * Two design choices worth keeping in the port:
 *
 *  - A stack is a VALUE (count, never a reference), so a drop can be duplicated
 *    into a new stack without aliasing the original. Inventory bugs that come
 *    from shared mutable stacks are extremely hard to find later.
 *  - The hotbar is OPTIONAL. `hotbarSize: 0` gives pure storage, which is what
 *    the slice uses: the engine toolbar is the only bar on screen, and this
 *    inventory is the bag behind it. Every method works unchanged either way, so
 *    a world that DOES want a bar only has to pass a number.
 */

import { BLOCK } from './VoxelBlocks';
import {
  ITEM,
  ITEM_DEFS,
  blockDropItem,
  getItemDef,
  itemPlaceBlock,
  miningRuleFor,
  toolSpeed,
  type ItemId,
  type ToolKind,
} from './VoxelItems';

export interface ItemStack {
  itemId: ItemId;
  count: number;
}

export const DEFAULT_STACK_SIZE = 64;

export interface VoxelInventoryOptions {
  /** Main storage rows x columns, excluding the hotbar. */
  rows?: number;
  columns?: number;
  hotbarSize?: number;
}

export function createStack(itemId: ItemId, count = 1): ItemStack {
  return { itemId, count };
}

export function cloneStack(stack: ItemStack | null): ItemStack | null {
  return stack === null ? null : { itemId: stack.itemId, count: stack.count };
}

export function stackSizeFor(itemId: ItemId): number {
  return ITEM_DEFS.get(itemId)?.stackSize ?? DEFAULT_STACK_SIZE;
}

export class VoxelInventory {
  readonly columns: number;
  readonly rows: number;
  readonly hotbarSize: number;
  /** Row-major, hotbar first: indices [0, hotbarSize) are the bar. */
  private readonly slots: Array<ItemStack | null>;

  constructor(options: VoxelInventoryOptions = {}) {
    this.rows = options.rows ?? 3;
    this.columns = options.columns ?? 9;
    this.hotbarSize = options.hotbarSize ?? 9;
    this.slots = new Array<ItemStack | null>(
      this.hotbarSize + this.rows * this.columns,
    ).fill(null);
  }

  get size(): number {
    return this.slots.length;
  }

  getSlot(index: number): ItemStack | null {
    if (index < 0 || index >= this.slots.length) return null;
    return cloneStack(this.slots[index] ?? null);
  }

  setSlot(index: number, stack: ItemStack | null): void {
    if (index < 0 || index >= this.slots.length) return;
    this.slots[index] = stack === null || stack.count <= 0 ? null : { ...stack };
  }

  get hotbar(): ReadonlyArray<ItemStack | null> {
    return this.slots.slice(0, this.hotbarSize);
  }

  getHotbarSlot(index: number): ItemStack | null {
    return index < 0 || index >= this.hotbarSize ? null : this.getSlot(index);
  }

  setHotbarSlot(index: number, stack: ItemStack | null): void {
    if (index < 0 || index >= this.hotbarSize) return;
    this.setSlot(index, stack);
  }

  countItem(itemId: ItemId): number {
    return this.slots.reduce((total, slot) => (slot?.itemId === itemId ? total + slot.count : total), 0);
  }

  isEmpty(): boolean {
    return this.slots.every((slot) => slot === null);
  }

  /** How many slots hold something. */
  get usedSlotCount(): number {
    return this.slots.reduce((count, slot) => (slot === null ? count : count + 1), 0);
  }

  /**
   * Adds items, filling partial stacks before empty ones.
   *
   * `preferredIndex` names a hotbar slot to top up first; it is ignored when the
   * inventory has no hotbar. Returns how many were actually stored so the caller
   * can drop the remainder as a pickup.
   */
  add(itemId: ItemId, count = 1, preferredIndex?: number): number {
    if (count <= 0) return 0;
    const max = stackSizeFor(itemId);
    let remaining = count;

    // `preferredIndex` is only honoured when it actually names a hotbar slot.
    // Checking that first matters: the loop below skipped that index
    // unconditionally, so with hotbarSize 0 an item asked for "slot 3" was
    // silently never put in slot 3.
    const lead = preferredIndex !== undefined
      && preferredIndex >= 0
      && preferredIndex < this.hotbarSize;

    const order: number[] = lead ? [preferredIndex as number] : [];
    for (let i = 0; i < this.slots.length; i++) {
      if (i !== preferredIndex || !lead) order.push(i);
    }

    for (const index of order) {
      if (remaining <= 0) break;
      const slot = this.slots[index];
      if (slot && slot.itemId === itemId && slot.count < max) {
        const room = max - slot.count;
        const moved = Math.min(room, remaining);
        slot.count += moved;
        remaining -= moved;
      }
    }

    for (const index of order) {
      if (remaining <= 0) break;
      if (this.slots[index] === null) {
        const moved = Math.min(max, remaining);
        this.slots[index] = { itemId, count: moved };
        remaining -= moved;
      }
    }

    return count - remaining;
  }

  /** Removes up to `count`; returns how many were actually removed. */
  remove(itemId: ItemId, count = 1): number {
    let remaining = count;
    for (let i = 0; i < this.slots.length && remaining > 0; i++) {
      const slot = this.slots[i];
      if (!slot || slot.itemId !== itemId) continue;
      const taken = Math.min(slot.count, remaining);
      slot.count -= taken;
      remaining -= taken;
      if (slot.count <= 0) this.slots[i] = null;
    }
    return count - remaining;
  }

  /**
   * Consumes one item from a specific slot. Crafting needs this rather than
   * `remove(id)`: the grid cell holds a stack, and the ingredient must come out
   * of THAT slot even when the same item is in four others.
   */
  consumeAt(index: number, count = 1): boolean {
    const slot = this.slots[index];
    if (!slot || slot.count < count) return false;
    slot.count -= count;
    if (slot.count <= 0) this.slots[index] = null;
    return true;
  }

  removeStackAt(index: number, count = 1): ItemStack | null {
    const slot = this.slots[index];
    if (!slot) return null;
    const taken = Math.min(slot.count, count);
    const out = { itemId: slot.itemId, count: taken };
    slot.count -= taken;
    if (slot.count <= 0) this.slots[index] = null;
    return out;
  }

  firstEmptyIndex(): number {
    return this.slots.findIndex((slot) => slot === null);
  }

  /** Swaps two slots. Out-of-range indices are ignored, not thrown on. */
  swap(a: number, b: number): void {
    if (a === b) return;
    if (a < 0 || b < 0 || a >= this.slots.length || b >= this.slots.length) return;
    const tmp = this.slots[a];
    this.slots[a] = this.slots[b];
    this.slots[b] = tmp;
  }

  /**
   * Merges `incoming` into `index` the way a real inventory does: a matching
   * item tops the stack up and the remainder stays on the cursor, a different
   * item replaces the slot and the old stack is returned as the new cursor
   * stack. Nothing is ever destroyed.
   */
  mergeAt(index: number, incoming: ItemStack | null): ItemStack | null {
    if (incoming === null) return null;
    if (index < 0 || index >= this.slots.length) return incoming;
    const slot = this.slots[index];
    if (slot === null) {
      this.setSlot(index, incoming);
      return null;
    }
    if (slot.itemId === incoming.itemId) {
      const max = stackSizeFor(incoming.itemId);
      const moved = Math.min(max - slot.count, incoming.count);
      slot.count += moved;
      const leftover = incoming.count - moved;
      return leftover > 0 ? { itemId: incoming.itemId, count: leftover } : null;
    }
    const displaced = cloneStack(slot);
    this.setSlot(index, incoming);
    return displaced;
  }

  serialize(): { slots: Array<ItemStack | null>; hotbarSize: number } {
    return { slots: this.slots.map(cloneStack), hotbarSize: this.hotbarSize };
  }

  /** Replaces the contents. Slot count must match; extra data is ignored. */
  restore(data: { slots: Array<ItemStack | null> }): void {
    for (let i = 0; i < this.slots.length; i++) {
      const stack = data.slots[i] ?? null;
      this.slots[i] = stack && stack.count > 0 ? { itemId: stack.itemId, count: stack.count } : null;
    }
  }
}

// ─── Block ⇄ item helpers for the runtime ─────────────────────────────────────

export interface DropResult {
  readonly itemId: ItemId;
  readonly count: number;
}

/**
 * What a broken block yields, including the slice's ore stand-ins.
 *
 * There is no ore block and no furnace in the slice, so the mining tiers would
 * be unreachable. Rather than invent a smelting UI, stone drops coal, gravel
 * drops iron, and deep stone (below y=8) rarely drops diamond. That is enough
 * to make the pickaxe progression real and it is one function to delete once a
 * furnace exists.
 */
export function rollBlockDrop(blockId: number, blockY: number, random: () => number): DropResult | null {
  const mirrored = blockDropItem(blockId);
  if (mirrored === null) return null;
  if (blockId === BLOCK.STONE) {
    if (blockY < 8 && random() < 0.05) return { itemId: ITEM.DIAMOND, count: 1 };
    if (random() < 0.22) return { itemId: ITEM.COAL, count: 1 };
  }
  if (blockId === BLOCK.GRAVEL && random() < 0.3) return { itemId: ITEM.IRON_INGOT, count: 1 };
  return { itemId: mirrored, count: 1 };
}

export interface MiningContext {
  /**
   * The tool to mine with, or null for bare hands. The slice has no bar, so the
   * runtime passes the best matching tool from the bag (`bestToolFor`).
   */
  readonly heldItemId: ItemId | null;
  readonly inventory: VoxelInventory;
}

/**
 * Break time for a block in seconds. `Infinity` means "not breakable with what
 * is in hand", and the caller must treat it as such — dividing by it yields 0,
 * which reads as an instant break.
 *
 * Two rules, both from Minecraft and both worth keeping in the port:
 *
 *  - A block that requires a tool is not breakable by the wrong tool or by a tier
 *    that is too low, at any speed. Hand-mining stone with a wooden pickaxe is
 *    not "slow", it is impossible.
 *  - A tool only speeds up the blocks it matches. A sword on dirt is a sword on
 *    dirt, however sharp.
 */
export function breakSecondsFor(blockId: number, context: MiningContext): number {
  const rule = miningRuleFor(blockId);
  if (!Number.isFinite(rule.seconds)) return Number.POSITIVE_INFINITY;

  const def = context.heldItemId === null ? null : getItemDef(context.heldItemId);
  const tool: ToolKind = def?.tool ?? 'none';
  const tier = def?.tier ?? 0;

  if (rule.requiredTool !== 'none' && (tool !== rule.requiredTool || tier < rule.requiredTier)) {
    return Number.POSITIVE_INFINITY;
  }

  if (rule.requiredTool === 'none' || tool !== rule.requiredTool || context.heldItemId === null) {
    return rule.seconds;
  }
  return rule.seconds / toolSpeed(context.heldItemId);
}

/** The block a held item places, or null when the player is holding a tool. */
export function heldPlaceBlock(heldItemId: ItemId | null): number | null {
  if (heldItemId === null) return null;
  return itemPlaceBlock(heldItemId);
}
