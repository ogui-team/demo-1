// File: client/src/1-kernel/metrics/KernelMetricsProfiler.ts
// Phase 4 — Worker Thread Pool, Bump Allocator & Kernel Metrics Profiler.
//
// Hochpräziser Kernel-Profilierungs-Tracker: Misst CPU-Tick-Laufzeiten,
// ECS-System-Abfragen, Spatial-Hash-Latenzen und RAM/VRAM-Allokationsraten
// ohne nennenswerten Overhead (rolling window, keine Objekt-Allokation auf
// dem Hot-Path außer beim ersten Record pro Metrikname).
//
// Keine DOM-/UI-Abhängigkeit: die Zeitquelle wird injiziert
// (Standard: performance.now / Engine.time.now).
//
// Design rules:
//  - Data-driven only: reine Zahlen + Rolling-Window-Arrays, keine DOM/UI-Imports.
//  - Deterministisch: gleiche Messfolge → gleiche Statistiken.
//  - O(1) `begin`/`end` und `record` amortisiert (Ring-Buffer pro Metrik).
//  - Prozentile werden aus einem sortierten Snapshot berechnet (nur bei
//    `snapshot()`/Auswertung, nicht auf dem Hot-Path).

export type TimeSource = () => number;

export interface MetricSnapshot {
  readonly name: string;
  readonly count: number;
  readonly sum: number;
  readonly min: number;
  readonly max: number;
  readonly mean: number;
  readonly median: number;
  readonly p95: number;
  readonly stdDev: number;
}

export interface FrameStats {
  readonly frame: number;
  readonly tickTimeMs: number;
  readonly allocBytes: number;
  readonly allocRateBytesPerSec: number;
}

function defaultTimeSource(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now() / 1000;
  }
  return typeof Engine !== 'undefined' && typeof Engine.time !== 'undefined'
    ? Engine.time.now()
    : 0;
}

interface MetricBucket {
  name: string;
  values: number[];   // rolling window
  head: number;
  filled: number;
  sum: number;
  min: number;
  max: number;
}

class MetricBucketImpl implements MetricBucket {
  name: string;
  values: number[];
  head = 0;
  filled = 0;
  sum = 0;
  min = Infinity;
  max = -Infinity;
  constructor(name: string, windowSize: number) {
    this.name = name;
    this.values = new Array(windowSize);
  }
}

interface TimingSpan {
  name: string;
  start: number;
}

/**
 * Kernel-Metrik-Profiler mit rolling window pro benanntem Messwert.
 *
 * Hot-Path-API:
 *   const token = profiler.begin('spatial.hash_query');
 *   // ... work ...
 *   profiler.end(token);   // zeichnet Dauer auf
 *
 *   profiler.record('alloc.bytes', bytes);
 *
 * Auswertung:
 *   const snap = profiler.snapshot(); // alle Metriken mit Statistiken
 */
export class KernelMetricsProfiler {
  private readonly timeSource: TimeSource;
  private readonly windowSize: number;
  private readonly metrics = new Map<string, MetricBucket>();
  private readonly activeSpans = new Map<string, TimingSpan>();

  // Frame-Level
  private _frame = 0;
  private _frameStart = 0;
  private _frameTickTimeMs = 0;
  private _frameAllocBytes = 0;
  private _lastFrameTime = 0;
  private readonly frameHistory: FrameStats[] = [];
  private readonly maxFrameHistory: number = 120;

  constructor(options: {
    windowSize?: number;
    timeSource?: TimeSource;
    maxFrameHistory?: number;
  } = {}) {
    this.windowSize = options.windowSize ?? 64;
    this.timeSource = options.timeSource ?? defaultTimeSource;
    this.maxFrameHistory = options.maxFrameHistory ?? 120;
    this._frameStart = this.timeSource();
    this._lastFrameTime = this._frameStart;
  }

  /** Aktuelle Frame-Nummer (wird bei frameEnd() inkrementiert). */
  get frame(): number {
    return this._frame;
  }

  /** Anzahl der aktuell verfolgten Metriknamen. */
  get metricCount(): number {
    return this.metrics.size;
  }

  /**
   * Beginnt einen timed Span. Gibt ein Token zurück, das an `end()` übergeben
   * wird. Derselbe Name kann mehrfach geschachtelt werden (der zuletzt
   * beginnende Span gewinnt für den Namen; parallele Spans gleichen Namens
   * überschreiben sich — für verschachtelte Messungen unterschiedliche Namen
   * verwenden).
   */
  begin(name: string): { name: string; start: number } {
    const start = this.timeSource();
    const token: TimingSpan = { name, start };
    this.activeSpans.set(name, token);
    return token;
  }

  /**
   * Beendet einen timed Span und zeichnet die Dauer (Sekunden) unter `name`
   * auf.
   */
  end(token: { name: string; start: number }): void {
    const now = this.timeSource();
    const durationMs = (now - token.start) * 1000;
    this._record(token.name, durationMs);
  }

  /**
   * Zeichnet einen Rohwert (z. B. allozierte Bytes, Zyklen, Cache-Misses)
   * unter `name` auf.
   */
  record(name: string, value: number): void {
    this._record(name, value);
  }

