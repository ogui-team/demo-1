import { describe, expect, it } from 'vitest';
import { GuildService, type GuildServicePorts } from '../../server/src/gameplay/GuildService';

// E5: guilds — server-authoritative membership, rank, vault and banner.
// All ports are synchronous, so a guild mutation is one tick: check → mutate →
// persist → broadcast. These tests drive the service through injected fake
// ports and assert the resulting state transitions.

function fakeWorld() {
  const guilds = new Map<string, { def: any; members: Map<string, any>; vault: Map<number, any>; audit: any[] }>();
  const invites = new Map<string, { id: string; guildId: string; inviterId: string; targetCharacterId: string; expiresAt: number }>();
  const characters = new Map<string, { guildId: string | null; rank: string | null; name: string; gold: number; items: Map<string, number> }>();
  let idSeq = 0;

  const countOf = (characterId: string, itemId: string): number =>
    characters.get(characterId)!.items.get(itemId) ?? 0;
  const add = (characterId: string, itemId: string, count: number): void => {
    const items = characters.get(characterId)!.items;
    items.set(itemId, (items.get(itemId) ?? 0) + count);
  };

  const ports: GuildServicePorts = {
    getMemberGuild: (characterId: string) => {
      const c = characters.get(characterId);
      if (c?.guildId) return { guildId: c.guildId, rank: c.rank!, name: c.name };
      const gm = [...guilds.values()].find((g) => g.members.has(characterId));
      if (gm) {
        const m = gm.members.get(characterId)!;
        return { guildId: gm.def.id, rank: m.rank, name: m.name };
      }
      return null;
    },
    getGuild: (guildId) => guilds.get(guildId)?.def ?? null,
    getMembers: (guildId) => {
      const m = guilds.get(guildId)!.members;
      return [...m.values()].map((x) => ({
        characterId: x.id, id: x.id, name: x.name, rank: x.rank, joinedAt: x.joinedAt,
        contributedXP: x.contributedXP, contributedGold: x.contributedGold,
      }));
    },
    getVault: (guildId) => [...guilds.get(guildId)!.vault.values()],
    getInvites: () => [],
    getGuildByName: (name) => {
      const g = [...guilds.values()].find((x) => x.def.name === name);
      return g ? g.def.id : null;
    },
    getGuildByTag: (tag) => {
      const g = [...guilds.values()].find((x) => x.def.tag === tag);
      return g ? g.def.id : null;
    },
    createInvite: (guildId, inviterId, targetCharacterId, expiresAt) => {
      const id = `invite_${guildId}_${targetCharacterId}`;
      invites.set(id, { id, guildId, inviterId, targetCharacterId, expiresAt });
      return id;
    },
    consumeInvite: (inviteId) => {
      const inv = invites.get(inviteId);
      if (!inv) return null;
      invites.delete(inviteId);
      return inv;
    },
    removeInvite: (inviteId) => invites.delete(inviteId),
    persistGuild: (guild) => {
      const g = guilds.get(guild.id) || { def: guild, members: new Map(), vault: new Map(), audit: [] };
      g.def = guild;
      guilds.set(guild.id, g);
      return true;
    },
    persistMember: (guildId, member) => {
      guilds.get(guildId)!.members.set(member.characterId, member);
      return true;
    },
    removeMemberRow: (guildId, characterId) => guilds.get(guildId)!.members.delete(characterId),
    persistVaultSlot: (guildId, slot, item) => {
      if (item) guilds.get(guildId)!.vault.set(slot, item);
      else guilds.get(guildId)!.vault.delete(slot);
      return true;
    },
    appendAudit: (entry) => {
      guilds.get(entry.guildId)!.audit.push(entry);
      return `audit_${entry.guildId}_${entry.at}`;
    },
    broadcastToGuild: () => undefined,
    sendToCharacter: () => true,
    now: () => Date.now(),
    newId: () => `g${++idSeq}`,
    getCharacterGold: (characterId) => characters.get(characterId)!.gold,
    spendCharacterGold: (characterId, amount) => {
      if (characters.get(characterId)!.gold < amount) return false;
      characters.get(characterId)!.gold -= amount;
      return true;
    },
    creditCharacterGold: (characterId, amount) => {
      characters.get(characterId)!.gold += amount;
      return true;
    },
    getCharacterItemCount: countOf,
    removeCharacterItem: (characterId: string, itemId: string, count: number) => {
      if (countOf(characterId, itemId) < count) return false;
      add(characterId, itemId, -count);
      return true;
    },
    giveCharacterItem: (characterId: string, itemId: string, count: number) => {
      add(characterId, itemId, count);
      return true;
    },
  }
  return { ports, characters, guilds, countOf, add };
}

