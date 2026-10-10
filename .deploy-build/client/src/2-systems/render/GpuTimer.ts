// File: client/src/2-systems/render/GpuTimer.ts
//
// WHAT THIS FILE IS FOR
// --------------------
// A way to find out what the GPU actually spent on a frame.
//
// WHY THE ENGINE'S OWN NUMBERS COULD NOT ANSWER THAT
// ---------------------------------------------------
// `GameLoop` measures `lastRenderMs` as the wall time around the render
// callbacks — that is, the time to *submit* GL commands. WebGL is asynchronous:
// `renderer.render()` returns as soon as the driver has queued the work, and the
// drawing happens later, off the main thread. So `lastRenderMs` is command
// submission time, not draw time, and it stays around 0.4 ms no matter how much
// geometry is on screen.
//
// The symptom of having no other instrument is a frame budget that does not add
// up. A measured 2.4 ms of CPU work with frames arriving 32 ms apart means
// ~30 ms per frame is spent somewhere the engine cannot see: the browser waiting
// for the GPU to finish. That is a GPU bottleneck, and the only honest way to
// prove it is to ask the GPU.
//
// HOW
// ---
// `EXT_disjoint_timer_query_webgl2`. The pattern is forced by the API: a timer
// query is asynchronous, its result arrives several frames later, and only ONE
// may be in flight per context at a time. So:
//
//   * bracket the frame's rendering with begin/end,
//   * skip the bracket entirely while a query is still in flight (the frame is
//     simply not timed — never queue a second one),
//   * on a later frame, harvest the result once it reports available.
//
// `GPU_DISJOINT_EXT` is the other half of the API and the reason it exists: when
// the GPU timer was reset or otherwise invalidated — typically because the GPU
// was busy with *another* context, which is exactly what happens in a headless
// or software-rendered session — every pending result in that window is
// meaningless. Those samples are counted and thrown away rather than averaged in.
//
// WHAT IT IS NOT
// --------------
// It is not a performance figure. A disjointed sample means the machine was doing
// something else at the same time, so the honest report is "unavailable", not
// "fast". A benchmark that reports a number it does not have is worse than one
// that reports nothing.
//
// SCOPE, HONESTLY STATED
// ---------------------
// WebGL2 with `EXT_disjoint_timer_query_webgl2` only. Not the WebGL1
// `EXT_disjoint_timer_query_ext` variant, because those branches cannot be
// exercised here and a wrong constant is a silent zero. When the context or the
// extension is missing, {@link GpuTimerReading.supported} is false and the HUD
// says so rather than showing a fabricated number. Software renderers
// (SwiftShader, llvmpipe) and most headless configurations do not expose it —
// which is precisely why the reason string is exposed to the caller.

/** Nanoseconds per millisecond — timer query results are always nanoseconds. */
const NS_PER_MS = 1_000_000;

/**
 * A query that never reports back is dropped rather than waited on forever.
 *
 * The failure is real and it is not hypothetical: after a context loss the
 * driver can hand back a query object that stays pending indefinitely. Blocking
 * on it would silently stop the instrument from ever producing another reading,
 * and the UI would show the last good number forever with no indication that it
 * had gone stale.
 */
const MAX_PENDING_MS = 2000;

export interface GpuTimerReading {
  /** False when no timer query could be created. See {@link GpuTimer.reason}. */
  readonly supported: boolean;
  /** Human-readable explanation when `supported` is false. */
  readonly reason: string;
  /** Most recent valid GPU time for a whole frame, in ms. `-1` until one lands. */
  readonly gpuMs: number;
  /** Valid samples collected since attach. */
  readonly sampleCount: number;
  /** Results discarded because the GPU was busy with something else. */
  readonly disjointCount: number;
  /** Queries dropped for going stale. */
  readonly lostCount: number;
  /** Whether a query is currently in flight. */
  readonly pending: boolean;
  /**
   * Frames per second the GPU could sustain at this cost, ignoring vsync.
   *
   * This is why an unthrottled benchmark loop is unnecessary: the timer already
   * answers the question a fixed-rate loop would have been built to answer, and
   * answers it without stalling the pipeline waiting for a fence.
   */
  readonly impliedFps: number;
}

interface ResolvedTimerApi {
  readonly timeElapsed: number;
  readonly gpuDisjoint: number;
}

/**
 * Owns one asynchronous timer query for the lifetime of a renderer.
 *
 * One query, not a ring. A ring would pipeline the measurements and cut latency,
 * but the latency here is a HUD number updating a few times a second — three
 * frames of lag is invisible — and a single query cannot leak, cannot run
 * out of slots, and cannot be double-ended.
 */
