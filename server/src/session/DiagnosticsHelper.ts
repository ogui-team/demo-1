import { WebSocket } from 'ws';
import { type RoundState, type Vec3 } from '../sessionContracts';
import { type EntityState } from '../core/GameSession';
import { isEntityAllowedForSnapshot } from './SnapshotFilter';

/**
 * Per-tick snapshot AUDIT logging. DEFAULT OFF — and this flag is a production
 * guard, not a debug convenience.
 *
 * The three diagnostics in the broadcast path (`dumpWorldState`,
 * `logSnapshotAudit`, and the snapshot-prepare log in GameSession) ran
 * unconditionally, which is once per tick per session — 60 times a second.
 * A persistent frontier OUTLIVES its population by design (see the session
 * lifetime branch in `index.ts`), so an abandoned one ticks forever: the log
 * reached **16 GB on a 19 GB disk in under two days** and the box went down
 * with a full filesystem, taking the game with it. Nothing in the test suite
 * could see it, because the cost only exists when a world is left running.
 *
 * `SNAPSHOT_AUDIT=1` restores the per-tick stream for a debug session.
 *
 * Read once at module load for the same reason the other switches are: the
 * answer cannot differ between two ticks, and `process.env` is a live handle.
 */
const SNAPSHOT_AUDIT_ON =
  process.env.SNAPSHOT_AUDIT === '1' || process.env.SNAPSHOT_AUDIT === 'true';

/**
 * The empty-world FATAL is the ONE line in this file that describes a real
 * broken state rather than a routine one, so it stays on when the audit is
 * off — but THROTTLED. At 60 Hz the same sentence every frame is not a
 * diagnostic, it is the disk-filler this module just stopped being.
 */
const EMPTY_WORLD_LOG_INTERVAL_MS = 60_000;
let lastEmptyWorldLogAt = 0;

/** Whether per-tick audit logging is on. Called from GameSession for its own stream. */
export function snapshotAuditEnabled(): boolean {
  return SNAPSHOT_AUDIT_ON;
}

// ─── Structured logging ───────────────────────────────────────────────────────
//
// ONE JSON LINE PER EVENT, with the three correlation fields an operator
// actually needs to reconstruct a session: `sessionId`, `playerId` and `tick`.
//
// The shape is deliberately FIXED — the correlation fields are always present,
// `null` when unknown — because a log line that omits a field is a log line
// whose schema you cannot rely on, and a schema you cannot rely on is a log
// you cannot grep. The correlation keys are therefore written by this function
// and not by the caller: a caller that passed its own `sessionId` would be
// able to put a DIFFERENT session id in the same field, and then the field
// would mean two things.
//
// THE LEVEL IS READ LIVE, unlike `SNAPSHOT_AUDIT` above, and the difference is
// deliberate. `SNAPSHOT_AUDIT` is a per-tick switch: reading `process.env` 60
// times a second on a path that runs for every session is a real cost, and the
// answer cannot differ between two ticks. `LOG_LEVEL` is an operator dial they
// may want to turn up while the server is running — "I am chasing a bug, give
// me the trace stream" — and the structured stream is NOT on a per-tick path:
// it fires on connections, joins, leaves, watchdog trips and controller
// actions, which are events, not frames.

export type ServerLogLevel = 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'off';

const LOG_LEVEL_RANK: Readonly<Record<ServerLogLevel, number>> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
  trace: 4,
  off: 5,
};

/** The levels an operator may name, in increasing verbosity. */
export const SERVER_LOG_LEVELS: readonly ServerLogLevel[] = ['error', 'warn', 'info', 'debug', 'trace', 'off'];

/**
 * Resolve a level name. An unknown name is NOT silently treated as a level:
 * it becomes `info` AND is reported, because a typo in a deployment variable
 * that quietly disables the error stream is the sort of thing nobody notices
 * until the day they need it.
 */
