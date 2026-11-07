// File: client/src/1-kernel/vendor/VendorTradingEngine.ts
// Phase 3 & 4 — NPC Vendor Trading Engine.
//
// NPC Vendor system: Buy/Sell pricing with reputation multipliers,
// limited-stock restock timers, buyback buffer.
//
// Pure data; no DOM, no UI, no rendering. All prices are deterministic
// numbers derived from base price, reputation, and vendor markup.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type VendorId = string;
export type ItemInstanceId = string;

export type ReputationTier = 'hated' | 'hostile' | 'unfriendly' | 'neutral' | 'friendly' | 'honored' | 'revered' | 'exalted';

export interface VendorItemDef {
  readonly itemId: string;
  readonly name: string;
  readonly basePrice: number; // in gold
  readonly maxStock: number; // -1 = unlimited
  readonly restockSeconds: number;
  readonly requiredReputation?: ReputationTier;
  readonly requiredLevel?: number;
}

export interface VendorStockEntry {
  readonly itemId: string;
  readonly price: number; // current sell price (base * markup * repMult)
  stock: number; // remaining (-1 = unlimited)
  restockAt: number; // ms when stock refills
  maxStock: number; // max stock when restocked
}

export interface BuybackEntry {
  readonly itemId: string;
  readonly name: string;
  readonly sellPrice: number; // price player sold it for
  readonly repurchasePrice: number; // price to buy it back
  readonly addedAt: number;
  readonly expiresAt: number; // ms when buyback expires
}

export interface VendorDef {
  readonly id: VendorId;
  readonly name: string;
  readonly hubId: string;
  readonly markup: number; // 1.0 = base price, 1.2 = +20%
  readonly reputation: ReputationTier;
  readonly buybackDurationSeconds: number;
  readonly restockSeconds: number; // seconds between restock cycles
}

export interface VendorSnapshot {
  readonly vendorId: string;
  readonly name: string;
  readonly hubId: string;
  readonly reputation: ReputationTier;
  readonly reputationMultiplier: number;
  readonly stock: ReadonlyArray<VendorStockEntry>;
  readonly buyback: ReadonlyArray<BuybackEntry>;
}

export interface BuyResult {
  readonly ok: boolean;
  readonly vendorId: string;
  readonly itemId: string;
  readonly totalCost: number;
  readonly reason?: string;
}

export interface SellResult {
  readonly ok: boolean;
  readonly vendorId: string;
  readonly itemId: string;
  readonly payout: number;
  readonly reason?: string;
}

export interface VendorTradingOptions {
  /** Reputation multiplier per tier. */
  readonly reputationMultipliers?: Partial<Record<ReputationTier, number>>;
  /** Default buyback duration seconds. Default 120 (2 minutes). */
  readonly defaultBuybackDurationSeconds?: number;
}

const DEFAULT_OPTIONS: Required<VendorTradingOptions> = {
  reputationMultipliers: {
    hated: 2.0,
    hostile: 1.75,
    unfriendly: 1.5,
    neutral: 1.25,
    friendly: 1.0,
    honored: 0.9,
    revered: 0.8,
    exalted: 0.7,
  },
  defaultBuybackDurationSeconds: 120,
};

/**
 * VendorTradingEngine — NPC vendor buy/sell with reputation pricing,
 * limited-stock restock timers, and buyback buffer.
 *
 * Pure data; deterministic given reputation + stock state. No Math.random.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */
export class VendorTradingEngine {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<VendorTradingOptions>;
  private readonly vendors = new Map<VendorId, VendorDef>();
  private readonly stock = new Map<VendorId, Map<string, VendorStockEntry>>(); // vendorId -> itemId -> entry
  private readonly buyback = new Map<string, BuybackEntry[]>(); // vendorId -> entries
  private readonly restockTimers = new Map<string, number>(); // "vendorId:itemId" -> lastRestockAt

  constructor(options: Partial<VendorTradingOptions> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = { ...DEFAULT_OPTIONS, ...options };
  }

  /** Subscribe to vendor events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a vendor event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register a vendor. */
  registerVendor(def: VendorDef): void {
    this.vendors.set(def.id, def);
    this.stock.set(def.id, new Map());
    this.buyback.set(def.id, []);
    this.emit('vendor_registered', { vendorId: def.id, name: def.name, hubId: def.hubId });
  }

  /** Get a vendor definition. */
  getVendor(vendorId: string): VendorDef | null {
    return this.vendors.get(vendorId) ?? null;
  }

  /** All vendors. */
  get allVendors(): ReadonlyArray<VendorDef> {
    return [...this.vendors.values()];
  }

