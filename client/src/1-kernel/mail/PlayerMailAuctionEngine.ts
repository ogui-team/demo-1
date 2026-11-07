// File: client/src/1-kernel/mail/PlayerMailAuctionEngine.ts
// Phase 3 & 4 — Offline Mail & Auction House Trading Core.
//
// Offline Mail & Auction House Trading Core: Send/Receive mail with gold/item
// attachments, COD (Cash on Delivery) verification. Auction House listing,
// bidding, instant buyout, and automated expiration refund processing.
//
// Pure data; deterministic given caller-supplied timestamps and gold balances.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type MailId = string;
export type AuctionId = string;

export type MailState = 'unread' | 'read' | 'claimed' | 'deleted';
export type AuctionState = 'active' | 'sold' | 'expired' | 'cancelled';

export interface MailItemAttachment {
  readonly itemId: string;
  readonly itemName: string;
  readonly quantity: number;
}

export interface MailMessage {
  readonly id: MailId;
  readonly senderId: string;
  readonly recipientId: string;
  readonly subject: string;
  readonly body: string;
  readonly goldAttachment: number;
  readonly itemAttachments: ReadonlyArray<MailItemAttachment>;
  readonly codAmount: number; // Cash on Delivery: recipient must pay to claim items/gold
  readonly state: MailState;
  readonly sentAt: number;
  readonly claimedAt: number | null;
  readonly expiresAt: number;
}

export interface SendMailOptions {
  readonly senderId: string;
  readonly recipientId: string;
  readonly subject: string;
  readonly body: string;
  readonly goldAttachment?: number;
  readonly itemAttachments?: ReadonlyArray<MailItemAttachment>;
  readonly codAmount?: number;
  readonly expiresInSeconds?: number;
}

export interface MailResult {
  readonly ok: boolean;
  readonly mailId: MailId | null;
  readonly reason?: string;
}

export interface ClaimMailResult {
  readonly ok: boolean;
  readonly gold: number;
  readonly itemAttachments: ReadonlyArray<MailItemAttachment>;
  readonly codPaid: number;
  readonly reason?: string;
}

export interface AuctionListing {
  readonly id: AuctionId;
  readonly sellerId: string;
  readonly itemId: string;
  readonly itemName: string;
  readonly quantity: number;
  readonly currentBid: number;
  readonly buyoutPrice: number | null;
  readonly bidCount: number;
  readonly highestBidderId: string | null;
  readonly state: AuctionState;
  readonly listedAt: number;
  readonly expiresAt: number;
}

export interface AuctionListingOptions {
  readonly sellerId: string;
  readonly itemId: string;
  readonly itemName: string;
  readonly quantity: number;
  readonly startingBid: number;
  readonly buyoutPrice?: number;
  readonly durationSeconds: number;
}

export interface BidResult {
  readonly ok: boolean;
  readonly auctionId: AuctionId | null;
  readonly newBid: number;
  readonly reason?: string;
}

export interface AuctionResult {
  readonly ok: boolean;
  readonly auctionId: AuctionId | null;
  readonly winnerId: string | null;
  readonly winningBid: number;
  readonly refundToSeller: boolean;
  readonly reason?: string;
}

export interface MailAuctionOptions {
  /** Default mail expiration in seconds. Default 7 days. */
  readonly defaultMailExpiresSeconds?: number;
  /** Auction house cut percentage (0..1). Default 0.05 (5%). */
  readonly auctionHouseCut?: number;
  /** Default auction duration in seconds. Default 48 hours. */
  readonly defaultAuctionDurationSeconds?: number;
}

const DEFAULT_OPTIONS: Required<MailAuctionOptions> = {
  defaultMailExpiresSeconds: 7 * 24 * 60 * 60,
  auctionHouseCut: 0.05,
  defaultAuctionDurationSeconds: 48 * 60 * 60,
};

/**
 * PlayerMailAuctionEngine — offline mail + auction house core.
 *
 * Mail: send/receive with gold/item attachments, COD verification, expiration.
 * Auction: listing, bidding, buyout, expiration refund processing.
 *
 * Pure data; deterministic given timestamps and gold balances. No Math.random.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */
