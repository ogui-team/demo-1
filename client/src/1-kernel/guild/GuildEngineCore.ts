// File: client/src/1-kernel/guild/GuildEngineCore.ts
// Phase 3 & 4 — Guild Systems.
//
// Guild Management: Creation, ranks/permissions, shared Guild Vault/Stash, and
// Guild XP/Level progression.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// timestamps and member state.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type GuildId = string;
export type MemberId = string;

export type GuildRank =
  | 'guild_master'
  | 'officer'
  | 'veteran'
  | 'member'
  | 'initiate';

export interface GuildPermission {
  readonly canInvite: boolean;
  readonly canKick: boolean;
  readonly canPromote: boolean;
  readonly canDemote: boolean;
  readonly canEditVault: boolean;
  readonly canWithdrawVault: boolean;
  readonly canUseGuildBank: boolean;
}

export interface RankDef {
  readonly rank: GuildRank;
  readonly name: string;
  readonly permissions: GuildPermission;
}

export interface MemberDef {
  readonly id: MemberId;
  readonly name: string;
  readonly rank: GuildRank;
  readonly joinedAt: number;
  readonly contributedXP: number;
  readonly contributedGold: number;
}

export interface VaultItem {
  readonly slot: number;
  readonly itemId: string;
  readonly itemName: string;
  readonly quantity: number;
  readonly depositedBy: MemberId;
  readonly depositedAt: number;
}

export interface GuildDef {
  readonly id: GuildId;
  readonly name: string;
  readonly tag: string; // short display tag, e.g. [CORE]
  readonly createdBy: MemberId;
  readonly createdAt: number;
  readonly level: number;
  readonly xp: number;
  readonly maxMembers: number;
}

export interface GuildSnapshot {
  readonly id: GuildId;
  readonly name: string;
  readonly tag: string;
  readonly level: number;
  readonly xp: number;
  readonly xpToNext: number;
  readonly memberCount: number;
  readonly maxMembers: number;
  readonly vaultSize: number;
  readonly vaultMax: number;
}

export interface GuildEngineOptions {
  /** Max members per guild. Default 50. */
  readonly maxMembers?: number;
  /** Vault slots. Default 98 (D2-style). */
  readonly vaultMax?: number;
  /** XP required per guild level. Default 1000 per level. */
  readonly xpPerLevel?: number;
}

const DEFAULT_OPTIONS: Required<GuildEngineOptions> = {
  maxMembers: 50,
  vaultMax: 98,
  xpPerLevel: 1000,
};

const RANK_PERMISSIONS: ReadonlyMap<GuildRank, GuildPermission> = new Map([
  [
    'guild_master',
    {
      canInvite: true,
      canKick: true,
      canPromote: true,
      canDemote: true,
      canEditVault: true,
      canWithdrawVault: true,
      canUseGuildBank: true,
    },
  ],
  [
    'officer',
    {
      canInvite: true,
      canKick: true,
      canPromote: true,
      canDemote: false,
      canEditVault: true,
      canWithdrawVault: true,
      canUseGuildBank: true,
    },
  ],
  [
    'veteran',
    {
      canInvite: true,
      canKick: false,
      canPromote: false,
      canDemote: false,
      canEditVault: false,
      canWithdrawVault: true,
      canUseGuildBank: true,
    },
  ],
  [
    'member',
    {
      canInvite: false,
      canKick: false,
      canPromote: false,
      canDemote: false,
      canEditVault: false,
      canWithdrawVault: true,
      canUseGuildBank: true,
    },
  ],
  [
    'initiate',
    {
      canInvite: false,
      canKick: false,
      canPromote: false,
      canDemote: false,
      canEditVault: false,
      canWithdrawVault: false,
      canUseGuildBank: false,
    },
  ],
]);

export class GuildEngineCore {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<GuildEngineOptions>;
  private readonly guilds = new Map<GuildId, GuildDef>();
  private readonly members = new Map<GuildId, Map<MemberId, MemberDef>>();
  private readonly memberToGuild = new Map<MemberId, GuildId>();
  private readonly vaults = new Map<GuildId, Map<number, VaultItem>>();
  private guildCounter = 0;

  constructor(options: Partial<GuildEngineOptions> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = { ...DEFAULT_OPTIONS, ...options };
  }

  /** Subscribe to guild events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a guild event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Get permissions for a rank. */
  getPermissions(rank: GuildRank): GuildPermission {
    return { ...RANK_PERMISSIONS.get(rank)! };
  }

