/**
 * File: client/src/0-foundation/logging/EngineLogger.ts
 *
 * THE CENTRAL ENGINE LOGGER — the one owner of "what reaches the console".
 *
 * WHY THIS EXISTS
 * ---------------
 * Before this file, direct `console.*` calls were scattered across ~277
 * source files. Every one of them bypassed the three things a game engine
 * needs from its logging and that raw console calls cannot provide:
 *
 *   1. A LEVEL GATE. Production consoles filled with per-frame `[DOD_STATUS]`
 *      lines and per-keystroke traces (see `DiagnosticLogFlags.ts` — the
 *      16 GB server-log incident is the same failure class on the client).
 *      The default level is WARN: a release build speaks only when it has
 *      something to say. `?loglevel=debug` (URL param — the house pattern
 *      for client switches, because an arbitrary `process.env.X` is not
 *      reachable in a browser bundle) or `window.ENGINE_LOG_LEVEL('debug')`
 *      raises it live.
 *   2. A DEDUP WINDOW. Identical messages inside a one-second window
 *      collapse into one line with a `(xN)` suffix — the same contract the
 *      old `throttledWarn` already provided, generalized to every level.
 *   3. A RING BUFFER. The last `ringCapacity` emitted entries are kept and
 *      surfaced through `getRecentLogs()`; the bootloader's crash dump
 *      (`bootloader.menu.ts` → `POST /api/diagnostics/crash`) includes them, so
 *      a crash report carries the words the engine said right before it
 *      died — not just the stack.
 *
 * ONE MAPPING, ONE OWNER
 * ----------------------
 * This file OWNS the console sink. It is the only new file allowed to call
 * `console.*` under `scripts/validate-console-usage.mjs` (allowlisted).
 * The existing seams keep their shapes and delegate to it:
 *
 *   - `IEngineLogger` (`1-kernel/core/SystemContract.ts`, the injectable
 *     corridor seam) stays the INTERFACE. The bootstrap wires an adapter
 *     over this logger; nothing here imports 1-kernel (layer order).
 *   - `4-runtime/debug/Logger.ts` (the legacy global `Logger`) is now a
 *     thin delegate, so `throttledWarn` and `ENGINE_VERBOSE` keep working.
 *
 * LAYER: 0-foundation. Imports nothing above it. DOM access is guarded so
 * vitest (Node) can import the module safely.
 */

/** Severity-ordered levels. `off` is a pseudo-level that suppresses all output. */
export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal' | 'off';

const LEVEL_SEVERITY: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  off: 100,
};

/** Production default per the logging doctrine: WARN and ERROR only. */
const DEFAULT_LEVEL: LogLevel = 'warn';

const DEDUP_WINDOW_MS = 1000;
const DEFAULT_RING_CAPACITY = 250;

/** Fixed palette for known channels (blue/cyan core, purple worker, green render, yellow net, gray storage). */
const CHANNEL_COLORS: Record<string, string> = {
  Core: '#4fc3f7',
  Kernel: '#4fc3f7',
  Worker: '#ba68c8',
  Render: '#66bb6a',
  Net: '#ffee58',
  Storage: '#9e9e9e',
  Audio: '#ffb74d',
  Editor: '#f06292',
  Boot: '#26c6da',
  Gas: '#ff8a65',
};

/** Deterministic fallback color for unknown channels: same channel → same hue. */
function channelColor(system: string): string {
  const known = CHANNEL_COLORS[system];
  if (known) return known;
  let hash = 0;
  for (let i = 0; i < system.length; i += 1) {
    hash = (hash * 31 + system.charCodeAt(i)) >>> 0;
  }
  return `hsl(${hash % 360}, 55%, 62%)`;
}

function consoleMethodFor(level: LogLevel): 'log' | 'info' | 'warn' | 'error' | 'debug' {
  switch (level) {
    case 'info':
      return 'info';
    case 'warn':
      return 'warn';
    case 'error':
    case 'fatal':
      return 'error';
    case 'debug':
      return 'debug';
    default:
      return 'log';
  }
}

