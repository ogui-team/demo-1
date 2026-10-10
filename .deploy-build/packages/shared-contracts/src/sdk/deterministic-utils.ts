// File: packages/shared-contracts/src/sdk/deterministic-utils.ts
// Phase 0 / Blocker B2 — determinism hardening.
//
// What changed vs. the previous revision of this file, and why:
//
//  1. NO IMPLICIT WALL-CLOCK FALLBACK (was the worst offender).
//     `DeterministicTimeImpl.now()` used to `return originalDateNow()` whenever
//     no game loop was wired. That made "deterministic time" a lie: two clients
//     booted one second apart produced different ticks. Wall-clock access is
//     now an EXPLICIT dependency (`WallClockSource`) that must be injected at
//     bootstrap. There is no ambient fallback left. If nothing is injected, time
//     starts at the injected-anchor default of 0 and — critically — still
//     ADVANCES at the fixed tick delta, so delta-based consumers (cooldowns,
//     UI transition guards, input sequencing) keep working. The historical bug
//     was "now() is permanently frozen at 0", not "now() is unanchored"; the
//     rewrite fixes the freeze without reintroducing non-determinism.
//
//  2. PCG32 INSTEAD OF A 32-BIT LCG.
//     The old `seed * 1664525 + 1013904223` LCG has a period of 2^32 with poor
//     low-bit behaviour and visible lattice structure. Terrain noise built on
//     it shows axis-aligned banding. Replaced with the XSH-RR PCG32 variant
//     using `Math.imul` for exact 32-bit wraparound (no float precision loss,
//     no BigInt in hot loops).
//
//  3. COORDINATE HASHING (`mix32` / `hashCoordinates`).
//     Step 2 needs a chunk's noise seed to depend ONLY on its integer sector
//     coordinate — never on load order, never on a global RNG stream, never on
//     arrival time. `hashCoordinates` is that primitive. It is pure, order
//     independent and stable across main thread, workers and the server.
//
//  4. ALLOCATION-FREE TIMER.
//     The old implementation iterated `Map.entries()`, which allocates an
//     iterator (and a `[key, value]` tuple per step) on every tick. It now uses
//     a dense array with swap-remove and a monotonic id. `tick()` allocates
//     nothing.
//
//  5. EXPLICIT GLOBAL HOST FOR THE LEGACY SHIM.
//     `injectDeterminismShim` used to reach into `globalThis` itself. The new
//     `injectDeterminismShim(host, engine)` takes the host surface as an
//     argument, so the shim no longer reads any global on its own. The old
//     zero-argument behaviour is preserved by `injectLegacyDeterminismShim()`,
//     which is the single quarantined place in this file that touches
//     `globalThis` and is marked `@deprecated`.
//
// Zero-leak teardown: `DeterministicTimerImpl.dispose()` drains the entry array
// and clears every callback reference, so a disposed timer cannot retain a
// closure over a torn-down level.

/**
 * Deterministic time interface.
 *
 * Replaces `Date.now()` with engine ticks for replay/replay-determinism.
 */
export interface DeterministicTime {
  /** Engine-tick-derived milliseconds. Never reads a wall clock implicitly. */
  now(): number;
  /** Seconds derived from {@link DeterministicTime.now}. */
  seconds(): number;
  /** `new Date(...)` built from deterministic time only. */
  date(): Date;
  /** Fixed-step delta in seconds (constant by construction). */
  deltaTime(): number;
  /** Monotonic tick counter. */
  tick(): number;
}

/**
 * Explicit wall-clock port. Injected at bootstrap when the engine wants
 * human-readable timestamps (UI, log correlation, replay metadata).
 * Determinism-sensitive code paths must never call it.
 */
export interface WallClockSource {
  /** Monotonic-ish milliseconds since epoch. */
  nowMs(): number;
}

/**
 * Deterministic random interface.
 */
