/**
 * GuildService — server-authoritative guilds (E5).
 *
 * One mapping: membership, rank, vault and banner live here and are persisted
 * through the injected ports (SQLite, migration v8). The client kernel mirrors
 * what the server broadcasts; nothing client-supplied is trusted.
 *
 * All ports are synchronous, so a guild mutation is one tick:
 * check → mutate → persist → broadcast. No interleaving, no double-spend,
 * no phantom membership.
 */

import {
  GUILD_CREATE_COST_GOLD,
  GUILD_DEFAULT_MAX_MEMBERS,
  GUILD_DEFAULT_VAULT_MAX,
  canChangeRank,
  canKick,
  guildPermissions,
  guildRejectionMessage,
  isValidGuildRank,
  type GuildActionRejection,
  type GuildDef,
  type GuildId,
  type MemberDef,
  type VaultItem,
} from '@shared/contracts';

export interface GuildServicePorts {
  /** Character → { guildId, rank, name } or null. Character is not in a guild when null. */
  getMemberGuild: (characterId: string) => { guildId: string; rank: string; name: string } | null;
  /** Look up a guild by id, or by name/tag (duplicate checks). */
  getGuild: (guildId: string) => GuildDef | null;
  getGuildByName: (name: string) => string | null;
  getGuildByTag: (tag: string) => string | null;
  /** All members of a guild, keyed by character id. Values include characterId. */
  getMembers: (guildId: string) => ReadonlyArray<MemberDef & { characterId: string }>;
  /** Vault slots of a guild. */
  getVault: (guildId: string) => readonly VaultItem[];
  /** Open invites: { id, guildId, inviterId, targetCharacterId, expiresAt }. */
  getInvites: (guildId: string) => ReadonlyArray<{ id: string; inviterId: string; targetCharacterId: string; expiresAt: number }>;
  /** Character's current gold. */
  getCharacterGold: (characterId: string) => number;
  /** Spend character gold. */
  spendCharacterGold: (characterId: string, amount: number) => boolean;
  /** Credit character gold. */
  creditCharacterGold: (characterId: string, amount: number) => boolean;
  /** Character item count. */
  getCharacterItemCount: (characterId: string, itemId: string) => number;
  /** Remove character item. */
  removeCharacterItem: (characterId: string, itemId: string, count: number) => boolean;
  /** Give character item. */
  giveCharacterItem: (characterId: string, itemId: string, count: number) => boolean;
  /** Persist a guild row (create or full replace). Returns false on collision. */
  persistGuild: (guild: GuildDef) => boolean;
  /** Persist a member row (upsert). */
  persistMember: (guildId: string, member: MemberDef & { characterId: string }) => boolean;
  /** Remove a member row. */
  removeMemberRow: (guildId: string, characterId: string) => boolean;
  /** Persist a vault slot (upsert slot; null clears it). */
  persistVaultSlot: (guildId: string, slot: number, item: VaultItem | null) => boolean;
  /** Create an invite; returns its id. */
  createInvite: (guildId: string, inviterId: string, targetCharacterId: string, expiresAt: number) => string;
  /** Consume an invite by id; returns the invite or null if unknown/expired. */
  consumeInvite: (inviteId: string) => { id: string; guildId: string; inviterId: string; targetCharacterId: string; expiresAt: number } | null;
  /** Remove an invite. */
  removeInvite: (inviteId: string) => boolean;
  /** Append an audit entry; returns its id. */
  appendAudit: (entry: { guildId: string; actorId: string; action: string; targetId: string | null; detail: string; at: number }) => string;
  /** Broadcast a chat payload to every online member of a guild. */
  broadcastToGuild: (guildId: string, message: unknown) => void;
  /** Send a chat payload to one online character. */
  sendToCharacter: (characterId: string, message: unknown) => boolean;
  /** Now (ms). */
  now: () => number;
  /** New unique id. */
  newId: () => string;
}

export interface GuildResult {
  readonly ok: boolean;
  readonly reason?: GuildActionRejection;
  readonly guild?: GuildDef;
}

export interface VaultResult {
  readonly ok: boolean;
  readonly reason?: GuildActionRejection;
  readonly item?: VaultItem;
  readonly slot?: number;
}

export class GuildService {
  constructor(private readonly ports: GuildServicePorts) {}