  /**
   * Markiert den Beginn eines Frames (wird vor dem Tick aufgerufen).
   * Gibt den Frame-Start-Zeitpunkt zurück.
   */
  frameBegin(): number {
    this._frameStart = this.timeSource();
    return this._frameStart;
  }

  /**
   * Markiert das Ende eines Frames. Zeichnet Tick-Zeit und Allokationsrate
   * auf und inkrementiert den Frame-Zähler.
   *
   * @param allocBytes Bytes, die in diesem Frame alloziert wurden (für
   *                   Alloc-Rate-Berechnung).
   */
  frameEnd(allocBytes = 0): FrameStats {
    const now = this.timeSource();
    const tickTimeMs = (now - this._frameStart) * 1000;
    const dtSec = now - this._lastFrameTime;
    this._lastFrameTime = now;

    const allocRate = dtSec > 0 ? allocBytes / dtSec : 0;
    const stats: FrameStats = {
      frame: this._frame,
      tickTimeMs,
      allocBytes,
      allocRateBytesPerSec: allocRate,
    };

    this._record('frame.tick_time_ms', tickTimeMs);
    this._record('frame.alloc_bytes', allocBytes);
    this._record('frame.alloc_rate_bytes_per_sec', allocRate);

    this._frameAllocBytes = allocBytes;
    this._frameTickTimeMs = tickTimeMs;
    this._frame += 1;

    this.frameHistory.push(stats);
    if (this.frameHistory.length > this.maxFrameHistory) {
      this.frameHistory.shift();
    }

    return stats;
  }

  /** Momentaufnahme aller Metriken mit Statistiken. */
  snapshot(): MetricSnapshot[] {
    const out: MetricSnapshot[] = [];
    for (const [name, bucket] of this.metrics) {
      out.push(this._computeSnapshot(name, bucket));
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  /** Snapshot der Frame-Historie (letzte N Frames). */
  frameSnapshot(): ReadonlyArray<FrameStats> {
    return [...this.frameHistory];
  }

  /** Setzt alle Metriken und Frame-Zähler zurück. */
  reset(): void {
    this.metrics.clear();
    this.activeSpans.clear();
    this.frameHistory.length = 0;
    this._frame = 0;
    this._frameStart = this.timeSource();
    this._lastFrameTime = this._frameStart;
    this._frameTickTimeMs = 0;
    this._frameAllocBytes = 0;
  }

  /** Bereinigt beendete Spans, die nie ge-endet wurden (Verlust-Sicherung). */
  abandonStaleSpans(maxAgeSec = 30): number {
    const now = this.timeSource();
    let dropped = 0;
    for (const [name, span] of this.activeSpans) {
      if (now - span.start > maxAgeSec) {
        this.activeSpans.delete(name);
        dropped += 1;
      }
    }
    return dropped;
  }

  // ─── internals ───────────────────────────────────────────────────

  private _record(name: string, value: number): void {
    if (!Number.isFinite(value)) return;
    let bucket = this.metrics.get(name);
    if (!bucket) {
      bucket = new MetricBucketImpl(name, this.windowSize);
      this.metrics.set(name, bucket);
    }
    const { values } = bucket;
    const idx = bucket.head % this.windowSize;
    const old = values[idx];
    const oldIsReal = bucket.filled === this.windowSize || idx < bucket.filled;
    if (oldIsReal) bucket.sum -= old;
    values[idx] = value;
    bucket.sum += value;
    if (value < bucket.min) bucket.min = value;
    if (value > bucket.max) bucket.max = value;
    bucket.head += 1;
    if (bucket.filled < this.windowSize) bucket.filled += 1;
  }

  private _computeSnapshot(name: string, bucket: MetricBucket): MetricSnapshot {
    const count = bucket.filled;
    const sum = bucket.sum;
    const mean = count > 0 ? sum / count : 0;
    // Min/Max über die gefüllten Werte.
    let min = Infinity;
    let max = -Infinity;
    const sorted: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const v = valuesAt(bucket, i);
      sorted.push(v);
      if (v < min) min = v;
      if (v > max) max = v;
    }
    sorted.sort((a, b) => a - b);
    const median = count > 0 ? sorted[Math.floor((count - 1) / 2)] : 0;
    const p95Index = count > 0 ? Math.ceil(count * 0.95) - 1 : 0;
    const p95 = count > 0 ? sorted[Math.max(0, p95Index)] : 0;
    // StdDev (Population).
    let varSum = 0;
    for (let i = 0; i < count; i += 1) {
      const d = sorted[i] - mean;
      varSum += d * d;
    }
    const stdDev = count > 0 ? Math.sqrt(varSum / count) : 0;
    return {
      name,
      count,
      sum,
      min: min === Infinity ? 0 : min,
      max: max === -Infinity ? 0 : max,
      mean,
      median,
      p95,
      stdDev,
    };
  }
}

function valuesAt(bucket: MetricBucket, i: number): number {
  const idx = (bucket.head - bucket.filled + i) % bucket.values.length;
  return bucket.values[idx < 0 ? idx + bucket.values.length : idx];
}

export const kernelMetricsProfiler = new KernelMetricsProfiler();
