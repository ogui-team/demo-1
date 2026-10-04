import { type LobbyRoom, type RoundState, type Vec3 } from '../sessionContracts';

type RoundEndReason = NonNullable<RoundState['reason']>;

interface ScoreSummaryPlayer {
  id: string;
  name: string;
  health: number;
  armor: number;
  kills: number;
  deaths: number;
  level: number;
  exp: number;
  ping: number;
  equipment: string[];
  dead: boolean;
  position: Vec3;
  rotation: Vec3;
}

interface WinnerCandidate {
  kills: number;
  deaths: number;
  name: string;
}

export function createScheduledRoundState(
  room: Pick<LobbyRoom, 'selectedMode' | 'killLimit' | 'roundDurationSec' | 'persistent'>,
  previousRoundNumber: number,
  now: number,
  startDelayMs: number,
): RoundState {
  const scheduledStartAt = now + startDelayMs;
  const persistent = room.persistent === true;

  // A persistent world gets no deadline. `endsAt: 0` rather than a huge number so every
  // consumer's `endsAt - now` arithmetic collapses to "expired" and the explicit
  // `persistent` check is the only thing that can un-expire it.
  const roundDurationMs = persistent ? 0 : room.roundDurationSec * 1000;

  return {
    mode: room.selectedMode,
    status: 'warmup',
    phase: 'starting',
    roundNumber: previousRoundNumber + 1,
    // Still the clamped number, and still meaningless for a persistent round — nothing
    // reads it because nothing checks a kill limit here. Carried rather than zeroed so
    // a room that is NOT persistent keeps its own value on the round it broadcasts.
    killLimit: room.killLimit,
    timeRemainingMs: roundDurationMs,
    startedAt: scheduledStartAt,
    endsAt: persistent ? 0 : scheduledStartAt + roundDurationMs,
    winnerId: null,
    reason: null,
    persistent,
  };
}

export function activateRoundState(roundState: RoundState, startedAt: number, roundDurationMs: number): RoundState {
  const persistent = roundState.persistent === true;
  return {
    ...roundState,
    status: 'active',
    phase: 'in_round',
    startedAt,
    endsAt: persistent ? 0 : startedAt + roundDurationMs,
    timeRemainingMs: persistent ? 0 : roundDurationMs,
  };
}

/**
 * Advance the round clock.
 *
 * `timedOut` is ALWAYS false for a persistent round, and that is the whole point of
 * checking here rather than at the call site: this function is the only thing that ever
 * decides a round has run out of time, so a persistent round that "runs out" has to be
 * stopped at the source. `Math.max(0, 0 - now)` is `0`, so without the guard every
 * persistent room would end the instant its clock was first read.
 */
export function advanceActiveRoundClock(
  roundState: RoundState,
  now: number,
): { roundState: RoundState; timedOut: boolean } {
  if (roundState.persistent === true) {
    return { roundState, timedOut: false };
  }
  const timeRemainingMs = Math.max(0, roundState.endsAt - now);
  return {
    roundState: {
      ...roundState,
      timeRemainingMs,
    },
    timedOut: timeRemainingMs <= 0,
  };
}

/**
 * Has this killer reached the round's kill limit?
 *
 * A FUNCTION rather than a `kills >= options.killLimit` comparison at the call site,
 * because the answer has to be false for a persistent world and the call site has no way
 * to know that. Left inline it would have been `killer.kills >= 1` on a persistent
 * round, ending the world on the first kill — the same defect as the zero sentinel,
 * one layer down.
 */
export function hasReachedKillLimit(kills: number, roundState: Pick<RoundState, 'killLimit' | 'persistent'>): boolean {
  if (roundState.persistent === true) return false;
  return kills >= roundState.killLimit;
}

export function completeRoundState(
  roundState: RoundState,
  winnerId: string | null,
  reason: RoundEndReason,
): RoundState {
  return {
    ...roundState,
    status: 'ended',
    phase: 'round_end',
    timeRemainingMs: 0,
    winnerId,
    reason,
  };
}

export function buildPlayerScoreSummary<TPlayer extends ScoreSummaryPlayer>(player: TPlayer): Record<string, unknown> {
  return {
    id: player.id,
    name: player.name,
    health: player.health,
    shield: player.armor,
    kills: player.kills,
    deaths: player.deaths,
    level: player.level,
    exp: player.exp,
    ping: player.ping,
    equipment: [...player.equipment],
    dead: player.dead,
    position: { ...player.position },
    rotation: { ...player.rotation },
  };
}

export function selectRoundWinner<TPlayer extends WinnerCandidate>(players: Iterable<TPlayer>): TPlayer | null {
  const orderedPlayers = Array.from(players);
  if (orderedPlayers.length === 0) {
    return null;
  }

  orderedPlayers.sort((left, right) => right.kills - left.kills || left.deaths - right.deaths || left.name.localeCompare(right.name));
  return orderedPlayers[0] ?? null;
}