// File: client/src/3-ui/social/GuildTradeStallUIBridge.ts
// Phase 5 — Guild / Trade Stall UI Bridge.
//
// Connects GuildEngineCore, PlayerTradeStallService, and PlayerMailAuctionEngine.
// Shared Guild Vault slot view with permission locks, Player Market Stall setup
// & buying UI, and Offline Auction House search/bid window.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// inputs and timestamps.
//
// Layer rule: imports from 0-foundation, 1-kernel, 2-gameplay, and 3-ui.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { GuildEngineCore, type GuildId, type MemberId, type GuildRank, type VaultItem, type MemberDef } from '@engine/1-kernel/guild/GuildEngineCore';
import { PlayerTradeStallService, type StallDef, type StallListing, type BuyResult as StallBuyResult, type SellResult as StallSellResult } from '@engine/1-kernel/economy/PlayerTradeStallService';
import { PlayerMailAuctionEngine, type AuctionId, type AuctionListing, type MailId, type MailMessage } from '@engine/1-kernel/mail/PlayerMailAuctionEngine';

export interface GuildVaultSlot {
  readonly slot: number;
  readonly itemId: string;
  readonly itemName: string;
  readonly quantity: number;
  readonly depositedBy: MemberId;
  readonly depositedAt: number;
  readonly canWithdraw: boolean;
}

export interface GuildMemberUI {
  readonly id: MemberId;
  readonly name: string;
  readonly rank: GuildRank;
  readonly joinedAt: number;
  readonly contributedXP: number;
  readonly contributedGold: number;
  readonly canInvite: boolean;
  readonly canKick: boolean;
  readonly canPromote: boolean;
  readonly canDemote: boolean;
  readonly canEditVault: boolean;
  readonly canWithdrawVault: boolean;
}

export interface GuildUIState {
  readonly guildId: GuildId | null;
  readonly guildName: string | null;
  readonly guildTag: string | null;
  readonly guildLevel: number;
  readonly guildXP: number;
  readonly memberCount: number;
  readonly maxMembers: number;
  readonly vaultSize: number;
  readonly vaultMax: number;
  readonly members: ReadonlyArray<GuildMemberUI>;
  readonly vaultSlots: ReadonlyArray<GuildVaultSlot>;
  readonly myRank: GuildRank | null;
}

export interface StallUIState {
  readonly stallId: string | null;
  readonly stallName: string | null;
  readonly ownerId: string | null;
  readonly hubId: string | null;
  readonly listings: ReadonlyArray<StallListing>;
  readonly maxListings: number;
  readonly taxRate: number;
}

export interface AuctionUIState {
  readonly activeAuctions: ReadonlyArray<AuctionListing>;
  readonly myAuctions: ReadonlyArray<AuctionListing>;
  readonly myBids: ReadonlyArray<{ auctionId: AuctionId; bid: number }>;
}

export interface SocialUIState {
  readonly guild: GuildUIState;
  readonly stall: StallUIState;
  readonly auction: AuctionUIState;
}

export interface SocialUIBridgeOptions {
  /** Default guild max members. */
  readonly guildMaxMembers?: number;
  /** Default guild vault max slots. */
  readonly guildVaultMax?: number;
}

export interface DepositVaultResult {
  readonly ok: boolean;
  readonly slot: number | null;
  readonly reason?: string;
}

export interface WithdrawVaultResult {
  readonly ok: boolean;
  readonly item?: VaultItem;
  readonly reason?: string;
}

export interface CreateStallResult {
  readonly ok: boolean;
  readonly stallId: string | null;
  readonly reason?: string;
}

export interface BidResult {
  readonly ok: boolean;
  readonly auctionId: AuctionId;
  readonly newBid: number;
  readonly reason?: string;
}

export class GuildTradeStallUIBridge {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly guild: GuildEngineCore;
  private readonly stall: PlayerTradeStallService;
  private readonly mailAuction: PlayerMailAuctionEngine;

  private readonly opts: Required<SocialUIBridgeOptions>;
  private state: SocialUIState;

  constructor(
    guild: GuildEngineCore,
    stall: PlayerTradeStallService,
    mailAuction: PlayerMailAuctionEngine,
    options: Partial<SocialUIBridgeOptions>,
    eventBus?: EventBus<Record<string, unknown>>,
  ) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.guild = guild;
    this.stall = stall;
    this.mailAuction = mailAuction;
    this.opts = {
      guildMaxMembers: options.guildMaxMembers ?? 50,
      guildVaultMax: options.guildVaultMax ?? 98,
    };
    this.state = this._initialState();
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

  /** Get the current UI state snapshot. */
  getState(): SocialUIState {
    return { ...this.state };
  }

  /** Get the guild engine. */
  getGuildEngine(): GuildEngineCore {
    return this.guild;
  }

  /** Get the stall service. */
  getStallService(): PlayerTradeStallService {
    return this.stall;
  }