function formatTimestamp(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export interface EngineLoggerOptions {
  /** Minimum severity that is emitted. Default: production WARN. */
  level?: LogLevel;
  /** Identical messages inside this window collapse into `(xN)`. Default 1000 ms. */
  dedupWindowMs?: number;
  /** Ring buffer capacity for `getRecentLogs()`. Default 250. */
  ringCapacity?: number;
  /** Injectable wall clock for deterministic tests. */
  clock?: () => number;
  /** Injectable console sink for tests; default is the real console. */
  sink?: {
    log: (message: string, ...styles: unknown[]) => void;
    info: (message: string, ...styles: unknown[]) => void;
    warn: (message: string, ...styles: unknown[]) => void;
    error: (message: string, ...styles: unknown[]) => void;
    debug: (message: string, ...styles: unknown[]) => void;
    groupCollapsed?: (message: string, ...styles: unknown[]) => void;
    groupEnd?: () => void;
  };
}

interface RingEntry {
  timestamp: number;
  level: Exclude<LogLevel, 'off'>;
  system: string;
  /** Message as EMITTED, including a dedup `(xN)` suffix when flushed as a collapse. */
  message: string;
  count: number;
}

interface DedupEntry {
  count: number;
  windowStart: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export class EngineLogger {
  private level: LogLevel;
  private readonly dedupWindowMs: number;
  private readonly ringCapacity: number;
  private readonly clock: () => number;
  private readonly sink: NonNullable<EngineLoggerOptions['sink']>;
  private readonly ring: RingEntry[] = [];
  private readonly dedup = new Map<string, DedupEntry>();

  constructor(options: EngineLoggerOptions = {}) {
    this.level = options.level ?? DEFAULT_LEVEL;
    this.dedupWindowMs = options.dedupWindowMs ?? DEDUP_WINDOW_MS;
    this.ringCapacity = options.ringCapacity ?? DEFAULT_RING_CAPACITY;
    this.clock = options.clock ?? (() => Date.now());
    this.sink =
      options.sink ??
      ({
        log: (...args) => console.log(...(args as Parameters<typeof console.log>)),
        info: (...args) => console.info(...(args as Parameters<typeof console.info>)),
        warn: (...args) => console.warn(...(args as Parameters<typeof console.warn>)),
        error: (...args) => console.error(...(args as Parameters<typeof console.error>)),
        debug: (...args) => console.debug(...(args as Parameters<typeof console.debug>)),
        groupCollapsed: (...args) => console.groupCollapsed(...(args as Parameters<typeof console.groupCollapsed>)),
        groupEnd: () => console.groupEnd(),
      } satisfies NonNullable<EngineLoggerOptions['sink']>);
  }

  /** Current minimum severity. */
  getLevel(): LogLevel {
    return this.level;
  }

  /**
   * Raise or lower the gate. `off` suppresses everything, including fatal —
   * it is an explicit ask to silence the process, not a safety default.
   */
  setLevel(level: LogLevel): void {
    this.level = level;
  }

  /**
   * Emit a message at a level for a channel. Messages below the current
   * minimum severity are dropped BEFORE any formatting or dedup work.
   *
   * `log` is the RAW path — no dedup. The level conveniences below route
   * through `logDeduped` so a repeated identical line collapses instead of
   * spamming; use `log` only when every emit must reach the sink verbatim.
   */
  log(level: Exclude<LogLevel, 'off'>, system: string, message: string, data?: unknown): void {
    if (LEVEL_SEVERITY[level] < LEVEL_SEVERITY[this.level]) {
      return;
    }
    this.emit(level, system, message, data, 1);
  }

  trace(system: string, message: string, data?: unknown): void {
    this.logDeduped('trace', system, message, data);
  }

  debug(system: string, message: string, data?: unknown): void {
    this.logDeduped('debug', system, message, data);
  }

  info(system: string, message: string, data?: unknown): void {
    this.logDeduped('info', system, message, data);
  }

  warn(system: string, message: string, data?: unknown): void {
    this.logDeduped('warn', system, message, data);
  }

  error(system: string, message: string, data?: unknown): void {
    this.logDeduped('error', system, message, data);
  }

  /**
   * FATAL bypasses the dedup window (a fatal is by definition singular) and
   * flushes any pending dedup collapse first, so the ring buffer reads in
   * order when the crash dump is built from it.
   */
  fatal(system: string, message: string, data?: unknown): void {
    this.flushDedup();
    if (LEVEL_SEVERITY['fatal'] < LEVEL_SEVERITY[this.level]) {
      return;
    }
    this.emit('fatal', system, message, data, 1);
  }

  /** Collapse a label into a collapsible group (house pattern for init sequences). */
  group(system: string, label: string): void {
    const color = channelColor(system);
    if (LEVEL_SEVERITY['info'] < LEVEL_SEVERITY[this.level]) {
      return;
    }
    if (typeof this.sink.groupCollapsed === 'function') {
      this.sink.groupCollapsed(
        `%c[${system}]%c ${label}`,
        `color:${color};font-weight:bold`,
        'color:inherit',
      );
    }
  }

  groupEnd(): void {
    if (typeof this.sink.groupEnd === 'function') {
      this.sink.groupEnd();
    }
  }

  /**
   * Emit any collapse still inside its dedup window. Called before a crash
   * dump is built so `(xN)` totals are not lost mid-window.
   */
  flushDedup(): void {
    for (const [key, entry] of this.dedup) {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
      }
      if (entry.count > 1) {
        const separator = key.indexOf('|');
        const level = key.slice(0, separator) as Exclude<LogLevel, 'off'>;
        const rest = key.slice(separator + 1);
        const systemSeparator = rest.indexOf('|');
        const system = rest.slice(0, systemSeparator);
        const message = rest.slice(systemSeparator + 1);
        this.emit(level, system, message, undefined, entry.count);
      }
      this.dedup.delete(key);
    }
  }

  /** The last `limit` emitted entries, formatted, oldest first. */
  getRecentLogs(limit = DEFAULT_RING_CAPACITY): string[] {
    const start = Math.max(0, this.ring.length - limit);
    const out: string[] = [];
    for (let i = start; i < this.ring.length; i += 1) {
      const entry = this.ring[i];
      const countSuffix = entry.count > 1 ? ` (x${entry.count})` : '';
      out.push(
        `[${formatTimestamp(entry.timestamp)}] ${entry.level.toUpperCase()} [${entry.system}] ${entry.message}${countSuffix}`,
      );
    }
    return out;
  }

  /** Ring depth (diagnostics). */
  getRecentLogCount(): number {
    return this.ring.length;
  }

  /** Test isolation helper: clears the ring and pending collapses. Does NOT reset the level. */
  resetForTest(): void {
    this.ring.length = 0;
    for (const entry of this.dedup.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer);
    }
    this.dedup.clear();
  }

  private emit(
    level: Exclude<LogLevel, 'off'>,
    system: string,
    message: string,
    data: unknown,
    count: number,
  ): void {
    const now = this.clock();
    const color = channelColor(system);
    const suffix = count > 1 ? ` (x${count})` : '';
    const method = consoleMethodFor(level);
    const args: unknown[] = [
      `%c[${system}]%c ${message}${suffix}`,
      `color:${color};font-weight:bold`,
      'color:inherit',
    ];
    if (data !== undefined) {
      args.push(data);
    }
    this.sink[method](...(args as [string, ...unknown[]]));

    this.ring.push({ timestamp: now, level, system, message, count });
    if (this.ring.length > this.ringCapacity) {
      this.ring.splice(0, this.ring.length - this.ringCapacity);
    }
  }

  /**
   * Dedup gate in front of `log`: the first message inside a window emits
   * immediately; repeats within the window are counted, and a flush timer
   * emits the total as one `(xN)` line when the window closes. The window
   * key includes the level and channel, so a warn never swallows a debug.
   */
  logDeduped(level: Exclude<LogLevel, 'off'>, system: string, message: string, data?: unknown): void {
    if (LEVEL_SEVERITY[level] < LEVEL_SEVERITY[this.level]) {
      return;
    }
    const key = `${level}|${system}|${message}`;
    const now = this.clock();
    const entry = this.dedup.get(key);

    if (entry) {
      if (now - entry.windowStart < this.dedupWindowMs) {
        entry.count += 1;
        if (entry.timer === null) {
          entry.timer = setTimeout(() => {
            const pending = this.dedup.get(key);
            if (pending) {
              if (pending.count > 1) {
                this.emit(level, system, message, undefined, pending.count);
              }
              this.dedup.delete(key);
            }
          }, this.dedupWindowMs - (now - entry.windowStart));
        }
        return;
      }
      // Window expired between calls: flush the old total, start fresh.
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      if (entry.count > 1) {
        this.emit(level, system, message, undefined, entry.count);
      } else {
        this.emit(level, system, message, data, 1);
      }
      this.dedup.set(key, { count: 1, windowStart: now, timer: null });
      return;
    }

    this.dedup.set(key, { count: 1, windowStart: now, timer: null });
    this.emit(level, system, message, data, 1);
  }
}

/**
 * Module-load level resolution — read ONCE, like `DiagnosticLogFlags.ts`.
 * URL first (reachable in a browser bundle), then an explicit module setter.
 */
function resolveInitialLevel(): LogLevel {
  if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
    const param = new URLSearchParams(window.location.search).get('loglevel');
    if (param !== null && param in LEVEL_SEVERITY) {
      return param as LogLevel;
    }
  }
  return DEFAULT_LEVEL;
}

/** The process-wide logger. Created once at module load; `?loglevel=` wins. */
export const engineLogger = new EngineLogger({ level: resolveInitialLevel() });

/** Access the process-wide logger. */
export function getEngineLogger(): EngineLogger {
  return engineLogger;
}
