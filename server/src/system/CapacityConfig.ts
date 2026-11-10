// File: server/src/system/CapacityConfig.ts
//
// THE NUMBERS THIS PROCESS RUNS WITH
// ==================================
//
// Every number that decides whether the box survives used to live in whichever
// file happened to need it: the tick rate was a constructor default in
// `GameSession`, the WebSocket payload ceiling was a local `const` in
// `index.ts`, the seat ceilings were literals in `RoomCapacity`, and the pack
// actor cap was a shared-contracts constant that only the server read. Nothing
// said which of them an operator could change, which of them were fixed by the
// wire format, and which of them were fixed by physics.
//
// This module is the one place that answers all three questions.
//
// TWO KINDS OF NUMBER, AND THE DIFFERENCE IS THE WHOLE POINT
// ---------------------------------------------------------
//
// 1. SERVER-OWNED, ENV-RESOLVED. The tick rate, the session ceiling, the seat
//    ceilings and the payload ceilings are things the OPERATOR of one box
//    decides. They are read from the environment exactly once, at startup, and
//    every consumer reads the resolved value.
//
// 2. SHARED-OWNED, TRANSPORTED. `MAX_FRONTIER_PACK_ACTORS`,
//    `SNAPSHOT_RELEVANCE_RADIUS` and `SNAPSHOT_SCHEMA_VERSION` live in
//    `packages/shared-contracts`, because the CLIENT has to agree with the
//    server about them. They are NOT env-tunable here, and the client must not
//    read an env var for them either: a cap that both sides read from their
//    own environment is two caps, and two caps will disagree. They travel in
//    the handshake's `simulation` block, and the server is the only writer.
//
// WHAT IS DELIBERATELY NOT IN HERE
// --------------------------------
//
// The idle-unload timeout for an empty persistent world is NOT here, and it
// was here until the merge proved that it cannot be.
//
// The two policies are not merely different, they are INCOMPATIBLE on a
// documented value. A ceiling that cannot be parsed is a configuration error
// and this module refuses to start on one: the operator is watching the
// console at that moment, and a server that came up with the wrong capacity
// is worse than one that did not come up. The idle-unload timeout is a
// LIFECYCLE POLICY, not a ceiling: `0` is a MEANINGFUL value there (it
// disables the policy), a malformed value is worth a warning rather than a
// dead server, and the module that owns the policy
// (`server/src/session/sessionLifecycle.ts`) already resolves it.
//
// So the policy keeps the knob, and the DEFAULT it falls back to stays written
// down in `RoomCapacity`, which is the one place that number is written down.
// This module resolves CAPACITY ceilings; a policy knob that shares a file
// with a ceiling is a policy knob with two readers.
//
// WHY A BAD ENV VALUE THROWS INSTEAD OF FALLING BACK
// ---------------------------------------------------
//
// A typo in a capacity variable that silently falls back to the default is the
// most expensive kind of configuration bug: the operator sets
// `SERVER_TICK_RATE_HZ=sixty`, the server boots at 60 Hz, and the only symptom
// is a box that is three times more expensive than the one they asked for.
// There is no error, no warning, and no log line anywhere.
//
// So an unparseable value is a STARTUP FAILURE with a message that names the
// variable, the value it got, the default it would have used, and the range it
// accepts. Failing at boot is the honest outcome: the operator is watching the
// console at that moment, and a server that came up with the wrong capacity is
// worse than one that did not come up.
//
// WHY THE `simulation` BLOCK IS BUILT HERE AND NOT IN THE PROTOCOL FILE
// ---------------------------------------------------------------------
//
// The block is the transport for the shared-owned numbers, and the server is
// the only writer of it, so the server owns its construction. `withSimulationProfile`
// is the single way a protocol envelope acquires it, which means there is one
// place to look for "what does the client learn about the simulation" and one
// place to change it.
//
// THE `simulation` BLOCK'S TYPE
// ----------------------------
//
// The wire shape is `SimulationProfile`, and it lives in
// `packages/shared-contracts/src/network/snapshot.ts` because the client and
// the server have to agree about it and the client cannot import server code.
// This module ALIASES that type rather than restating it: a second
// declaration of a wire shape is a second owner, and the two would drift the
// first time somebody added a field to one of them.
//
// The BUILDER is still what keeps the VALUES honest. It reads the three
// shared-owned members from the shared-contracts constants, so the numbers it
// transports cannot drift from the authority they carry, and the compiler
// checks the object it returns against the shared type every time the block
// is built.