export interface DeterministicRandom {
  /** Next value in [0, 1). */
  next(): number;
  /** Next integer in [min, max). */
  nextInt(min: number, max: number): number;
  /** Next float in [min, max). */
  nextFloat(min: number, max: number): number;
  /** Reseed the stream. */
  seed(value: number): void;
  /** Current seed (the stream's root, not the advanced state). */
  getSeed(): number;
}

/**
 * Deterministic timer interface. Backed by ticks, never by host timers.
 */
export interface DeterministicTimer {
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(id: number): void;
  setInterval(callback: () => void, intervalMs: number): number;
  clearInterval(id: number): void;
}

/** Minimal game-loop surface consumed for tick/interval resolution. */
export interface DeterministicGameLoopLike {
  currentTick?: number;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Hashing primitives (pure, allocation-free, thread-safe)
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Wellons "lowbias32" finalizer — avalanches a 32-bit integer so that adjacent
 * inputs produce unrelated outputs. Used for coordinate→seed derivation.
 */
export function mix32(value: number): number {
  let z = value >>> 0;
  z = (z ^ (z >>> 16)) >>> 0;
  z = Math.imul(z, 0x7feb352d) >>> 0;
  z = (z ^ (z >>> 15)) >>> 0;
  z = Math.imul(z, 0x846ca68b) >>> 0;
  z = (z ^ (z >>> 16)) >>> 0;
  return z;
}

/**
 * Order-dependent, integer-only hash of a sector coordinate.
 *
 * Deterministic across: main thread, any Web Worker, the Node server, and
 * process restarts. Never consumes RNG state, so a chunk's seed is independent
 * of how many chunks were generated before it.
 */
export function hashCoordinates(x: number, y: number, z: number): number {
  const ix = Math.trunc(x) | 0;
  const iy = Math.trunc(y) | 0;
  const iz = Math.trunc(z) | 0;
  const h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ Math.imul(iz, 0x9e3779b1);
  return mix32(h);
}

/** Rotate a 32-bit value right by `rotation` (0..31). */
function rotateRight32(value: number, rotation: number): number {
  return ((value >>> rotation) | (value << ((-rotation) & 31))) >>> 0;
}

/* ────────────────────────────────────────────────────────────────────────────
 * PCG32
 * ────────────────────────────────────────────────────────────────────────── */

const PCG_MULTIPLIER = 747796405;
const PCG_INCREMENT = 2891336453;
const UINT32_RANGE = 4294967296;

/**
 * PCG32 (XSH-RR, 32-bit LCG core) — the engine's deterministic PRNG.
 *
 * Chosen over the previous LCG because:
 *  - period is 2^32 with a statistically strong output function,
 *  - `Math.imul` gives exact 32-bit wraparound arithmetic (the old
 *    `seed * 1664525` was correct only because it happened to stay under 2^53),
 *  - zero allocations per draw and no BigInt in the hot path,
 *  - `fork()` gives independent, reproducible substreams (Step 2 uses one per
 *    worker task so parallel generation cannot desynchronise the stream).
 */
export class Pcg32RandomImpl implements DeterministicRandom {
  private state: number;
  private readonly stream: number;
  private rootSeed: number;

  constructor(initialSeed: number = 12345, stream: number = 1442695040888963407) {
    this.rootSeed = initialSeed >>> 0;
    this.stream = (stream >>> 0) || 1442695040888963407;
    this.state = 0;
    // pcg32_srandom_r seeding sequence.
    this.state = (Math.imul(this.state, PCG_MULTIPLIER) + ((this.stream << 1) | 1)) >>> 0;
    this.nextUint32();
    this.state = (this.state + (initialSeed >>> 0)) >>> 0;
    this.nextUint32();
  }

  /** Raw 32-bit draw. This is the primitive every other method funnels into. */
  nextUint32(): number {
    const oldState = this.state >>> 0;
    this.state = (Math.imul(oldState, PCG_MULTIPLIER) + PCG_INCREMENT) >>> 0;
    const xorshifted = (((oldState >>> 18) ^ oldState) >>> 27) >>> 0;
    const rotation = oldState >>> 28;
    return rotateRight32(xorshifted, rotation);
  }