function char(world: ReturnType<typeof fakeWorld>, id: string, name: string, gold = 5000): void {
  world.characters.set(id, { guildId: null, rank: null, name, gold, items: new Map() });
}

describe('GuildService', () => {
  it('creates a guild, deducts founder gold and persists membership', () => {
    const world = fakeWorld();
    char(world, 'founder', 'Founder', 2000);
    const service = new GuildService(world.ports);

    const created = service.createGuild({ name: 'The Dawn', tag: 'dawn', founderCharacterId: 'founder', founderName: 'Founder' });
    expect(created.ok).toBe(true);
    expect(created.guild!.name).toBe('The Dawn');
    expect(created.guild!.tag).toBe('DAWN');
    expect(created.guild!.bannerColor).toBe('#ffffff');
    expect(world.characters.get('founder')!.gold).toBe(1000);
    const guild = world.guilds.get(created.guild!.id)!;
    const member = guild.members.get('founder')!;
    expect(member.rank).toBe('guild_master');
    expect(guild.audit.length).toBe(1);
  })

  it('refuses guild creation for wrong preconditions', () => {
    const world = fakeWorld();
    char(world, 'founder', 'Founder', 2000);
    char(world, 'other', 'Other', 2000);
    const service = new GuildService(world.ports);

    char(world, 'poor', 'Poor', 100);
    expect(service.createGuild({ name: 'Poor', tag: 'poor', founderCharacterId: 'poor', founderName: 'Poor' }).reason).toBe('insufficient_gold');

    service.createGuild({ name: 'First', tag: 'first', founderCharacterId: 'founder', founderName: 'Founder' });
    expect(service.createGuild({ name: 'Second', tag: 'second', founderCharacterId: 'founder', founderName: 'Founder' }).reason).toBe('already_in_guild');

    expect(service.createGuild({ name: 'First', tag: 'diff', founderCharacterId: 'other', founderName: 'Other' }).reason).toBe('guild_name_exists');
    expect(service.createGuild({ name: 'Diff', tag: 'first', founderCharacterId: 'other', founderName: 'Other' }).reason).toBe('guild_tag_exists');

    expect(service.createGuild({ name: '', tag: 't', founderCharacterId: 'other', founderName: 'Other' }).reason).toBe('guild_name_exists');
  })

  it('invites and accepts a member', () => {
    const world = fakeWorld();
    char(world, 'founder', 'Founder', 2000);
    char(world, 'recruit', 'Recruit', 100);
    const service = new GuildService(world.ports);
    const created = service.createGuild({ name: 'The Dawn', tag: 'dawn', founderCharacterId: 'founder', founderName: 'Founder' });
    const gid = created.guild!.id;

    const invite = service.inviteMember(gid, 'founder', 'recruit');
    expect(invite.ok).toBe(true);

    const accepted = service.acceptInvite('recruit', `invite_${gid}_recruit`);
    expect(accepted.ok).toBe(true);
    const member = world.guilds.get(gid)!.members.get('recruit')!;
    expect(member.rank).toBe('initiate');
    expect(world.ports.getMemberGuild('recruit')?.guildId).toBe(gid);
  })

  it('kick enforces rank and cannot kick the guild master', () => {
    const world = fakeWorld();
    char(world, 'founder', 'Founder', 2000);
    char(world, 'officer', 'Officer', 100);
    char(world, 'member', 'Member', 100);
    const service = new GuildService(world.ports);
    const created = service.createGuild({ name: 'The Dawn', tag: 'dawn', founderCharacterId: 'founder', founderName: 'Founder' });
    const gid = created.guild!.id;
    service.inviteMember(gid, 'founder', 'officer');
    service.acceptInvite('officer', `invite_${gid}_officer`);
    world.guilds.get(gid)!.members.get('officer')!.rank = 'officer';
    service.inviteMember(gid, 'founder', 'member');
    service.acceptInvite('member', `invite_${gid}_member`);

    expect(service.kickMember(gid, 'member', 'officer').reason).toBe('insufficient_rank');
    expect(service.kickMember(gid, 'officer', 'founder').reason).toBe('cannot_demote_guild_master');
    expect(service.kickMember(gid, 'officer', 'member').ok).toBe(true);
    expect(world.guilds.get(gid)!.members.has('member')).toBe(false);
    expect(world.guilds.get(gid)!.audit.some((a: any) => a.action === 'kick')).toBe(true);
  })

  it('setRank enforces rank and cannot touch the guild master', () => {
    const world = fakeWorld();
    char(world, 'founder', 'Founder', 2000);
    char(world, 'officer', 'Officer', 100);
    char(world, 'member', 'Member', 100);
    const service = new GuildService(world.ports);
    const created = service.createGuild({ name: 'The Dawn', tag: 'dawn', founderCharacterId: 'founder', founderName: 'Founder' });
    const gid = created.guild!.id;
    service.inviteMember(gid, 'founder', 'officer');
    service.acceptInvite('officer', `invite_${gid}_officer`);
    world.guilds.get(gid)!.members.get('officer')!.rank = 'officer';

    service.inviteMember(gid, 'founder', 'member');
    service.acceptInvite('member', `invite_${gid}_member`);
    expect(service.setRank(gid, 'member', 'officer', 'veteran').reason).toBe('insufficient_rank');
    expect(service.setRank(gid, 'officer', 'founder', 'officer').reason).toBe('cannot_promote_guild_master');
    expect(service.setRank(gid, 'officer', 'member', 'veteran').ok).toBe(true);
    expect(world.guilds.get(gid)!.members.get('member')!.rank).toBe('veteran');
  })

  it('vault deposit and withdraw are atomic', () => {
    const world = fakeWorld();
    char(world, 'founder', 'Founder', 2000);
    char(world, 'member', 'Member', 100);
    const service = new GuildService(world.ports);
    const created = service.createGuild({ name: 'The Dawn', tag: 'dawn', founderCharacterId: 'founder', founderName: 'Founder' });
    const gid = created.guild!.id;
    service.inviteMember(gid, 'founder', 'member');
    service.acceptInvite('member', `invite_${gid}_member`);
    world.guilds.get(gid)!.members.get('member')!.rank = 'member';
    world.add('member', 'iron_ore', 5);

    const deposit = service.vaultDeposit(gid, 'member', 'iron_ore', 'Iron Ore', 5);
    expect(deposit.ok).toBe(true);
    expect(deposit.item).toEqual({ itemId: 'iron_ore', itemName: 'Iron Ore', quantity: 5, depositedBy: 'member', depositedAt: expect.any(Number), slot: deposit.slot });
    expect(world.countOf('member', 'iron_ore')).toBe(0);
    expect(world.guilds.get(gid)!.vault.get(deposit.slot!)!.itemId).toBe('iron_ore');

    const withdraw = service.vaultWithdraw(gid, 'member', deposit.slot!);
    expect(withdraw.ok).toBe(true);
    expect(withdraw.item?.itemId).toBe('iron_ore');
    expect(world.countOf('member', 'iron_ore')).toBe(5);
    expect(world.guilds.get(gid)!.vault.has(deposit.slot!)).toBe(false);

    char(world, 'initiate', 'Initiate', 100);
    service.inviteMember(gid, 'founder', 'initiate');
    service.acceptInvite('initiate', `invite_${gid}_initiate`);
    expect(service.vaultWithdraw(gid, 'initiate', 999).reason).toBe('insufficient_rank');
  })

  it('setBannerColor enforces rank and validates color', () => {
    const world = fakeWorld();
    char(world, 'founder', 'Founder', 2000);
    char(world, 'member', 'Member', 100);
    const service = new GuildService(world.ports);
    const created = service.createGuild({ name: 'The Dawn', tag: 'dawn', founderCharacterId: 'founder', founderName: 'Founder' });
    const gid = created.guild!.id;
    service.inviteMember(gid, 'founder', 'member');
    service.acceptInvite('member', `invite_${gid}_member`);

    expect(service.setBannerColor(gid, 'member', '#ff0000').reason).toBe('insufficient_rank');
    expect(service.setBannerColor(gid, 'founder', 'not-a-color').reason).toBe('invalid_rank');
    expect(service.setBannerColor(gid, 'founder', '#ff0000').ok).toBe(true);
    expect(world.guilds.get(gid)!.def.bannerColor).toBe('#ff0000');
  })
})