import {
  MAX_FRONTIER_PACK_ACTORS,
  SNAPSHOT_RELEVANCE_RADIUS,
  SNAPSHOT_SCHEMA_VERSION,
} from '@shared/contracts';
import type { SimulationProfile as SharedSimulationProfile } from '@shared/contracts';

// ── Defaults ────────────────────────────────────────────────────────────────
//
// These are the values the process ran with before this module existed, which
// is the only defensible default: a capacity change that nobody asked for is a
// capacity change nobody measured.

export const CAPACITY_DEFAULTS = {
  /** Server simulation ticks per second. */
  tickRateHz: 60,
  /** Concurrent `GameSession`s this process will host. */
  maxSessionsPerProcess: 32,
  /** Seat ceiling for a round-based arena room. */
  maxPlayersPerRoundRoom: 16,
  /** Seat ceiling for a persistent frontier room. */
  maxPlayersPerPersistentRoom: 256,
  /** World seed for procedural terrain generation. Zero means "no seed" (legacy deterministic behaviour). */
  worldSeed: 0,
  /** Largest WebSocket frame the server will accept, in bytes. */
  wsMaxPayloadBytes: 64 * 1024,
  /** Largest JSON body express will parse. Express's own size syntax. */
  httpJsonLimit: '128kb',
} as const;

// ── Environment variable names ──────────────────────────────────────────────
//
// Named explicitly, in one table, because "which environment variables does
// this server read?" is a question an operator has to be able to answer
// without reading the whole tree. Every name here is also the name of the
// field it resolves.

export const CAPACITY_ENV_VARS = {
  tickRateHz: 'SERVER_TICK_RATE_HZ',
  maxSessionsPerProcess: 'MAX_SESSIONS_PER_PROCESS',
  maxPlayersPerRoundRoom: 'MAX_PLAYERS_PER_ROUND_ROOM',
  maxPlayersPerPersistentRoom: 'MAX_PLAYERS_PER_PERSISTENT_ROOM',
  worldSeed: 'WORLD_SEED',
  wsMaxPayloadBytes: 'WS_MAX_PAYLOAD_BYTES',
  httpJsonLimit: 'HTTP_JSON_LIMIT',
} as const;

// ── Accepted ranges ─────────────────────────────────────────────────────────
//
// Bounds exist where a value outside them is a mistake rather than a choice.
// They are NOT policy about how big a box may be: raising the session ceiling
// is a decision about hardware, and the hardware is not this module's business.

/** Above this a tick is shorter than a frame, which buys nothing but heat. */
export const MAX_SUPPORTED_TICK_RATE_HZ = 240;

/** Below this a WebSocket frame cannot carry a join or a handshake. */
export const MIN_WS_MAX_PAYLOAD_BYTES = 1024;

/** Above this a single frame is large enough to be a denial-of-service vector. */
export const MAX_WS_MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

// ── The resolved configuration ──────────────────────────────────────────────

export interface CapacityConfig {
  /** Server simulation ticks per second. */
  readonly tickRateHz: number;
  /** Concurrent `GameSession`s this process will host. */
  readonly maxSessionsPerProcess: number;
  /** Seat ceiling for a round-based arena room. */
  readonly maxPlayersPerRoundRoom: number;
  /** Seat ceiling for a persistent frontier room. */
  readonly maxPlayersPerPersistentRoom: number;
  /**
   * Seat ceiling for one `GameSession`.
   *
   * Equal to the persistent-room ceiling, because a `GameSession` hosts exactly
   * one room and the persistent room is the one with the larger ceiling. It is
   * a separate field rather than an alias so the `/status` payload and the boot
   * log can both name it, and so raising the persistent ceiling raises the
   * session ceiling with it instead of leaving a second number behind.
   */
  readonly maxPlayersPerSession: number;
  /**
   * World seed for procedural terrain generation. Zero means "no seed"
   * (legacy deterministic behaviour). Mixed into every terrain noise call via
   * `hash2`, so identical seeds produce identical terrain on every machine.
   */
  readonly worldSeed: number;
  /** Largest WebSocket frame the server will accept, in bytes. */
  readonly wsMaxPayloadBytes: number;
  /** Largest JSON body express will parse, in express's own size syntax. */
  readonly httpJsonLimit: string;
  /** The same limit in bytes, for reporting. */
  readonly httpJsonLimitBytes: number;
}

