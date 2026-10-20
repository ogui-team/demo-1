import { type PlayerInputState } from '../movement/MovementRuntime';
import { type Vec3 } from '../sessionContracts';

interface InputCommandPlayer {
  dead: boolean;
  lastInputSeq: number;
  lastProcessedInputSeq: number;
  lastProcessedInputTick: number;
  lastUpdate: number;
  lastMoveCommandAt: number;
  rotation: Vec3;
  jumpHeld: boolean;
  jumpBufferRemaining: number;
  currentInput: PlayerInputState;
}

interface ProcessPlayerInputOptions<TPlayer extends InputCommandPlayer> {
  player: TPlayer | undefined;
  seq: number;
  now: number;
  currentTick: number;
  tickRate: number;
  isRoundActive: boolean;
  jumpBufferSeconds: number;
  sanitizeInput: (currentRotation: Vec3) => PlayerInputState;
}

/**
 * How far behind the newest sequence the server will still accept an input.
 *
 * WHY IT EXISTS
 * -------------
 * The server used to be strictly "latest wins": `seq <= lastInputSeq` was
 * refused, so an input whose PACKET never arrived took its rising edge with
 * it. A jump pressed on a lost packet was never seen, and no later packet
 * could recover it, because the client only ever sent the state it was
 * holding NOW — by the time the next packet arrived, the button was already
 * released and the edge was gone forever.
 *
 * The client now sends a REDUNDANCY WINDOW (the last few input commands) with
 * every packet, so a lost packet's command is re-sent in the next one. For
 * that to work the server has to tell two cases apart:
 *
 *   · a DUPLICATE — the same command arriving again. It must change nothing
 *     at all: no second jump edge, no rewound state.
 *   · a LATE input — an OLDER command that was never processed. It must still
 *     deliver its rising edge, even though the player has already moved on.
 *
 * "Older than the newest I have seen" does not tell them apart, so the ledger
 * below remembers which sequences were processed.
 *
 * The window has to be at least as wide as the client's redundancy window, or
 * the server refuses exactly the commands the client resends to recover a
 * loss. The client's window lives in
 * `client/src/3-network/network/InputRedundancy.ts` and the two are pinned
 * against each other by `test/network/InputRedundancyParity.test.ts`.
 */
export const MAX_REDUNDANT_INPUT_AGE = 3;

/**
 * How many NEW input commands one player may push into the server per second.
 *
 * THE INBOUND BANDWIDTH CAP
 * -------------------------
 * The transport already refuses a socket that exceeds 90 PLAYER_INPUT
 * messages per second (`server/src/index.ts`), and each message is capped at
 * 64 KiB. This is the second, SIMULATION-side cap: it bounds the work the
 * server does per player, and it counts only commands that are actually
 * NEW. A redundant resend is free — that is the whole point of the
 * redundancy window — so charging it against the budget would make the
 * recovery mechanism fight the cap it exists to survive.
 *
 * 120/s is comfortably above the 20 Hz the client sends and above the 60/s
 * the redundancy window produces, so a healthy client never reaches it.
 */
export const MAX_INPUT_COMMANDS_PER_SECOND = 120;

/**
 * What the server did with one input command.
 *
 * RETURNED, NOT LOGGED
 * --------------------
 * A refused input is a fact about the game, not a log line: a client that
 * loses packets will see its commands refused and needs to know WHICH
 * refusal happened to tell a recovery from a replay. A swallowed failure is
 * invisible, so the reason travels with the result.
 */
export type PlayerInputOutcome =
  | 'applied'
  | 'no_player'
  | 'dead'
  | 'round_inactive'
  | 'invalid_sequence'
  | 'duplicate'
  | 'too_old'
  | 'rate_limited';

export interface ProcessPlayerInputResult {
  /** True when the command changed the player's state. */
  applied: boolean;
  /** Why the command was accepted or refused. */
  outcome: PlayerInputOutcome;
  /**
   * True when this command carried a jump RISING EDGE.
   *
   * This is the thing a lost packet used to destroy, so it is reported
   * separately from `applied`: a LATE input is applied (its edge is honoured)
   * but does NOT become the player's current state.
   */
  jumpEdgeDetected: boolean;
}

/**
 * Per-player bookkeeping for the input channel.
 *
 * Held in a WeakMap keyed by the player object, so it dies with the player
 * and never leaks. The player object owns the authoritative state
 * (`lastInputSeq`, `jumpHeld`, ...); this holds only what the player object
 * has no field for.
 */
interface PlayerInputLedger {
  /** Sequences already processed, so a resend is not processed twice. */
  processedSeqs: Set<number>;
  /** Wall-clock start of the current rate-limit window. */
  windowStartedAt: number;
  /** NEW commands accepted inside the current window. */
  windowCount: number;
  /** NEW commands refused because the rate limit was exhausted. */
  droppedByRateLimit: number;
}

const ledgers = new WeakMap<object, PlayerInputLedger>();