  /** Vendors in a hub. */
  getVendorsInHub(hubId: string): ReadonlyArray<VendorDef> {
    return [...this.vendors.values()].filter((v) => v.hubId === hubId);
  }

  /** Stock snapshot for a vendor. */
  getVendorSnapshot(vendorId: string, nowMs: number): VendorSnapshot | null {
    const def = this.vendors.get(vendorId);
    if (!def) return null;
    const entries = this.getStockEntries(vendorId, nowMs);
    const buyback = this.getBuybackEntries(vendorId, nowMs);
    return {
      vendorId,
      name: def.name,
      hubId: def.hubId,
      reputation: def.reputation,
      reputationMultiplier: this.reputationMultiplier(def.reputation),
      stock: entries,
      buyback,
    };
  }

  /** Reputation multiplier for a tier. */
  reputationMultiplier(tier: ReputationTier): number {
    return this.opts.reputationMultipliers[tier] ?? 1.0;
  }

  /**
   * Buy an item from a vendor. Deducts stock, applies restock timer.
   * Caller verifies player gold separately.
   */
  buyItem(
    vendorId: string,
    itemId: string,
    quantity: number,
    nowMs: number,
  ): BuyResult {
    const def = this.vendors.get(vendorId);
    if (!def) return { ok: false, vendorId, itemId, totalCost: 0, reason: 'vendor_not_found' };
    const entry = this.getStockEntry(vendorId, itemId, nowMs);
    if (!entry) return { ok: false, vendorId, itemId, totalCost: 0, reason: 'item_not_stocked' };
    if (entry.stock !== -1 && entry.stock < quantity) {
      return { ok: false, vendorId, itemId, totalCost: 0, reason: 'insufficient_stock' };
    }

    const unitPrice = entry.price;
    const totalCost = unitPrice * quantity;

    // Deduct stock.
    if (entry.stock !== -1) {
      const newStock = entry.stock - quantity;
      const restockAt = nowMs + def.restockSeconds * 1000;
      this.stock.get(vendorId)!.set(itemId, { ...entry, stock: newStock, restockAt });
    }

    this.emit('vendor_item_bought', { vendorId, itemId, quantity, totalCost, at: nowMs });
    return { ok: true, vendorId, itemId, totalCost };
  }

  /**
   * Sell an item to a vendor. Adds to buyback buffer.
   * Sell price = basePrice * 0.5 (vendor buy rate) — caller may override.
   */
  sellItem(
    vendorId: string,
    itemId: string,
    itemName: string,
    basePrice: number,
    quantity: number,
    nowMs: number,
  ): SellResult {
    const def = this.vendors.get(vendorId);
    if (!def) return { ok: false, vendorId, itemId, payout: 0, reason: 'vendor_not_found' };

    // Vendor buys at ~50% of base price, unaffected by reputation.
    const unitPayout = Math.floor(basePrice * 0.5);
    const payout = unitPayout * quantity;

    // Add to buyback buffer.
    const buybackEntries = this.buyback.get(vendorId) ?? [];
    const expiresAt = nowMs + (def.buybackDurationSeconds ?? this.opts.defaultBuybackDurationSeconds) * 1000;
    for (let i = 0; i < quantity; i += 1) {
      buybackEntries.push({
        itemId,
        name: itemName,
        sellPrice: unitPayout,
        repurchasePrice: Math.floor(unitPayout * 1.2), // 20% markup to repurchase
        addedAt: nowMs,
        expiresAt,
      });
    }
    this.buyback.set(vendorId, buybackEntries);

    this.emit('vendor_item_sold', { vendorId, itemId, itemName, quantity, payout, at: nowMs });
    return { ok: true, vendorId, itemId, payout };
  }

  /** Repurchase an item from the buyback buffer. */
  repurchaseFromBuyback(
    vendorId: string,
    buybackIndex: number,
    nowMs: number,
  ): { readonly ok: boolean; readonly vendorId: string; readonly itemId: string; readonly cost: number; readonly reason?: string } {
    const def = this.vendors.get(vendorId);
    if (!def) return { ok: false, vendorId, itemId: '', cost: 0, reason: 'vendor_not_found' };
    const entries = this.buyback.get(vendorId) ?? [];
    const entry = entries[buybackIndex];
    if (!entry) return { ok: false, vendorId, itemId: '', cost: 0, reason: 'buyback_entry_not_found' };
    if (nowMs > entry.expiresAt) {
      // Expired — remove.
      entries.splice(buybackIndex, 1);
      this.buyback.set(vendorId, entries);
      return { ok: false, vendorId, itemId: '', cost: 0, reason: 'buyback_expired' };
    }

    entries.splice(buybackIndex, 1);
    this.buyback.set(vendorId, entries);
    this.emit('vendor_item_repurchased', { vendorId, itemId: entry.itemId, cost: entry.repurchasePrice, at: nowMs });
    return { ok: true, vendorId, itemId: entry.itemId, cost: entry.repurchasePrice };
  }