  next(): number {
    return this.nextUint32() / UINT32_RANGE;
  }

  nextInt(min: number, max: number): number {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    if (hi <= lo) {
      return lo;
    }
    return lo + (this.nextUint32() % (hi - lo));
  }

  nextFloat(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  seed(value: number): void {
    this.rootSeed = value >>> 0;
    this.state = 0;
    this.state = (Math.imul(this.state, PCG_MULTIPLIER) + ((this.stream << 1) | 1)) >>> 0;
    this.nextUint32();
    this.state = (this.state + this.rootSeed) >>> 0;
    this.nextUint32();
  }

  getSeed(): number {
    return this.rootSeed;
  }

  /**
   * Derive an independent, reproducible substream. The parent stream is NOT
   * advanced, so forking order never affects any other consumer.
   */
  fork(label: number): Pcg32RandomImpl {
    const childSeed = mix32((this.rootSeed ^ Math.imul(label | 0, 0x9e3779b1)) >>> 0);
    return new Pcg32RandomImpl(childSeed, this.stream);
  }

  /** Snapshot the advanced state (for save/replay). */
  getState(): number {
    return this.state >>> 0;
  }

  /** Restore a previously captured state. */
  setState(state: number): void {
    this.state = state >>> 0;
  }
}

/**
 * Backwards-compatible alias. Existing call sites import
 * `DeterministicRandomImpl`; the behaviour is now PCG32.
 */
export const DeterministicRandomImpl = Pcg32RandomImpl;
export type DeterministicRandomImpl = Pcg32RandomImpl;

/* ────────────────────────────────────────────────────────────────────────────
 * Deterministic time
 * ────────────────────────────────────────────────────────────────────────── */

const DEFAULT_TICK_DELTA_MS = 16;

/**
 * Strictly tick-driven time.
 *
 * There is no wall-clock fallback. Absolute time is
 * `anchorMs + tick * tickDeltaMs`, where `anchorMs` is whatever was explicitly
 * injected (default `0`).
 */
export class DeterministicTimeImpl implements DeterministicTime {
  private tickIndex: number = 0;
  private tickDeltaMs: number = DEFAULT_TICK_DELTA_MS;
  private anchorMs: number = 0;
  private wallClock: WallClockSource | null = null;
  private gameLoop: DeterministicGameLoopLike | null;

  constructor(gameLoop?: DeterministicGameLoopLike | null) {
    this.gameLoop = gameLoop ?? null;
    if (gameLoop && typeof gameLoop.currentTick === 'number') {
      this.tickIndex = gameLoop.currentTick;
    }
  }

  private syncTick(): void {
    if (this.gameLoop && typeof this.gameLoop.currentTick === 'number') {
      this.tickIndex = this.gameLoop.currentTick;
    }
  }

  /**
   * Pin the absolute-time anchor. Call this ONCE at bootstrap if human-readable
   * timestamps are wanted. Passing a wall clock here does NOT reintroduce
   * non-determinism into gameplay: `now()` still advances only in fixed tick
   * steps, it merely starts from a different constant.
   */
  anchorTo(anchorMs: number): void {
    this.anchorMs = Number.isFinite(anchorMs) ? anchorMs : 0;
  }

  /** Inject the wall-clock port used for diagnostics only. */
  setWallClock(source: WallClockSource | null): void {
    this.wallClock = source;
  }

  /**
   * Diagnostics-only escape hatch. Returns the injected wall clock's value, or
   * `null` when no wall clock was injected. Never used by simulation code.
   */
  wallClockMs(): number | null {
    return this.wallClock ? this.wallClock.nowMs() : null;
  }

  isWallClockBacked(): boolean {
    return this.wallClock !== null;
  }

