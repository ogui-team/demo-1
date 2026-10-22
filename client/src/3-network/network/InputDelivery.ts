// File: client/src/3-network/network/InputDelivery.ts
//
// WHERE AN OUTBOUND INPUT ACTUALLY GOES
// =====================================
//
// THE QUESTION THIS MODULE ANSWERS
// -------------------------------
// "Where does a queued input command go, and will anything ever acknowledge
//  it?"
//
// It is asked in ONE place because the answer decides two things that used to
// be decided by the same flag, in opposite directions:
//
//   · WHERE the command is sent, and
//   · WHETHER it enters the replay buffer.
//
// THE TWO DELIVERY PATHS, AND WHY ONE OF THEM IS NOT A FALLBACK
// ----------------------------------------------------------
//
// `NetworkManager.sendInputCommand` talks to a `LocalNetworkTransport` — a
// LOOPBACK inside this client, built in `EngineBootstrapCore` /
// `EngineBootstrapper` as `new LocalNetworkTransport(50, false)`. It is not a
// socket to the game server. The socket to the game server belongs to
// `MultiplayerClient`, and the only thing that carries movement over it is
// the COMMAND SINK: `mpClient.sendMovementCommand` → a `PLAYER_INPUT`
// envelope → `server/src/session/playerInputRuntime.ts`.
//
// So in REMOTE authority the loopback is not a slower way to reach the
// authority — it is a road that goes nowhere. `initializeNetworkSyncSystem`
// registers the loopback's `onInputCommand` handler, and that handler feeds
// `authoritativeInputQueue` ONLY when `authorityMode === 'local' &&
// simulateAuthority`. In remote mode the handler does nothing at all: the
// command is accepted, scheduled 50 ms later, and dropped on the floor.
//
// The old code called that "sending via networkManager instead" and treated
// it as a fallback. It was a black hole wearing a fallback's clothes, and it
// is why the persistent hub lost every movement input while the console said
// nothing wrong.
//
// THE REPLAY BUFFER HAS EXACTLY ONE CONSUMER
// ------------------------------------------
//
// `pendingInputs` is drained by `pruneAcknowledgedInputs`, which is reached
// only from `applyAuthoritativeSnapshot` — that is, only when a snapshot
// from the server ACKNOWLEDGES the input. Nothing else ever removes an
// entry. In LOCAL authority the snapshot path returns before it gets there
// at all, so in local mode the replay buffer has NO consumer whatsoever.
//
// Therefore: an input that was not delivered to an authority must never enter
// the replay buffer. It would sit there forever, fill the buffer, and push
// the overflow into dropping the oldest entries — and the oldest entry of a
// movement stream is the rising edge of a jump.
//
// THE THREE PATHS
// ---------------
//
//   'authority'       the command went to a real authority that acknowledges
//                     it (the server, through the command sink). It enters
//                     the replay buffer and is pruned when the server acks.
//
//   'local-authority' the client IS the authority. The loopback is the
//                     delivery, and the local simulation consumes it through
//                     `authoritativeInputQueue`. Nothing will ever
//                     acknowledge it, so it does NOT enter the replay buffer.
//
//   'held'           nothing can carry it yet (a remote authority whose
//                     command sink has not been installed). The command is
//                     HELD — the newest one wins — and delivered the moment
//                     a path exists. It is not dropped, and it does not
//                     enter the replay buffer, because it was never sent.
//
// WHAT THIS MODULE DOES NOT DECIDE
// --------------------------------
//
// It does not decide whether the server has the player. That gate belongs to
// the layers that can see the connection:
//
//   · the server adds the player BEFORE it sends GAME_START
//     (`server/src/index.ts`: `session.addPlayer(...)` then the GAME_START
//     envelope), so by the time the client is in the game the server has the
//     player entity;
//   · `MultiplayerClient.sendMovementCommand` refuses to send while the
//     socket is closed or the game has not started
//     (`if (!this._connected || !this._inGame) return;`);
//   · the server refuses an input for a player it does not have
//     (`'no_player'` in `playerInputRuntime.ts`).
//
// A CLIENT-LOCAL readiness flag has no business choosing the delivery path.
// The four `PlayerInitPhase`s describe the local player MODEL (entity,
// inventory, abilities, avatar) and used to gate the outbound command; in a
// session where the server owns the inventory the 'inventory' phase is never
// marked at all, so that gate never opened and every input went down the
// loopback. The gate is gone from the delivery path; `playerInitReady` is
// still recorded and reported, because it is a fact about the local player
// and something else may want to read it.

