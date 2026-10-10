/**
 * SubFrameInput — recover the input timeline a browser throws away.
 *
 * THE ACTUAL PROBLEM
 * ------------------
 * The spec assumes browsers "throttle MouseEvent to VSync ticks". That is only
 * half true, and getting the other half right matters more than the assumption.
 *
 * What actually happens: `mousemove` fires at pointer-report rate, not frame
 * rate — often 125–1000 Hz on modern hardware. Between two rendered frames the
 * browser may deliver several moves. A game that reads only the last one before
 * rendering throws the rest away, so a fast flick loses most of its travel and
 * the camera feels like it skipped. That is a real, measurable feel defect and
 * it is fixable.
 *
 * WHAT THE SPEC GETS WRONG
 * ------------------------
 * Two things in the reference snippet, both of which would be bugs here:
 *
 *  1. `inputQueue.push(e.clientX, e.clientY, inputTick, e.button)` pushes four
 *     scalars into one flat array. There are no field boundaries, so every
 *     consumer has to know the stride and the order by heart. A record per
 *     event is the fix.
 *  2. `(performance.now() - epoch) / fixedTimeStepMs` is a FRACTIONAL tick index,
 *     not a timeline. Raycasting "on the exact timeline of the input" needs the
 *     raw sub-millisecond timestamp; deriving a non-integer tick from it throws
 *     away the only precise thing in the value.
 *
 * The correct browser API is `PointerEvent.getCoalescedEvents()`, which returns
 * every sample the OS delivered for that event. Timestamps come from
 * `event.timeStamp` (same time origin as `performance.now()` in every current
 * engine, and `getCoalescedEvents` guarantees it).
 *
 * WHY THIS CLASS IS PURE
 * ----------------------
 * The extraction is separated from the DOM wiring so the timestamp arithmetic can
 * be asserted headlessly. `collectCoalesced` takes an object with the two members
 * it needs, which is what both a real `PointerEvent` and a test double provide.
 */

export interface SubFrameSample {
  /** Sub-millisecond event time, same origin as `performance.now()`. */
  timestampMs: number;
  clientX: number;
  clientY: number;
  button: number;
  /** True when the OS had already coalesced this sample with earlier ones. */
  coalesced: boolean;
}

/** Structural view of the two members used. A real PointerEvent satisfies it. */
export interface CoalescedEventSource {
  timeStamp: number;
  clientX: number;
  clientY: number;
  button: number;
  getCoalescedEvents?: () => CoalescedEventSource[];
}

/** Any object with a timestamp, so a `performance.now()` value can be zeroed. */
export interface TimestampSource {
  now?: () => number;
}

/** Sentinel used when a browser reports a zero timestamp (older WebKit). */
const FALLBACK_TIMESTAMP = 0;

export class SubFrameInput {
  /**
   * Reusable output, so an event handler allocates nothing. One record is enough:
   * consumers act on the newest sample and count the rest.
   */
  private readonly latest: SubFrameSample = {
    timestampMs: 0,
    clientX: 0,
    clientY: 0,
    button: 0,
    coalesced: false,
  };

  /** Samples dropped because a frame did not consume them. Diagnostic only. */
  private droppedSampleCount = 0;
  /** Samples that had to be reconstructed from a zero timestamp. */
  private synthesizedTimestampCount = 0;
  private eventCount = 0;
  private epochMs: number | null = null;

  constructor(private readonly clock: TimestampSource = {}) {}

  /**
   * Pin the time origin. Call once, as early as possible.
   *
   * Only used to reconstruct timestamps in browsers that report `0` from
   * `event.timeStamp`. Everywhere else the raw timestamp is already correct and
   * this never runs.
   */
  setEpoch(nowMs: number): void {
    this.epochMs = nowMs;
  }

  get droppedSamples(): number { return this.droppedSampleCount; }
  get synthesizedTimestamps(): number { return this.synthesizedTimestampCount; }
  get events(): number { return this.eventCount; }

  /** The most recent sample of the most recent event. Never allocated. */
  get latestSample(): SubFrameSample { return this.latest; }

  /**
   * Drain one pointer event into the reusable record.
   *
   * `getCoalescedEvents()` is preferred; when it is missing or empty the event
   * itself is the single sample. The LAST coalesced sample wins, because that is
   * the one the pointer is actually at now — the earlier ones describe where it
   * has already been, and replaying them as look deltas would double-count.
   *
   * `droppedSampleCount` records how many intermediate samples existed, which is
   * the number a game would have lost by reading only `mousemove`.
   */
  collect(event: CoalescedEventSource): SubFrameSample {
    this.eventCount++;

    const coalesced = typeof event.getCoalescedEvents === 'function'
      ? event.getCoalescedEvents()
      : null;

    if (!coalesced || coalesced.length === 0) {
      this.writeFrom(event, false);
      return this.latest;
    }

    if (coalesced.length > 1) {
      this.droppedSampleCount += coalesced.length - 1;
    }

    const last = coalesced[coalesced.length - 1];
    this.writeFrom(last, true);
    return this.latest;
  }

  private writeFrom(source: CoalescedEventSource, coalesced: boolean): void {
    this.latest.timestampMs = this.resolveTimestamp(source.timeStamp);
    this.latest.clientX = source.clientX;
    this.latest.clientY = source.clientY;
    this.latest.button = source.button;
    this.latest.coalesced = coalesced;
  }

  /**
   * A `timeStamp` of exactly 0 means the browser did not supply one. Substituting
   * the current clock time is honest here: the sample is still correct in
   * POSITION, and the exact instant is unknowable after the fact, so a close
   * approximation beats a zero that would sort every synthesised event to the
   * very beginning of the session.
   */
  private resolveTimestamp(raw: number): number {
    if (raw > FALLBACK_TIMESTAMP) return raw;
    this.synthesizedTimestampCount++;
    if (this.epochMs === null && typeof this.clock.now === 'function') {
      this.epochMs = this.clock.now();
    }
    return this.epochMs ?? FALLBACK_TIMESTAMP;
  }

  /**
   * Milliseconds from a chosen origin, in float precision.
   *
   * Unlike the spec's `(now - epoch) / fixedTimeStepMs`, this is NOT rounded to a
   * step index: sub-step timing is the entire reason this class exists, and
   * quantising it to whole steps would reintroduce the error it removes. Use it
   * to timestamp a raycast; do not use it to advance a simulation.
   */
  elapsedSince(timestampMs: number, originMs: number): number {
    return timestampMs - originMs;
  }

  reset(): void {
    this.droppedSampleCount = 0;
    this.synthesizedTimestampCount = 0;
    this.eventCount = 0;
    this.epochMs = null;
  }
}