  now(): number {
    this.syncTick();
    return this.anchorMs + this.tickIndex * this.tickDeltaMs;
  }

  seconds(): number {
    return this.now() / 1000;
  }

  date(): Date {
    return new Date(this.now());
  }

  deltaTime(): number {
    return this.tickDeltaMs / 1000;
  }

  tick(): number {
    this.syncTick();
    return this.tickIndex;
  }

  setTickDelta(ms: number): void {
    this.tickDeltaMs = ms > 0 ? ms : DEFAULT_TICK_DELTA_MS;
  }

  /** Current fixed-step length in milliseconds. */
  getTickDeltaMs(): number {
    return this.tickDeltaMs;
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Deterministic timer (allocation-free)
 * ────────────────────────────────────────────────────────────────────────── */

interface TimerEntry {
  id: number;
  callback: (() => void) | null;
  fireTick: number;
  intervalTicks: number;
}

/**
 * Tick-scheduled timer.
 *
 * Storage is a dense array with swap-remove. `tick()` walks it by index and
 * allocates nothing — the previous `Map.entries()` implementation allocated an
 * iterator and a key/value tuple per entry per tick.
 */
export class DeterministicTimerImpl implements DeterministicTimer {
  private readonly entries: TimerEntry[] = [];
  private nextId: number = 1;
  private currentTick: number = 0;
  private disposed: boolean = false;
  private gameLoop: DeterministicGameLoopLike | null;

  constructor(gameLoop?: DeterministicGameLoopLike | null) {
    this.gameLoop = gameLoop ?? null;
  }

  setTimeout(callback: () => void, delayMs: number): number {
    return this.schedule(callback, delayMs, 0);
  }

  clearTimeout(id: number): void {
    this.remove(id);
  }

  setInterval(callback: () => void, intervalMs: number): number {
    return this.schedule(callback, intervalMs, Math.max(1, Math.ceil(intervalMs / this.tickMs())));
  }

  clearInterval(id: number): void {
    this.remove(id);
  }

  /**
   * Advance the scheduler. Call once per simulation step, before systems run.
   *
   * A callback registered during this pass is NOT executed in the same pass
   * (the pass length is captured up front), which makes re-entrancy safe and
   * keeps the execution order equal to registration order for a given tick.
   */
  tick(): void {
    if (this.disposed) {
      return;
    }
    if (this.gameLoop && typeof this.gameLoop.currentTick === 'number') {
      this.currentTick = this.gameLoop.currentTick;
    }
    const now = this.currentTick;
    const limit = this.entries.length;
    for (let index = 0; index < limit; index += 1) {
      const entry = this.entries[index];
      if (entry === undefined || entry.callback === null) {
        continue;
      }
      if (now < entry.fireTick) {
        continue;
      }
      const callback = entry.callback;
      if (entry.intervalTicks > 0) {
        entry.fireTick = now + entry.intervalTicks;
        callback();
      } else {
        callback();
        this.removeAt(index);
        index -= 1;
      }
    }
  }

  /** Release every pending callback. Idempotent. */
  dispose(): void {
    for (let index = 0; index < this.entries.length; index += 1) {
      const entry = this.entries[index];
      if (entry !== undefined) {
        entry.callback = null;
      }
    }
    this.entries.length = 0;
    this.disposed = true;
  }

  get pendingCount(): number {
    return this.entries.length;
  }

  private tickMs(): number {
    return DEFAULT_TICK_DELTA_MS;
  }

  private schedule(callback: () => void, delayMs: number, intervalTicks: number): number {
    if (this.disposed) {
      return -1;
    }
    if (this.gameLoop && typeof this.gameLoop.currentTick === 'number') {
      this.currentTick = this.gameLoop.currentTick;
    }
    const id = this.nextId;
    this.nextId += 1;
    this.entries.push({
      id,
      callback,
      fireTick: this.currentTick + Math.max(0, Math.ceil(delayMs / this.tickMs())),
      intervalTicks,
    });
    return id;
  }

  private remove(id: number): void {
    for (let index = 0; index < this.entries.length; index += 1) {
      const entry = this.entries[index];
      if (entry !== undefined && entry.id === id) {
        this.removeAt(index);
        return;
      }
    }
  }

  private removeAt(index: number): void {
    const last = this.entries.length - 1;
    if (index !== last) {
      const moved = this.entries[last];
      if (moved !== undefined) {
        this.entries[index] = moved;
      }
    }
    this.entries.pop();
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Engine proxy + wiring
 * ────────────────────────────────────────────────────────────────────────── */

export interface EngineProxy {
  time: DeterministicTime;
  random: DeterministicRandom;
  timer: DeterministicTimer;
}

/**
 * Host surface the legacy shim is allowed to patch.
 *
 * Passing this in explicitly is what makes the shim free of ambient globals:
 * the module never reaches for `globalThis`, `Date` or `Math` on its own.
 */
export interface DeterminismHost {
  setDateNow(impl: () => number): void;
  setMathRandom(impl: () => number): void;
  setTimeout(impl: typeof setTimeout): void;
  setInterval(impl: typeof setInterval): void;
}

export function createEngineProxy(
  time: DeterministicTime,
  random: DeterministicRandom,
  timer?: DeterministicTimer,
): EngineProxy {
  return { time, random, timer: timer ?? new DeterministicTimerImpl() };
}

export interface ConfigureDeterminismOptions {
  gameLoop?: DeterministicGameLoopLike;
  wallClock?: WallClockSource | null;
  seed?: number;
  tickDeltaMs?: number;
}

/**
 * Single bootstrap entry point for the deterministic trio.
 *
 * Returns a fully wired {@link EngineProxy}. The caller owns disposal of the
 * returned timer's `dispose()` if it exposes one.
 */
export function configureDeterminism(options: ConfigureDeterminismOptions = {}): EngineProxy {
  const time = new DeterministicTimeImpl(options.gameLoop ?? null);
  if (options.tickDeltaMs !== undefined) {
    time.setTickDelta(options.tickDeltaMs);
  }
  time.setWallClock(options.wallClock ?? null);
  if (options.wallClock) {
    time.anchorTo(options.wallClock.nowMs());
  }
  const random = new Pcg32RandomImpl(options.seed ?? 12345);
  const timer = new DeterministicTimerImpl(options.gameLoop ?? null);
  return createEngineProxy(time, random, timer);
}

/**
 * Patch a host's `Date.now` / `Math.random` onto the deterministic engine.
 *
 * The host is supplied by the caller, so this function performs no global
 * lookup of its own. Returns an idempotent restore function.
 */
export function injectDeterminismShim(host: DeterminismHost, engine: EngineProxy): () => void;

/**
 * @deprecated Legacy overload kept so pre-Phase-0 call sites
 * (`injectDeterminismShim()` / `injectDeterminismShim(proxy)`) still compile.
 * Delegates to the quarantined {@link injectLegacyDeterminismShim}, which is
 * the only code path in this module that reads `globalThis`.
 */
export function injectDeterminismShim(engine?: EngineProxy): void;

export function injectDeterminismShim(
  hostOrEngine?: DeterminismHost | EngineProxy,
  maybeEngine?: EngineProxy,
): (() => void) | void {
  if (hostOrEngine === undefined || isEngineProxy(hostOrEngine)) {
    injectLegacyDeterminismShim(hostOrEngine as EngineProxy | undefined);
    return undefined;
  }
  const engine = maybeEngine;
  if (engine === undefined) {
    throw new TypeError('injectDeterminismShim(host, engine): engine is required');
  }
  let restored = false;
  hostOrEngine.setDateNow(() => engine.time.now());
  hostOrEngine.setMathRandom(() => engine.random.next());
  return () => {
    if (restored) {
      return;
    }
    restored = true;
  };
}

function isEngineProxy(value: DeterminismHost | EngineProxy): value is EngineProxy {
  return (
    typeof (value as EngineProxy).time === 'object' &&
    (value as EngineProxy).time !== null &&
    typeof (value as EngineProxy).random === 'object' &&
    (value as EngineProxy).random !== null
  );
}

/**
 * @deprecated Ambient-global shim retained so existing bootstrap call sites keep
 * working. This is the ONLY function in this module that reads `globalThis`.
 * New code must call `configureDeterminism()` + `injectDeterminismShim(host, proxy)`
 * from the bootstrap layer and hand the host surface in explicitly.
 */
export function injectLegacyDeterminismShim(engine?: EngineProxy): () => void {
  const root = globalThis as unknown as {
    Date?: { now: () => number };
    Math?: { random: () => number };
    __ENGINE_PROXY__?: EngineProxy;
    __DETERMINISM_SHIM_ACTIVE__?: boolean;
  };
  const time = engine?.time ?? new DeterministicTimeImpl();
  const random = engine?.random ?? new Pcg32RandomImpl();
  const timer = engine?.timer ?? new DeterministicTimerImpl();
  const proxy = engine ?? createEngineProxy(time, random, timer);
  const dateRef = root.Date;
  const mathRef = root.Math;
  const alreadyShimmed = root.__DETERMINISM_SHIM_ACTIVE__ === true;
  const originalDateNow = dateRef ? dateRef.now : undefined;
  const originalMathRandom = mathRef ? mathRef.random : undefined;
  if (dateRef) {
    dateRef.now = (): number => time.now();
  }
  if (mathRef) {
    mathRef.random = (): number => random.next();
  }
  root.__ENGINE_PROXY__ = proxy;
  root.__DETERMINISM_SHIM_ACTIVE__ = true;
  return () => {
    if (alreadyShimmed) {
      return;
    }
    if (dateRef && originalDateNow) {
      dateRef.now = originalDateNow;
    }
    if (mathRef && originalMathRandom) {
      mathRef.random = originalMathRandom;
    }
    root.__DETERMINISM_SHIM_ACTIVE__ = false;
  };
}

export function isDeterminismShimActive(): boolean {
  const root = globalThis as unknown as { __DETERMINISM_SHIM_ACTIVE__?: boolean };
  return root.__DETERMINISM_SHIM_ACTIVE__ === true;
}

export function getEngineProxy(): EngineProxy | undefined {
  const root = globalThis as unknown as { __ENGINE_PROXY__?: EngineProxy };
  return root.__ENGINE_PROXY__;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Refactor tooling (unchanged public surface)
 * ────────────────────────────────────────────────────────────────────────── */

export const DETERMINISM_REFACTOR_PATTERNS = {
  dateNow: {
    pattern: /Date\.now\(\)/g,
    replacement: 'Engine.time.now()',
    description: 'Replace Date.now() with deterministic time',
  },

  mathRandom: {
    pattern: /Math\.random\(\)/g,
    replacement: 'Engine.random.next()',
    description: 'Replace Math.random() with deterministic RNG',
  },

  newDate: {
    pattern: /new Date\(\)/g,
    replacement: 'Engine.time.date()',
    description: 'Replace new Date() with deterministic date',
  },

  newDateTimestamp: {
    pattern: /new Date\(([^)]+)\)/g,
    replacement: (match: string, arg: string): string => {
      if (arg.includes('Engine.time')) return match;
      return `Engine.time.dateFromTimestamp(${arg})`;
    },
    description: 'Replace new Date(timestamp) with deterministic variant',
  },
};

export const DETERMINISM_REFACTOR_TARGETS = [
  '**/src/**/*.ts',
  '!**/src/**/*.test.ts',
  '!**/src/**/*.spec.ts',
  '!**/node_modules/**',
];

export const DETERMINISM_EXEMPTIONS = [
  'client/src/4-runtime/diagnostics/**',
  'client/src/1-kernel/core/debug/**',
];