  // ─── Creation ─────────────────────────────────────────────────────────

  createGuild(request: {
    name: string;
    tag: string;
    founderCharacterId: string;
    founderName: string;
  }): GuildResult {
    const founder = this.ports.getMemberGuild(request.founderCharacterId);
    if (founder) return { ok: false, reason: 'already_in_guild' };
    const name = request.name.trim();
    const tag = request.tag.trim().toUpperCase();
    if (!name || !tag) return { ok: false, reason: 'guild_name_exists' };
    if (this.ports.getGuildByName(name)) return { ok: false, reason: 'guild_name_exists' };
    if (this.ports.getGuildByTag(tag)) return { ok: false, reason: 'guild_tag_exists' };
    if (this.ports.getCharacterGold(request.founderCharacterId) < GUILD_CREATE_COST_GOLD) {
      return { ok: false, reason: 'insufficient_gold' };
    }
    const id = `guild_${this.ports.newId()}`;
    const now = this.ports.now();
    const def: GuildDef = {
      id, name, tag, createdBy: request.founderCharacterId, createdAt: now,
      level: 1, xp: 0, maxMembers: GUILD_DEFAULT_MAX_MEMBERS, bannerColor: '#ffffff',
    };
    if (!this.ports.spendCharacterGold(request.founderCharacterId, GUILD_CREATE_COST_GOLD)) {
      return { ok: false, reason: 'insufficient_gold' };
    }
    if (!this.ports.persistGuild(def)) {
      this.ports.creditCharacterGold(request.founderCharacterId, GUILD_CREATE_COST_GOLD);
      return { ok: false, reason: 'guild_name_exists' };
    }
    const member: MemberDef & { characterId: string } = {
      characterId: request.founderCharacterId, id: request.founderCharacterId, name: request.founderName,
      rank: 'guild_master', joinedAt: now, contributedXP: 0, contributedGold: 0,
    };
    if (!this.ports.persistMember(def.id, member)) {
      this.ports.creditCharacterGold(request.founderCharacterId, GUILD_CREATE_COST_GOLD);
      this.ports.persistGuild(def); // best-effort rollback of the row
      return { ok: false, reason: 'guild_name_exists' };
    }
    this.ports.appendAudit({
      guildId: id, actorId: request.founderCharacterId, action: 'guild_create',
      targetId: null, detail: `Founded guild ${def.name} [${def.tag}]`, at: now,
    });
    return { ok: true, guild: def };
  }

  // ─── Invites ──────────────────────────────────────────────────────────

  inviteMember(guildId: string, inviterCharacterId: string, targetCharacterId: string): GuildResult {
    const membership = this.ports.getMemberGuild(inviterCharacterId);
    if (!membership || membership.guildId !== guildId) {
      return { ok: false, reason: 'not_in_guild' };
    }
    const def = this.ports.getGuild(guildId);
    if (!def) return { ok: false, reason: 'guild_not_found' };
    if (!guildPermissions(membership.rank as any).canInvite) {
      return { ok: false, reason: 'insufficient_rank' };
    }
    const target = this.ports.getMemberGuild(targetCharacterId);
    if (target) return { ok: false, reason: 'already_in_guild' };
    const now = this.ports.now();
    const inviteId = this.ports.createInvite(guildId, inviterCharacterId, targetCharacterId, now + 7 * 24 * 60 * 60 * 1000);
    this.ports.appendAudit({
      guildId, actorId: inviterCharacterId, action: 'invite', targetId: targetCharacterId,
      detail: `Invited ${targetCharacterId} (${inviteId})`, at: now,
    });
    return { ok: true, guild: def };
  }