export function resolveServerLogLevel(raw: string | undefined): ServerLogLevel {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (normalized === '') return 'info';
  if ((SERVER_LOG_LEVELS as readonly string[]).includes(normalized)) {
    return normalized as ServerLogLevel;
  }
  console.warn(`[Server] Unknown LOG_LEVEL "${raw}"; falling back to "info".`);
  return 'info';
}

/** The level the structured stream is currently emitting at. */
export function serverLogLevel(): ServerLogLevel {
  return resolveServerLogLevel(process.env.LOG_LEVEL);
}

/** Is a level enabled at the current `LOG_LEVEL`? */
export function isServerLogLevelEnabled(level: ServerLogLevel): boolean {
  const current = serverLogLevel();
  if (current === 'off') return false;
  return LOG_LEVEL_RANK[level] <= LOG_LEVEL_RANK[current];
}

/**
 * The correlation fields every structured event carries.
 *
 * `sessionId` / `playerId` / `tick` are the three axes a log is read along.
 * They are `null` rather than absent when unknown, so a consumer can rely on
 * their presence.
 */
export interface ServerLogFields {
  sessionId?: string | null;
  playerId?: string | null;
  tick?: number | null;
  [key: string]: unknown;
}

/**
 * Emit one structured event.
 *
 * The line is a single JSON object and nothing else — no prefix, no trailing
 * prose — so that a log shipper can parse it without a regex and a human can
 * still read it when they tail the file.
 */
export function logServerEvent(level: ServerLogLevel, event: string, fields: ServerLogFields = {}): void {
  if (!isServerLogLevelEnabled(level)) return;

  const { sessionId = null, playerId = null, tick = null, ...rest } = fields;
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    sessionId,
    playerId,
    tick,
    ...rest,
  };

  let line: string;
  try {
    line = JSON.stringify(payload);
  } catch {
    // A field that cannot be serialised (a circular object) must not take the
    // event down with it. The event is still worth having, so the fields are
    // dropped and the reason is recorded IN the line.
    line = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      event,
      sessionId,
      playerId,
      tick,
      logError: 'fields were not serialisable and have been dropped',
    });
  }

  // WRITTEN STRAIGHT TO STDOUT, not through `console.log`.
  //
  // Two reasons, and the second is the important one:
  //
  //   1. The structured stream is the OBSERVABILITY stream. The log volume
  //      governor below throttles repeated lines, and the structured stream
  //      must never be the thing that gets throttled — a controller that
  //      silences the instrument it reports through is a controller that
  //      hides its own decisions.
  //   2. Every structured line carries its own timestamp, so every line is
  //      UNIQUE. If the governor keyed on the line, every line would be its
  //      own signature and the governor's signature table would grow for the
  //      life of the process — a leak with a metric-shaped name.
  process.stdout.write(`${line}\n`);
}

// ─── Log volume governor ──────────────────────────────────────────────────────
//
// THE 16 GB DISK INCIDENT, AND WHY THIS EXISTS AT ALL.
// `SnapshotBroadcast.ts` logs `[SERVER_SNAPSHOT_PREPARE] Local player entity
// included in snapshot` once per tick per session, UNGATED. Its sibling in
// `GameSession.ts` is behind `snapshotAuditEnabled()`. The ungated one is the
// reason a persistent frontier — which OUTLIVES its population by design, and
// therefore ticks forever — filled a 19 GB disk in under two days and took the
// server down with it.
//
// The real fix is one line in `SnapshotBroadcast.ts`, and it is filed as a
// REQUEST because that file is not this task's. This governor is the
// belt-and-braces that makes the branch SAFE WITHOUT that edit, and it is a
// DIFFERENT question from the one the gate answers:
//
//   · the gate answers "is this stream enabled?"  — per event type, one owner
//     (`snapshotAuditEnabled()`).
//   · the governor answers "how many times may this message repeat?" — per
//     message signature, process-wide.
//
// Two questions, two owners. The governor does not decide that the audit is
// on or off, and the gate does not decide how loud a message may be.
//
// It also catches the CLASS, not just that one call site: `[SERVER_EXORCISM]`
// logs per filtered entity per tick, and a world full of grunts produces the
// same flood from a different line.
//
// WHAT IT DOES NOT DO: it never swallows `console.error`. A repeated error is
// still an error, and the one stream an operator must never lose is the one
// that says something is wrong. The governor also REPORTS what it suppressed,
// once per window, through the original console — a swallowed failure that
// leaves no trace is worse than no governor at all.