/**
 * A capacity value that could not be used.
 *
 * A named error rather than a bare `Error`, because the caller at boot wants
 * to say "the environment is wrong" rather than "something threw", and a test
 * wants to assert the message names the variable that is wrong.
 */
export class CapacityConfigError extends Error {
  readonly variable: string;

  constructor(variable: string, value: string, expectation: string, fallback: string) {
    super(
      `Invalid capacity environment variable ${variable}=${JSON.stringify(value)}: ${expectation}. `
      + `The default would have been ${fallback}. Refusing to start with a capacity nobody asked for.`,
    );
    this.name = 'CapacityConfigError';
    this.variable = variable;
  }
}

/**
 * Parse an express-style byte size (`'128kb'`, `'131072'`, `'2mb'`).
 *
 * Returns `null` for anything it cannot read, so the caller decides whether
 * that is a startup failure or a default — it never decides silently.
 *
 * `kb` is 1024 bytes here, matching the `bytes` package express uses. A
 * mismatch would mean the number this module reports on `/status` is not the
 * number express enforces.
 */
export function parseByteSize(value: string): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?\s*$/i.exec(value);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = (match[2] ?? 'b').toLowerCase();
  const multiplier = unit === 'b'
    ? 1
    : unit === 'kb'
      ? 1024
      : unit === 'mb'
        ? 1024 * 1024
        : 1024 * 1024 * 1024;
  const bytes = Math.floor(amount * multiplier);
  return bytes > 0 ? bytes : null;
}

type EnvRecord = Record<string, string | undefined>;

function readRaw(env: EnvRecord, variable: string): string | undefined {
  const raw = env[variable];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  // An empty value is "not set", not "set to nothing". `docker-compose` writes
  // empty strings for unset variables, and treating that as a parse error
  // would make an ordinary deployment file fail to boot.
  return trimmed === '' ? undefined : trimmed;
}

function readInteger(
  env: EnvRecord,
  variable: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = readRaw(env, variable);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new CapacityConfigError(variable, raw, 'expected a whole number', String(fallback));
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new CapacityConfigError(
      variable,
      raw,
      `expected a whole number between ${min} and ${max}`,
      String(fallback),
    );
  }
  return parsed;
}

/**
 * Resolve every server-owned capacity number from the environment.
 *
 * PURE: it takes the environment as an argument and reads nothing else, so a
 * test can resolve a configuration from a fake environment without mutating
 * `process.env` and without racing another test that does.
 *
 * Throws {@link CapacityConfigError} on a value it cannot use. See the file
 * header for why a bad value does not fall back.
 */
