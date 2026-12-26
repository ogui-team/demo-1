/**
 * MYTHOS — what crosses the threshold.
 *
 * The body dissolves at the P-cycle. Only three artifacts survive: the Codex
 * (verified theorems), the Defect Census (invariant breaks), and the Chronicle
 * (the phenomenological diary). This file owns their shape, their persistence
 * (MemoryStore), and the pure census scanner that turns telemetry into defects.
 *
 * The census scanner is deliberately dumb and falsifiable: it flags a defect only
 * when a number crosses a stated threshold, so a "defect" is always re-checkable
 * against the ring buffer. It never infers intent.
 */

import type {
  DefectRecord,
  GenerationRecords,
  TelemetrySample,
  Theorem,
  Vec3,
} from './types';
import { distance } from './math';

export interface ArtifactSink {
  write(records: GenerationRecords): void;
}

/** One post-hoc falsification entry produced by the SpeculativeDirector. */
export interface SurpriseRecord {
  epoch: number;
  candidateId: string;
  predictedPositionDelta: Vec3 | null;
  actualPositionDelta: Vec3 | null;
  residualM: number | null;
  horizonId: string;
}

/** Consumes surprise entries; the default is the BrowserArtifactSink ring. */
export interface SurpriseSink {
  writeSurprise(surprise: SurpriseRecord): void;
}

export const SURPRISES_STORAGE_KEY = 'curious-agent:surprises';
export const SURPRISES_MAX = 100;

function readSurpriseRing(): SurpriseRecord[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(SURPRISES_STORAGE_KEY);
    if (raw === null) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SurpriseRecord[]) : [];
  } catch {
    return [];
  }
}

function writeSurpriseRing(value: SurpriseRecord[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SURPRISES_STORAGE_KEY, JSON.stringify(value));
  } catch {
    /* storage full or blocked; the ring still keeps the records on window */
  }
}

/**
 * Append a surprise entry to the capped ring: window.__curiousSurprises (for
 * ignite.mjs and the F12 console) mirrored to localStorage. residualM === null
 * marks a "no prediction" entry — the model supplied no prediction for a horizon.
 */
export function recordSurprise(surprise: SurpriseRecord): void {
  const combined = [...readSurpriseRing(), surprise].slice(-SURPRISES_MAX);
  writeSurpriseRing(combined);
  if (typeof window !== 'undefined') {
    (window as unknown as { __curiousSurprises?: SurpriseRecord[] }).__curiousSurprises = combined;
  }
}

/** Cross-epoch persistence. The Codex and the epoch counter are the only memory. */
export interface MemoryStore {
  loadCodex(): Theorem[];
  loadEpoch(): number;
  save(records: GenerationRecords): void;
}

const MEMORY_KEY = 'curious-agent:memory:v1';

export class LocalMemoryStore implements MemoryStore {
  loadCodex(): Theorem[] {
    const raw = readLocal(MEMORY_KEY);
    if (raw === null) return [];
    try {
      const parsed = JSON.parse(raw) as { codex?: Theorem[] };
      return Array.isArray(parsed.codex) ? parsed.codex : [];
    } catch {
      return [];
    }
  }

  loadEpoch(): number {
    const raw = readLocal(MEMORY_KEY);
    if (raw === null) return 1;
    try {
      const parsed = JSON.parse(raw) as { epoch?: number };
      return typeof parsed.epoch === 'number' ? parsed.epoch : 1;
    } catch {
      return 1;
    }
  }

  save(records: GenerationRecords): void {
    writeLocal(MEMORY_KEY, JSON.stringify({ epoch: records.epoch, codex: records.codex }));
  }
}

function readLocal(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
  } catch {
    /* storage full or blocked; the sink still has the records in memory */
  }
}

/**
 * Default sink: keep the records on `window.__curiousAgentRecords` (so a verify
 * script or the F12 console can read them), log a summary, and hand off to an
 * optional writer (the node runner supplies a disk writer).
 */
export class BrowserArtifactSink implements ArtifactSink, SurpriseSink {
  constructor(
    private readonly onWrite?: (records: GenerationRecords) => void,
    private readonly onSurprise?: (surprise: SurpriseRecord) => void,
  ) {}

  write(records: GenerationRecords): void {
    if (typeof window !== 'undefined') {
      (window as unknown as { __curiousAgentRecords?: GenerationRecords[] }).__curiousAgentRecords =
        ((window as unknown as { __curiousAgentRecords?: GenerationRecords[] }).__curiousAgentRecords ?? []).concat(
          records,
        );
    }
    const s = records.summary;
    console.info(
      `[curious-agent] epoch ${records.epoch} testament written — ` +
        `ticks=${s.ticksLived} proven=${s.theoremsProven} falsified=${s.theoremsFalsified} defects=${s.defectsLogged}`,
    );
    renderOverlay(records);
    this.onWrite?.(records);
  }