  /** Restock vendor stock. Call periodically (e.g. each game hour). */
  restock(vendorId: string, nowMs: number): ReadonlyArray<{ readonly itemId: string; readonly restockedTo: number }> {
    const def = this.vendors.get(vendorId);
    if (!def) return [];
    const entries = this.stock.get(vendorId) ?? [];
    const restocked: Array<{ itemId: string; restockedTo: number }> = [];

    for (const [itemId, entry] of entries) {
      if (entry.stock === -1) continue; // unlimited
      const lastRestock = this.restockTimers.get(`${vendorId}:${itemId}`) ?? 0;
      if (nowMs - lastRestock < entry.restockAt - nowMs + (nowMs - lastRestock)) {
        // Not yet due — compute next restock.
        continue;
      }
      // Restock to max.
      this.stock.get(vendorId)!.set(itemId, { ...entry, stock: entry.stock >= 0 ? entry.maxStock ?? entry.stock : entry.stock, restockAt: nowMs + def.restockSeconds * 1000 });
      this.restockTimers.set(`${vendorId}:${itemId}`, nowMs);
      restocked.push({ itemId, restockedTo: entry.maxStock ?? entry.stock });
    }
    return restocked;
  }

  /** Set stock for a vendor item (called by world event / quest). */
  setStock(vendorId: string, itemId: string, stock: number, nowMs: number): boolean {
    const def = this.vendors.get(vendorId);
    if (!def) return false;
    const entry = this.getStockEntry(vendorId, itemId, nowMs);
    if (!entry) return false;
    this.stock.get(vendorId)!.set(itemId, { ...entry, stock, restockAt: nowMs + def.restockSeconds * 1000 });
    this.restockTimers.set(`${vendorId}:${itemId}`, nowMs);
    return true;
  }

  /** Clear expired buyback entries. */
  clearExpiredBuyback(vendorId: string, nowMs: number): number {
    const entries = this.buyback.get(vendorId) ?? [];
    const before = entries.length;
    const valid = entries.filter((e) => nowMs <= e.expiresAt);
    this.buyback.set(vendorId, valid);
    return before - valid.length;
  }

  /** Number of registered vendors. */
  get vendorCount(): number {
    return this.vendors.size;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private getStockEntries(vendorId: string, nowMs: number): VendorStockEntry[] {
    const entries = this.stock.get(vendorId) ?? [];
    return [...entries.values()].map((e) => ({ ...e }));
  }

  private getStockEntry(vendorId: string, itemId: string, nowMs: number): VendorStockEntry | null {
    const entries = this.stock.get(vendorId);
    if (!entries) return null;
    return entries.get(itemId) ?? null;
  }

  private getBuybackEntries(vendorId: string, nowMs: number): BuybackEntry[] {
    const entries = this.buyback.get(vendorId) ?? [];
    return entries.filter((e) => nowMs <= e.expiresAt);
  }

  private meetsReputation(current: ReputationTier, required: ReputationTier): boolean {
    const order: ReputationTier[] = ['hated', 'hostile', 'unfriendly', 'neutral', 'friendly', 'honored', 'revered', 'exalted'];
    return order.indexOf(current) >= order.indexOf(required);
  }
}

/** Build a vendor definition. */
export function makeVendorDef(def: {
  readonly id: VendorId;
  readonly name: string;
  readonly hubId: string;
  readonly markup?: number;
  readonly reputation?: ReputationTier;
  readonly buybackDurationSeconds?: number;
  readonly restockSeconds?: number;
}): VendorDef {
  return {
    id: def.id,
    name: def.name,
    hubId: def.hubId,
    markup: def.markup ?? 1.0,
    reputation: def.reputation ?? 'neutral',
    buybackDurationSeconds: def.buybackDurationSeconds ?? 120,
    restockSeconds: def.restockSeconds ?? 3600,
  };
}

/** Build a vendor item definition. */
export function makeVendorItemDef(def: {
  readonly itemId: string;
  readonly name: string;
  readonly basePrice: number;
  readonly maxStock?: number;
  readonly restockSeconds?: number;
  readonly requiredReputation?: ReputationTier;
  readonly requiredLevel?: number;
}): VendorItemDef {
  return {
    itemId: def.itemId,
    name: def.name,
    basePrice: def.basePrice,
    maxStock: def.maxStock ?? -1,
    restockSeconds: def.restockSeconds ?? 3600,
    requiredReputation: def.requiredReputation,
    requiredLevel: def.requiredLevel,
  };
}
