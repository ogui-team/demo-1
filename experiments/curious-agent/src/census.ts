/**
 * The census scan, made pure so it can be locked by a test.
 *
 * The bug this prevents: re-scanning the whole telemetry ring every tick and
 * re-appending the same DefectRecord, so one transient spatial tear is counted
 * thousands of times and the "unvarnished list" becomes noise. Two pure
 * functions fix it and are provable without a browser:
 *
 *   filterFresh      — only samples strictly newer than the cursor.
 *   collectNewDefects — append each defect id once; idempotent over a window.
 */

import type { DefectRecord, TelemetrySample } from './types';
import { detectDefects } from './artifacts';

/** Samples strictly newer than `lastScannedTick`. Monotonic forward scan. */
export function filterFresh(
  samples: readonly TelemetrySample[],
  lastScannedTick: number,
): TelemetrySample[] {
  const fresh: TelemetrySample[] = [];
  for (const sample of samples) {
    if (sample.tick > lastScannedTick) fresh.push(sample);
  }
  return fresh;
}

/**
 * Detect defects in `fresh` and append the ones whose id has not been seen.
 * Idempotent over the same window: a second call with the same `seen` set adds
 * nothing. Returns the newly created records (for logging/assertion).
 */
export function collectNewDefects(
  fresh: readonly TelemetrySample[],
  epoch: number,
  seen: Set<string>,
  out: DefectRecord[],
): DefectRecord[] {
  const created: DefectRecord[] = [];
  for (const defect of detectDefects(fresh, epoch)) {
    if (seen.has(defect.id)) continue;
    seen.add(defect.id);
    out.push(defect);
    created.push(defect);
  }
  return created;
}