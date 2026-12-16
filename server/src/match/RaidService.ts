/**
 * Server-owned raid membership — the 16-player extension of the party.
 *
 * A raid is a widened party (see `raid.ts` contracts): conversion keeps the
 * people and adds subgroups, roles, assists and a ready check. This service
 * owns membership/roles/capacity exactly like `PartyService` owns parties;
 * the connection layer resolves sockets and executes the instance transfer
 * (`startInstance` only RETURNS the allocation — moving 16 sockets between
 * sessions is the lobby's job, not membership's).
 */

import { WebSocket } from 'ws';
import {
  MAX_RAID_SIZE,
  MIN_RAID_SIZE,
  RAID_READY_CHECK_DURATION_MS,
  PARTY_INVITE_TTL_MS,
  nextRaidSubgroup,
  type PartyState,
  type RaidCommand,
  type RaidCommandResult,
  type RaidErrorCode,
  type RaidGroupState,
  type RaidMemberState,
  type RaidReadyCheck,
  type RaidRole,
  type RaidServerMessage,
} from '@shared/contracts';
import type { PartyMemberProfile, PartyResolvablePlayer } from './PartyService';

export interface RaidServiceOptions {
  send?: (ws: WebSocket, message: RaidServerMessage) => void;
  now?: () => number;
  newRaidId?: () => string;
}

export interface RaidPartySource {
  getPartyOf: (playerId: string) => PartyState | null;
  disband: (actorPlayerId: string) => void;
}

export interface RaidStartAllocation {
  readonly groupKey: string;
  readonly dungeonId: string;
  readonly members: ReadonlyArray<{ readonly playerId: string; readonly ws: WebSocket }>;
}

interface RaidMemberRecord {
  profile: PartyMemberProfile;
  ws: WebSocket | null;
  role: RaidRole;
  subgroup: number;
  joinedAtMs: number;
}

interface RaidRecord {
  id: string;
  leaderId: string;
  assistIds: Set<string>;
  members: Map<string, RaidMemberRecord>;
  readyCheck: RaidReadyCheck | null;
  readyCheckCounter: number;
}

interface RaidInviteRecord {
  raidId: string;
  inviterPlayerId: string;
  inviterName: string;
  expiresAtMs: number;
  targetPlayerId: string;
}

const ERROR_MESSAGES: Record<RaidErrorCode, string> = {
  no_raid: 'You are not in a raid.',
  not_leader: 'Only the raid leader can do that.',
  not_assist: 'Only the leader or an assist can do that.',
  raid_full: 'That raid is full.',
  too_small: 'A raid needs at least 6 players to start.',
  already_in_raid: 'That player is already in a raid.',
  not_found: 'That player could not be found.',
  self_target: 'You cannot target yourself.',
  invalid_role: 'Unknown raid role.',
  invalid_subgroup: 'Subgroups are 0 to 3.',
  no_ready_check: 'No ready check is running.',
  unknown_command: 'Unknown raid command.',
};

const VALID_ROLES: readonly string[] = ['tank', 'healer', 'dps'];

export class RaidService {
  private readonly raids = new Map<string, RaidRecord>();
  private readonly raidByPlayer = new Map<string, string>();
  private readonly invites = new Map<string, RaidInviteRecord>();
  private readonly send: (ws: WebSocket, message: RaidServerMessage) => void;
  private readonly now: () => number;
  private readonly newRaidId: () => string;
  private raidCounter = 0;