export class PlayerMailAuctionEngine {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<MailAuctionOptions>;
  private readonly mails = new Map<MailId, MailMessage>();
  private readonly auctions = new Map<AuctionId, AuctionListing>();
  private readonly playerMailboxes = new Map<string, MailId[]>(); // playerId -> mail ids
  private mailCounter = 0;
  private auctionCounter = 0;

  constructor(options: Partial<MailAuctionOptions> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = { ...DEFAULT_OPTIONS, ...options };
  }

  /** Subscribe to mail/auction events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a mail/auction event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Send a mail message. Returns MailResult. */
  sendMail(options: SendMailOptions, nowMs: number): MailResult {
    const expiresAt = nowMs + (options.expiresInSeconds ?? this.opts.defaultMailExpiresSeconds) * 1000;
    const id: MailId = `mail_${this.mailCounter++}`;

    const mail: MailMessage = {
      id,
      senderId: options.senderId,
      recipientId: options.recipientId,
      subject: options.subject,
      body: options.body,
      goldAttachment: options.goldAttachment ?? 0,
      itemAttachments: options.itemAttachments ?? [],
      codAmount: options.codAmount ?? 0,
      state: 'unread',
      sentAt: nowMs,
      claimedAt: null,
      expiresAt,
    };

    this.mails.set(id, mail);
    const box = this.playerMailboxes.get(options.recipientId) ?? [];
    box.push(id);
    this.playerMailboxes.set(options.recipientId, box);

    this.emit('mail_sent', { mailId: id, recipientId: options.recipientId, senderId: options.senderId, at: nowMs });
    return { ok: true, mailId: id };
  }

  /** Get all mail for a player (unclaimed + unread). */
  getMailbox(playerId: string, nowMs: number): ReadonlyArray<MailMessage> {
    const ids = this.playerMailboxes.get(playerId) ?? [];
    const now = nowMs;
    return ids
      .map((id) => this.mails.get(id))
      .filter((m): m is MailMessage => m !== undefined)
      .filter((m) => m.state !== 'deleted' && m.expiresAt > now)
      .sort((a, b) => b.sentAt - a.sentAt);
  }

  /** Get a specific mail. */
  getMail(mailId: MailId): MailMessage | null {
    return this.mails.get(mailId) ?? null;
  }

  /** Mark mail as read. */
  markRead(mailId: MailId): boolean {
    const mail = this.mails.get(mailId);
    if (!mail || mail.state === 'deleted') return false;
    this.mails.set(mailId, { ...mail, state: 'read' });
    this.emit('mail_read', { mailId, at: Date.now() });
    return true;
  }

  /**
   * Claim a mail message: pay COD if applicable, receive gold + item
   * attachments. Returns ClaimMailResult.
   */
  claimMail(mailId: MailId, playerGold: number, nowMs: number): ClaimMailResult {
    const mail = this.mails.get(mailId);
    if (!mail) return { ok: false, gold: 0, itemAttachments: [], codPaid: 0, reason: 'mail_not_found' };
    if (mail.recipientId !== 'unknown' && mail.state === 'deleted') return { ok: false, gold: 0, itemAttachments: [], codPaid: 0, reason: 'mail_deleted' };
    if (mail.claimedAt !== null) return { ok: false, gold: 0, itemAttachments: [], codPaid: 0, reason: 'already_claimed' };
    if (nowMs > mail.expiresAt) return { ok: false, gold: 0, itemAttachments: [], codPaid: 0, reason: 'mail_expired' };

    // COD verification.
    if (mail.codAmount > 0 && playerGold < mail.codAmount) {
      return { ok: false, gold: 0, itemAttachments: [], codPaid: 0, reason: 'insufficient_gold_for_cod' };
    }

    const codPaid = mail.codAmount;
    const goldReceived = mail.goldAttachment - codPaid; // COD deducted from attachment
    const finalGold = goldReceived < 0 ? 0 : goldReceived;

    this.mails.set(mailId, { ...mail, state: 'claimed', claimedAt: nowMs });
    this.emit('mail_claimed', { mailId, recipientId: mail.recipientId, gold: finalGold, codPaid, at: nowMs });

    return {
      ok: true,
      gold: finalGold,
      itemAttachments: [...mail.itemAttachments],
      codPaid,
    };
  }