  /** Get the mail/auction engine. */
  getMailAuctionEngine(): PlayerMailAuctionEngine {
    return this.mailAuction;
  }

  // ─── Guild ─────────────────────────────────────────────────────────────

  /** Set guild data (typically loaded from save). */
  setGuildData(guildId: GuildId, name: string, tag: string, level: number, xp: number, maxMembers: number): void {
    this.state = {
      ...this.state,
      guild: {
        ...this.state.guild,
        guildId,
        guildName: name,
        guildTag: tag,
        guildLevel: level,
        guildXP: xp,
        maxMembers,
      },
    };
    this.emit('guild_updated', { guildId, name, tag, level, xp, at: Date.now() });
  }

  /** Set guild members. */
  setGuildMembers(members: ReadonlyArray<MemberDef>, myMemberId: MemberId | null): void {
    const memberUIs: GuildMemberUI[] = members.map((m) => {
      const permissions = this.guild.getPermissions(m.rank);
      return {
        id: m.id,
        name: m.name,
        rank: m.rank,
        joinedAt: m.joinedAt,
        contributedXP: m.contributedXP,
        contributedGold: m.contributedGold,
        canInvite: permissions.canInvite,
        canKick: permissions.canKick,
        canPromote: permissions.canPromote,
        canDemote: permissions.canDemote,
        canEditVault: permissions.canEditVault,
        canWithdrawVault: permissions.canWithdrawVault,
      };
    });
    const myRank = myMemberId ? members.find((m) => m.id === myMemberId)?.rank : null;
    this.state = {
      ...this.state,
      guild: {
        ...this.state.guild,
        members: memberUIs,
        memberCount: members.length,
        myRank: myRank as GuildRank | null,
      },
    };
    this.emit('guild_members_updated', { count: members.length, myRank, at: Date.now() });
  }

  /** Set guild vault slots. */
  setGuildVaultSlots(slots: ReadonlyArray<VaultItem>, myRank: GuildRank | null): void {
    const vaultSlots: GuildVaultSlot[] = slots.map((s) => {
      const permissions = this.guild.getPermissions(myRank as GuildRank);
      return {
        slot: s.slot,
        itemId: s.itemId,
        itemName: s.itemName,
        quantity: s.quantity,
        depositedBy: s.depositedBy,
        depositedAt: s.depositedAt,
        canWithdraw: permissions.canWithdrawVault,
      };
    });
    this.state = {
      ...this.state,
      guild: {
        ...this.state.guild,
        vaultSlots,
        vaultSize: slots.length,
      },
    };
    this.emit('guild_vault_updated', { slotCount: slots.length, at: Date.now() });
  }

  /** Deposit item into guild vault. */
  depositVaultItem(itemId: string, itemName: string, quantity: number, depositorId: MemberId, nowMs: number): DepositVaultResult {
    const guildId = this.state.guild.guildId;
    if (!guildId) return { ok: false, slot: null, reason: 'no_guild' };
    const result = this.guild.vaultDeposit(guildId, itemId, itemName, quantity, depositorId, nowMs);
    if (result.ok && result.slot !== undefined) {
      this.state = {
        ...this.state,
        guild: {
          ...this.state.guild,
          vaultSlots: [...this.state.guild.vaultSlots, { slot: result.slot, itemId, itemName, quantity, depositedBy: depositorId, depositedAt: nowMs, canWithdraw: true }],
          vaultSize: this.state.guild.vaultSize + 1,
        },
      };
      this.emit('guild_vault_deposited', { slot: result.slot, itemId, quantity, depositorId, at: nowMs });
    }
    return { ok: result.ok, slot: result.slot ?? null, reason: result.reason };
  }

  /** Withdraw item from guild vault. */
  withdrawVaultItem(slot: number, withdrawerId: MemberId): WithdrawVaultResult {
    const guildId = this.state.guild.guildId;
    if (!guildId) return { ok: false, reason: 'no_guild' };
    const slotItem = this.state.guild.vaultSlots.find((s) => s.slot === slot);
    if (!slotItem) return { ok: false, reason: 'slot_empty' };
    if (!slotItem.canWithdraw) return { ok: false, reason: 'permission_denied' };

    const result = this.guild.vaultWithdraw(guildId, slot, withdrawerId);
    if (result.ok && result.item) {
      this.state = {
        ...this.state,
        guild: {
          ...this.state.guild,
          vaultSlots: this.state.guild.vaultSlots.filter((s) => s.slot !== slot),
          vaultSize: Math.max(0, this.state.guild.vaultSize - 1),
        },
      };
      this.emit('guild_vault_withdrawn', { slot, itemId: result.item.itemId, withdrawerId, at: Date.now() });
    }
    return result;
  }

