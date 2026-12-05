/**
 * File: test/client/foundation/EngineLogger.test.ts
 *
 * Pins the central EngineLogger's three contracts:
 *   1. The LEVEL GATE — production default WARN; debug/info suppressed until raised.
 *   2. The DEDUP WINDOW — identical messages collapse into one `(xN)` line.
 *   3. The RING BUFFER — emitted entries readable via getRecentLogs().
 *
 * Mutation-checked: flipping the default level to 'debug', removing the dedup
 * collapse, or removing the ring push each fail distinct tests here.
 */
// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { EngineLogger, engineLogger } from '../../../client/src/0-foundation/logging/EngineLogger';
import type { EngineLoggerOptions } from '../../../client/src/0-foundation/logging/EngineLogger';

function makeSink() {
  return {
    log: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    groupCollapsed: vi.fn(),
    groupEnd: vi.fn(),
  };
}

function makeLogger(options: Partial<EngineLoggerOptions> = {}): {
  logger: EngineLogger;
  sink: ReturnType<typeof makeSink>;
} {
  const sink = makeSink();
  const logger = new EngineLogger({
    level: 'warn',
    dedupWindowMs: 1000,
    ringCapacity: 250,
    clock: () => 0,
    sink,
    ...options,
  });
  return { logger, sink };
}

describe('EngineLogger — level gate', () => {
  it('suppresses debug/info by default (production default WARN)', () => {
    const { logger, sink } = makeLogger();
    logger.debug('Render', 'per-frame chatter');
    logger.info('Core', 'boot detail');
    logger.trace('Net', 'packet hex');
    expect(sink.debug).not.toHaveBeenCalled();
    expect(sink.info).not.toHaveBeenCalled();
    expect(sink.log).not.toHaveBeenCalled();
  });

  it('emits warn, error and fatal at the default level', () => {
    const { logger, sink } = makeLogger();
    logger.warn('Core', 'degraded');
    logger.error('Core', 'broken');
    logger.fatal('Core', 'dead');
    expect(sink.warn).toHaveBeenCalledTimes(1);
    expect(sink.error).toHaveBeenCalledTimes(2);
  });

  it('raises the gate when setLevel asks for more verbosity', () => {
    const { logger, sink } = makeLogger();
    logger.setLevel('debug');
    logger.debug('Render', 'now visible');
    expect(sink.debug).toHaveBeenCalledTimes(1);
  });

  it('dedups identical convenience calls too (warn is the dedup path)', () => {
    const { logger, sink } = makeLogger({ clock: () => 0 });
    logger.warn('Core', 'same line');
    logger.warn('Core', 'same line');
    expect(sink.warn).toHaveBeenCalledTimes(1);
  });

  it('log() is the raw path and does NOT dedup', () => {
    const { logger, sink } = makeLogger({ clock: () => 0 });
    logger.log('warn', 'Core', 'same line');
    logger.log('warn', 'Core', 'same line');
    expect(sink.warn).toHaveBeenCalledTimes(2);
  });

  it('formats the emitted line with a colored channel tag', () => {
    const { logger, sink } = makeLogger();
    logger.warn('Net', 'socket lost');
    const [format, systemStyle, messageStyle] = sink.warn.mock.calls[0] as unknown as [string, string, string];
    expect(format).toContain('[Net]');
    expect(format).toContain('socket lost');
    // Net is a known channel: yellow.
    expect(systemStyle).toContain('#ffee58');
    // The second style resets the channel color for the message body.
    expect(messageStyle).toContain('color:inherit');
  });

  it('gives unknown channels a deterministic non-empty color', () => {
    const { logger, sink } = makeLogger();
    logger.warn('SomeChannel', 'a');
    logger.warn('SomeChannel', 'b');
    const styleA = sink.warn.mock.calls[0]?.[1] as string;
    const styleB = sink.warn.mock.calls[1]?.[1] as string;
    expect(styleA).toBe(styleB);
    expect(styleA).toMatch(/hsl\(\d+, 55%, 62%\)/);
  });
});

describe('EngineLogger — dedup window', () => {
  it('collapses identical messages inside the window into a counted flush', async () => {
    let now = 0;
    const { logger, sink } = makeLogger({ dedupWindowMs: 40, clock: () => now });
    logger.logDeduped('warn', 'GltfModelCache', 'Missing shoulder pivots');
    logger.logDeduped('warn', 'GltfModelCache', 'Missing shoulder pivots');
    logger.logDeduped('warn', 'GltfModelCache', 'Missing shoulder pivots');
    // First emit goes out immediately; repeats are held.
    expect(sink.warn).toHaveBeenCalledTimes(1);
    // The flush timer emits the total exactly once.
    now = 50;
    await new Promise((resolve) => setTimeout(resolve, 60));
    const lines = sink.warn.mock.calls.map((call) => call[0] as string);
    expect(lines.some((line) => line.includes('(x3)'))).toBe(true);
  });

  it('does NOT dedup across levels or channels', () => {
    const { logger, sink } = makeLogger({ clock: () => 0 });
    logger.logDeduped('warn', 'Core', 'same text');
    logger.logDeduped('error', 'Core', 'same text');
    logger.logDeduped('warn', 'Render', 'same text');
    // Each (level, channel) pair is its own window: warn/Core and warn/Render
    // BOTH emit, error/Core emits once.
    expect(sink.warn).toHaveBeenCalledTimes(2);
    expect(sink.error).toHaveBeenCalledTimes(1);
    expect(sink.warn.mock.calls[0]?.[0]).toContain('[Core]');
    expect(sink.warn.mock.calls[1]?.[0]).toContain('[Render]');
  });

  it('flushes the pending total when the window expires before the next call', () => {
    let now = 0;
    const { logger, sink } = makeLogger({ dedupWindowMs: 100, clock: () => now });
    logger.logDeduped('warn', 'Core', 'tick');
    logger.logDeduped('warn', 'Core', 'tick');
    now = 200;
    logger.logDeduped('warn', 'Core', 'tick');
    const lines = sink.warn.mock.calls.map((call) => call[0] as string);
    expect(lines).toHaveLength(2);
    expect(lines[0]).not.toContain('(x2)');
    expect(lines[1]).toContain('(x2)');
  });
});

