/**
 * Raid — the 16-player extension of the party (`party.ts`).
 *
 * A party is capped at `MAX_PARTY_SIZE` (5) by the dungeon instance profile.
 * A RAID is what a party becomes when its leader converts it: up to 16
 * players in four subgroups of four, with raid roles, an assist list and a
 * ready check. The server owns membership (same rule as party); the client
 * renders `RaidGroupState` and sends `RaidCommand`s.
 *
 * Raid MEMBER identity is the same vocabulary as party members (session
 * playerId + accountId + characterId) — a raid is a party with a bigger cap
 * and subgroup/role bookkeeping, not a second social system. Converting
 * keeps the party id: the raid IS the party, widened.
 */

import type { RaceId } from './character-identity';
import type { VocationId } from './character-identity';

/** Hard cap: four subgroups of four. A raid instance scales from 6..16. */
export const MAX_RAID_SIZE = 16;
export const RAID_SUBGROUP_COUNT = 4;
export const RAID_SUBGROUP_SIZE = 4;

/** The smallest group that may convert/start — below this a party suffices. */
export const MIN_RAID_SIZE = 6;

export type RaidRole = 'tank' | 'healer' | 'dps';

export type RaidErrorCode =
  | 'no_raid'
  | 'not_leader'
  | 'not_assist'
  | 'raid_full'
  | 'too_small'
  | 'already_in_raid'
  | 'not_found'
  | 'self_target'
  | 'invalid_role'
  | 'invalid_subgroup'
  | 'no_ready_check'
  | 'unknown_command';

export interface RaidMemberState {
  readonly playerId: string;
  readonly name: string;
  readonly accountId: string;
  readonly characterId: string | null;
  readonly isLeader: boolean;
  readonly role: RaidRole;
  /** 0..3 — the 4×4 frame column. */
  readonly subgroup: number;
  readonly joinedAtMs: number;
}

export interface RaidGroupState {
  readonly raidId: string;
  readonly leaderId: string;
  readonly assistIds: readonly string[];
  readonly maxSize: number;
  readonly members: readonly RaidMemberState[];
}

export type RaidReadyCheckAnswer = 'pending' | 'ready' | 'not_ready';

export interface RaidReadyCheck {
  readonly checkId: string;
  readonly leaderId: string;
  readonly startedAtMs: number;
  readonly expiresAtMs: number;
  /** Per member playerId. Missing = not yet asked (joined after start). */
  readonly responses: Readonly<Record<string, RaidReadyCheckAnswer>>;
}

/** How long a ready check stays answerable. */
export const RAID_READY_CHECK_DURATION_MS = 20_000;

export type RaidCommand =
  | { readonly type: 'RAID_CONVERT_FROM_PARTY' }
  | { readonly type: 'RAID_INVITE'; readonly targetPlayerId: string }
  | { readonly type: 'RAID_INVITE_ACCEPT'; readonly raidId: string; readonly inviterPlayerId: string }
  | { readonly type: 'RAID_INVITE_DECLINE'; readonly raidId: string; readonly inviterPlayerId: string }
  | { readonly type: 'RAID_SET_ROLE'; readonly targetPlayerId: string; readonly role: RaidRole }
  | { readonly type: 'RAID_MOVE_SUBGROUP'; readonly targetPlayerId: string; readonly subgroup: number }
  | { readonly type: 'RAID_SET_ASSIST'; readonly targetPlayerId: string; readonly assist: boolean }
  | { readonly type: 'RAID_READY_CHECK_START' }
  | { readonly type: 'RAID_READY_CHECK_RESPONSE'; readonly ready: boolean }
  | { readonly type: 'RAID_START_INSTANCE'; readonly dungeonId: string }
  | { readonly type: 'RAID_LEAVE' };

export type RaidServerMessage =
  | { readonly type: 'RAID_STATE'; readonly raid: RaidGroupState | null }
  | { readonly type: 'RAID_READY_CHECK'; readonly check: RaidReadyCheck }
  | { readonly type: 'RAID_EVENT'; readonly message: string }
  | { readonly type: 'RAID_ERROR'; readonly reason: RaidErrorCode; readonly message: string };

export type RaidCommandResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: RaidErrorCode; readonly message: string };

export function raidSubgroupMembers(raid: RaidGroupState, subgroup: number): readonly RaidMemberState[] {
  return raid.members.filter((member) => member.subgroup === subgroup);
}