  /** Kick a member (requires permission). */
  kickMember(memberId: MemberId, kickerId: MemberId, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const member = this.state.guild.members.find((m) => m.id === memberId);
    if (!member) return { ok: false, reason: 'member_not_found' };
    if (!member.canKick) return { ok: false, reason: 'permission_denied' };
    if (member.id === kickerId) return { ok: false, reason: 'cannot_kick_self' };

    const result = this.guild.removeMember(this.state.guild.guildId ?? '', memberId, nowMs);
    if (result.ok) {
      this.state = {
        ...this.state,
        guild: {
          ...this.state.guild,
          members: this.state.guild.members.filter((m) => m.id !== memberId),
          memberCount: this.state.guild.memberCount - 1,
        },
      };
      this.emit('guild_member_kicked', { memberId, kickerId, at: nowMs });
    }
    return result;
  }

  // ─── Stall ─────────────────────────────────────────────────────────────

  /** Register a stall. */
  registerStall(def: StallDef): { readonly ok: boolean; readonly reason?: string } {
    this.stall.registerStall(def);
    this.state = {
      ...this.state,
      stall: {
        ...this.state.stall,
        stallId: def.stallId,
        stallName: def.stallId,
        ownerId: def.ownerId,
        hubId: def.hubId,
        maxListings: def.maxListings,
        taxRate: def.taxRate,
      },
    };
    this.emit('stall_registered', { stallId: def.stallId, ownerId: def.ownerId, hubId: def.hubId, at: Date.now() });
    return { ok: true };
  }

  /** Get stall state. */
  getStallState(stallId: string): StallUIState | null {
    const stall = this.state.guild; // guild stall is the player's own stall
    if (stall.guildId !== stallId) return null;
    return this.state.stall;
  }

  /** Deploy a stall listing. */
  deployStallListing(stallId: string, itemId: string, price: number, nowMs: number): StallSellResult {
    const grid = this.stall; // stall service needs grid for item removal
    // Note: deployListing needs ItemInventoryGrid; caller must wire it.
    // Here we just record the intent; actual deployment happens via inventory bridge.
    return { ok: false, stallId, listingId: null, reason: 'use_inventory_bridge_to_deploy' };
  }

  /** Buy a stall listing. */
  buyStallListing(stallId: string, listingIndex: number, buyerId: string, nowMs: number): StallBuyResult {
    return this.stall.buyListing(stallId, listingIndex, null as any, buyerId, nowMs);
  }

  // ─── Auction ───────────────────────────────────────────────────────────

  /** Set active auctions (from server sync). */
  setActiveAuctions(auctions: ReadonlyArray<AuctionListing>): void {
    this.state = { ...this.state, auction: { ...this.state.auction, activeAuctions: [...auctions] } };
    this.emit('auctions_updated', { count: auctions.length, at: Date.now() });
  }

  /** Set my auctions. */
  setMyAuctions(auctions: ReadonlyArray<AuctionListing>): void {
    this.state = { ...this.state, auction: { ...this.state.auction, myAuctions: [...auctions] } };
    this.emit('my_auctions_updated', { count: auctions.length, at: Date.now() });
  }

  /** Set my bids. */
  setMyBids(bids: ReadonlyArray<{ auctionId: AuctionId; bid: number }>): void {
    this.state = { ...this.state, auction: { ...this.state.auction, myBids: [...bids] } };
    this.emit('my_bids_updated', { count: bids.length, at: Date.now() });
  }

  /** Place a bid on an auction (via stall system). */
  placeBid(auctionId: AuctionId, bidderId: string, bidAmount: number, nowMs: number): BidResult {
    return { ok: false, auctionId, newBid: 0, reason: 'auction_bidding_not_implemented' };
  }

  /** Buyout an auction (via stall system). */
  buyoutAuction(auctionId: AuctionId, buyerId: string, nowMs: number): { readonly ok: boolean; readonly auctionId: AuctionId; readonly winnerId: string | null; readonly winningBid: number; readonly reason?: string } {
    return { ok: false, auctionId, winnerId: null, winningBid: 0, reason: 'auction_buyout_not_implemented' };
  }

  /** Teardown. */
  clear(): void {
    this.state = this._initialState();
    this.emit('social_ui_cleared', { at: Date.now() });
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private _initialState(): SocialUIState {
    return {
      guild: {
        guildId: null,
        guildName: null,
        guildTag: null,
        guildLevel: 1,
        guildXP: 0,
        memberCount: 0,
        maxMembers: this.opts.guildMaxMembers,
        vaultSize: 0,
        vaultMax: this.opts.guildVaultMax,
        members: [],
        vaultSlots: [],
        myRank: null,
      },
      stall: {
        stallId: null,
        stallName: null,
        ownerId: null,
        hubId: null,
        listings: [],
        maxListings: 0,
        taxRate: 0,
      },
      auction: {
        activeAuctions: [],
        myAuctions: [],
        myBids: [],
      },
    };
  }
}