function getLedger(player: object): PlayerInputLedger {
  const existing = ledgers.get(player);
  if (existing) return existing;
  const created: PlayerInputLedger = {
    processedSeqs: new Set<number>(),
    windowStartedAt: 0,
    windowCount: 0,
    droppedByRateLimit: 0,
  };
  ledgers.set(player, created);
  return created;
}

/**
 * Forget the processed sequences that have fallen out of the redundancy
 * window. A command that old is a replay, not a recovery, and the age check
 * refuses it before the ledger is consulted.
 */
function pruneProcessedSeqs(ledger: PlayerInputLedger, highestSeq: number): void {
  const floor = highestSeq - MAX_REDUNDANT_INPUT_AGE;
  for (const seq of ledger.processedSeqs) {
    if (seq <= floor) {
      ledger.processedSeqs.delete(seq);
    }
  }
}

/**
 * The count of NEW input commands this player has had refused by the rate
 * limit. Exposed so a bandwidth problem is observable rather than inferred.
 */
export function getPlayerInputRateLimitDrops(player: object): number {
  return ledgers.get(player)?.droppedByRateLimit ?? 0;
}

/**
 * Apply one input command to a player.
 *
 * THE ORDER OF THE CHECKS IS THE CONTRACT
 * ----------------------------------------
 * 1. dead / round inactive — the command is not about the game right now.
 * 2. invalid sequence — the wire is untrusted; a non-numeric sequence must
 *    not be allowed to poison `lastInputSeq` (which is what the old
 *    "latest wins" comparison silently did: `undefined <= 0` is false, so an
 *    undefined sequence was ACCEPTED and stored).
 * 3. duplicate — already processed, so it changes nothing.
 * 4. too old — outside the redundancy window, so it is a replay.
 * 5. rate limit — the inbound bandwidth cap.
 */
export function processPlayerInput<TPlayer extends InputCommandPlayer>(
  options: ProcessPlayerInputOptions<TPlayer>,
): ProcessPlayerInputResult {
  const player = options.player;
  if (!player) {
    return { applied: false, outcome: 'no_player', jumpEdgeDetected: false };
  }
  if (player.dead) {
    return { applied: false, outcome: 'dead', jumpEdgeDetected: false };
  }
  if (!options.isRoundActive) {
    return { applied: false, outcome: 'round_inactive', jumpEdgeDetected: false };
  }

  const seq = options.seq;
  if (!Number.isFinite(seq)) {
    return { applied: false, outcome: 'invalid_sequence', jumpEdgeDetected: false };
  }

  const ledger = getLedger(player);
  const highestSeen = player.lastInputSeq;

  if (ledger.processedSeqs.has(seq)) {
    return { applied: false, outcome: 'duplicate', jumpEdgeDetected: false };
  }

  if (highestSeen > 0 && seq <= highestSeen - MAX_REDUNDANT_INPUT_AGE) {
    return { applied: false, outcome: 'too_old', jumpEdgeDetected: false };
  }

  // ── THE INBOUND BANDWIDTH CAP ────────────────────────────────────────
  if (options.now - ledger.windowStartedAt >= 1000) {
    ledger.windowStartedAt = options.now;
    ledger.windowCount = 0;
  }
  if (ledger.windowCount >= MAX_INPUT_COMMANDS_PER_SECOND) {
    ledger.droppedByRateLimit += 1;
    return { applied: false, outcome: 'rate_limited', jumpEdgeDetected: false };
  }
  ledger.windowCount += 1;

  ledger.processedSeqs.add(seq);
  pruneProcessedSeqs(ledger, Math.max(highestSeen, seq));

  // A LATE input is an input the player has already moved past. It must not
  // become the player's current state — that would rewind the player to a
  // command from two frames ago — but its RISING EDGE must still be honoured,
  // because that edge is the jump the lost packet would have swallowed.
  const isNewest = seq >= highestSeen;

  if (seq > highestSeen) {
    player.lastInputSeq = seq;
  }
  if (seq > player.lastProcessedInputSeq) {
    player.lastProcessedInputSeq = seq;
  }
  player.lastProcessedInputTick = options.currentTick;
  player.lastUpdate = options.now;
  player.lastMoveCommandAt = options.now;

  const nextInput = options.sanitizeInput(player.rotation);

  // THE RISING EDGE, DETECTED EVEN FOR A LATE INPUT.
  //
  // `jumpHeld` belongs to the NEWEST state, so this asks "does this command
  // say jump while the player's latest known state says not-jump". For a
  // command that arrives in order that is exactly the old question. For a
  // LATE command it is the question worth asking: the jump was pressed, the
  // packet was lost, the release was seen, and this is the press arriving
  // late — the edge is the one fact that cannot be reconstructed later.
  const jumpEdgeDetected = nextInput.jump === true && player.jumpHeld !== true;
  if (jumpEdgeDetected) {
    player.jumpBufferRemaining = options.jumpBufferSeconds;
  }

  if (isNewest) {
    player.jumpHeld = nextInput.jump;
    player.currentInput = nextInput;
  }

  return { applied: true, outcome: 'applied', jumpEdgeDetected };
}
