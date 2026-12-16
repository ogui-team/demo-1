/**
 * AuctionHouseService — player marketplace over the accounts DB (E3).
 *
 * Atomicity contract, in order:
 *   list:  validate ownership → remove the item → insert the listing
 *          (insert failure returns the item; nothing is ever in neither place)
 *   buy:   markSoldIfActive (THE lock — one statement, one winner) → spend
 *          the buyer's gold → grant the item → credit the seller minus the
 *          8% house fee. Every failure after the lock rolls the sale back to
 *          'active' and refunds, so a refused buy never burns gold or items.
 *
 * Seller proceeds are credited straight into the seller's persistent
 * inventory (the gold item), online or offline — that credit IS the offline
 * claim: it survives restart because the inventory persists it, and the
 * claim action simply reports the resulting balance.
 *
 * All ports are synchronous (better-sqlite3 + the in-memory inventory
 * manager), so no interleaving can split a buy between check and lock.
 */

import { CATALOG_MAP } from '@shared/contracts';
import type { DatabaseWriteResult, MarketplaceListingRow } from '../db/SQLiteAccountDatabase';

export const AUCTION_HOUSE_FEE_RATE = 0.08;
export const AUCTION_MAX_PRICE_GOLD = 10_000_000;
export const AUCTION_LISTING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuctionHousePorts {
  createListing: (listing: {
    listingId: string;
    sellerAccountId: string;
    sellerCharacterId: string | null;
    itemId: string;
    itemType: string;
    priceMinor: number;
    currency: string;
    quantity: number;
    expiresAt: number;
    itemMetadata?: string | null;
  }) => DatabaseWriteResult;
  getListing: (listingId: string) => MarketplaceListingRow | null;
  markSoldIfActive: (listingId: string) => boolean;
  markCancelledIfActive: (listingId: string) => boolean;
  updateListingStatus: (listingId: string, status: 'active' | 'sold' | 'cancelled' | 'expired') => boolean;
  countItem: (accountId: string, itemId: string) => number;
  removeItem: (accountId: string, itemId: string, count: number) => boolean;
  giveItem: (accountId: string, itemId: string, count: number) => boolean;
  getGold: (accountId: string) => number;
  spendGold: (accountId: string, amount: number) => boolean;
  creditGold: (accountId: string, amount: number) => boolean;
  now: () => number;
  newListingId: () => string;
}

export type AuctionRejection =
  | 'unknown-item'
  | 'invalid-price'
  | 'invalid-quantity'
  | 'not-owned'
  | 'listing-not-found'
  | 'already-sold'
  | 'expired'
  | 'own-listing'
  | 'insufficient-gold'
  | 'inventory-full'
  | 'listing-failed';

export interface AuctionResult {
  readonly ok: boolean;
  readonly reason?: AuctionRejection;
  readonly listingId?: string;
  readonly priceGold?: number;
  readonly sellerProceeds?: number;
}

export interface ListItemInput {
  readonly sellerAccountId: string;
  readonly sellerCharacterId?: string | null;
  readonly itemId: string;
  readonly quantity: number;
  readonly priceGold: number;
  /** Per-instance metadata (tomeState, weaponAppearance, weaponHistory…). */
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

export class AuctionHouseService {
  constructor(private readonly ports: AuctionHousePorts) {}

  listItem(input: ListItemInput): AuctionResult {
    const definition = CATALOG_MAP.get(input.itemId);
    if (!definition) return { ok: false, reason: 'unknown-item' };
    if (!Number.isSafeInteger(input.priceGold) || input.priceGold <= 0 || input.priceGold > AUCTION_MAX_PRICE_GOLD) {
      return { ok: false, reason: 'invalid-price' };
    }
    if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) {
      return { ok: false, reason: 'invalid-quantity' };
    }
    if (this.ports.countItem(input.sellerAccountId, input.itemId) < input.quantity) {
      return { ok: false, reason: 'not-owned' };
    }
    if (!this.ports.removeItem(input.sellerAccountId, input.itemId, input.quantity)) {
      return { ok: false, reason: 'not-owned' };
    }

    const listingId = this.ports.newListingId();
    const write = this.ports.createListing({
      listingId,
      sellerAccountId: input.sellerAccountId,
      sellerCharacterId: input.sellerCharacterId ?? null,
      itemId: input.itemId,
      itemType: definition.type,
      priceMinor: input.priceGold,
      currency: 'gold',
      quantity: input.quantity,
      expiresAt: this.ports.now() + AUCTION_LISTING_TTL_MS,
      itemMetadata: input.metadata ? JSON.stringify(input.metadata) : null,
    });
    if (write !== 'recorded') {
      this.ports.giveItem(input.sellerAccountId, input.itemId, input.quantity);
      return { ok: false, reason: 'listing-failed' };
    }
    return { ok: true, listingId, priceGold: input.priceGold };
  }

  buyItem(buyerAccountId: string, listingId: string): AuctionResult {
    const listing = this.ports.getListing(listingId);
    if (!listing) return { ok: false, reason: 'listing-not-found' };
    if (listing.sellerAccountId === buyerAccountId) return { ok: false, reason: 'own-listing' };
    if (listing.status !== 'active') return { ok: false, reason: 'already-sold' };
    if (listing.expiresAt <= this.ports.now()) {
      this.ports.updateListingStatus(listingId, 'expired');
      return { ok: false, reason: 'expired' };
    }

    // THE LOCK FIRST: from here exactly one buyer owns this sale.
    if (!this.ports.markSoldIfActive(listingId)) {
      return { ok: false, reason: 'already-sold' };
    }
    const rollback = (reason: AuctionRejection): AuctionResult => {
      this.ports.updateListingStatus(listingId, 'active');
      return { ok: false, reason };
    };

    if (!this.ports.spendGold(buyerAccountId, listing.priceMinor)) {
      return rollback('insufficient-gold');
    }
    if (!this.ports.giveItem(buyerAccountId, listing.itemId, listing.quantity)) {
      this.ports.creditGold(buyerAccountId, listing.priceMinor);
      return rollback('inventory-full');
    }

    const sellerProceeds = Math.floor(listing.priceMinor * (1 - AUCTION_HOUSE_FEE_RATE));
    this.ports.creditGold(listing.sellerAccountId, sellerProceeds);
    return { ok: true, listingId, priceGold: listing.priceMinor, sellerProceeds };
  }

  /** Cancel an active listing: the item returns to the seller. */
  cancelListing(sellerAccountId: string, listingId: string): AuctionResult {
    const listing = this.ports.getListing(listingId);
    if (!listing) return { ok: false, reason: 'listing-not-found' };
    if (listing.sellerAccountId !== sellerAccountId) return { ok: false, reason: 'not-owned' };
    if (listing.status !== 'active') return { ok: false, reason: 'already-sold' };
    if (!this.ports.markCancelledIfActive(listingId)) return { ok: false, reason: 'already-sold' };
    if (!this.ports.giveItem(sellerAccountId, listing.itemId, listing.quantity)) {
      this.ports.updateListingStatus(listingId, 'active');
      return { ok: false, reason: 'inventory-full' };
    }
    return { ok: true, listingId };
  }
}