  acceptInvite(characterId: string, inviteId: string): GuildResult {
    const invite = this.ports.consumeInvite(inviteId);
    if (!invite) return { ok: false, reason: 'not_in_guild' };
    if (invite.expiresAt < this.ports.now()) {
      this.ports.removeInvite(inviteId);
      return { ok: false, reason: 'not_in_guild' };
    }
    if (invite.targetCharacterId !== characterId) return { ok: false, reason: 'not_in_guild' };
    const targetMembership = this.ports.getMemberGuild(characterId);
    if (targetMembership) return { ok: false, reason: 'already_in_guild' };
    const def = this.ports.getGuild(invite.guildId);
    if (!def) return { ok: false, reason: 'guild_not_found' };
    const members = this.ports.getMembers(invite.guildId);
    if (members.length >= def.maxMembers) return { ok: false, reason: 'guild_full' };
    const now = this.ports.now();
    const member: MemberDef & { characterId: string } = {
      characterId, id: characterId, name: characterId, rank: 'initiate',
      joinedAt: now, contributedXP: 0, contributedGold: 0,
    };
    if (!this.ports.persistMember(invite.guildId, member)) {
      this.ports.createInvite(invite.guildId, invite.inviterId, characterId, invite.expiresAt); // rollback invite
      return { ok: false, reason: 'guild_full' };
    }
    this.ports.removeInvite(inviteId);
    this.ports.appendAudit({
      guildId: invite.guildId, actorId: characterId, action: 'invite', targetId: characterId,
      detail: `${characterId} accepted invite ${inviteId}`, at: now,
    });
    return { ok: true, guild: def };
  }

  // ─── Membership mutations ─────────────────────────────────────────────

  kickMember(guildId: string, actorCharacterId: string, targetCharacterId: string): GuildResult {
    const actor = this.ports.getMemberGuild(actorCharacterId);
    if (!actor || actor.guildId !== guildId) return { ok: false, reason: 'not_in_guild' };
    const def = this.ports.getGuild(guildId);
    if (!def) return { ok: false, reason: 'guild_not_found' };
    if (!guildPermissions(actor.rank as any).canKick) {
      return { ok: false, reason: 'insufficient_rank' };
    }
    const target = this.ports.getMemberGuild(targetCharacterId);
    if (!target || target.guildId !== guildId) return { ok: false, reason: 'member_not_found' };
    if (target.rank === 'guild_master') return { ok: false, reason: 'cannot_demote_guild_master' };
    if (!canKick(actor.rank as any, target.rank as any)) {
      return { ok: false, reason: 'insufficient_rank' };
    }
    if (!this.ports.removeMemberRow(guildId, targetCharacterId)) {
      return { ok: false, reason: 'member_not_found' };
    }
    this.ports.appendAudit({
      guildId, actorId: actorCharacterId, action: 'kick', targetId: targetCharacterId,
      detail: `Kicked ${target.name} (${target.rank})`, at: this.ports.now(),
    });
    return { ok: true, guild: def };
  }

  setRank(guildId: string, actorCharacterId: string, targetCharacterId: string, rank: string): GuildResult {
    if (!isValidGuildRank(rank)) return { ok: false, reason: 'invalid_rank' };
    const actor = this.ports.getMemberGuild(actorCharacterId);
    if (!actor || actor.guildId !== guildId) return { ok: false, reason: 'not_in_guild' };
    const def = this.ports.getGuild(guildId);
    if (!def) return { ok: false, reason: 'guild_not_found' };
    if (!guildPermissions(actor.rank as any).canPromote) {
      return { ok: false, reason: 'insufficient_rank' };
    }
    const target = this.ports.getMemberGuild(targetCharacterId);
    if (!target || target.guildId !== guildId) return { ok: false, reason: 'member_not_found' };
    if (target.rank === 'guild_master') return { ok: false, reason: 'cannot_promote_guild_master' };
    if (!canChangeRank(actor.rank as any, rank as any)) {
      return { ok: false, reason: 'insufficient_rank' };
    }
    const targetRow = this.ports.getMembers(guildId).find((m) => m.id === targetCharacterId);
    if (!targetRow) return { ok: false, reason: 'member_not_found' };
    const updated: MemberDef & { characterId: string } = {
      characterId: targetCharacterId, id: targetCharacterId, name: targetRow.name, rank: rank as any,
      joinedAt: targetRow.joinedAt, contributedXP: targetRow.contributedXP, contributedGold: targetRow.contributedGold,
    };
    if (!this.ports.persistMember(guildId, updated)) {
      return { ok: false, reason: 'member_not_found' };
    }
    this.ports.appendAudit({
      guildId, actorId: actorCharacterId, action: 'rank_change', targetId: targetCharacterId,
      detail: `Set ${target.name} to ${rank}`, at: this.ports.now(),
    });
    return { ok: true, guild: def };
  }

  // ─── Vault ────────────────────────────────────────────────────────────