/** First free slot's subgroup for a new member: most-empty subgroup wins. */
export function nextRaidSubgroup(raid: { readonly members: readonly RaidMemberState[] }): number {
  let best = 0;
  let bestCount = Number.POSITIVE_INFINITY;
  for (let sg = 0; sg < RAID_SUBGROUP_COUNT; sg += 1) {
    const count = raid.members.filter((m) => m.subgroup === sg).length;
    if (count < bestCount) {
      bestCount = count;
      best = sg;
    }
  }
  return best;
}

// ─────────────────────────────────────────────────────────────────────────────
// Boss scaling + soak telegraphs
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Boss health multiplier for a raid of `playerCount` (6..16): a solo-tuned
 * boss at 1.0, roughly linear to ~3.1× at 16. Clamped OUTSIDE that range so
 * a 5-player party instance and an over-full room both stay sane instead of
 * extrapolating a formula nobody measured.
 */
export const RAID_BOSS_MIN_PLAYERS = 6;
export const RAID_BOSS_MAX_PLAYERS = 16;

export function raidBossHealthScale(playerCount: number): number {
  const clamped = Math.max(RAID_BOSS_MIN_PLAYERS, Math.min(RAID_BOSS_MAX_PLAYERS, Math.floor(playerCount)));
  return 1 + (clamped - RAID_BOSS_MIN_PLAYERS) * 0.21;
}

/**
 * A soak telegraph: a ground rune circle that needs `requiredPlayers`
 * inside it before `expiresAtMs`, or the boss lands a raid-wide pulse.
 * `soakCount` is the last server count (informational for the HUD ring).
 */
export interface BossSoakTelegraph {
  readonly bossEntityId: string;
  readonly center: { readonly x: number; readonly y: number; readonly z: number };
  readonly radiusM: number;
  readonly requiredPlayers: number;
  readonly soakCount: number;
  readonly expiresAtMs: number;
}

export type BossSoakServerMessage =
  | { readonly type: 'BOSS_SOAK_TELEGRAPH'; readonly telegraph: BossSoakTelegraph }
  | { readonly type: 'BOSS_SOAK_RESOLVED'; readonly bossEntityId: string; readonly satisfied: boolean };

// ─────────────────────────────────────────────────────────────────────────────
// Area-of-interest enter/leave (server interest management)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sent when a remote player enters a client's interest radius. Carries the
 * FULL appearance bundle once — appearance/equipment never ride the
 * per-tick delta after this (the snapshot entity keeps only its equip
 * change events). `visualEquipment` is the D2-slot silhouette ids.
 */
export interface PlayerEnterAoiMessage {
  readonly type: 'PLAYER_ENTER_AOI';
  readonly playerId: string;
  readonly name: string;
  /** The sanitized appearance record as sent at join (opaque to contracts). */
  readonly appearance: Readonly<Record<string, unknown>> | null;
  readonly visualEquipment: readonly string[];
  readonly raceId: RaceId;
  readonly vocationId: VocationId;
}

export interface PlayerLeaveAoiMessage {
  readonly type: 'PLAYER_LEAVE_AOI';
  readonly playerId: string;
}

export type PlayerAoiServerMessage = PlayerEnterAoiMessage | PlayerLeaveAoiMessage;

/** Interest radius for remote PLAYERS (metres, XZ). Party/raid members are
 *  always reckoned inside regardless of distance (priority set). */
export const PLAYER_INTEREST_RADIUS_M = 160;

/** Hard cap of remote players replicated to one client. Priority members
 *  (party/raid) are exempt from the cap — the cap bounds strangers. */
export const MAX_REPLICATED_REMOTE_PLAYERS = 32;

// ─────────────────────────────────────────────────────────────────────────────
// Quantized player delta (the wire shape of one player's movement update)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One player's movement delta, quantized: position to centimetres, yaw to
 * 1/256 of a turn. The server's snapshot delta already suppresses unchanged
 * entities; this shape documents the quantization the binary codec applies
 * so client interpolation code has one definition to read.
 */
export interface QuantizedPlayerDelta {
  readonly playerId: string;
  /** Centimetres, world space. */
  readonly xCm: number;
  readonly yCm: number;
  readonly zCm: number;
  /** 0..255 mapped over 0..2π. */
  readonly yaw255: number;
}

export function quantizePositionCm(value: number): number {
  return Math.round(value * 100);
}

export function quantizeYaw255(yawRad: number): number {
  const turn = ((yawRad % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  return Math.round((turn / (Math.PI * 2)) * 255) & 0xff;
}
