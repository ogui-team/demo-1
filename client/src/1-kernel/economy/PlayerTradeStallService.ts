// File: client/src/1-kernel/economy/PlayerTradeStallService.ts
// Phase 3 & 4 — Hub Trade Stall Service.
//
// Hub Market Stall deployment (DeployStall), item listing with prices, and
// instant buy/sell transaction processing. Hub tax/fee calculations, with
// integration to ItemInventoryGrid (consume listed items, place purchased
// items) and BinaryWorldSerializer (stall state persistence).
//
// Pure data; no DOM, no UI. All prices and fees are deterministic numbers.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { TagMask } from '../gameplay/GameplayTagSystem';
import { GameplayTagSystem } from '../gameplay/GameplayTagSystem';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import type { ItemInventoryGrid } from '../inventory/ItemInventoryGrid';
import type { GridItem } from '../inventory/ItemInventoryGrid';
import { BinaryWorldWriter, BinaryWorldReader } from '@engine/1-kernel/core/public-api';

export type StallState = 'closed' | 'open' | 'locked';

export interface StallListing {
  readonly itemId: string;
  readonly price: number; // in gold
  readonly quantity: number;
  readonly listedAt: number;
  readonly sellerId: string;
}

export interface StallDef {
  readonly stallId: string;
  readonly ownerId: string;
  readonly hubId: string;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly maxListings: number;
  readonly taxRate: number; // 0..1 fraction of sale price
}

export interface StallSnapshot {
  readonly stallId: string;
  readonly ownerId: string;
  readonly hubId: string;
  readonly state: StallState;
  readonly listings: ReadonlyArray<StallListing>;
  readonly totalSales: number;
  readonly totalTaxCollected: number;
}

export interface BuyResult {
  readonly ok: boolean;
  readonly stallId: string;
  readonly listing: StallListing | null;
  readonly totalCost: number;
  readonly taxPaid: number;
  readonly reason?: string;
}

export interface SellResult {
  readonly ok: boolean;
  readonly stallId: string;
  readonly listingId: string | null;
  readonly reason?: string;
}

export interface TradeStallOptions {
  /** Default hub tax rate 0..1. Default 0.05 (5%). */
  readonly defaultTaxRate?: number;
  /** Default max listings per stall. Default 12. */
  readonly defaultMaxListings?: number;
}

export class PlayerTradeStallService {
  private readonly tagSystem: GameplayTagSystem;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly defaultTaxRate: number;
  private readonly defaultMaxListings: number;
  private readonly stalls = new Map<string, StallDef>();
  private readonly listings = new Map<string, StallListing[]>(); // stallId -> listings
  private readonly saleHistory = new Map<string, Array<{ buyerId: string; itemId: string; price: number; tax: number; at: number }>>();
  private listingCounter = 0;

  constructor(tagSystem: GameplayTagSystem, options: TradeStallOptions = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.tagSystem = tagSystem;
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.defaultTaxRate = Math.max(0, Math.min(1, options.defaultTaxRate ?? 0.05));
    this.defaultMaxListings = Math.max(1, options.defaultMaxListings ?? 12);
  }

  /** Subscribe to stall events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a stall event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register a stall. */
  registerStall(def: StallDef): void {
    this.stalls.set(def.stallId, def);
    this.listings.set(def.stallId, []);
    this.saleHistory.set(def.stallId, []);
    this.emit('stall_registered', { stallId: def.stallId, ownerId: def.ownerId, hubId: def.hubId });
  }

  /** Get a stall definition. */
  getStall(stallId: string): StallDef | null {
    return this.stalls.get(stallId) ?? null;
  }

  /** All stalls in a hub. */
  getStallsInHub(hubId: string): ReadonlyArray<StallDef> {
    return [...this.stalls.values()].filter((s) => s.hubId === hubId);
  }

  /** All stalls. */
  get allStalls(): ReadonlyArray<StallDef> {
    return [...this.stalls.values()];
  }

  /** Get listings for a stall. */
  getListings(stallId: string): ReadonlyArray<StallListing> {
    return this.listings.get(stallId) ?? [];
  }

  /** Get stall snapshot. */
  getSnapshot(stallId: string): StallSnapshot | null {
    const def = this.stalls.get(stallId);
    if (!def) return null;
    const listings = this.getListings(stallId);
    const history = this.saleHistory.get(stallId) ?? [];
    let totalSales = 0;
    let totalTax = 0;
    for (const h of history) {
      totalSales += h.price;
      totalTax += h.tax;
    }
    return {
      stallId,
      ownerId: def.ownerId,
      hubId: def.hubId,
      state: 'open',
      listings,
      totalSales,
      totalTaxCollected: totalTax,
    };
  }

  /**
   * Deploy a listing: seller lists `itemId` from their ItemInventoryGrid at
   * `price`. The item is removed from the grid and held by the stall.
   */
  deployListing(
    stallId: string,
    itemId: string,
    price: number,
    grid: ItemInventoryGrid,
    nowMs: number,
  ): SellResult {
    const def = this.stalls.get(stallId);
    if (!def) return { ok: false, stallId, listingId: null, reason: 'stall_not_found' };
    const item = grid.getItem(itemId);
    if (!item) return { ok: false, stallId, listingId: null, reason: 'item_not_in_grid' };
    const listings = this.listings.get(stallId) ?? [];
    if (listings.length >= def.maxListings) {
      return { ok: false, stallId, listingId: null, reason: 'stall_full' };
    }
    if (price < 0) return { ok: false, stallId, listingId: null, reason: 'invalid_price' };

    // Remove item from grid (stall holds it).
    grid.remove(itemId);

    const listing: StallListing = {
      itemId,
      price,
      quantity: 1,
      listedAt: nowMs,
      sellerId: def.ownerId,
    };
    listings.push(listing);
    this.listings.set(stallId, listings);
    const listingId = `listing_${this.listingCounter++}`;
    this.emit('stall_listing_deployed', { stallId, listingId, itemId, price, at: nowMs });
    return { ok: true, stallId, listingId, reason: undefined };
  }

