/**
 * STATISTICS FOR THE LOAD HARNESS
 * ================================
 *
 * WHAT THIS FILE IS FOR
 * ---------------------
 * The wave's rule is blunt: "a measurement of the machine is not a measurement of the
 * code". A number is only worth putting in `RoomCapacity.ts` if a reader can see HOW it
 * was taken, and every convention here exists to make an accidental number impossible.
 *
 * THE CONVENTIONS, AND WHY EACH ONE IS WHAT IT IS
 * -----------------------------------------------
 *
 * 1. EVERY PERCENTILE IS AN OBSERVED SAMPLE, NEVER AN INTERPOLATION.
 *    `percentile` uses the nearest-rank method: the reported value is one of the
 *    samples that actually happened. The alternative (linear interpolation, R-7) can
 *    report a number that was never observed by anything, which is fine for a
 *    spreadsheet and wrong for a capacity claim: "p95 = 4.3 ms" then reads as "4.3 ms
 *    happened" when it did not.
 *
 * 2. p50 IS THE LOWER MIDDLE FOR AN EVEN SAMPLE COUNT, NOT THE MEAN OF THE TWO.
 *    Same reason. A mean of the two middle values is a number nothing observed, and it
 *    is also the number that hides a bimodal distribution.
 *
 * 3. DURATIONS ARE SUMMARISED OVER A WINDOW, NEVER FROM ONE SAMPLE.
 *    `summarizeDurations` reports count / min / p50 / p95 / max / mean so a reader can
 *    see the spread. A single sample of a duration is a rumour.
 *
 * 4. CPU IS REPORTED WITH A MINIMUM BECAUSE NOISE ONLY ADDS.
 *    Another process on the box, a GC pause, the page cache, the load generator itself:
 *    all of them can only make a CPU number WORSE. So the floor (`min`) is the closest
 *    thing to "what this code costs", and the max is reported next to it so the reader
 *    can see how much of the number was the machine.
 *
 * 5. RSS IS NOT SUMMARISED WITH A MINIMUM, AND THAT IS DELIBERATE.
 *    The contract says noise can only add allocations, so take the minimum — but RSS
 *    does not shrink when the pressure passes, and a capacity ceiling has to hold the
 *    PEAK. Reporting the minimum RSS of a loaded process would understate the memory
 *    the box must have. So the peak is the headline and the minimum is reported
 *    beside it, and the reason is written here rather than left to be discovered.
 *
 * NO DEFAULTS FOR "NOT MEASURED"
 * -------------------------------
 * `summarizeDurations([])` returns `null` for every statistic, never 0. A zero would
 * be read as "the tick took no time", which is a finding; the truth is "nothing was
 * observed", which is not a finding at all.
 */

/**
 * The nearest-rank percentile of `values`.
 *
 * @param {number[]} values Unsorted samples. Non-finite values are ignored.
 * @param {number} p Percentile in [0, 100].
 * @returns {number|null} The observed sample at that rank, or null when there is none.
 */
export function percentile(values, p) {
  if (!Number.isFinite(p) || p < 0 || p > 100) {
    throw new RangeError(`percentile must be within [0, 100], got ${p}`);
  }
  const sorted = values.filter((value) => Number.isFinite(value)).sort((left, right) => left - right);
  if (sorted.length === 0) return null;
  if (p === 0) return sorted[0];
  // ceil(p/100 * n) is the nearest-rank index, one-based. Clamped to n so p = 100 is
  // the largest sample rather than an out-of-range read.
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1];
}

/**
 * The median, by the same nearest-rank rule as `percentile`.
 *
 * For an even number of samples this is the LOWER of the two middle values, not their
 * mean — see the header, point 2.
 *
 * @param {number[]} values Unsorted samples.
 * @returns {number|null} The observed median, or null when there is none.
 */
export function median(values) {
  return percentile(values, 50);
}

/**
 * Summarise a window of duration samples.
 *
 * @param {number[]} values Unsorted samples, in milliseconds.
 * @returns {{count: number, min: number|null, p50: number|null, p95: number|null, max: number|null, mean: number|null}}
 */
export function summarizeDurations(values) {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) {
    return { count: 0, min: null, p50: null, p95: null, max: null, mean: null };
  }
  const sum = finite.reduce((total, value) => total + value, 0);
  return {
    count: finite.length,
    min: round(finite.reduce((lowest, value) => Math.min(lowest, value), Infinity)),
    p50: round(percentile(finite, 50)),
    p95: round(percentile(finite, 95)),
    max: round(finite.reduce((highest, value) => Math.max(highest, value), -Infinity)),
    mean: round(sum / finite.length),
  };
}

/**
 * Summarise CPU samples.
 *
 * `min` is the headline for a capacity claim — the machine's noise can only add — and
 * `max` is reported beside it so the reader can see the gap between the floor and the
 * worst moment. See the header, point 4.
 *
 * @param {number[]} values Unsorted samples, in percent of one core.
 * @returns {{count: number, min: number|null, p50: number|null, p95: number|null, max: number|null, mean: number|null}}
 */
export function summarizeCpu(values) {
  return summarizeDurations(values);
}

/**
 * Round to three decimals, keeping `null` as `null`.
 *
 * @param {number|null} value
 * @returns {number|null}
 */
export function round(value) {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value)) return null;
  return Math.round(value * 1000) / 1000;
}

/**
 * Bytes per second, rounded, or null when the window is not a real duration.
 *
 * @param {number} bytes
 * @param {number} seconds
 * @returns {number|null}
 */
export function bytesPerSecond(bytes, seconds) {
  if (!Number.isFinite(bytes) || !Number.isFinite(seconds) || seconds <= 0) return null;
  return round(bytes / seconds);
}