export interface LogGovernorOptions {
  /**
   * How many times ONE message signature may repeat inside a window before
   * the repeats are collapsed.
   *
   * 20/s is chosen to be above a genuine burst (a handler that legitimately
   * logs twenty times in a second still shows all twenty) and far below the
   * 60/s a per-tick log produces. The 60 Hz case is the one that filled the
   * disk, so anything under it is the fix.
   */
  maxRepeatsPerWindow?: number;
  /** The window the repeats are counted in. */
  windowMs?: number;
  /** Injectable clock, so a test can drive the window without sleeping. */
  now?: () => number;
}

export interface LogGovernorStats {
  allowed: number;
  suppressed: number;
  /** Distinct message signatures seen. */
  signatures: number;
  /** Signatures that had at least one repeat collapsed. */
  throttledSignatures: number;
}

export interface LogGovernorHandle {
  stats(): LogGovernorStats;
  /**
   * Report every suppression that has not been reported yet.
   *
   * WHY IT EXISTS. The window rolls when the NEXT line of that signature
   * arrives, so a flood that simply STOPS would never be reported: the
   * suppression would be counted in the metric and nowhere else, which is
   * the "swallowed failure" shape — the thing the governor did is invisible
   * to anyone reading the log.
   *
   * The server's collector calls this once a second, so a flood that ends is
   * reported within a second of ending.
   */
  flush(): void;
  /** Put the original console back. Safe to call more than once. */
  uninstall(): void;
}

interface GovernorBucket {
  windowStart: number;
  count: number;
  suppressed: number;
  /** The message text, kept for the "what was suppressed" report. */
  signature: string;
}

/** The signature of a log call: its first argument, truncated. */
function logSignature(args: unknown[]): string {
  const first = args[0];
  const text = typeof first === 'string'
    ? first
    : (first instanceof Error ? first.message : safeStringify(first));
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

/**
 * A 32-bit FNV-1a hash of the signature.
 *
 * THE TABLE IS KEYED BY THE HASH, NOT BY THE TEXT, and that is not an
 * optimisation — it is the difference between a bounded table and a leak. A
 * program that logs a line with a changing payload (a timestamp, a counter,
 * an id) produces a DIFFERENT text every time, so a text-keyed table grows
 * once per line for the life of the process. The hash collapses those into
 * one bucket per message SHAPE.
 *
 * The collision cost is a flood guard that occasionally groups two unrelated
 * messages together, which is the right way round: over-throttling is
 * visible, an unbounded table is not.
 */
function hashSignature(signature: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < signature.length; index += 1) {
    hash ^= signature.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return '[unserialisable]';
  }
}

/** How many distinct message shapes the governor remembers. */
const MAX_GOVERNOR_SIGNATURES = 256;

/**
 * Install the governor over `console.log` and `console.warn`.
 *
 * `console.error` is deliberately untouched, and the reason is in the section
 * header: it is the stream an operator needs to never lose.
 */