  /** Persist a post-hoc falsification entry to the capped ring and localStorage. */
  writeSurprise(surprise: SurpriseRecord): void {
    recordSurprise(surprise);
    const label =
      surprise.residualM === null ? `no-prediction` : `residual=${surprise.residualM.toFixed(3)}m`;
    console.info(`[curious-agent] surprise candidate=${surprise.candidateId} epoch=${surprise.epoch} ${label}`);
    this.onSurprise?.(surprise);
  }
}

/**
 * A tiny on-page readout so the testaments are visible WITHOUT the F12 console
 * (the common friction: the records live on `window.__curiousAgentRecords`, and
 * reading that needs a console the player may not have open). Pointer-transparent,
 * bottom-left, shows the latest generation plus the running record count.
 */
function renderOverlay(records: GenerationRecords): void {
  if (typeof document === 'undefined' || !document.body) return;
  let el = document.getElementById('curious-agent-overlay') as HTMLPreElement | null;
  if (!el) {
    el = document.createElement('pre');
    el.id = 'curious-agent-overlay';
    el.style.cssText =
      'position:fixed;left:8px;bottom:8px;max-width:560px;max-height:42vh;overflow:auto;' +
      'background:rgba(0,0,0,0.74);color:#9fe;border:1px solid #2a6;padding:8px 10px;' +
      'font:12px/1.45 monospace;z-index:99999;pointer-events:none;white-space:pre-wrap;border-radius:6px;';
    document.body.appendChild(el);
  }
  const s = records.summary;
  const all = (window as unknown as { __curiousAgentRecords?: GenerationRecords[] }).__curiousAgentRecords?.length ?? 1;
  el.textContent =
    `[curious-agent] generation ${records.epoch}  (record #${all})\n` +
    `ticks=${s.ticksLived}  proven=${s.theoremsProven}  falsified=${s.theoremsFalsified}  defects=${s.defectsLogged}\n\n` +
    (records.chronicle || '').slice(0, 1400) +
    `\n\n— window.__curiousAgentRecords (${all} total) —`;
}

export interface DefectThresholds {
  correctionDistanceMeters: number;
  frameMs: number;
  teleportMetersPerSample: number;
}

export const DEFAULT_THRESHOLDS: DefectThresholds = {
  correctionDistanceMeters: 0.75,
  frameMs: 50,
  teleportMetersPerSample: 5,
};

/**
 * Pure census scan. Walks the telemetry ring and emits a DefectRecord for each
 * threshold crossing, with the coordinates and the number that crossed it as
 * evidence. No dedup beyond "one record per crossing"; the census is meant to
 * be unvarnished.
 */
export function detectDefects(
  samples: readonly TelemetrySample[],
  epoch: number,
  thresholds: DefectThresholds = DEFAULT_THRESHOLDS,
): DefectRecord[] {
  const defects: DefectRecord[] = [];
  let previous: TelemetrySample | null = null;

  for (const sample of samples) {
    if (sample.correctionDistance > thresholds.correctionDistanceMeters) {
      defects.push({
        id: `defect-${epoch}-${sample.tick}-corr`,
        epoch,
        tick: sample.tick,
        category: 'spatial-tear',
        severity: sample.correctionDistance > 5 ? 'high' : 'medium',
        coordinates: sample.position,
        evidence: `correctionDistance=${sample.correctionDistance.toFixed(3)}m exceeds ${thresholds.correctionDistanceMeters}m`,
        reproHint: 'walk the seam where the reconciliation snapped; check floating-origin space',
      });
    }
    if (sample.frameMs > thresholds.frameMs) {
      defects.push({
        id: `defect-${epoch}-${sample.tick}-frame`,
        epoch,
        tick: sample.tick,
        category: 'perf-hitch',
        severity: sample.frameMs > 100 ? 'high' : 'low',
        coordinates: sample.position,
        evidence: `frameMs=${sample.frameMs.toFixed(2)} exceeds ${thresholds.frameMs}ms`,
      });
    }
    if (previous !== null) {
      const jump = distance(previous.position, sample.position);
      if (jump > thresholds.teleportMetersPerSample) {
        defects.push({
          id: `defect-${epoch}-${sample.tick}-jump`,
          epoch,
          tick: sample.tick,
          category: 'collision-leak',
          severity: jump > 20 ? 'high' : 'medium',
          coordinates: sample.position,
          evidence: `position jumped ${jump.toFixed(2)}m in one 100ms sample`,
          reproHint: 'inspect the step before this tick for a collision leak or an unintended teleport',
        });
      }
    }
    previous = sample;
  }

  return defects;
}