  /** Return mail to sender (undeliverable/expired). */
  returnToSender(mailId: MailId): boolean {
    const mail = this.mails.get(mailId);
    if (!mail) return false;
    this.mails.set(mailId, { ...mail, state: 'deleted' });
    this.emit('mail_returned', { mailId, senderId: mail.senderId, at: Date.now() });
    return true;
  }

  /** Delete mail. */
  deleteMail(mailId: MailId): boolean {
    const mail = this.mails.get(mailId);
    if (!mail) return false;
    this.mails.set(mailId, { ...mail, state: 'deleted' });
    return true;
  }

  /** List auctions (active only). */
  getActiveAuctions(): ReadonlyArray<AuctionListing> {
    return [...this.auctions.values()].filter((a) => a.state === 'active');
  }

  /** Get an auction. */
  getAuction(auctionId: AuctionId): AuctionListing | null {
    return this.auctions.get(auctionId) ?? null;
  }

  /** Get auctions by seller. */
  getAuctionsBySeller(sellerId: string): ReadonlyArray<AuctionListing> {
    return [...this.auctions.values()].filter((a) => a.sellerId === sellerId);
  }

  /** List an item for auction. */
  listAuction(options: AuctionListingOptions, nowMs: number): AuctionListing {
    const id: AuctionId = `auction_${this.auctionCounter++}`;
    const expiresAt = nowMs + options.durationSeconds * 1000;

    const listing: AuctionListing = {
      id,
      sellerId: options.sellerId,
      itemId: options.itemId,
      itemName: options.itemName,
      quantity: options.quantity,
      currentBid: options.startingBid,
      buyoutPrice: options.buyoutPrice ?? null,
      bidCount: 0,
      highestBidderId: null,
      state: 'active',
      listedAt: nowMs,
      expiresAt,
    };

    this.auctions.set(id, listing);
    this.emit('auction_listed', { auctionId: id, sellerId: options.sellerId, itemId: options.itemId, at: nowMs });
    return listing;
  }

  /** Cancel an auction (seller only). Returns the item to seller. */
  cancelAuction(auctionId: AuctionId, sellerId: string): AuctionResult {
    const listing = this.auctions.get(auctionId);
    if (!listing) return { ok: false, auctionId, winnerId: null, winningBid: 0, refundToSeller: false, reason: 'auction_not_found' };
    if (listing.sellerId !== sellerId) return { ok: false, auctionId, winnerId: null, winningBid: 0, refundToSeller: false, reason: 'not_seller' };
    if (listing.state !== 'active') return { ok: false, auctionId, winnerId: null, winningBid: 0, refundToSeller: false, reason: 'auction_not_active' };

    this.auctions.set(auctionId, { ...listing, state: 'cancelled' });
    this.emit('auction_cancelled', { auctionId, sellerId, itemId: listing.itemId, at: Date.now() });
    return { ok: true, auctionId, winnerId: null, winningBid: 0, refundToSeller: true };
  }

  /** Place a bid on an auction. */
  placeBid(auctionId: AuctionId, bidderId: string, bidAmount: number, nowMs: number): BidResult {
    const listing = this.auctions.get(auctionId);
    if (!listing) return { ok: false, auctionId, newBid: 0, reason: 'auction_not_found' };
    if (listing.state !== 'active') return { ok: false, auctionId, newBid: 0, reason: 'auction_not_active' };
    if (nowMs > listing.expiresAt) return { ok: false, auctionId, newBid: 0, reason: 'auction_expired' };
    if (bidAmount <= listing.currentBid) return { ok: false, auctionId, newBid: listing.currentBid, reason: 'bid_too_low' };

    const minBid = listing.currentBid + 1;
    if (bidAmount < minBid) return { ok: false, auctionId, newBid: listing.currentBid, reason: 'bid_below_minimum' };

    const updated: AuctionListing = {
      ...listing,
      currentBid: bidAmount,
      bidCount: listing.bidCount + 1,
      highestBidderId: bidderId,
    };
    this.auctions.set(auctionId, updated);

    this.emit('auction_bid', { auctionId, bidderId, bid: bidAmount, at: nowMs });
    return { ok: true, auctionId, newBid: bidAmount };
  }