export function resolveCapacityConfig(env: EnvRecord = process.env): CapacityConfig {
  const tickRateHz = readInteger(
    env,
    CAPACITY_ENV_VARS.tickRateHz,
    CAPACITY_DEFAULTS.tickRateHz,
    1,
    MAX_SUPPORTED_TICK_RATE_HZ,
  );
  const maxSessionsPerProcess = readInteger(
    env,
    CAPACITY_ENV_VARS.maxSessionsPerProcess,
    CAPACITY_DEFAULTS.maxSessionsPerProcess,
    1,
    Number.MAX_SAFE_INTEGER,
  );
  const maxPlayersPerRoundRoom = readInteger(
    env,
    CAPACITY_ENV_VARS.maxPlayersPerRoundRoom,
    CAPACITY_DEFAULTS.maxPlayersPerRoundRoom,
    1,
    4096,
  );
  const maxPlayersPerPersistentRoom = readInteger(
    env,
    CAPACITY_ENV_VARS.maxPlayersPerPersistentRoom,
    CAPACITY_DEFAULTS.maxPlayersPerPersistentRoom,
    1,
    4096,
  );
  const worldSeed = readInteger(
    env,
    CAPACITY_ENV_VARS.worldSeed,
    CAPACITY_DEFAULTS.worldSeed,
    0,
    0xffffffff,
  );
  const wsMaxPayloadBytes = readInteger(
    env,
    CAPACITY_ENV_VARS.wsMaxPayloadBytes,
    CAPACITY_DEFAULTS.wsMaxPayloadBytes,
    MIN_WS_MAX_PAYLOAD_BYTES,
    MAX_WS_MAX_PAYLOAD_BYTES,
  );

  const httpJsonLimitRaw = readRaw(env, CAPACITY_ENV_VARS.httpJsonLimit);
  const httpJsonLimit = httpJsonLimitRaw ?? CAPACITY_DEFAULTS.httpJsonLimit;
  const httpJsonLimitBytes = parseByteSize(httpJsonLimit);
  if (httpJsonLimitBytes === null) {
    throw new CapacityConfigError(
      CAPACITY_ENV_VARS.httpJsonLimit,
      httpJsonLimit,
      "expected a byte size such as '128kb', '131072' or '2mb'",
      CAPACITY_DEFAULTS.httpJsonLimit,
    );
  }

  // A cross-field invariant, not a per-field rule.
  //
  // `MAX_PLAYERS_PER_SESSION` is the persistent-room ceiling, and the existing
  // capacity contract says a persistent frontier admits more than a round
  // arena. If an operator sets the persistent ceiling BELOW the round one,
  // the two ceilings have swapped places and every number that assumes
  // "persistent is the larger room" — including `playersPerWorld()` — is now
  // answering the wrong question. Refusing to start is better than serving a
  // world whose documented capacity is smaller than its arena's.
  if (maxPlayersPerPersistentRoom < maxPlayersPerRoundRoom) {
    throw new CapacityConfigError(
      CAPACITY_ENV_VARS.maxPlayersPerPersistentRoom,
      String(maxPlayersPerPersistentRoom),
      `must be at least the round-room ceiling (${maxPlayersPerRoundRoom})`,
      String(CAPACITY_DEFAULTS.maxPlayersPerPersistentRoom),
    );
  }

  return Object.freeze({
    tickRateHz,
    maxSessionsPerProcess,
    maxPlayersPerRoundRoom,
    maxPlayersPerPersistentRoom,
    maxPlayersPerSession: maxPlayersPerPersistentRoom,
    worldSeed,
    wsMaxPayloadBytes,
    httpJsonLimit,
    httpJsonLimitBytes,
  });
}

/**
 * THE resolved configuration for this process.
 *
 * Resolved once, at import time, because the two ceilings express uses are
 * module-scope expressions (`new WebSocketServer({ maxPayload })` and
 * `express.json({ limit })`) that run before any startup function could. The
 * object is frozen, so nothing can change a capacity after the fact and leave
 * two subsystems disagreeing about it.
 */
export const capacityConfig: CapacityConfig = resolveCapacityConfig(process.env);

// ── The `simulation` block ──────────────────────────────────────────────────

/**
 * Build the `simulation` block that travels in the handshake.
 *
 * The three shared-owned members are read from the shared-contracts constants
 * and are NOT configurable here: the client must learn the server's actual
 * numbers, not the server's idea of what the client should think.
 *
 * `tickRateHz` IS configurable, because it is a property of this process's
 * simulation and not part of the wire format. The client reads it instead of
 * assuming 60.
 */
export function buildSimulationProfile(config: CapacityConfig = capacityConfig): SimulationProfile {
  return {
    tickRateHz: config.tickRateHz,
    maxPackActors: MAX_FRONTIER_PACK_ACTORS,
    relevanceRadiusM: SNAPSHOT_RELEVANCE_RADIUS,
    snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
    worldSeed: config.worldSeed,
  };
}

/**
 * The shape of the `simulation` block on the wire.
 *
 * The AUTHORITATIVE declaration of this shape is
 * `SimulationProfile` in `packages/shared-contracts/src/network/snapshot.ts`,
 * because the client and the server have to agree about it and the client
 * cannot import server code. This alias points at it rather than restating
 * it: a second declaration of a wire shape is a second owner, and the two
 * would drift the first time somebody added a field to one of them.
 *
 * The BUILDER is still checked against the shared shape, and the check is
 * what keeps the three shared-owned members honest: `buildSimulationProfile`
 * reads them from the shared-contracts constants, so the values it transports
 * cannot drift from the authority they carry. The type of what it returns is
 * inferred, so the compiler checks the returned object against this alias
 * every time the block is built.
 */
export type SimulationProfile = SharedSimulationProfile;