  /** Register a guild. */
  createGuild(
    id: GuildId,
    name: string,
    tag: string,
    founderId: MemberId,
    founderName: string,
    nowMs: number,
  ): { readonly ok: boolean; readonly guild?: GuildDef; readonly reason?: string } {
    if (this.guilds.has(id)) {
      return { ok: false, reason: 'guild_id_exists' };
    }
    if ([...this.guilds.values()].some((g) => g.name === name)) {
      return { ok: false, reason: 'guild_name_exists' };
    }
    if ([...this.guilds.values()].some((g) => g.tag === tag)) {
      return { ok: false, reason: 'guild_tag_exists' };
    }

    const def: GuildDef = {
      id,
      name,
      tag,
      createdBy: founderId,
      createdAt: nowMs,
      level: 1,
      xp: 0,
      maxMembers: this.opts.maxMembers,
    };
    this.guilds.set(id, def);
    this.members.set(id, new Map());
    this.vaults.set(id, new Map());

    const member: MemberDef = {
      id: founderId,
      name: founderName,
      rank: 'guild_master',
      joinedAt: nowMs,
      contributedXP: 0,
      contributedGold: 0,
    };
    this.members.get(id)!.set(founderId, member);
    this.memberToGuild.set(founderId, id);

    this.emit('guild_created', { guildId: id, name, tag, founderId, at: nowMs });
    return { ok: true, guild: def };
  }

  /** Get a guild definition. */
  getGuild(guildId: GuildId): GuildDef | null {
    return this.guilds.get(guildId) ?? null;
  }

  /** All guilds. */
  get allGuilds(): ReadonlyArray<GuildDef> {
    return [...this.guilds.values()];
  }

  /** Get the guild a member belongs to. */
  getGuildForMember(memberId: MemberId): GuildId | null {
    return this.memberToGuild.get(memberId) ?? null;
  }

  /** Get a member definition. */
  getMember(guildId: GuildId, memberId: MemberId): MemberDef | null {
    return this.members.get(guildId)?.get(memberId) ?? null;
  }

  /** All members of a guild. */
  getMembers(guildId: GuildId): ReadonlyArray<MemberDef> {
    return [...(this.members.get(guildId)?.values() ?? [])];
  }

  /** Guild snapshot. */
  getSnapshot(guildId: GuildId): GuildSnapshot | null {
    const def = this.guilds.get(guildId);
    if (!def) return null;
    const memberMap = this.members.get(guildId);
    const vaultMap = this.vaults.get(guildId);
    const memberCount = memberMap?.size ?? 0;
    const vaultSize = vaultMap?.size ?? 0;
    const xpToNext = def.level * this.opts.xpPerLevel - def.xp;
    return {
      id: def.id,
      name: def.name,
      tag: def.tag,
      level: def.level,
      xp: def.xp,
      xpToNext: Math.max(0, xpToNext),
      memberCount,
      maxMembers: def.maxMembers,
      vaultSize,
      vaultMax: this.opts.vaultMax,
    };
  }

  /** Add a member to a guild. */
  addMember(
    guildId: GuildId,
    memberId: MemberId,
    name: string,
    rank: GuildRank,
    nowMs: number,
  ): { readonly ok: boolean; readonly reason?: string } {
    const def = this.guilds.get(guildId);
    if (!def) return { ok: false, reason: 'guild_not_found' };
    const memberMap = this.members.get(guildId);
    if (!memberMap) return { ok: false, reason: 'guild_not_found' };
    if (memberMap.size >= def.maxMembers) return { ok: false, reason: 'guild_full' };
    if (this.memberToGuild.has(memberId)) return { ok: false, reason: 'already_in_guild' };

    const member: MemberDef = {
      id: memberId,
      name,
      rank,
      joinedAt: nowMs,
      contributedXP: 0,
      contributedGold: 0,
    };
    memberMap.set(memberId, member);
    this.memberToGuild.set(memberId, guildId);

    this.emit('guild_member_joined', { guildId, memberId, name, rank, at: nowMs });
    return { ok: true };
  }

  /** Remove a member. If guild master leaves, transfer to officer or disband. */
  removeMember(guildId: GuildId, memberId: MemberId, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const def = this.guilds.get(guildId);
    if (!def) return { ok: false, reason: 'guild_not_found' };
    const memberMap = this.members.get(guildId);
    if (!memberMap || !memberMap.has(memberId)) return { ok: false, reason: 'member_not_found' };

    memberMap.delete(memberId);
    this.memberToGuild.delete(memberId);
    this.emit('guild_member_left', { guildId, memberId, at: nowMs });

    if (memberMap.size === 0) {
      this.guilds.delete(guildId);
      this.members.delete(guildId);
      this.vaults.delete(guildId);
      this.emit('guild_disbanded', { guildId, at: nowMs });
      return { ok: true };
    }

    if (def.createdBy === memberId) {
      // Transfer guild master to first remaining member (officer preferred).
      const next = [...memberMap.values()].find((m) => m.rank === 'officer') ?? [...memberMap.values()][0];
      const updatedMap = new Map(memberMap);
      updatedMap.set(next.id, { ...next, rank: 'guild_master' });
      this.members.set(guildId, updatedMap);
      this.emit('guild_master_transferred', { guildId, newMasterId: next.id, at: nowMs });
    }

    return { ok: true };
  }