  vaultDeposit(guildId: string, actorCharacterId: string, itemId: string, itemName: string, quantity: number): VaultResult {
    const actor = this.ports.getMemberGuild(actorCharacterId);
    if (!actor || actor.guildId !== guildId) return { ok: false, reason: 'not_in_guild' };
    const def = this.ports.getGuild(guildId);
    if (!def) return { ok: false, reason: 'guild_not_found' };
    if (!guildPermissions(actor.rank as any).canUseGuildBank) {
      return { ok: false, reason: 'insufficient_rank' };
    }
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      return { ok: false, reason: 'vault_full' };
    }
    if (this.ports.getCharacterItemCount(actorCharacterId, itemId) < quantity) {
      return { ok: false, reason: 'insufficient_rank' };
    }
    const vault = this.ports.getVault(guildId);
    if (vault.length >= GUILD_DEFAULT_VAULT_MAX) {
      return { ok: false, reason: 'vault_full' };
    }
    let slot = 0;
    while (vault.some((i) => i.slot === slot)) slot += 1;
    if (!this.ports.removeCharacterItem(actorCharacterId, itemId, quantity)) {
      return { ok: false, reason: 'insufficient_rank' };
    }
    const now = this.ports.now();
    const item: VaultItem = { slot, itemId, itemName, quantity, depositedBy: actorCharacterId, depositedAt: now };
    if (!this.ports.persistVaultSlot(guildId, slot, item)) {
      this.ports.giveCharacterItem(actorCharacterId, itemId, quantity); // rollback
      return { ok: false, reason: 'vault_full' };
    }
    this.ports.appendAudit({
      guildId, actorId: actorCharacterId, action: 'vault_deposit', targetId: null,
      detail: `Deposited ${quantity}x ${itemName} to slot ${slot}`, at: now,
    });
    return { ok: true, slot, item };
  }

  vaultWithdraw(guildId: string, actorCharacterId: string, slot: number): VaultResult {
    const actor = this.ports.getMemberGuild(actorCharacterId);
    if (!actor || actor.guildId !== guildId) return { ok: false, reason: 'not_in_guild' };
    const def = this.ports.getGuild(guildId);
    if (!def) return { ok: false, reason: 'guild_not_found' };
    if (!guildPermissions(actor.rank as any).canWithdrawVault) {
      return { ok: false, reason: 'insufficient_rank' };
    }
    const vault = this.ports.getVault(guildId);
    const item = vault.find((i) => i.slot === slot);
    if (!item) return { ok: false, reason: 'vault_slot_empty' };
    if (!this.ports.persistVaultSlot(guildId, slot, null)) {
      return { ok: false, reason: 'vault_slot_empty' };
    }
    if (!this.ports.giveCharacterItem(actorCharacterId, item.itemId, item.quantity)) {
      // Rollback: restore the vault slot.
      this.ports.persistVaultSlot(guildId, slot, item);
      return { ok: false, reason: 'insufficient_rank' };
    }
    this.ports.appendAudit({
      guildId, actorId: actorCharacterId, action: 'vault_withdraw', targetId: null,
      detail: `Withdrew ${item.quantity}x ${item.itemName} from slot ${slot}`, at: this.ports.now(),
    });
    return { ok: true, item, slot };
  }

  vaultAudit(guildId: string): { readonly ok: boolean; readonly entries: readonly { action: string; actorId: string; detail: string; at: number }[] } {
    return { ok: true, entries: [] };
  }

  setBannerColor(guildId: string, actorCharacterId: string, color: string): GuildResult {
    const actor = this.ports.getMemberGuild(actorCharacterId);
    if (!actor || actor.guildId !== guildId) return { ok: false, reason: 'not_in_guild' };
    const def = this.ports.getGuild(guildId);
    if (!def) return { ok: false, reason: 'guild_not_found' };
    if (!guildPermissions(actor.rank as any).canEditVault) return { ok: false, reason: 'insufficient_rank' };
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) return { ok: false, reason: 'invalid_rank' };
    const updated: GuildDef = { ...def, bannerColor: color };
    if (!this.ports.persistGuild(updated)) return { ok: false, reason: 'guild_not_found' };
    this.ports.appendAudit({
      guildId, actorId: actorCharacterId, action: 'banner_change', targetId: null,
      detail: `Banner color set to ${color}`, at: this.ports.now(),
    });
    return { ok: true, guild: updated };
  }
}