/**
 * Attach the `simulation` block to a protocol envelope.
 *
 * THE ONLY WAY a protocol envelope acquires the block. Two call sites use it
 * — the lobby handshake (`createRoomProtocol`) and the in-game handshake
 * (`GameSession.getProtocolHandshake`) — and both are one-line changes filed
 * as REQUESTs, because both files belong to other workers.
 *
 * The return type is `T & { simulation: SimulationProfile }` so the caller
 * keeps the shape of the envelope it passed in and gains the block.
 */
export function withSimulationProfile<T extends Record<string, unknown>>(
  protocol: T,
  config: CapacityConfig = capacityConfig,
): T & { simulation: SimulationProfile } {
  return { ...protocol, simulation: buildSimulationProfile(config) };
}

// ── Reporting ───────────────────────────────────────────────────────────────

/**
 * The capacity block for `/status`.
 *
 * Everything the process is running with, in one object, so an operator can
 * answer "why is this box full?" without reading the source. The
 * shared-owned numbers are included because they are the ones the CLIENT is
 * being told, and a server whose advertised pack cap differs from the one in
 * the handshake is a server whose `/status` is lying.
 */
export function capacitySummary(config: CapacityConfig = capacityConfig): Record<string, unknown> {
  return {
    tickRateHz: config.tickRateHz,
    maxSessionsPerProcess: config.maxSessionsPerProcess,
    maxPlayersPerSession: config.maxPlayersPerSession,
    maxPlayersPerRoundRoom: config.maxPlayersPerRoundRoom,
    maxPlayersPerPersistentRoom: config.maxPlayersPerPersistentRoom,
    wsMaxPayloadBytes: config.wsMaxPayloadBytes,
    httpJsonLimit: config.httpJsonLimit,
    httpJsonLimitBytes: config.httpJsonLimitBytes,
    // Shared-owned, and transported rather than configured. Listed here so
    // `/status` reports the numbers the handshake is actually carrying.
    maxPackActors: MAX_FRONTIER_PACK_ACTORS,
    relevanceRadiusM: SNAPSHOT_RELEVANCE_RADIUS,
    snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
  };
}

/**
 * The boot line.
 *
 * ONE line, `key=value` pairs, because it is read in a journal and a human
 * scanning for `tickRateHz` should not have to parse a JSON blob.
 */
export function formatCapacityConfigLine(config: CapacityConfig = capacityConfig): string {
  const parts = [
    `tickRateHz=${config.tickRateHz}`,
    `maxSessionsPerProcess=${config.maxSessionsPerProcess}`,
    `maxPlayersPerSession=${config.maxPlayersPerSession}`,
    `maxPlayersPerRoundRoom=${config.maxPlayersPerRoundRoom}`,
    `maxPlayersPerPersistentRoom=${config.maxPlayersPerPersistentRoom}`,
    `wsMaxPayloadBytes=${config.wsMaxPayloadBytes}`,
    `httpJsonLimit=${config.httpJsonLimit}`,
    `maxPackActors=${MAX_FRONTIER_PACK_ACTORS}`,
    `relevanceRadiusM=${SNAPSHOT_RELEVANCE_RADIUS}`,
    `snapshotSchemaVersion=${SNAPSHOT_SCHEMA_VERSION}`,
  ];
  return `[Server] Capacity: ${parts.join(' ')}`;
}

/**
 * Print the boot line.
 *
 * Exported so a caller can log it from its own startup path; the module also
 * logs it once at import, so a server that imports this module has the line
 * without doing anything.
 */
export function logCapacityConfig(config: CapacityConfig = capacityConfig): void {
  console.log(formatCapacityConfigLine(config));
}

/**
 * May this process host one more session?
 *
 * A FUNCTION rather than a bare comparison because the number of sessions is
 * a live fact and the ceiling is a configuration, and the question "may I
 * start another world?" deserves one answer in one place.
 *
 * `MAX_SESSIONS_PER_PROCESS` had no consumer at all: it was documented in
 * `RoomCapacity.ts` and enforced nowhere, which makes it a field that lies.
 * The session-creation path calls this.
 */
export function canHostAnotherSession(
  currentSessionCount: number,
  config: CapacityConfig = capacityConfig,
): boolean {
  return currentSessionCount < config.maxSessionsPerProcess;
}

// Logged once, at import, so the capacity this process runs with is in the
// boot journal without anybody having to remember to ask for it.
logCapacityConfig();