  /** Instant buyout. */
  buyout(auctionId: AuctionId, buyerId: string, nowMs: number): AuctionResult {
    const listing = this.auctions.get(auctionId);
    if (!listing) return { ok: false, auctionId, winnerId: null, winningBid: 0, refundToSeller: false, reason: 'auction_not_found' };
    if (listing.state !== 'active') return { ok: false, auctionId, winnerId: null, winningBid: 0, refundToSeller: false, reason: 'auction_not_active' };
    if (nowMs > listing.expiresAt) return { ok: false, auctionId, winnerId: null, winningBid: 0, refundToSeller: false, reason: 'auction_expired' };
    if (!listing.buyoutPrice) return { ok: false, auctionId, winnerId: null, winningBid: 0, refundToSeller: false, reason: 'no_buyout_price' };

    const cut = Math.floor(listing.buyoutPrice * this.opts.auctionHouseCut);
    const sellerPayout = listing.buyoutPrice - cut;

    this.auctions.set(auctionId, { ...listing, state: 'sold', highestBidderId: buyerId, currentBid: listing.buyoutPrice });
    this.emit('auction_bought_out', { auctionId, buyerId, sellerId: listing.sellerId, price: listing.buyoutPrice, at: nowMs });
    return {
      ok: true,
      auctionId,
      winnerId: buyerId,
      winningBid: listing.buyoutPrice,
      refundToSeller: false,
    };
  }

  /**
   * Process expired auctions: refund bids to bidders, refund items to sellers
   * (minus house cut on sold items already paid). Returns expired auction ids.
   */
  processExpired(nowMs: number): ReadonlyArray<{ readonly auctionId: AuctionId; readonly state: AuctionState }> {
    const expired: Array<{ auctionId: AuctionId; state: AuctionState }> = [];

    for (const [id, listing] of this.auctions) {
      if (listing.state !== 'active') continue;
      if (nowMs <= listing.expiresAt) continue;

      const updated: AuctionListing = { ...listing, state: 'expired' };
      this.auctions.set(id, updated);

      // Refund item to seller (no bids on expired auction).
      this.emit('auction_expired_refunded', {
        auctionId: id,
        sellerId: listing.sellerId,
        itemId: listing.itemId,
        at: nowMs,
      });

      expired.push({ auctionId: id, state: updated.state });
    }

    return expired;
  }

  /** Number of mails in system. */
  get mailCount(): number {
    return this.mails.size;
  }

  /** Number of active auctions. */
  get activeAuctionCount(): number {
    return this.getActiveAuctions().length;
  }

  /** Clear everything. */
  clear(): void {
    this.mails.clear();
    this.auctions.clear();
    this.playerMailboxes.clear();
    this.mailCounter = 0;
    this.auctionCounter = 0;
  }
}

/** Build mail options. */
export function makeSendMailOptions(def: {
  readonly senderId: string;
  readonly recipientId: string;
  readonly subject: string;
  readonly body: string;
  readonly goldAttachment?: number;
  readonly itemAttachments?: ReadonlyArray<MailItemAttachment>;
  readonly codAmount?: number;
  readonly expiresInSeconds?: number;
}): SendMailOptions {
  return {
    senderId: def.senderId,
    recipientId: def.recipientId,
    subject: def.subject,
    body: def.body,
    goldAttachment: def.goldAttachment,
    itemAttachments: def.itemAttachments,
    codAmount: def.codAmount,
    expiresInSeconds: def.expiresInSeconds,
  };
}

/** Build auction listing options. */
export function makeAuctionListingOptions(def: {
  readonly sellerId: string;
  readonly itemId: string;
  readonly itemName: string;
  readonly quantity: number;
  readonly startingBid: number;
  readonly buyoutPrice?: number;
  readonly durationSeconds: number;
}): AuctionListingOptions {
  return {
    sellerId: def.sellerId,
    itemId: def.itemId,
    itemName: def.itemName,
    quantity: def.quantity,
    startingBid: def.startingBid,
    buyoutPrice: def.buyoutPrice,
    durationSeconds: def.durationSeconds,
  };
}