describe('EngineLogger — ring buffer', () => {
  it('records emitted entries in order with level, channel and timestamp', () => {
    const { logger, sink } = makeLogger();
    logger.warn('Net', 'first');
    logger.error('Core', 'second');
    const logs = logger.getRecentLogs();
    expect(logs).toHaveLength(2);
    expect(logs[0]).toContain('WARN [Net] first');
    expect(logs[1]).toContain('ERROR [Core] second');
    expect(logs[0]).toMatch(/\[\d{2}:\d{2}:\d{2}\.\d{3}\]/);
  });

  it('respects the ring capacity (oldest dropped)', () => {
    const { logger, sink } = makeLogger({ ringCapacity: 3 });
    for (let i = 0; i < 5; i += 1) {
      logger.warn('Core', `msg-${i}`);
    }
    const logs = logger.getRecentLogs();
    expect(logs).toHaveLength(3);
    expect(logs[0]).toContain('msg-2');
    expect(logs[2]).toContain('msg-4');
  });

  it('never drops suppressed entries into the ring', () => {
    const { logger, sink } = makeLogger();
    logger.debug('Core', 'invisible');
    expect(logger.getRecentLogs()).toHaveLength(0);
  });
});

describe('EngineLogger — fatal semantics', () => {
  it('flushes a pending dedup collapse before emitting the fatal line', () => {
    let now = 0;
    const { logger, sink } = makeLogger({ dedupWindowMs: 1000, clock: () => now });
    logger.warn('Core', 'degrading');
    logger.warn('Core', 'degrading');
    logger.fatal('Core', 'process gone');
    const errorLines = sink.error.mock.calls.map((call) => call[0] as string);
    expect(errorLines).toHaveLength(1);
    expect(errorLines[0]).toContain('process gone');
    // The flush emitted the collapse as a warn, not swallowed it.
    const warnLines = sink.warn.mock.calls.map((call) => call[0] as string);
    expect(warnLines.some((line) => line.includes('(x2)'))).toBe(true);
    // And the ring carries the collapse BEFORE the fatal line.
    const logs = logger.getRecentLogs();
    const collapseIndex = logs.findIndex((line) => line.includes('(x2)'));
    const fatalIndex = logs.findIndex((line) => line.includes('FATAL [Core] process gone'));
    expect(collapseIndex).toBeGreaterThanOrEqual(0);
    expect(fatalIndex).toBeGreaterThan(collapseIndex);
  });
});

describe('EngineLogger — seam compatibility', () => {
  it('satisfies the IEngineLogger call shapes (debug/info/warn/error/group/groupEnd)', () => {
    const { logger, sink } = makeLogger();
    logger.setLevel('debug');
    // This assignment is the structural contract the corridor seam needs.
    const seam: {
      debug(message: string): void;
      info(message: string): void;
      warn(message: string): void;
      error(message: string, error?: unknown): void;
      group?(label: string): void;
      groupEnd?(): void;
    } = {
      debug: (m) => logger.debug('Core', m),
      info: (m) => logger.info('Core', m),
      warn: (m) => logger.warn('Core', m),
      error: (m, e) => logger.error('Core', m, e),
      group: (label) => logger.group('Core', label),
      groupEnd: () => logger.groupEnd(),
    };
    seam.debug('via seam');
    seam.error('via seam', new Error('x'));
    seam.group?.('init');
    seam.groupEnd?.();
    expect(sink.debug).toHaveBeenCalledTimes(1);
    expect(sink.error).toHaveBeenCalledTimes(1);
    expect(sink.groupCollapsed).toHaveBeenCalledTimes(1);
    expect(sink.groupEnd).toHaveBeenCalledTimes(1);
  });
});

describe('EngineLogger — module-load level resolution', () => {
  it('reads ?loglevel= once at module load (house pattern: DiagnosticLogFlags)', async () => {
    const search = new URLSearchParams(window.location.search);
    search.set('loglevel', 'debug');
    const previous = window.location.search;
    window.history.replaceState(null, '', `${window.location.pathname}?${search.toString()}`);
    try {
      vi.resetModules();
      const fresh = await import('../../../client/src/0-foundation/logging/EngineLogger');
      expect(fresh.engineLogger.getLevel()).toBe('debug');
      // A logger built at the freshly resolved level passes debug lines.
      const gated = new EngineLogger({ level: fresh.engineLogger.getLevel(), clock: () => 0 });
      gated.debug('Core', 'visible through the URL gate');
      expect(gated.getRecentLogs().some((line) => line.includes('visible through the URL gate'))).toBe(true);
    } finally {
      window.history.replaceState(null, '', `${window.location.pathname}${previous}`);
      vi.resetModules();
    }
  });

  it('the singleton exists and defaults to warn without a URL override', () => {
    expect(engineLogger.getLevel()).toBe('warn');
  });
});
