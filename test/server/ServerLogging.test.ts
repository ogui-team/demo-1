/**
 * B3 — structured logging, the log level gate, and the log volume governor.
 *
 * THE 16 GB DISK INCIDENT
 * -----------------------
 * `SnapshotBroadcast.ts` logged `[SERVER_SNAPSHOT_PREPARE] Local player entity
 * included in snapshot` once per tick per session, UNGATED. Its sibling in
 * `GameSession.ts` is behind `snapshotAuditEnabled()`. The ungated one is why
 * a persistent frontier — which outlives its population by design, and
 * therefore ticks forever — filled a disk in under two days.
 *
 * TWO FIXES, and this suite asserts both rather than assuming one replaced the
 * other:
 *
 * 1. The line is now behind `DEBUG_SNAPSHOT=1`, so the deployed default is
 *    silent. `prints nothing at all with the diagnostic switch off` is that
 *    half, and it is the one that would have caught a regression of the gate.
 * 2. The governor in `DiagnosticsHelper.ts` still collapses a flood if the
 *    switch IS on, which is the belt-and-braces. That half was the original
 *    point of this case: the marker is printed AT MOST the governor's budget.
 *
 * A test that only measured the governed path passed while the gate was absent,
 * and a test that only asserted the gate would not notice the governor rotting.
 * Both are here. (The gate landed 2026-10-23 with `6cc75388`, which is exactly
 * when the old `printed > 0` assertion started failing.)
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installLogVolumeGovernor,
  isServerLogLevelEnabled,
  logServerEvent,
  resolveServerLogLevel,
  serverLogLevel,
  type LogGovernorHandle,
} from '../../server/src/session/DiagnosticsHelper';
import { broadcastWorldDelta, createInitialSnapshotDiagnostics } from '../../server/src/snapshot/SnapshotBroadcast';

const ORIGINAL_LOG_LEVEL = process.env.LOG_LEVEL;

function restoreLogLevel(): void {
  if (ORIGINAL_LOG_LEVEL === undefined) delete process.env.LOG_LEVEL;
  else process.env.LOG_LEVEL = ORIGINAL_LOG_LEVEL;
}

describe('the structured log line', () => {
  let written: string[];
  let spy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    written = [];
    spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    spy.mockRestore();
    restoreLogLevel();
  });

  it('writes ONE JSON line per event, with the three correlation fields', () => {
    delete process.env.LOG_LEVEL;
    logServerEvent('info', 'session.started', { sessionId: 'room_1', playerId: 'p_1', tick: 42, players: 3 });

    expect(written).toHaveLength(1);
    const parsed = JSON.parse(written[0].trim());
    expect(parsed.event).toBe('session.started');
    expect(parsed.level).toBe('info');
    expect(parsed.sessionId).toBe('room_1');
    expect(parsed.playerId).toBe('p_1');
    expect(parsed.tick).toBe(42);
    expect(parsed.players).toBe(3);
    expect(typeof parsed.ts).toBe('string');
  });

  it('keeps the correlation fields PRESENT but null when they are unknown', () => {
    delete process.env.LOG_LEVEL;
    logServerEvent('warn', 'something.happened');

    const parsed = JSON.parse(written[0].trim());
    // A field that is sometimes absent is a field a consumer cannot rely on.
    expect('sessionId' in parsed).toBe(true);
    expect('playerId' in parsed).toBe(true);
    expect('tick' in parsed).toBe(true);
    expect(parsed.sessionId).toBeNull();
    expect(parsed.playerId).toBeNull();
    expect(parsed.tick).toBeNull();
  });

  it('honours the LOG_LEVEL gate', () => {
    process.env.LOG_LEVEL = 'error';
    logServerEvent('info', 'not.emitted');
    logServerEvent('warn', 'not.emitted');
    expect(written).toHaveLength(0);

    logServerEvent('error', 'emitted');
    expect(written).toHaveLength(1);
    expect(JSON.parse(written[0].trim()).event).toBe('emitted');
  });

  it('turns the whole stream off at LOG_LEVEL=off', () => {
    process.env.LOG_LEVEL = 'off';
    logServerEvent('error', 'not.emitted');
    expect(written).toHaveLength(0);
  });

  it('does not let a caller overwrite the correlation fields it passes', () => {
    delete process.env.LOG_LEVEL;
    logServerEvent('info', 'event', { sessionId: 'room_1' });
    const parsed = JSON.parse(written[0].trim());
    expect(parsed.sessionId).toBe('room_1');
    expect(parsed.event).toBe('event');
  });

  it('drops unserialisable fields instead of losing the event', () => {
    delete process.env.LOG_LEVEL;
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    logServerEvent('info', 'event', { sessionId: 'room_1', circular });
    expect(written).toHaveLength(1);
    const parsed = JSON.parse(written[0].trim());
    expect(parsed.event).toBe('event');
    expect(parsed.logError).toContain('not serialisable');
  });
});

describe('the log level', () => {
  afterEach(() => {
    restoreLogLevel();
    vi.restoreAllMocks();
  });

  it('resolves a known level', () => {
    expect(resolveServerLogLevel('warn')).toBe('warn');
    expect(resolveServerLogLevel('TRACE')).toBe('trace');
    expect(resolveServerLogLevel('')).toBe('info');
    expect(resolveServerLogLevel(undefined)).toBe('info');
  });

  it('REPORTS an unknown level instead of silently treating it as one', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(resolveServerLogLevel('verbose')).toBe('info');
    // A typo in a deployment variable that quietly disabled the error stream
    // is the kind of thing nobody notices until the day they need it.
    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0]?.[0])).toContain('verbose');
  });

  it('reads the level from the environment', () => {
    process.env.LOG_LEVEL = 'debug';
    expect(serverLogLevel()).toBe('debug');
    expect(isServerLogLevelEnabled('debug')).toBe(true);
    expect(isServerLogLevelEnabled('trace')).toBe(false);
  });
});

describe('the log volume governor', () => {
  let governor: LogGovernorHandle | null = null;

  afterEach(() => {
    governor?.uninstall();
    governor = null;
    vi.restoreAllMocks();
  });

  it('collapses a flood of identical lines and REPORTS what it suppressed', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    governor = installLogVolumeGovernor({ maxRepeatsPerWindow: 20, windowMs: 1000 });

    for (let index = 0; index < 60; index += 1) console.log('[FLOOD] the same line', index);

    const floodLines = log.mock.calls.filter((call) => String(call[0]).includes('[FLOOD]'));
    // 60 lines of the same message; the governor keeps 20 and collapses 40.
    expect(floodLines).toHaveLength(20);
    expect(governor.stats().suppressed).toBe(40);

    // The suppression is VISIBLE. A swallowed failure that leaves no trace is
    // worse than no governor at all. The report is emitted by `flush()`,
    // which the server's collector calls once a second — a flood that STOPS
    // would otherwise never be reported, because the window only rolls when
    // the next line of that signature arrives.
    governor.flush();
    const reports = log.mock.calls.filter((call) => String(call[0]).includes('[log-governor]'));
    expect(reports.length).toBeGreaterThan(0);
    expect(String(reports[0]?.[0])).toContain('suppressed 40 repeat(s)');
  });

  it('never swallows console.error', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    governor = installLogVolumeGovernor({ maxRepeatsPerWindow: 2, windowMs: 1000 });

    for (let index = 0; index < 10; index += 1) console.error('[FLOOD] an error');

    expect(error).toHaveBeenCalledTimes(10);
  });

  it('puts the console back when it is uninstalled', () => {
    const original = console.log;
    governor = installLogVolumeGovernor();
    expect(console.log).not.toBe(original);
    governor.uninstall();
    expect(console.log).toBe(original);
  });

  it('keeps its signature table BOUNDED', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    governor = installLogVolumeGovernor({ maxRepeatsPerWindow: 20, windowMs: 1000 });

    // Every line is a DIFFERENT message, which is the case that makes a
    // text-keyed table grow once per line.
    for (let index = 0; index < 5000; index += 1) console.log(`[VARIED] line ${index}`);

    expect(governor.stats().signatures).toBeLessThanOrEqual(256);
  });
});

describe('THE 16 GB INCIDENT: the per-tick snapshot log is bounded', () => {
  let governor: LogGovernorHandle | null = null;

  /**
   * One second of ticks through the real broadcast path.
   *
   * The shape that produced the disk fill: a local player entity, present in
   * every snapshot, logged on every tick.
   */
  const emitSnapshotTicks = (ticks: number): void => {
    for (let tick = 1; tick <= ticks; tick += 1) {
      const player = { id: 'player-1', position: { x: 0, y: 0, z: 0 } };
      const entity = {
        id: 'player-1',
        type: 'player',
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
      };
      broadcastWorldDelta({
        tick,
        timestamp: 1000 + tick,
        round: null,
        events: [],
        players: [player],
        entities: [entity] as never,
        snapshots: new Map(),
        snapshotDiagnostics: createInitialSnapshotDiagnostics(),
        relevanceRadius: 0,
        canSendToPlayer: () => true,
        sendToPlayer: () => undefined,
        lastProcessedInputSeqForPlayer: () => 0,
        lastProcessedInputTickForPlayer: () => 0,
        cloneStatusMovementModifier: (modifier) => modifier,
        statusMovementModifiersEqual: () => true,
      });
    }
  };

  const MARKER = '[SERVER_SNAPSHOT_PREPARE] Local player entity included in snapshot';

  beforeEach(() => {
    // The ungated line WAS the incident; it now sits behind DEBUG_SNAPSHOT.
    // Both halves are asserted below: the default is silent, and the diagnostic
    // opt-in is governed rather than trusted.
    delete process.env.SNAPSHOT_AUDIT;
    delete process.env.DEBUG_SNAPSHOT;
  });

  afterEach(() => {
    delete process.env.DEBUG_SNAPSHOT;
    governor?.uninstall();
    governor = null;
    vi.restoreAllMocks();
  });

  it('prints nothing at all with the diagnostic switch off', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    governor = installLogVolumeGovernor({ maxRepeatsPerWindow: 20, windowMs: 1000 });

    emitSnapshotTicks(60);

    const printed = log.mock.calls.filter((call) => String(call[0]).includes(MARKER)).length;
    // This is the deployed shape. A test that only measured the opt-in would
    // pass while the default path re-flooded the disk.
    expect(printed).toBe(0);
  });

  it('does not print 60 copies of the per-tick snapshot line in one second', () => {
    process.env.DEBUG_SNAPSHOT = '1';
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    governor = installLogVolumeGovernor({ maxRepeatsPerWindow: 20, windowMs: 1000 });

    emitSnapshotTicks(60);

    const printed = log.mock.calls.filter((call) => String(call[0]).includes(MARKER)).length;

    // The bound, not the exact count: the governor is what is under test here,
    // not the diagnostic's decision to emit.
    expect(printed).toBeGreaterThan(0);
    expect(printed).toBeLessThanOrEqual(20);
    // And the fact that it was bounded is published, not hidden.
    expect(governor!.stats().suppressed).toBeGreaterThan(0);
  });
});