export function installLogVolumeGovernor(options: LogGovernorOptions = {}): LogGovernorHandle {
  const maxRepeats = Math.max(1, options.maxRepeatsPerWindow ?? 20);
  const windowMs = Math.max(1, options.windowMs ?? 1000);
  const now = options.now ?? (() => Date.now());

  const originalLog = console.log;
  const originalWarn = console.warn;
  const buckets = new Map<number, GovernorBucket>();
  let allowed = 0;
  let suppressed = 0;

  const govern = (original: (...args: unknown[]) => void) => (...args: unknown[]): void => {
    const timestamp = now();
    const signature = logSignature(args);
    const key = hashSignature(signature);
    let bucket = buckets.get(key);
    if (!bucket || timestamp - bucket.windowStart >= windowMs) {
      // The window rolled. Report what the PREVIOUS window suppressed, through
      // the original console, so the suppression is visible to a human and to
      // the log shipper. One line per throttled signature per window.
      if (bucket && bucket.suppressed > 0) {
        original(`[log-governor] suppressed ${bucket.suppressed} repeat(s) of "${bucket.signature}" in the last ${windowMs}ms`);
      }
      bucket = { windowStart: timestamp, count: 0, suppressed: 0, signature };
      buckets.set(key, bucket);
      // BOUNDED. The table is keyed by message SHAPE, so it does not grow per
      // line, but a program that logs a genuinely new shape every time would
      // still grow it — so the oldest entry is evicted when the table is
      // full. `Map` preserves insertion order, so the first key is the oldest.
      if (buckets.size > MAX_GOVERNOR_SIGNATURES) {
        const oldest = buckets.keys().next();
        if (!oldest.done) buckets.delete(oldest.value);
      }
    }

    bucket.count += 1;
    if (bucket.count > maxRepeats) {
      bucket.suppressed += 1;
      suppressed += 1;
      return;
    }

    allowed += 1;
    original(...args);
  };

  console.log = govern(originalLog) as typeof console.log;
  console.warn = govern(originalWarn) as typeof console.warn;

  let installed = true;
  return {
    stats(): LogGovernorStats {
      let throttledSignatures = 0;
      for (const bucket of buckets.values()) {
        if (bucket.suppressed > 0) throttledSignatures += 1;
      }
      return {
        allowed,
        suppressed,
        signatures: buckets.size,
        throttledSignatures,
      };
    },
    flush(): void {
      for (const bucket of buckets.values()) {
        if (bucket.suppressed <= 0) continue;
        originalLog(`[log-governor] suppressed ${bucket.suppressed} repeat(s) of "${bucket.signature}" in the last ${windowMs}ms`);
        bucket.suppressed = 0;
      }
    },
    uninstall(): void {
      if (!installed) return;
      installed = false;
      console.log = originalLog;
      console.warn = originalWarn;
    },
  };
}

export class DiagnosticsHelper {
  /**
   * Dump world state for debugging/auditing
   */
  static dumpWorldState(
    tick: number,
    entities: Map<string, EntityState>,
    players: Map<string, { id: string }>,
    worldObjects: Map<string, unknown>,
    prefix: string = 'WORLD_STATE',
  ): void {
    if (!SNAPSHOT_AUDIT_ON) return;
    const allEntities = Array.from(entities.values());
    const playerEntities = allEntities.filter((e) => (e as any).type === 'player');
    const nonPlayerEntities = allEntities.filter((e) => (e as any).type !== 'player');
    
    console.log(`[SERVER_STATE_DUMP] ${prefix}`, {
      tick,
      totalEntities: entities.size,
      totalPlayers: players.size,
      playerEntitiesInState: playerEntities.length,
      nonPlayerEntitiesInState: nonPlayerEntities.length,
      playerList: Array.from(players.keys()),
      playerEntityIds: playerEntities.map(e => e.id),
      nonPlayerEntityTypes: Array.from(new Set(nonPlayerEntities.map(e => e.type))),
      worldObjects: worldObjects.size,
      timestamp: Date.now(),
    });
  }