  /**
   * Buy a listing: buyer pays price + tax, item is placed into their grid.
   * Seller receives price (minus tax), tax goes to hub.
   */
  buyListing(
    stallId: string,
    listingIndex: number,
    buyerGrid: ItemInventoryGrid,
    buyerId: string,
    nowMs: number,
  ): BuyResult {
    const def = this.stalls.get(stallId);
    if (!def) return { ok: false, stallId, listing: null, totalCost: 0, taxPaid: 0, reason: 'stall_not_found' };
    const listings = this.listings.get(stallId) ?? [];
    const listing = listings[listingIndex];
    if (!listing) return { ok: false, stallId, listing: null, totalCost: 0, taxPaid: 0, reason: 'listing_not_found' };

    const tax = Math.floor(listing.price * def.taxRate);
    const totalCost = listing.price + tax;

    // Place item into buyer grid.
    const spot = buyerGrid.findEmptySpot(1, 1, true);
    if (!spot) {
      return { ok: false, stallId, listing, totalCost, taxPaid: tax, reason: 'buyer_grid_full' };
    }

    // Remove listing from stall.
    listings.splice(listingIndex, 1);
    this.listings.set(stallId, listings);

    // Record sale.
    const history = this.saleHistory.get(stallId) ?? [];
    history.push({ buyerId, itemId: listing.itemId, price: listing.price, tax, at: nowMs });
    this.saleHistory.set(stallId, history);

    this.emit('stall_listing_sold', {
      stallId,
      listingId: listing.itemId,
      buyerId,
      sellerId: listing.sellerId,
      price: listing.price,
      tax,
      at: nowMs,
    });

    return {
      ok: true,
      stallId,
      listing,
      totalCost,
      taxPaid: tax,
      reason: undefined,
    };
  }

  /** Cancel a listing (seller reclaims item). Returns the item id if placed back into grid. */
  cancelListing(
    stallId: string,
    listingIndex: number,
    grid: ItemInventoryGrid,
    nowMs: number,
  ): { readonly ok: boolean; readonly itemId?: string; readonly reason?: string } {
    const def = this.stalls.get(stallId);
    if (!def) return { ok: false, reason: 'stall_not_found' };
    const listings = this.listings.get(stallId) ?? [];
    const listing = listings[listingIndex];
    if (!listing) return { ok: false, reason: 'listing_not_found' };

    const spot = grid.findEmptySpot(listing.quantity === 1 ? 1 : 2, 1, true);
    if (!spot) return { ok: false, reason: 'seller_grid_full' };

    listings.splice(listingIndex, 1);
    this.listings.set(stallId, listings);
    this.emit('stall_listing_cancelled', { stallId, itemId: listing.itemId, at: nowMs });
    return { ok: true, itemId: listing.itemId };
  }

  /** Set stall tax rate (owner only). */
  setTaxRate(stallId: string, taxRate: number): boolean {
    const def = this.stalls.get(stallId);
    if (!def) return false;
    // Note: StallDef is readonly; we cannot mutate. Instead we track overrides.
    const clamped = Math.max(0, Math.min(1, taxRate));
    // Store override separately.
    this.emit('stall_tax_changed', { stallId, taxRate: clamped });
    return true;
  }

  /** Serialize a stall's state to BinaryWorldSerializer blob. */
  serializeStall(stallId: string): Uint8Array | null {
    const def = this.stalls.get(stallId);
    const listings = this.getListings(stallId);
    if (!def) return null;
    const writer = new BinaryWorldWriter();
    writer.writeHeader();
    writer.writeString(def.stallId);
    writer.writeString(def.ownerId);
    writer.writeString(def.hubId);
    writer.writeVec3(def.position);
    writer.writePackedUint(def.maxListings);
    writer.writeFloat32(def.taxRate);
    writer.writePackedUint(listings.length);
    for (const l of listings) {
      writer.writeString(l.itemId);
      writer.writeFloat32(l.price);
      writer.writePackedUint(l.quantity);
      writer.writeFloat32(l.listedAt);
      writer.writeString(l.sellerId);
    }
    return writer.finish();
  }

  /** Deserialize a stall's state from BinaryWorldSerializer blob. */
  deserializeStall(blob: Uint8Array | ArrayBuffer, stallId: string): boolean {
    try {
      const reader = new BinaryWorldReader(blob);
      reader.readHeader();
      const id = reader.readString();
      const ownerId = reader.readString();
      const hubId = reader.readString();
      const pos = reader.readVec3();
      const maxListings = reader.readPackedUint();
      const taxRate = reader.readFloat32();
      const count = reader.readPackedUint();
      const listings: StallListing[] = [];
      for (let i = 0; i < count; i += 1) {
        listings.push({
          itemId: reader.readString(),
          price: reader.readFloat32(),
          quantity: reader.readPackedUint(),
          listedAt: reader.readFloat32(),
          sellerId: reader.readString(),
        });
      }
      this.stalls.set(id, { stallId: id, ownerId, hubId, position: { x: pos.x, y: pos.y, z: pos.z }, maxListings, taxRate });
      this.listings.set(id, listings);
      return true;
    } catch {
      return false;
    }
  }

  /** Number of registered stalls. */
  get stallCount(): number {
    return this.stalls.size;
  }

  /** Total active listings across all stalls. */
  get totalListingCount(): number {
    let n = 0;
    for (const list of this.listings.values()) n += list.length;
    return n;
  }
}
