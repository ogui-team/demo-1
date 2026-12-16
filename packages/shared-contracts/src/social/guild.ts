/**
 * Guilds — single source of truth (E5).
 *
 * One mapping, read by both sides: the server owns membership, rank, vault and
 * banner; the client renders it. A second copy of this table anywhere is the
 * two-builders bug.
 *
 * Ranks line up with the client kernel (`1-kernel/guild/GuildEngineCore`):
 * guild_master > officer > veteran > member > initiate. The server is the
 * authority; the client kernel mirrors what the server broadcasts.
 */

export type GuildId = string;
export type MemberId = string;

export type GuildRank =
  | 'guild_master'
  | 'officer'
  | 'veteran'
  | 'member'
  | 'initiate';

export const GUILD_RANKS: readonly GuildRank[] = [
  'guild_master',
  'officer',
  'veteran',
  'member',
  'initiate',
];

export const GUILD_RANK_ORDER: ReadonlyMap<GuildRank, number> = new Map([
  ['guild_master', 5],
  ['officer', 4],
  ['veteran', 3],
  ['member', 2],
  ['initiate', 1],
]);

export function guildRankOrder(rank: GuildRank): number {
  return GUILD_RANK_ORDER.get(rank)!;
}

export function isValidGuildRank(rank: unknown): rank is GuildRank {
  return typeof rank === 'string' && GUILD_RANKS.includes(rank as GuildRank);
}

export interface GuildPermission {
  readonly canInvite: boolean;
  readonly canKick: boolean;
  readonly canPromote: boolean;
  readonly canDemote: boolean;
  readonly canEditVault: boolean;
  readonly canWithdrawVault: boolean;
  readonly canUseGuildBank: boolean;
}

export const GUILD_RANK_PERMISSIONS: ReadonlyMap<GuildRank, GuildPermission> = new Map([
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

export function guildPermissions(rank: GuildRank): GuildPermission {
  return { ...GUILD_RANK_PERMISSIONS.get(rank)! };
}

/** Cost to create a guild (E5). Paid by the founder at creation. */
export const GUILD_CREATE_COST_GOLD = 1000;
/** Default max members per guild. */
export const GUILD_DEFAULT_MAX_MEMBERS = 50;
/** Default vault slots (D2-style). */
export const GUILD_DEFAULT_VAULT_MAX = 98;
/** XP per guild level. */
export const GUILD_XP_PER_LEVEL = 1000;

export interface GuildDef {
  readonly id: GuildId;
  readonly name: string;
  readonly tag: string; // short display tag, e.g. [CORE]
  readonly createdBy: MemberId;
  readonly createdAt: number;
  readonly level: number;
  readonly xp: number;
  readonly maxMembers: number;
  /** Banner/wagon/wagon-cloak colour, server-authoritative. RGB hex string. */
  readonly bannerColor: string;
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
  readonly bannerColor: string;
}

/** A logged, server-authoritative vault mutation (audit trail, E5). */
export interface GuildAuditEntry {
  readonly id: string;
  readonly guildId: GuildId;
  readonly actorId: MemberId;
  readonly action: 'vault_deposit' | 'vault_withdraw' | 'invite' | 'kick' | 'rank_change' | 'banner_change' | 'guild_create';
  readonly targetId: MemberId | null;
  readonly detail: string;
  readonly at: number;
}

export interface GuildCreateRequest {
  readonly name: string;
  readonly tag: string;
  readonly founderMemberId: MemberId;
  readonly founderName: string;
}

export type GuildActionRejection =
  | 'not_in_guild'
  | 'guild_not_found'
  | 'guild_name_exists'
  | 'guild_tag_exists'
  | 'guild_full'
  | 'already_in_guild'
  | 'member_not_found'
  | 'insufficient_gold'
  | 'vault_full'
  | 'vault_slot_empty'
  | 'insufficient_rank'
  | 'cannot_promote_guild_master'
  | 'cannot_demote_guild_master'
  | 'invalid_rank';

export function guildRejectionMessage(rejection: GuildActionRejection): string {
  switch (rejection) {
    case 'not_in_guild': return 'You are not in a guild.';
    case 'guild_not_found': return 'Guild not found.';
    case 'guild_name_exists': return 'A guild with that name already exists.';
    case 'guild_tag_exists': return 'A guild with that tag already exists.';
    case 'guild_full': return 'The guild is full.';
    case 'already_in_guild': return 'You are already in a guild.';
    case 'member_not_found': return 'Member not found.';
    case 'insufficient_gold': return 'Insufficient gold.';
    case 'vault_full': return 'The guild vault is full.';
    case 'vault_slot_empty': return 'That vault slot is empty.';
    case 'insufficient_rank': return 'Your rank does not permit that.';
    case 'cannot_promote_guild_master': return 'Cannot promote the guild master.';
    case 'cannot_demote_guild_master': return 'Cannot demote the guild master.';
    case 'invalid_rank': return 'Invalid rank.';
    default: return rejection;
  }
}

/** Can `actorRank` target `targetRank` for a rank change? */
export function canChangeRank(actorRank: GuildRank, targetRank: GuildRank): boolean {
  if (targetRank === 'guild_master') return false;
  if (actorRank === 'guild_master') return true;
  return guildRankOrder(actorRank) > guildRankOrder(targetRank);
}

export function canKick(actorRank: GuildRank, targetRank: GuildRank): boolean {
  if (targetRank === 'guild_master') return false;
  return actorRank === 'guild_master' || actorRank === 'officer';
}