export class GpuTimer {
  private gl: WebGL2RenderingContext | null = null;
  private api: ResolvedTimerApi | null = null;
  private query: WebGLQuery | null = null;

  private begun = false;
  private inFlight = false;
  private flightStartedAtMs = 0;
  private depth = 0;

  private latestGpuMs = -1;
  private samples = 0;
  private disjoint = 0;
  private lost = 0;
  private unsupportedReason = 'not attached';

  /**
   * Bind to a renderer's context. Safe to call again with the same renderer and
   * safe to call with `null`.
   *
   * Re-attaching releases the previous query first: a `WebGLQuery` belongs to the
   * context that created it, and holding one across a renderer swap would leave
   * the driver with an object it can no longer resolve.
   */
  attach(renderer: { getContext(): unknown } | null): void {
    if (this.gl !== null && this.gl === (renderer?.getContext() as WebGL2RenderingContext | undefined)) {
      return;
    }
    this.release();
    if (renderer === null) {
      this.unsupportedReason = 'no renderer';
      return;
    }

    const context = renderer.getContext() as WebGL2RenderingContext | null;
    if (context === null || typeof context.createQuery !== 'function') {
      // WebGL1. Not "unsupported driver" — a different, working context.
      this.unsupportedReason = 'WebGL1 context — timer queries need WebGL2';
      return;
    }

    const extension = context.getExtension('EXT_disjoint_timer_query_webgl2') as {
      TIME_ELAPSED_EXT?: number;
      GPU_DISJOINT_EXT?: number;
    } | null;
    if (extension === null || extension.TIME_ELAPSED_EXT === undefined || extension.GPU_DISJOINT_EXT === undefined) {
      this.unsupportedReason =
        'EXT_disjoint_timer_query_webgl2 missing (software renderer or headless GPU?)';
      return;
    }

    this.gl = context;
    this.api = { timeElapsed: extension.TIME_ELAPSED_EXT, gpuDisjoint: extension.GPU_DISJOINT_EXT };
    this.unsupportedReason = '';
    this.query = context.createQuery();
  }

  /**
   * Open the render-space window the query measures.
   *
   * Re-entrant by depth count: the two render entry points are each bracketed,
   * and nothing stops one calling the other in the future. Only the outermost
   * bracket touches the query — an inner `beginQuery` while one is already open
   * is a GL error, not a nested measurement.
   */
  beginFrame(): void {
    this.depth += 1;
    if (this.depth !== 1) return;
    if (this.gl === null || this.api === null || this.query === null) return;

    // HARVEST FIRST, UNCONDITIONALLY.
    //
    // This ordering is the whole ball game. An earlier version returned early when
    // a query was already in flight — which sounds reasonable, and is a permanent
    // deadlock: the in-flight query is what harvest() polls, and the early return
    // meant harvest() never ran, so the query was never polled, so `inFlight`
    // never cleared, so no new query was ever started, so harvest() could never
    // run again. One frame in, the instrument was dead, and it reported the
    // indistinguishable symptom "supported, no reading yet" forever.
    //
    // The timeout that drops a stale query lives inside harvest(), so it could
    // not save it either: the only path to harvest() was the one being skipped.
    this.harvest();
    if (this.inFlight) return;

    this.gl.beginQuery(this.api.timeElapsed, this.query);
    this.begun = true;
  }

  /**
   * Close the window and start the clock on when the result was asked for.
   *
   * `lastFrameAtMs` is stamped here rather than at harvest time: the query is
   * waiting on the GPU, so the staleness budget is about how long the GPU has
   * been sitting on it.
   */
  endFrame(): void {
    this.depth -= 1;
    if (this.depth < 0) this.depth = 0;
    if (this.depth !== 0) return;
    if (!this.begun || this.gl === null || this.api === null) return;
    this.gl.endQuery(this.api.timeElapsed);
    this.begun = false;
    this.inFlight = true;
    this.flightStartedAtMs = this.now();
  }

  /** Force a poll from outside the render bracket (the HUD tick, tests). */
  poll(): void {
    this.harvest();
  }