  /** Change a member's rank. */
  setRank(guildId: GuildId, memberId: MemberId, rank: GuildRank): { readonly ok: boolean; readonly reason?: string } {
    const memberMap = this.members.get(guildId);
    if (!memberMap || !memberMap.has(memberId)) return { ok: false, reason: 'member_not_found' };
    const member = memberMap.get(memberId)!;
    memberMap.set(memberId, { ...member, rank });
    this.emit('guild_rank_changed', { guildId, memberId, rank, at: Date.now() });
    return { ok: true };
  }

  /** Grant guild XP. Returns level gained. */
  grantXP(guildId: GuildId, amount: number, nowMs: number): { readonly levelsGained: number; readonly newXP: number } {
    const def = this.guilds.get(guildId);
    if (!def) return { levelsGained: 0, newXP: 0 };
    if (amount <= 0) return { levelsGained: 0, newXP: def.xp };

    let level = def.level;
    let xp = def.xp;
    let levelsGained = 0;

    let remaining = amount;
    while (remaining > 0) {
      const need = level * this.opts.xpPerLevel - xp;
      if (remaining < need) {
        xp += remaining;
        remaining = 0;
      } else {
        remaining -= need;
        xp = 0;
        level += 1;
        levelsGained += 1;
      }
    }

    this.guilds.set(guildId, { ...def, level, xp });
    this.emit('guild_xp_gained', { guildId, amount, level, xp, at: nowMs });
    return { levelsGained, newXP: xp };
  }

  /** Contribute gold to guild. */
  contributeGold(guildId: GuildId, memberId: MemberId, amount: number): { readonly ok: boolean; readonly reason?: string } {
    const memberMap = this.members.get(guildId);
    if (!memberMap || !memberMap.has(memberId)) return { ok: false, reason: 'member_not_found' };
    const member = memberMap.get(memberId)!;
    memberMap.set(memberId, { ...member, contributedGold: member.contributedGold + amount });
    return { ok: true };
  }

  /** Vault: deposit an item. */
  vaultDeposit(
    guildId: GuildId,
    itemId: string,
    itemName: string,
    quantity: number,
    depositorId: MemberId,
    nowMs: number,
  ): { readonly ok: boolean; readonly slot?: number; readonly reason?: string } {
    const vaultMap = this.vaults.get(guildId);
    if (!vaultMap) return { ok: false, reason: 'guild_not_found' };
    if (vaultMap.size >= this.opts.vaultMax) return { ok: false, reason: 'vault_full' };

    // Find first free slot.
    let slot = 0;
    while (vaultMap.has(slot)) slot += 1;

    const entry: VaultItem = {
      slot,
      itemId,
      itemName,
      quantity,
      depositedBy: depositorId,
      depositedAt: nowMs,
    };
    vaultMap.set(slot, entry);
    this.emit('guild_vault_deposit', { guildId, slot, itemId, depositorId, at: nowMs });
    return { ok: true, slot };
  }

  /** Vault: withdraw an item. */
  vaultWithdraw(
    guildId: GuildId,
    slot: number,
    withdrawerId: MemberId,
  ): { readonly ok: boolean; readonly item?: VaultItem; readonly reason?: string } {
    const vaultMap = this.vaults.get(guildId);
    if (!vaultMap) return { ok: false, reason: 'guild_not_found' };
    const item = vaultMap.get(slot);
    if (!item) return { ok: false, reason: 'vault_slot_empty' };
    vaultMap.delete(slot);
    this.emit('guild_vault_withdraw', { guildId, slot, itemId: item.itemId, withdrawerId, at: Date.now() });
    return { ok: true, item };
  }

  /** Get vault contents. */
  getVault(guildId: GuildId): ReadonlyArray<VaultItem> {
    return [...(this.vaults.get(guildId)?.values() ?? [])];
  }

  /** Number of guilds. */
  get guildCount(): number {
    return this.guilds.size;
  }

  /** Total members across all guilds. */
  get totalMemberCount(): number {
    let n = 0;
    for (const m of this.members.values()) n += m.size;
    return n;
  }

  /** Clear all guilds. */
  clear(): void {
    this.guilds.clear();
    this.members.clear();
    this.memberToGuild.clear();
    this.vaults.clear();
    this.guildCounter = 0;
  }
}
