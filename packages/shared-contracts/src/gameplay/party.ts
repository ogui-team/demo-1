/**
 * Party — the server-owned group that enters an instanced dungeon together.
 *
 * A lobby is a room's seat list. A party is a social unit that outlives the
 * room and names the group an instance is allocated for. The server owns
 * membership; the client receives `PartyState` and renders it. The only shared
 * rule is the size cap, derived from the same profile that sizes dungeons.
 */

import { MMO_HETZNER_STARTER_PROFILE } from '../world/dungeon-portals';

/** One number, two consumers: the party cap and the dungeon instance cap. */
export const MAX_PARTY_SIZE = MMO_HETZNER_STARTER_PROFILE.dungeonInstanceMaxPlayersDefault;

/** How long an invite stays answerable before the addressee must be re-invited. */
export const PARTY_INVITE_TTL_MS = 60_000;

export type PartyErrorCode =
  | 'no_party'
  | 'not_leader'
  | 'party_full'
  | 'already_in_party'
  | 'not_found'
  | 'self_target'
  | 'invite_expired';

export interface PartyMemberState {
  readonly playerId: string;
  readonly name: string;
  readonly accountId: string;
  readonly characterId: string | null;
  readonly isLeader: boolean;
  readonly joinedAtMs: number;
}

export interface PartyState {
  readonly partyId: string;
  readonly leaderId: string;
  readonly maxSize: number;
  readonly members: readonly PartyMemberState[];
}

export interface PartyInviteState {
  readonly partyId: string;
  readonly inviterPlayerId: string;
  readonly inviterName: string;
  readonly expiresAtMs: number;
}

export type PartyCommand =
  | { readonly type: 'PARTY_INVITE'; readonly targetPlayerId: string }
  | { readonly type: 'PARTY_ACCEPT'; readonly partyId: string; readonly inviterPlayerId: string }
  | { readonly type: 'PARTY_DECLINE'; readonly partyId: string; readonly inviterPlayerId: string }
  | { readonly type: 'PARTY_LEAVE' }
  | { readonly type: 'PARTY_KICK'; readonly targetPlayerId: string }
  | { readonly type: 'PARTY_DISBAND' };

export type PartyServerMessage =
  | { readonly type: 'PARTY_STATE'; readonly party: PartyState | null }
  | { readonly type: 'PARTY_INVITE'; readonly invite: PartyInviteState }
  | { readonly type: 'PARTY_EVENT'; readonly message: string }
  | { readonly type: 'PARTY_ERROR'; readonly reason: PartyErrorCode; readonly message: string };

export type PartyCommandResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: PartyErrorCode; readonly message: string };

export function isPartyFull(party: PartyState, incoming = 1): boolean {
  return party.members.length + incoming > party.maxSize;
}

export function getPartyMember(party: PartyState, playerId: string): PartyMemberState | null {
  return party.members.find((member) => member.playerId === playerId) ?? null;
}

/**
 * The state after `removedPlayerId` leaves: the leader migrates to the next
 * member by join order, or the party is gone.
 */
export function partyAfterRemoval(party: PartyState, removedPlayerId: string): PartyState | null {
  const members = party.members.filter((member) => member.playerId !== removedPlayerId);
  if (members.length === 0) return null;

  const leaderId = party.leaderId === removedPlayerId
    ? members[0]!.playerId
    : party.leaderId;

  return {
    ...party,
    leaderId,
    members: members.map((member) => ({
      ...member,
      isLeader: member.playerId === leaderId,
    })),
  };
}