  constructor(options: RaidServiceOptions = {}) {
    this.send = options.send ?? ((ws, message) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    });
    this.now = options.now ?? (() => Date.now());
    this.newRaidId = options.newRaidId ?? (() => `raid_${++this.raidCounter}`);
  }

  // ── queries ────────────────────────────────────────────────────────────

  getRaidOf(playerId: string): RaidGroupState | null {
    const raidId = this.raidByPlayer.get(playerId);
    if (!raidId) return null;
    const raid = this.raids.get(raidId);
    return raid ? this.toState(raid) : null;
  }

  list(): RaidGroupState[] {
    return [...this.raids.values()].map((raid) => this.toState(raid));
  }

  /** Session player ids of a player's raid (for chat routing); null if none. */
  memberIdsOf(playerId: string): readonly string[] | null {
    const raidId = this.raidByPlayer.get(playerId);
    const raid = raidId ? this.raids.get(raidId) : undefined;
    return raid ? [...raid.members.keys()] : null;
  }

  // ── command dispatch ───────────────────────────────────────────────────

  handleCommand(
    actor: { ws: WebSocket; profile: PartyMemberProfile },
    command: RaidCommand,
    resolve: (playerId: string) => PartyResolvablePlayer | null,
    partySource?: RaidPartySource,
  ): RaidCommandResult & { startAllocation?: RaidStartAllocation } {
    switch (command.type) {
      case 'RAID_CONVERT_FROM_PARTY':
        return this.convertFromParty(actor, resolve, partySource);
      case 'RAID_INVITE':
        return this.invite(actor, command.targetPlayerId, resolve);
      case 'RAID_INVITE_ACCEPT':
        return this.accept(actor.ws, actor.profile, command.raidId, command.inviterPlayerId);
      case 'RAID_INVITE_DECLINE': {
        this.invites.delete(this.inviteKey(command.inviterPlayerId, actor.profile.playerId));
        return { ok: true };
      }
      case 'RAID_SET_ROLE':
        return this.setRole(actor.profile.playerId, command.targetPlayerId, command.role);
      case 'RAID_MOVE_SUBGROUP':
        return this.moveSubgroup(actor.profile.playerId, command.targetPlayerId, command.subgroup);
      case 'RAID_SET_ASSIST':
        return this.setAssist(actor.profile.playerId, command.targetPlayerId, command.assist);
      case 'RAID_READY_CHECK_START':
        return this.readyCheckStart(actor.profile.playerId);
      case 'RAID_READY_CHECK_RESPONSE':
        return this.readyCheckRespond(actor.profile.playerId, command.ready);
      case 'RAID_START_INSTANCE':
        return this.startInstance(actor.profile.playerId, command.dungeonId);
      case 'RAID_LEAVE':
        return this.leave(actor.ws, actor.profile.playerId);
      default:
        console.warn('[RaidService] Unknown raid command, rejected', { type: (command as { type: string }).type });
        return this.fail('unknown_command');
    }
  }

  // ── membership ─────────────────────────────────────────────────────────

  convertFromParty(
    actor: { ws: WebSocket; profile: PartyMemberProfile },
    resolve: (playerId: string) => PartyResolvablePlayer | null,
    partySource?: RaidPartySource,
  ): RaidCommandResult {
    if (this.raidByPlayer.has(actor.profile.playerId)) return this.fail('already_in_raid');
    const party = partySource?.getPartyOf(actor.profile.playerId) ?? null;

    const raid: RaidRecord = {
      id: this.newRaidId(),
      leaderId: actor.profile.playerId,
      assistIds: new Set(),
      members: new Map(),
      readyCheck: null,
      readyCheckCounter: 0,
    };
    this.raids.set(raid.id, raid);

    const seedMembers: PartyMemberProfile[] = party
      ? party.members.map((m) => ({ playerId: m.playerId, name: m.name, accountId: m.accountId, characterId: m.characterId }))
      : [actor.profile];
    for (const profile of seedMembers) {
      if (this.raidByPlayer.has(profile.playerId)) continue;
      if (raid.members.size >= MAX_RAID_SIZE) break;
      const resolved = profile.playerId === actor.profile.playerId
        ? { profile, ws: actor.ws }
        : resolve(profile.playerId);
      this.addMember(raid, resolved?.ws ?? null, resolved?.profile ?? profile);
    }
    // The party is consumed by the conversion: one membership, one owner.
    if (party && partySource) partySource.disband(actor.profile.playerId);

    this.broadcast(raid);
    this.notify(raid, `${actor.profile.name} converted the group to a raid.`);
    return { ok: true };
  }

  invite(
    inviter: { ws: WebSocket; profile: PartyMemberProfile },
    targetPlayerId: string,
    resolve: (playerId: string) => PartyResolvablePlayer | null,
  ): RaidCommandResult {
    const raid = this.requireRaid(inviter.profile.playerId);
    if (!raid) return this.fail('no_raid');
    if (!this.canManage(raid, inviter.profile.playerId)) return this.fail('not_assist');
    const target = resolve(targetPlayerId);
    if (!target) return this.fail('not_found');
    if (target.profile.playerId === inviter.profile.playerId) return this.fail('self_target');
    if (this.raidByPlayer.has(target.profile.playerId)) return this.fail('already_in_raid');
    if (raid.members.size >= MAX_RAID_SIZE) return this.fail('raid_full');

    const invite: RaidInviteRecord = {
      raidId: raid.id,
      inviterPlayerId: inviter.profile.playerId,
      inviterName: inviter.profile.name,
      expiresAtMs: this.now() + PARTY_INVITE_TTL_MS,
      targetPlayerId: target.profile.playerId,
    };
    this.invites.set(this.inviteKey(invite.inviterPlayerId, invite.targetPlayerId), invite);
    if (target.ws) {
      this.send(target.ws, {
        type: 'RAID_EVENT',
        message: `${inviter.profile.name} invited you to a raid. Accept in the raid panel.`,
      });
    }
    return { ok: true };
  }

  accept(
    ws: WebSocket,
    profile: PartyMemberProfile,
    raidId: string,
    inviterPlayerId: string,
  ): RaidCommandResult {
    const key = this.inviteKey(inviterPlayerId, profile.playerId);
    const invite = this.invites.get(key);
    if (!invite || invite.raidId !== raidId || invite.expiresAtMs <= this.now()) {
      this.invites.delete(key);
      return this.fail('not_found');
    }
    if (this.raidByPlayer.has(profile.playerId)) return this.fail('already_in_raid');
    const raid = this.raids.get(raidId);
    if (!raid) return this.fail('no_raid');
    if (raid.members.size >= MAX_RAID_SIZE) return this.fail('raid_full');
    this.invites.delete(key);
    this.addMember(raid, ws, profile);
    this.broadcast(raid);
    this.notify(raid, `${profile.name} joined the raid.`);
    return { ok: true };
  }

  leave(ws: WebSocket | null, playerId: string): RaidCommandResult {
    const raid = this.requireRaid(playerId);
    if (!raid) return this.fail('no_raid');
    raid.members.delete(playerId);
    this.raidByPlayer.delete(playerId);
    raid.assistIds.delete(playerId);
    if (raid.readyCheck) {
      const responses = { ...raid.readyCheck.responses };
      delete responses[playerId];
      raid.readyCheck = { ...raid.readyCheck, responses };
    }
    if (raid.members.size === 0) {
      this.raids.delete(raid.id);
      return { ok: true };
    }
    if (raid.leaderId === playerId) {
      const successor = [...raid.members.entries()]
        .sort((a, b) => a[1].joinedAtMs - b[1].joinedAtMs)[0];
      if (successor) raid.leaderId = successor[0];
    }
    this.sendStateTo(ws);
    this.broadcast(raid);
    return { ok: true };
  }

  // ── roles / subgroups / assists ────────────────────────────────────────

  setRole(actorId: string, targetPlayerId: string, role: RaidRole): RaidCommandResult {
    const raid = this.requireRaid(actorId);
    if (!raid) return this.fail('no_raid');
    if (!this.canManage(raid, actorId)) return this.fail('not_assist');
    if (!(VALID_ROLES as readonly string[]).includes(role)) return this.fail('invalid_role');
    const member = raid.members.get(targetPlayerId);
    if (!member) return this.fail('not_found');
    member.role = role;
    this.broadcast(raid);
    return { ok: true };
  }

  moveSubgroup(actorId: string, targetPlayerId: string, subgroup: number): RaidCommandResult {
    const raid = this.requireRaid(actorId);
    if (!raid) return this.fail('no_raid');
    if (!this.canManage(raid, actorId)) return this.fail('not_assist');
    if (!Number.isInteger(subgroup) || subgroup < 0 || subgroup > 3) return this.fail('invalid_subgroup');
    const member = raid.members.get(targetPlayerId);
    if (!member) return this.fail('not_found');
    const inGroup = [...raid.members.values()].filter((m) => m.subgroup === subgroup).length;
    if (member.subgroup !== subgroup && inGroup >= 4) return this.fail('raid_full');
    member.subgroup = subgroup;
    this.broadcast(raid);
    return { ok: true };
  }

  setAssist(actorId: string, targetPlayerId: string, assist: boolean): RaidCommandResult {
    const raid = this.requireRaid(actorId);
    if (!raid) return this.fail('no_raid');
    if (raid.leaderId !== actorId) return this.fail('not_leader');
    if (!raid.members.has(targetPlayerId)) return this.fail('not_found');
    if (assist) raid.assistIds.add(targetPlayerId);
    else raid.assistIds.delete(targetPlayerId);
    this.broadcast(raid);
    return { ok: true };
  }

  // ── ready check ────────────────────────────────────────────────────────

  readyCheckStart(actorId: string): RaidCommandResult {
    const raid = this.requireRaid(actorId);
    if (!raid) return this.fail('no_raid');
    if (!this.canManage(raid, actorId)) return this.fail('not_assist');
    const now = this.now();
    const responses: Record<string, RaidReadyCheck['responses'][string]> = {};
    for (const id of raid.members.keys()) responses[id] = 'pending';
    raid.readyCheckCounter += 1;
    raid.readyCheck = {
      checkId: `rc_${raid.readyCheckCounter}`,
      leaderId: actorId,
      startedAtMs: now,
      expiresAtMs: now + RAID_READY_CHECK_DURATION_MS,
      responses,
    };
    this.broadcastReadyCheck(raid);
    return { ok: true };
  }

  readyCheckRespond(playerId: string, ready: boolean): RaidCommandResult {
    const raid = this.requireRaid(playerId);
    if (!raid) return this.fail('no_raid');
    const check = raid.readyCheck;
    if (!check || check.expiresAtMs <= this.now()) return this.fail('no_ready_check');
    raid.readyCheck = {
      ...check,
      responses: { ...check.responses, [playerId]: ready ? 'ready' : 'not_ready' },
    };
    this.broadcastReadyCheck(raid);
    return { ok: true };
  }

  // ── instance start ─────────────────────────────────────────────────────

  startInstance(actorId: string, dungeonId: string): RaidCommandResult & { startAllocation?: RaidStartAllocation } {
    const raid = this.requireRaid(actorId);
    if (!raid) return this.fail('no_raid');
    if (raid.leaderId !== actorId) return this.fail('not_leader');
    if (!dungeonId) return this.fail('not_found');
    if (raid.members.size < MIN_RAID_SIZE) return this.fail('too_small');
    const members: Array<{ playerId: string; ws: WebSocket }> = [];
    for (const [playerId, member] of raid.members) {
      if (member.ws) members.push({ playerId, ws: member.ws });
    }
    return {
      ok: true,
      startAllocation: { groupKey: raid.id, dungeonId, members },
    };
  }

  /** Disconnect cleanup: same rule as leave, without a socket to answer. */
  removePlayer(playerId: string): void {
    this.leave(null, playerId);
  }

  /** Socket-close cleanup (mirrors PartyService.handleDisconnect). */
  handleDisconnect(ws: WebSocket): void {
    for (const raid of this.raids.values()) {
      for (const [playerId, member] of raid.members) {
        if (member.ws === ws) {
          this.leave(ws, playerId);
          return;
        }
      }
    }
  }

  // ── internals ──────────────────────────────────────────────────────────

  private requireRaid(playerId: string): RaidRecord | null {
    const raidId = this.raidByPlayer.get(playerId);
    return raidId ? this.raids.get(raidId) ?? null : null;
  }

  private canManage(raid: RaidRecord, playerId: string): boolean {
    return raid.leaderId === playerId || raid.assistIds.has(playerId);
  }

  private addMember(raid: RaidRecord, ws: WebSocket | null, profile: PartyMemberProfile): void {
    if (raid.members.has(profile.playerId)) return;
    const subgroup = nextRaidSubgroup({ members: this.toState(raid).members });
    raid.members.set(profile.playerId, {
      profile,
      ws,
      role: 'dps',
      subgroup,
      joinedAtMs: this.now(),
    });
    this.raidByPlayer.set(profile.playerId, raid.id);
  }

  private toState(raid: RaidRecord): RaidGroupState {
    const members: RaidMemberState[] = [...raid.members.entries()].map(([playerId, member]) => ({
      playerId,
      name: member.profile.name,
      accountId: member.profile.accountId,
      characterId: member.profile.characterId ?? null,
      isLeader: raid.leaderId === playerId,
      role: member.role,
      subgroup: member.subgroup,
      joinedAtMs: member.joinedAtMs,
    }));
    return {
      raidId: raid.id,
      leaderId: raid.leaderId,
      assistIds: [...raid.assistIds],
      maxSize: MAX_RAID_SIZE,
      members,
    };
  }

  private broadcast(raid: RaidRecord): void {
    const message: RaidServerMessage = { type: 'RAID_STATE', raid: this.toState(raid) };
    for (const member of raid.members.values()) {
      if (member.ws) this.send(member.ws, message);
    }
  }

  private broadcastReadyCheck(raid: RaidRecord): void {
    if (!raid.readyCheck) return;
    const message: RaidServerMessage = { type: 'RAID_READY_CHECK', check: raid.readyCheck };
    for (const member of raid.members.values()) {
      if (member.ws) this.send(member.ws, message);
    }
  }

  private notify(raid: RaidRecord, text: string): void {
    const message: RaidServerMessage = { type: 'RAID_EVENT', message: text };
    for (const member of raid.members.values()) {
      if (member.ws) this.send(member.ws, message);
    }
  }

  private sendStateTo(ws: WebSocket | null): void {
    if (ws) this.send(ws, { type: 'RAID_STATE', raid: null });
  }

  private inviteKey(inviterPlayerId: string, targetPlayerId: string): string {
    return `${inviterPlayerId}:${targetPlayerId}`;
  }

  private fail(reason: RaidErrorCode): RaidCommandResult {
    return { ok: false, reason, message: ERROR_MESSAGES[reason] };
  }
}