import type { NetworkInputCommand } from './NetworkRuntimeContracts';

/**
 * Where an outbound input command goes, and therefore whether it may enter
 * the replay buffer.
 *
 * The three members are exhaustive and mutually exclusive; there is no
 * "unknown" and no default, because a default here is how a command ends up
 * in the one place that cannot carry it.
 */
export type InputDeliveryPath = 'authority' | 'local-authority' | 'held';

/**
 * Counts of what happened to every outbound input command.
 *
 * These are the OBSERVABLE half of the fix. The old code reported a
 * pathological condition by writing a `console.warn` line — at twenty lines
 * a second, for as long as the condition lasted, which is a log that has
 * scrolled off the screen by the time anybody reads it. A counter is a
 * number that is still true an hour later.
 */
export interface InputDeliveryCounters {
  /** Commands delivered to a remote authority through the command sink. */
  delivered: number;
  /** Commands consumed by the local authority simulation through the loopback. */
  localAuthority: number;
  /** Commands held because nothing could carry them yet. */
  held: number;
  /** Commands dropped from the replay buffer by the overflow. */
  dropped: number;
  /** How many times the replay buffer was found over its limit. */
  overflowEvents: number;
}

export function createInputDeliveryCounters(): InputDeliveryCounters {
  return {
    delivered: 0,
    localAuthority: 0,
    held: 0,
    dropped: 0,
    overflowEvents: 0,
  };
}

export function resetInputDeliveryCounters(counters: InputDeliveryCounters): void {
  counters.delivered = 0;
  counters.localAuthority = 0;
  counters.held = 0;
  counters.dropped = 0;
  counters.overflowEvents = 0;
}

/**
 * Classify the delivery path for the CURRENT authority configuration.
 *
 * The authority mode and the command sink are read together, because the
 * question is not "which mode am I in" but "can anything carry this command
 * to the authority that will acknowledge it".
 */
export function resolveInputDeliveryPath(context: any): InputDeliveryPath {
  // The client is the authority: the loopback IS the delivery, and the local
  // simulation consumes it. Nothing will ever acknowledge it.
  if (context.authorityMode !== 'remote') return 'local-authority';
  // A remote authority is reachable ONLY through the command sink.
  if (typeof context.commandSink === 'function') return 'authority';
  // No sink yet: nothing can carry the command, so it is held rather than
  // handed to a transport that would drop it.
  return 'held';
}

/**
 * How often the overflow is written to the console.
 *
 * The first overflow is always reported. After that, one line per hundred
 * dropped commands. A twenty-hertz warning is not a report — it is noise that
 * hides the one line somebody needed.
 */
export const INPUT_OVERFLOW_LOG_INTERVAL = 100;

/**
 * Report a replay-buffer overflow.
 *
 * The counters are incremented by the caller; this only decides whether the
 * human-readable line is worth writing. The COUNTER is the report; the line is
 * a courtesy.
 */
export function reportInputOverflow(
  counters: InputDeliveryCounters,
  playerId: string,
  droppedThisCall: number,
  maxBufferedInputs: number,
  queueLength: number,
): void {
  const isFirstOverflow = counters.overflowEvents === 1;
  if (!isFirstOverflow && counters.dropped % INPUT_OVERFLOW_LOG_INTERVAL !== 0) {
    return;
  }
  console.warn('[NetworkSyncSystem] Input replay buffer overflow, dropped old input', {
    playerId,
    droppedThisCall,
    droppedTotal: counters.dropped,
    overflowEvents: counters.overflowEvents,
    queueLen: queueLength,
    maxBuffered: maxBufferedInputs,
  });
}

/**
 * Report a command that is being held because nothing can carry it.
 *
 * Held is not lost: the newest command wins and is delivered as soon as a
 * path exists. But a held command is a command the authority has NOT seen,
 * and a player whose input is stuck here is a player who cannot move — so it
 * is counted, and it is said once rather than twenty times a second.
 */
export function reportHeldInput(counters: InputDeliveryCounters, playerId: string, seq: number): void {
  if (counters.held !== 1 && counters.held % INPUT_OVERFLOW_LOG_INTERVAL !== 0) return;
  console.warn('[NetworkSyncSystem] Input held: no command sink to carry it to the authority', {
    playerId,
    seq,
    heldTotal: counters.held,
  });
}

/**
 * The held command, if any. Held commands live on the system context rather
 * than in a module so that the reset path can clear them with everything
 * else.
 */
export type HeldInput = NetworkInputCommand | null;
