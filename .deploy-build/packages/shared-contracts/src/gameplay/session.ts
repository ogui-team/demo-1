/**
 * Shared session/game-state contracts — canonical source of truth for both
 * client and server. Do not duplicate these types locally; always import from
 * '@shared/contracts'.
 */

import { isAureliaFrontierMap } from '../world/aurelia-zones';

export type LobbyStatus = 'waiting' | 'countdown' | 'in_game';
export type GameModeId = 'ffa' | 'horde' | 'drift_bomb' | 'rts' | 'aurelia_frontier';

/**
 * The mode a room should be hosted as, given the map it is hosted on.
 *
 * THE MAP WINS, AND THAT IS THE WHOLE RULE.
 *
 * A frontier map carries its own mode. Hosting `aurelia_frontier` as `ffa` is not a
 * stylistic difference: the lobby header reads `MODE FFA`, the server's round state
 * carries that mode, and the round ruleset the mode names comes with it — a kill limit
 * and a countdown clock standing over an open world that has neither. The mode and the
 * map are one answer written twice, and this function is the single writer.
 *
 * `requestedMode` is still honoured on a NON-frontier map, because the host dialog lets
 * a player pick horde, drift bomb or RTS on an arena. What it will not honour is the
 * frontier mode on a map that is not the frontier — that combination is the bug this
 * exists to close, and it resolves to `ffa` rather than to a mode nothing can satisfy.
 *
 * Typed as `GameModeId` rather than accepting arbitrary strings on purpose. Widening it
 * to `string` would mean the function silently normalises unknown input, which is the
 * black-hole classifier shape: the caller cannot tell "I asked for horde" from "I asked
 * for something nobody has heard of". Anything reading this from the DOM has to
 * validate its own input first, where the failure can be reported.
 */
export function hostGameModeForMap(
  mapId: string | null | undefined,
  requestedMode: GameModeId = 'ffa',
): GameModeId {
  if (isAureliaFrontierMap(mapId)) return 'aurelia_frontier';
  return requestedMode === 'aurelia_frontier' ? 'ffa' : requestedMode;
}
export type RoundStatus = 'warmup' | 'active' | 'ended';

/**
 * The macro phase of a round. Server calls this `GamePhase`; the client
 * historically aliased it as `RoundPhase`. Both names are exported so
 * existing code compiles without renaming.
 */
export type GamePhase = 'waiting' | 'starting' | 'in_round' | 'round_end';
export type RoundPhase = GamePhase;

/**
 * A round that does not end.
 *
 * `persistent: true` means the room has no round to end: no timer, no kill limit, and
 * — the part that matters — no teardown when the last player leaves. It is how a
 * frontier is a *world* rather than a match.
 *
 * WHY A FLAG AND NOT `killLimit: 0`
 * ---------------------------------
 * This was tried, and it does not survive contact with the room builder:
 * `Math.max(1, Math.min(100, 0))` is `1`, and `Math.max(30, 0)` is `30`. A zero
 * sentinel does not mean "no limit" anywhere it passes through a clamp — it means "the
 * smallest limit allowed", which turns a persistent world into a 30-second arena that
 * ends on the first kill. The clamp is not the bug; the sentinel is. `persistent` is a
 * value no clamp can reinterpret.
 *
 * It is also the honest model. A persistent room genuinely has no `endsAt`, and the
 * round clock, the kill check and the round-end teardown are three separate places that
 * each need to know. Encoding "no limit" three times as three magic numbers is how they
 * drift apart; encoding it once is not.
 */
export interface RoundState {
  mode: GameModeId;
  status: RoundStatus;
  phase: GamePhase;
  roundNumber: number;
  killLimit: number;
  /**
   * Epoch millis until the round ends, or `0` when `persistent` — the world has no
   * deadline, and a HUD that renders a countdown from `0` shows "0:00" rather than lying
   * about a number.
   */
  timeRemainingMs: number;
  startedAt: number;
  /** `0` when `persistent`. Same reasoning as `timeRemainingMs`. */
  endsAt: number;
  winnerId: string | null;
  reason: 'timer' | 'kill_limit' | 'manual' | null;
  /**
   * No round limits and no round-end teardown. See the note above on why this is a flag
   * rather than a zero.
   *
   * Optional on the wire so an older client that does not know the field keeps working;
   * absent means `false`, which is the round-based behaviour it already implements.
   */
  persistent?: boolean;
}
