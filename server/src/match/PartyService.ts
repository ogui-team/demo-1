/**
 * Server-owned party membership.
 *
 * WHY THIS IS NOT IN `LobbyManager`
 * ---------------------------------
 * `LobbyManager` answers "which room is this socket in, and who is ready".
 * A party answers "who is this player grouping with", and it has to survive a
 * room change: the whole point is that the same party is allocated the same
 * dungeon instance, and that the group moves together when one member enters a
 * portal. Folding it into the room model would make the party die on the first
 * transfer.
 *
 * WHAT IS AND IS NOT VALIDATED HERE
 * ---------------------------------
 * Membership, capacity, leadership and invite expiry are SERVER rules and are
 * enforced here. The target player's existence and socket are resolved by the
 * caller (the connection layer owns the room/player lookup), so this module
 * stays free of transport and room types and can be tested with a two-line
 * socket double.
 */

import { WebSocket } from 'ws';
import {
  MAX_PARTY_SIZE,
  PARTY_INVITE_TTL_MS,
  isPartyFull,
  partyAfterRemoval,
  type PartyCommandResult,
  type PartyErrorCode,
  type PartyInviteState,
  type PartyMemberState,
  type PartyServerMessage,
  type PartyState,
} from '@shared/contracts';

export interface PartyMemberProfile {
  playerId: string;
  name: string;
  accountId: string;
  characterId?: string | null;
}

/** What the connection layer resolves a player id to. */
export interface PartyResolvablePlayer {
  profile: PartyMemberProfile;
  ws: WebSocket | null;
}

export interface PartyServiceOptions {
  /** Transport sink. Defaults to JSON over the socket, like every other server message. */
  send?: (ws: WebSocket, message: PartyServerMessage) => void;
  now?: () => number;
  newPartyId?: () => string;
}

interface PartyMemberRecord {
  profile: PartyMemberProfile;
  ws: WebSocket;
  joinedAtMs: number;
}

interface PartyRecord {
  id: string;
  leaderId: string;
  /** Insertion order is join order; leader migration reads it. */
  members: Map<string, PartyMemberRecord>;
}

interface InviteRecord extends PartyInviteState {
  /** Invitee, kept server-side; never sent to the inviter. */
  targetPlayerId: string;
}

const ERROR_MESSAGES: Record<PartyErrorCode, string> = {
  no_party: 'You are not in a party.',
  not_leader: 'Only the party leader can do that.',
  party_full: 'That party is full.',
  already_in_party: 'That player is already in a party.',
  not_found: 'That player could not be found.',
  self_target: 'You cannot invite yourself.',
  invite_expired: 'That invitation has expired.',
};

export class PartyService {
  private readonly parties = new Map<string, PartyRecord>();
  private readonly partyByPlayer = new Map<string, string>();
  private readonly invites = new Map<string, InviteRecord>();
  private readonly send: (ws: WebSocket, message: PartyServerMessage) => void;
  private readonly now: () => number;
  private readonly newPartyId: () => string;
  private partyCounter = 0;