  /**
   * Take the result if it has landed.
   *
   * Returns without doing anything on most calls — that is the normal case, and
   * the reason this is polled rather than awaited is that the API gives no way
   * to await without stalling the frame.
   */
  private harvest(): void {
    if (!this.inFlight || this.gl === null || this.api === null || this.query === null) return;

    // Coerced rather than compared against `false`: the value is a GLboolean, which
    // the spec says is a JS boolean but which some drivers hand back as 0/1. `!`
    // accepts both, and treating a numeric 0 as "not false" would spin here
    // forever waiting for a result that was sitting right there.
    if (!this.gl.getQueryParameter(this.query, this.gl.QUERY_RESULT_AVAILABLE)) {
      const waited = this.now() - this.flightStartedAtMs;
      if (waited > MAX_PENDING_MS) {
        // The driver will never answer this one. Throw the object away and make a
        // fresh query; holding it would make every future begin/end a no-op.
        this.gl.deleteQuery(this.query);
        this.query = this.gl.createQuery();
        this.inFlight = false;
        this.lost += 1;
      }
      return;
    }

    // The DISJOINT flag has to be read BEFORE the result: once the result is
    // consumed the disjoint state for that window is gone.
    //
    // Coerced, not compared against `true` — the same GLboolean-versus-number
    // sloppiness as above, and treating a numeric 1 as "not true" would throw
    // away every valid sample on a driver that reports it that way.
    const wasDisjoint = Boolean(this.gl.getParameter(this.api.gpuDisjoint));
    if (wasDisjoint) {
      this.disjoint += 1;
    } else {
      const nanoseconds = this.gl.getQueryParameter(this.query, this.gl.QUERY_RESULT);
      if (typeof nanoseconds === 'number' && Number.isFinite(nanoseconds)) {
        this.latestGpuMs = nanoseconds / NS_PER_MS;
        this.samples += 1;
      }
    }
    this.inFlight = false;
  }

  /** `performance.now()` when there is one; monotonic-enough elsewhere. */
  private now(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  private release(): void {
    if (this.gl !== null && this.query !== null) {
      try {
        this.gl.deleteQuery(this.query);
      } catch {
        // A lost context throws on every GL call. There is nothing to clean up
        // and nothing to report — the context is already gone.
      }
    }
    this.gl = null;
    this.api = null;
    this.query = null;
    this.begun = false;
    this.inFlight = false;
    this.depth = 0;
  }

  get reading(): GpuTimerReading {
    const supported = this.gl !== null && this.api !== null && this.query !== null;
    return {
      supported,
      reason: supported ? '' : this.unsupportedReason,
      gpuMs: this.latestGpuMs,
      sampleCount: this.samples,
      disjointCount: this.disjoint,
      lostCount: this.lost,
      pending: this.inFlight,
      impliedFps: this.latestGpuMs > 0 ? 1000 / this.latestGpuMs : -1,
    };
  }

  dispose(): void {
    this.release();
    this.latestGpuMs = -1;
    this.samples = 0;
    this.disjoint = 0;
    this.lost = 0;
  }
}

/** WebGL2 `QUERY_RESULT_AVAILABLE`. Not `QUERY_RESULT_AVAILABLE_EXT`. */
const QUERY_RESULT_AVAILABLE = 0x8867;

// ─── Shared instance ─────────────────────────────────────────────────────
//
// A single timer per page, because there is a single GL context. Two renderers in
// one process would fight over one query object, so `attach()` releases whatever
// was bound before — the newest renderer wins and the old one is left with no
// instrument rather than with a corrupt one.

let active: GpuTimer | null = null;

/**
 * Bind the shared timer to a renderer, creating it if needed.
 *
 * Called from `initRenderer()`, so measurement is available from the first frame
 * and not only once something asks for it — a diagnostic that only exists after
 * you go looking for it is one you never compare against a baseline.
 */
export function initGpuTimer(renderer: { getContext(): unknown } | null): GpuTimer {
  if (active === null) active = new GpuTimer();
  active.attach(renderer);
  return active;
}

/** The shared timer, or null before anything has attached. */
export function getGpuTimer(): GpuTimer | null {
  return active;
}

/**
 * A reading that is correct even before anything has attached.
 *
 * The HUD reads this every frame; returning `null` there would push a null check
 * into presentation code for no benefit.
 */
export function getGpuTimerReading(): GpuTimerReading {
  if (active === null) {
    return {
      supported: false,
      reason: 'timer not initialised',
      gpuMs: -1,
      sampleCount: 0,
      disjointCount: 0,
      lostCount: 0,
      pending: false,
      impliedFps: -1,
    };
  }
  return active.reading;
}

export function beginGpuFrame(): void {
  active?.beginFrame();
}

export function endGpuFrame(): void {
  active?.endFrame();
}

export function pollGpuTimer(): void {
  active?.poll();
}

export function disposeGpuTimer(): void {
  active?.dispose();
  active = null;
}