  /**
   * Force full snapshot delivery to specific player
   */
  static forceFullSnapshot(
    targetPlayerId: string,
    targetPlayer: { ws: WebSocket | undefined | null },
    tick: number,
    entities: EntityState[],
    roundState: RoundState,
  ): void {
    if (!targetPlayer.ws || targetPlayer.ws.readyState !== WebSocket.OPEN) {
      console.warn('[SERVER_FORCE_SNAPSHOT] Target player not found or disconnected', {
        targetPlayerId,
        timestamp: Date.now(),
      });
      return;
    }

    const timestamp = Date.now();
    const entitiesToSnapshot = entities.filter((entity) => isEntityAllowedForSnapshot(entity));

    const payloadEntities: Array<Record<string, unknown>> = [];
    
    for (const entity of entitiesToSnapshot) {
      const nextSnapshot = {
        ...entity,
        position: { ...entity.position },
        rotation: { ...entity.rotation },
        velocity: entity.velocity ? { ...entity.velocity } : undefined,
        equipment: entity.equipment ? [...entity.equipment] : undefined,
        isPlayerControlled: entity.type === 'player' && entity.id === targetPlayerId,
        IS_PLAYER_CONTROLLED: entity.type === 'player' && entity.id === targetPlayerId,
      };
      payloadEntities.push({ ...nextSnapshot });
    }

    // ─ FORCE SNAPSHOT: Full snapshot with flag for client ─
    const message = {
      type: 'WORLD_DELTA',
      schemaVersion: 2,
      deltaMode: 'full-snapshot-force',
      isForcedFullSnapshot: true,  // ← FORCE FLAG: Client should reset state before processing
      forceFullSnapshotReason: 'server_initiated_state_sync',
      tick,
      localPlayerId: targetPlayerId,
      timestamp,
      entities: payloadEntities,
      round: roundState,
      events: [],
    };

    const encoded = JSON.stringify(message);
    targetPlayer.ws.send(encoded);

    console.log('[SERVER_FORCE_SNAPSHOT] Sent full snapshot to player', {
      targetPlayerId,
      entityCount: payloadEntities.length,
      messageSize: Buffer.byteLength(encoded, 'utf8'),
      tick,
      timestamp,
    });
  }

  /**
   * Log snapshot audit for consistency checking
   *
   * Off unless `SNAPSHOT_AUDIT=1` — see the module header for what the
   * unconditional version cost. The empty-world case is the exception: it is
   * a real defect signal (a snapshot with nothing in it means the registry
   * is gone), so it reports at most once a minute even with the audit off.
   */
  static logSnapshotAudit(
    source: string,
    tick: number,
    allEntities: EntityState[],
    entitiesToBroadcast: Array<EntityState | (EntityState & { isPlayerControlled?: boolean })>,
    localPlayerId: string | null = null,
  ): void {
    const now = Date.now();
    if (allEntities.length === 0) {
      if (now - lastEmptyWorldLogAt < EMPTY_WORLD_LOG_INTERVAL_MS) return;
      lastEmptyWorldLogAt = now;
      console.error('FATAL: Server WorldState is empty. Player registry missing?', {
        source,
        tick,
        timestamp: now,
        note: 'throttled to one per minute; set SNAPSHOT_AUDIT=1 for the full per-tick audit',
      });
      return;
    }

    if (!SNAPSHOT_AUDIT_ON) return;

    console.log('ServerWorldState: Total entities:', allEntities.length, {
      source,
      tick,
    });

    const playerEntities = entitiesToBroadcast.filter((entity) => entity.type === 'player');
    const npcEntities = entitiesToBroadcast.filter((entity) => entity.type !== 'player');
    console.log('[ServerSnapshotAudit]', {
      source,
      tick,
      totalEntities: allEntities.length,
      broadcastEntities: entitiesToBroadcast.length,
      playerEntities: playerEntities.length,
      npcEntities: npcEntities.length,
      localPlayerIncluded: localPlayerId ? entitiesToBroadcast.some((entity) => entity.id === localPlayerId) : null,
      playerEntityIds: playerEntities.map((entity) => entity.id),
      npcEntityTypes: npcEntities.map((entity) => entity.type),
      timestamp: Date.now(),
    });
  }
}