  constructor(options: PartyServiceOptions = {}) {
    this.send = options.send ?? ((ws, message) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    });
    this.now = options.now ?? (() => Date.now());
    this.newPartyId = options.newPartyId ?? (() => `party_${++this.partyCounter}`);
  }

  // ── queries ────────────────────────────────────────────────────────────

  getPartyOf(playerId: string): PartyState | null {
    const partyId = this.partyByPlayer.get(playerId);
    if (!partyId) return null;
    return this.getParty(partyId);
  }

  getParty(partyId: string): PartyState | null {
    const party = this.parties.get(partyId);
    return party ? this.toState(party) : null;
  }

  list(): PartyState[] {
    return [...this.parties.values()].map((party) => this.toState(party));
  }

  // ── commands ───────────────────────────────────────────────────────────

  invite(
    inviter: { ws: WebSocket; profile: PartyMemberProfile },
    targetPlayerId: string,
    resolveTarget: (playerId: string) => PartyResolvablePlayer | null,
  ): PartyCommandResult {
    const target = resolveTarget(targetPlayerId);
    if (!target) return this.fail('not_found');
    if (target.profile.playerId === inviter.profile.playerId) return this.fail('self_target');
    if (this.partyByPlayer.has(target.profile.playerId)) return this.fail('already_in_party');

    const party = this.ensureParty(inviter.ws, inviter.profile);
    if (isPartyFull(this.toState(party), 1)) return this.fail('party_full');

    const invite: InviteRecord = {
      partyId: party.id,
      inviterPlayerId: inviter.profile.playerId,
      inviterName: inviter.profile.name,
      expiresAtMs: this.now() + PARTY_INVITE_TTL_MS,
      targetPlayerId: target.profile.playerId,
    };
    this.invites.set(this.inviteKey(invite.inviterPlayerId, invite.targetPlayerId), invite);

    if (target.ws) {
      this.send(target.ws, { type: 'PARTY_INVITE', invite: toInviteState(invite) });
    }
    return { ok: true };
  }

  accept(
    ws: WebSocket,
    profile: PartyMemberProfile,
    partyId: string,
    inviterPlayerId: string,
  ): PartyCommandResult {
    const key = this.inviteKey(inviterPlayerId, profile.playerId);
    const invite = this.invites.get(key);
    if (!invite || invite.partyId !== partyId || invite.expiresAtMs <= this.now()) {
      this.invites.delete(key);
      return this.fail('invite_expired');
    }

    if (this.partyByPlayer.has(profile.playerId)) return this.fail('already_in_party');

    const party = this.parties.get(partyId);
    if (!party) return this.fail('no_party');
    if (isPartyFull(this.toState(party), 1)) return this.fail('party_full');

    this.invites.delete(key);
    this.addMember(party, ws, profile);
    this.broadcast(party);
    this.notify(party, `${profile.name} joined the party.`);
    return { ok: true };
  }

  decline(
    partyId: string,
    inviterPlayerId: string,
    targetPlayerId: string,
  ): PartyCommandResult {
    const key = this.inviteKey(inviterPlayerId, targetPlayerId);
    const invite = this.invites.get(key);
    if (!invite || invite.partyId !== partyId) return this.fail('invite_expired');
    this.invites.delete(key);

    const party = this.parties.get(partyId);
    if (party) this.notify(party, 'The invitation was declined.', inviterPlayerId);
    return { ok: true };
  }

  leave(ws: WebSocket, playerId: string): PartyCommandResult {
    const partyId = this.partyByPlayer.get(playerId);
    if (!partyId) return this.fail('no_party');
    const party = this.parties.get(partyId);
    if (!party) return this.fail('no_party');

    this.removeMember(party, playerId);
    if (party.members.size === 0) {
      this.parties.delete(party.id);
      this.send(ws, { type: 'PARTY_STATE', party: null });
      return { ok: true };
    }

    this.reconcileLeader(party);
    this.broadcast(party);
    // The leaver is no longer a member, so the broadcast above does not reach
    // them; tell them explicitly or their panel keeps showing the old roster.
    this.send(ws, { type: 'PARTY_STATE', party: null });
    return { ok: true };
  }

  kick(actorId: string, targetPlayerId: string): PartyCommandResult {
    const party = this.requireLeader(actorId);
    if (!party) return this.fail('not_leader');
    const target = party.members.get(targetPlayerId);
    if (!target) return this.fail('not_found');
    if (party.leaderId === targetPlayerId) return this.fail('not_leader');

    this.removeMember(party, targetPlayerId);
    this.reconcileLeader(party);
    this.broadcast(party);
    this.send(target.ws, { type: 'PARTY_STATE', party: null });
    return { ok: true };
  }

  disband(actorId: string): PartyCommandResult {
    const party = this.requireLeader(actorId);
    if (!party) return this.fail('not_leader');

    for (const member of party.members.values()) {
      this.send(member.ws, { type: 'PARTY_STATE', party: null });
      this.partyByPlayer.delete(member.profile.playerId);
    }
    this.parties.delete(party.id);
    return { ok: true };
  }

  handleDisconnect(ws: WebSocket): void {
    for (const party of [...this.parties.values()]) {
      for (const [playerId, member] of party.members) {
        if (member.ws === ws) {
          this.leave(ws, playerId);
          return;
        }
      }
    }
  }

  // ── internals ──────────────────────────────────────────────────────────

  private ensureParty(ws: WebSocket, profile: PartyMemberProfile): PartyRecord {
    const existingId = this.partyByPlayer.get(profile.playerId);
    if (existingId) {
      const existing = this.parties.get(existingId);
      if (existing) return existing;
    }

    const party: PartyRecord = { id: this.newPartyId(), leaderId: profile.playerId, members: new Map() };
    this.parties.set(party.id, party);
    this.addMember(party, ws, profile);
    return party;
  }

  private addMember(party: PartyRecord, ws: WebSocket, profile: PartyMemberProfile): void {
    party.members.set(profile.playerId, {
      profile: { ...profile, characterId: profile.characterId ?? null },
      ws,
      joinedAtMs: this.now(),
    });
    this.partyByPlayer.set(profile.playerId, party.id);
  }

  private removeMember(party: PartyRecord, playerId: string): void {
    party.members.delete(playerId);
    this.partyByPlayer.delete(playerId);
  }

  /**
   * Leader migration is the SHARED rule, not a second copy.
   *
   * The service stores sockets alongside members, so it cannot call
   * `partyAfterRemoval` on the record directly. It converts to the wire state,
   * applies the shared rule, and reads the answer back — the same shape as
   * "two reads of one definition".
   */
  private reconcileLeader(party: PartyRecord): void {
    if (party.members.has(party.leaderId)) return;
    const after = partyAfterRemoval(this.toState(party), party.leaderId);
    party.leaderId = after?.leaderId ?? '';
  }

  private requireLeader(actorId: string): PartyRecord | null {
    const partyId = this.partyByPlayer.get(actorId);
    if (!partyId) return null;
    const party = this.parties.get(partyId);
    if (!party || party.leaderId !== actorId) return null;
    return party;
  }

  private toState(party: PartyRecord): PartyState {
    const members: PartyMemberState[] = [...party.members.values()]
      .sort((left, right) => left.joinedAtMs - right.joinedAtMs)
      .map((member) => ({
        playerId: member.profile.playerId,
        name: member.profile.name,
        accountId: member.profile.accountId,
        characterId: member.profile.characterId ?? null,
        isLeader: member.profile.playerId === party.leaderId,
        joinedAtMs: member.joinedAtMs,
      }));
    return {
      partyId: party.id,
      leaderId: party.leaderId,
      maxSize: MAX_PARTY_SIZE,
      members,
    };
  }

  private broadcast(party: PartyRecord): void {
    const state = this.toState(party);
    for (const member of party.members.values()) {
      this.send(member.ws, { type: 'PARTY_STATE', party: state });
    }
  }

  private notify(party: PartyRecord, message: string, onlyPlayerId?: string): void {
    for (const member of party.members.values()) {
      if (onlyPlayerId && member.profile.playerId !== onlyPlayerId) continue;
      this.send(member.ws, { type: 'PARTY_EVENT', message });
    }
  }

  private fail(reason: PartyErrorCode): PartyCommandResult {
    return { ok: false, reason, message: ERROR_MESSAGES[reason] };
  }

  private inviteKey(inviterPlayerId: string, targetPlayerId: string): string {
    return `${inviterPlayerId}:${targetPlayerId}`;
  }
}

function toInviteState(invite: InviteRecord): PartyInviteState {
  return {
    partyId: invite.partyId,
    inviterPlayerId: invite.inviterPlayerId,
    inviterName: invite.inviterName,
    expiresAtMs: invite.expiresAtMs,
  };
}