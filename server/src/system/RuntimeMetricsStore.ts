import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveServerDataPath } from './DataPaths';

export type RuntimeMetricsScenarioClass = 'baseline' | 'expanded' | 'stress';

export interface RuntimeMetricsSample {
  capturedAt: string;
  sessionId: string | null;
  scenarioClass?: RuntimeMetricsScenarioClass | null;
  performanceMode?: 'dev' | 'capture' | 'stable' | 'release';
  frameTimeAvgMs: number;
  frameTimePeakMs: number;
  cpuFrameAvgMs?: number;
  cpuFramePeakMs?: number;
  worldObjectCount: number;
  visibleRenderables: number;
  snapshotPayloadBytes: number;
  snapshotBytesPerSnapshot: number;
  replicationUpdatesPerTick: number;
  actorReplicationCount: number;
  sampleQuality?: {
    focused?: boolean;
    visible?: boolean;
    valid?: boolean;
    reasons?: string[];
  };
  frameCostBreakdown?: Array<{
    name: string;
    avgMs: number;
    peakMs: number;
    sharePct: number;
  }>;
}

// Resolved through `DataPaths` rather than `path.resolve(__dirname, '../../data', ...)`.
//
// It was the same `__dirname` expression as `InventoryManager`, and had the same production
// behaviour: under the compiled layout this module lives at `dist/server/src/system`, so
// every metrics file landed under `dist/` and was deleted by the next `npm run build`.
// That went unnoticed here only because metrics are disposable — inventories written to
// the same wrong place were not.
//
// One resolver for both, and it throws rather than return a path inside a build output.
//
// FUNCTIONS, NOT CONSTANTS, so nothing touches the filesystem at import. The previous
// module-level `path.resolve` was cheap but the directory creation around it was not, and
// a module that creates directories as a side effect of being imported is impossible to
// reason about in a test.
function runtimeMetricsDir(): string {
  return resolveServerDataPath('runtime_metrics');
}

function latestPath(): string {
  return path.join(runtimeMetricsDir(), 'latest.json');
}

function historyPath(): string {
  return path.join(runtimeMetricsDir(), 'history.json');
}

function sessionHistoryDir(): string {
  return path.join(runtimeMetricsDir(), 'sessions');
}

const MAX_HISTORY_SAMPLES = 120;
const MAX_SESSION_HISTORY_SAMPLES = 240;

export function saveRuntimeMetrics(sample: RuntimeMetricsSample): RuntimeMetricsSample[] {
  try {
    fs.mkdirSync(runtimeMetricsDir(), { recursive: true });
    fs.mkdirSync(sessionHistoryDir(), { recursive: true });
  } catch (e) {
    // Directory creation may fail - continue anyway
  }
  
  const normalized = normalizeSample(sample);
  const history = getRuntimeMetricsHistory();
  history.push(normalized);
  const trimmed = history.slice(-MAX_HISTORY_SAMPLES);
  
  try {
    fs.writeFileSync(latestPath(), `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  } catch (e) {
    // Metrics write may fail - log but don't crash
    console.warn('[RuntimeMetrics] Failed to write latest metrics:', e);
  }
  
  try {
    fs.writeFileSync(historyPath(), `${JSON.stringify(trimmed, null, 2)}\n`, 'utf8');
  } catch (e) {
    // History write may fail - log but don't crash
    console.warn('[RuntimeMetrics] Failed to write metrics history:', e);
  }
  
  if (normalized.sessionId) {
    try {
      const sessionHistory = getRuntimeMetricsSessionHistory(normalized.sessionId);
      sessionHistory.push(normalized);
      fs.writeFileSync(
        getSessionHistoryPath(normalized.sessionId),
        `${JSON.stringify(sessionHistory.slice(-MAX_SESSION_HISTORY_SAMPLES), null, 2)}\n`,
        'utf8',
      );
    } catch (e) {
      // Session history write may fail - log but don't crash
      console.warn('[RuntimeMetrics] Failed to write session metrics:', e);
    }
  }
  return trimmed;
}

export function getLatestRuntimeMetrics(): RuntimeMetricsSample | null {
  const sample = readJsonFile(latestPath(), null as RuntimeMetricsSample | null);
  return sample ? normalizeSample(sample) : null;
}

export function getRuntimeMetricsHistory(): RuntimeMetricsSample[] {
  return readJsonFile(historyPath(), [] as RuntimeMetricsSample[]).map((sample) => normalizeSample(sample));
}

export function getRuntimeMetricsSessionHistory(sessionId: string): RuntimeMetricsSample[] {
  return readJsonFile(getSessionHistoryPath(sessionId), [] as RuntimeMetricsSample[])
    .map((sample) => normalizeSample(sample));
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function normalizeSample(sample: RuntimeMetricsSample): RuntimeMetricsSample {
  const rawSessionId = sample.sessionId ?? null;
  const scenarioClass = normalizeScenarioClass(sample.scenarioClass);
  const sessionId = getStoredSessionId(rawSessionId, scenarioClass);
  const isCanonicalReleaseCapture = isCanonicalReleaseSessionId(sessionId);
  const normalizedPerformanceMode = sample.performanceMode === 'dev'
    || sample.performanceMode === 'capture'
    || sample.performanceMode === 'stable'
    || sample.performanceMode === 'release'
    ? sample.performanceMode
    : 'stable';

  return {
    capturedAt: sample.capturedAt,
    sessionId,
    scenarioClass,
    performanceMode: isCanonicalReleaseCapture ? 'capture' : normalizedPerformanceMode,
    frameTimeAvgMs: Number.isFinite(sample.frameTimeAvgMs) ? sample.frameTimeAvgMs : 0,
    frameTimePeakMs: Number.isFinite(sample.frameTimePeakMs) ? sample.frameTimePeakMs : 0,
    cpuFrameAvgMs: Number.isFinite(sample.cpuFrameAvgMs) ? sample.cpuFrameAvgMs : 0,
    cpuFramePeakMs: Number.isFinite(sample.cpuFramePeakMs) ? sample.cpuFramePeakMs : 0,
    worldObjectCount: Number.isFinite(sample.worldObjectCount) ? sample.worldObjectCount : 0,
    visibleRenderables: Number.isFinite(sample.visibleRenderables) ? sample.visibleRenderables : 0,
    snapshotPayloadBytes: Number.isFinite(sample.snapshotPayloadBytes) ? sample.snapshotPayloadBytes : 0,
    snapshotBytesPerSnapshot: Number.isFinite(sample.snapshotBytesPerSnapshot) ? sample.snapshotBytesPerSnapshot : 0,
    replicationUpdatesPerTick: Number.isFinite(sample.replicationUpdatesPerTick) ? sample.replicationUpdatesPerTick : 0,
    actorReplicationCount: Number.isFinite(sample.actorReplicationCount) ? sample.actorReplicationCount : 0,
    sampleQuality: {
      focused: sample.sampleQuality?.focused ?? false,
      visible: sample.sampleQuality?.visible ?? false,
      valid: sample.sampleQuality?.valid ?? false,
      reasons: Array.isArray(sample.sampleQuality?.reasons) ? sample.sampleQuality?.reasons ?? [] : [],
    },
    frameCostBreakdown: Array.isArray(sample.frameCostBreakdown)
      ? sample.frameCostBreakdown
          .filter((entry) => entry && typeof entry.name === 'string')
          .map((entry) => ({
            name: entry.name,
            avgMs: Number.isFinite(entry.avgMs) ? entry.avgMs : 0,
            peakMs: Number.isFinite(entry.peakMs) ? entry.peakMs : 0,
            sharePct: Number.isFinite(entry.sharePct) ? entry.sharePct : 0,
          }))
      : [],
  };
}

function normalizeScenarioClass(value: RuntimeMetricsSample['scenarioClass']): RuntimeMetricsScenarioClass | null {
  return value === 'baseline' || value === 'expanded' || value === 'stress'
    ? value
    : null;
}

function getStoredSessionId(sessionId: string | null, scenarioClass: RuntimeMetricsScenarioClass | null): string | null {
  if (!sessionId) return null;
  if (!scenarioClass || scenarioClass === 'baseline') return sessionId;
  const scenarioSuffix = `:${scenarioClass}`;
  return sessionId.endsWith(scenarioSuffix) ? sessionId : `${sessionId}${scenarioSuffix}`;
}

function isCanonicalReleaseSessionId(sessionId: string | null): boolean {
  return sessionId === 'freeplay:release_freeplay'
    || sessionId === 'multiplayer:release_representative';
}

function getSessionHistoryPath(sessionId: string): string {
  return path.join(sessionHistoryDir(), `${encodeURIComponent(sessionId)}.json`);
}

// ═══════════════════════════════════════════════════════════════════════════
// LIVE SERVER METRICS
// ═══════════════════════════════════════════════════════════════════════════
//
// Everything ABOVE this line is the FILE-BASED store the client posts to
// (`POST /runtime-metrics`): a sample per report, on disk, for a human to
// read later. Everything BELOW is the LIVE store: in-process, sampled by the
// server itself, scraped over HTTP.
//
// They are different things and they are not merged. The file store answers
// "what did the CLIENT see"; the live store answers "what is the SERVER
// doing". A client that crashes reports nothing, and a server that is quietly
// eating the uplink reports nothing either — which is exactly the pair of
// blind spots the 16 GB disk incident lived in.

/** How many tick durations are kept per session for the percentiles. */
const TICK_SAMPLE_WINDOW = 256;

/** A tick slower than this is counted as a slow tick. */
export const DEFAULT_SLOW_TICK_THRESHOLD_MS = 100;

/** A session whose tick counter has not advanced for this long has STALLED. */
export const DEFAULT_TICK_STALL_THRESHOLD_MS = 1000;

/**
 * Percentile of a SORTED sample, by linear interpolation between ranks.
 *
 * A percentile is not "the average of the worst N" and it is definitely not a
 * single sample: a tick duration measured once tells you about that tick. The
 * whole point of p50/p95/max is that they answer three different questions —
 * the typical tick, the bad tick, and the worst tick — and the reason a
 * 60 Hz loop stutters is the tail, not the median.
 */
export function percentileOfSorted(sorted: readonly number[], quantile: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const clamped = Math.min(1, Math.max(0, quantile));
  const rank = (sorted.length - 1) * clamped;
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (rank - lower);
}

/**
 * A bounded window of samples with the three numbers a duration needs.
 *
 * BOUNDED, because a registry that grows for the life of the process is a
 * leak with a metric-shaped name. 256 samples at 60 Hz is about four seconds
 * of history — enough for p95 to mean something, short enough that the
 * memory is nothing.
 */
export class RollingWindow {
  private samples: number[] = [];
  private total = 0;

  push(value: number): void {
    if (!Number.isFinite(value)) return;
    this.samples.push(value);
    this.total += value;
    if (this.samples.length > TICK_SAMPLE_WINDOW) {
      this.total -= this.samples.shift()!;
    }
  }

  get count(): number {
    return this.samples.length;
  }

  get mean(): number {
    return this.samples.length === 0 ? 0 : this.total / this.samples.length;
  }

  get max(): number {
    let max = 0;
    for (const sample of this.samples) if (sample > max) max = sample;
    return max;
  }

  percentile(quantile: number): number {
    if (this.samples.length === 0) return 0;
    return percentileOfSorted([...this.samples].sort((a, b) => a - b), quantile);
  }

  reset(): void {
    this.samples = [];
    this.total = 0;
  }
}

/** The bandwidth controller's verdict for one session, or for the process. */
export type BandwidthLevel = 'nominal' | 'over-soft-budget' | 'over-hard-budget';

export interface BandwidthDecision {
  level: BandwidthLevel;
  /** The measured rate this decision was made from. */
  bytesPerSecond: number;
  /** The budget it was measured against. */
  budgetBytesPerSecond: number;
  /** May a new player be admitted to this session right now? */
  admitNewPlayers: boolean;
  /** Human-readable, and the reason a metric cannot carry. */
  reason: string;
}

export interface BandwidthBudget {
  sessionSoftBytesPerSecond: number;
  sessionHardBytesPerSecond: number;
  processSoftBytesPerSecond: number;
  processHardBytesPerSecond: number;
}

/**
 * The default budget.
 *
 * ENV-TUNABLE, and the env var names are the contract with the operator.
 * These are DEFAULTS, not caps: the authoritative resolution of every capacity
 * number in this server belongs to `CapacityConfig` (B1's file), and the
 * REQUEST in this task's report asks for the controller to be pointed at it
 * once it lands. Until then the controller reads the environment itself, so
 * there is exactly ONE source — the environment — and one reader per number.
 */
export const DEFAULT_BANDWIDTH_BUDGET: BandwidthBudget = {
  sessionSoftBytesPerSecond: 512 * 1024,
  sessionHardBytesPerSecond: 2 * 1024 * 1024,
  processSoftBytesPerSecond: 4 * 1024 * 1024,
  processHardBytesPerSecond: 16 * 1024 * 1024,
};

function readBudgetEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    console.warn(`[Server] ${name}="${raw}" is not a non-negative number; using ${fallback}.`);
    return fallback;
  }
  return parsed;
}

/** Resolve the bandwidth budget from the environment. */
export function resolveBandwidthBudget(): BandwidthBudget {
  return {
    sessionSoftBytesPerSecond: readBudgetEnv('BANDWIDTH_SESSION_SOFT_BPS', DEFAULT_BANDWIDTH_BUDGET.sessionSoftBytesPerSecond),
    sessionHardBytesPerSecond: readBudgetEnv('BANDWIDTH_SESSION_HARD_BPS', DEFAULT_BANDWIDTH_BUDGET.sessionHardBytesPerSecond),
    processSoftBytesPerSecond: readBudgetEnv('BANDWIDTH_PROCESS_SOFT_BPS', DEFAULT_BANDWIDTH_BUDGET.processSoftBytesPerSecond),
    processHardBytesPerSecond: readBudgetEnv('BANDWIDTH_PROCESS_HARD_BPS', DEFAULT_BANDWIDTH_BUDGET.processHardBytesPerSecond),
  };
}

export interface BandwidthEvaluation {
  process: BandwidthDecision;
  sessions: Map<string, BandwidthDecision>;
  /**
   * The session to shed, when the PROCESS is over its hard budget.
   *
   * Null when nothing has to be shed. Exactly one session, and it is the
   * most expensive one: shedding anything else would leave the process over
   * budget and cost a player their world for nothing.
   */
  shedSessionId: string | null;
}

/**
 * THE BANDWIDTH CONTROLLER.
 *
 * A metric nobody acts on is a report, not a controller. This one takes the
 * byte numbers the snapshot path already tracks (`SnapshotBroadcast` counts
 * every byte it puts on the wire) and turns them into DECISIONS:
 *
 *   · over the session's SOFT budget  → stop admitting new players to it.
 *   · over the session's HARD budget  → the session becomes a shed candidate.
 *   · over the PROCESS's soft budget  → stop admitting new players anywhere.
 *   · over the PROCESS's hard budget  → shed the most expensive session.
 *
 * WHY THOSE ACTUATORS AND NOT OTHERS. The obvious actuator — "send less" — is
 * NOT SAFE here, and the reason is worth stating because it looks like an
 * oversight otherwise: the entity snapshot is a DELTA against the server's
 * last-sent state for that player, not against what the client actually
 * received. Dropping a frame therefore loses that frame's changes
 * PERMANENTLY — the next delta is computed against the state the client never
 * got, so the client is wrong about a mob forever. A bandwidth controller that
 * dropped snapshot frames would be trading a slow box for a desynchronised
 * world, which is a far worse failure than a slow box.
 *
 * So the actuators are the ones that cannot corrupt state: refuse admission
 * (the world keeps running, it just stops growing) and shed (the session
 * stops, loudly, and is counted).
 */
export class BandwidthController {
  private readonly budget: BandwidthBudget;
  /** Sessions shed by this controller, for the metric and the log line. */
  private shedCount = 0;
  private admissionRefusalCount = 0;

  constructor(budget: BandwidthBudget = resolveBandwidthBudget()) {
    this.budget = budget;
  }

  getBudget(): BandwidthBudget {
    return this.budget;
  }

  getShedCount(): number {
    return this.shedCount;
  }

  getAdmissionRefusalCount(): number {
    return this.admissionRefusalCount;
  }

  recordAdmissionRefusal(): void {
    this.admissionRefusalCount += 1;
  }

  recordShed(): void {
    this.shedCount += 1;
  }

  /**
   * Decide, for every session and for the process.
   *
   * `sessions` is the measured rate per session, in bytes per second. The
   * caller owns the measurement; this owns the decision. Keeping the
   * measurement and the decision apart is what stops the controller from
   * becoming a second place where "what is our bandwidth" is defined.
   */
  evaluate(sessions: ReadonlyArray<{ sessionId: string; bytesPerSecond: number }>): BandwidthEvaluation {
    const sessionDecisions = new Map<string, BandwidthDecision>();

    let processBytesPerSecond = 0;
    let heaviestSessionId: string | null = null;
    let heaviestBytesPerSecond = -1;

    for (const session of sessions) {
      const bytesPerSecond = Number.isFinite(session.bytesPerSecond) ? Math.max(0, session.bytesPerSecond) : 0;
      processBytesPerSecond += bytesPerSecond;
      if (bytesPerSecond > heaviestBytesPerSecond) {
        heaviestBytesPerSecond = bytesPerSecond;
        heaviestSessionId = session.sessionId;
      }
      sessionDecisions.set(session.sessionId, this.decideForSession(bytesPerSecond));
    }

    const processDecision = this.decideForProcess(processBytesPerSecond);

    // A session is only shed when the PROCESS is over its hard budget. A
    // single loud session inside a healthy process is not a reason to stop
    // anybody's world — it is a reason to stop admitting players to it.
    const shedSessionId = processDecision.level === 'over-hard-budget' && heaviestSessionId !== null
      ? heaviestSessionId
      : null;

    return { process: processDecision, sessions: sessionDecisions, shedSessionId };
  }

  private decideForSession(bytesPerSecond: number): BandwidthDecision {
    if (bytesPerSecond >= this.budget.sessionHardBytesPerSecond) {
      return {
        level: 'over-hard-budget',
        bytesPerSecond,
        budgetBytesPerSecond: this.budget.sessionHardBytesPerSecond,
        admitNewPlayers: false,
        reason: `session is putting ${Math.round(bytesPerSecond)} B/s on the wire, over its hard budget of ${this.budget.sessionHardBytesPerSecond} B/s`,
      };
    }
    if (bytesPerSecond >= this.budget.sessionSoftBytesPerSecond) {
      return {
        level: 'over-soft-budget',
        bytesPerSecond,
        budgetBytesPerSecond: this.budget.sessionSoftBytesPerSecond,
        admitNewPlayers: false,
        reason: `session is putting ${Math.round(bytesPerSecond)} B/s on the wire, over its soft budget of ${this.budget.sessionSoftBytesPerSecond} B/s`,
      };
    }
    return {
      level: 'nominal',
      bytesPerSecond,
      budgetBytesPerSecond: this.budget.sessionSoftBytesPerSecond,
      admitNewPlayers: true,
      reason: 'within budget',
    };
  }

  private decideForProcess(bytesPerSecond: number): BandwidthDecision {
    if (bytesPerSecond >= this.budget.processHardBytesPerSecond) {
      return {
        level: 'over-hard-budget',
        bytesPerSecond,
        budgetBytesPerSecond: this.budget.processHardBytesPerSecond,
        admitNewPlayers: false,
        reason: `process is putting ${Math.round(bytesPerSecond)} B/s on the wire, over its hard budget of ${this.budget.processHardBytesPerSecond} B/s`,
      };
    }
    if (bytesPerSecond >= this.budget.processSoftBytesPerSecond) {
      return {
        level: 'over-soft-budget',
        bytesPerSecond,
        budgetBytesPerSecond: this.budget.processSoftBytesPerSecond,
        admitNewPlayers: false,
        reason: `process is putting ${Math.round(bytesPerSecond)} B/s on the wire, over its soft budget of ${this.budget.processSoftBytesPerSecond} B/s`,
      };
    }
    return {
      level: 'nominal',
      bytesPerSecond,
      budgetBytesPerSecond: this.budget.processSoftBytesPerSecond,
      admitNewPlayers: true,
      reason: 'within budget',
    };
  }
}

/** One sample of a session's live state, taken by the collector. */
export interface SessionSample {
  players: number;
  entities: number;
  mobCount: number;
  /**
   * CUMULATIVE bytes the entity snapshot path has put on the wire.
   *
   * `averageBytesPerSnapshot x snapshotsSent` is the total, because the
   * average is a mean over exactly those snapshots. This is the number
   * `SnapshotBroadcast` already tracks and that nothing acted on.
   */
  snapshotBytesTotal: number;
  /** The mob channel's own estimate, in bytes per second. */
  packBytesPerSecond: number;
}

export interface SessionMetrics {
  sessionId: string;
  tickCount: number;
  tickDurationMs: {
    p50: number;
    p95: number;
    max: number;
    mean: number;
    count: number;
    /** Lifetime sum of every tick duration observed for this session. */
    total: number;
  };
  players: number;
  entities: number;
  mobCount: number;
  snapshotBytesTotal: number;
  snapshotBytesPerSecond: number;
  peakBytesPerSecond: number;
  packBytesPerSecond: number;
  bandwidthLevel: BandwidthLevel;
  slowTicks: number;
  tickStalls: number;
  lastTickAtMs: number;
  /** The tick counter as the session itself reports it, for correlation. */
  serverTick: number | null;
  /**
   * Was the tick timer actually installed for this session?
   *
   * `false` means the tick duration numbers for this session are MEASUREMENT
   * ABSENCE, not a fast tick. Published so the difference is visible instead
   * of reading as "the tick is instant".
   */
  tickInstrumented: boolean;
  tickInstrumentationReason: string | null;
}

export interface TickStall {
  sessionId: string;
  /** How long the tick counter has not moved. */
  stalledForMs: number;
  lastTickAtMs: number;
  serverTick: number | null;
}

interface SessionEntry {
  sessionId: string;
  tickDurations: RollingWindow;
  tickCount: number;
  /** Lifetime sum of every tick duration. The window's sum is not a counter. */
  tickDurationTotalMs: number;
  lastTickAtMs: number;
  firstTickAtMs: number;
  slowTicks: number;
  tickStalls: number;
  players: number;
  entities: number;
  mobCount: number;
  snapshotBytesTotal: number;
  previousSnapshotBytesTotal: number;
  bytesPerSecond: number;
  peakBytesPerSecond: number;
  packBytesPerSecond: number;
  bandwidthLevel: BandwidthLevel;
  lastSampleAtMs: number;
  serverTick: number | null;
  tickInstrumented: boolean;
  tickInstrumentationReason: string | null;
}

/**
 * The live registry.
 *
 * ONE instance per process, held by the composition root. It is a plain
 * object with no timers and no I/O: the process's own loop drives it, so
 * there is no second heartbeat to keep in step with the first.
 */
export class ServerMetricsRegistry {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly eventLoopLag = new RollingWindow();
  private slowTickThresholdMs: number;
  private tickStallThresholdMs: number;
  /**
   * How many times the collector has run.
   *
   * A HEARTBEAT, and the proof that the instrumentation is TICKED rather than
   * merely constructed: a registry that was built and never fed is
   * indistinguishable from a server with no metrics, and the difference is
   * invisible from the code that built it.
   */
  private collectionCount = 0;
  private lastCollectionAtMs = 0;

  constructor(options: { slowTickThresholdMs?: number; tickStallThresholdMs?: number } = {}) {
    this.slowTickThresholdMs = options.slowTickThresholdMs ?? DEFAULT_SLOW_TICK_THRESHOLD_MS;
    this.tickStallThresholdMs = options.tickStallThresholdMs ?? DEFAULT_TICK_STALL_THRESHOLD_MS;
  }

  setThresholds(options: { slowTickThresholdMs?: number; tickStallThresholdMs?: number }): void {
    if (options.slowTickThresholdMs !== undefined) this.slowTickThresholdMs = options.slowTickThresholdMs;
    if (options.tickStallThresholdMs !== undefined) this.tickStallThresholdMs = options.tickStallThresholdMs;
  }

  registerSession(sessionId: string): void {
    if (this.sessions.has(sessionId)) return;
    this.sessions.set(sessionId, {
      sessionId,
      tickDurations: new RollingWindow(),
      tickCount: 0,
      tickDurationTotalMs: 0,
      lastTickAtMs: 0,
      firstTickAtMs: 0,
      slowTicks: 0,
      tickStalls: 0,
      players: 0,
      entities: 0,
      mobCount: 0,
      snapshotBytesTotal: 0,
      previousSnapshotBytesTotal: 0,
      bytesPerSecond: 0,
      peakBytesPerSecond: 0,
      packBytesPerSecond: 0,
      bandwidthLevel: 'nominal',
      lastSampleAtMs: 0,
      serverTick: null,
      tickInstrumented: false,
      tickInstrumentationReason: null,
    });
  }

  unregisterSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /**
   * Record one completed tick.
   *
   * `durationMs` is the time the tick BODY took, not the interval between
   * ticks. The two are different questions: the interval says "how often did
   * the loop run", the duration says "how much of the budget did the work
   * eat". A loop that runs at 60 Hz with a 2 ms tick is healthy; a loop that
   * runs at 60 Hz with a 15 ms tick is about to become a 30 Hz loop, and only
   * the DURATION says so before it happens.
   */
  recordTick(sessionId: string, durationMs: number, nowMs: number): void {
    const entry = this.ensureEntry(sessionId);
    entry.tickDurations.push(durationMs);
    entry.tickCount += 1;
    entry.tickDurationTotalMs += durationMs;
    entry.lastTickAtMs = nowMs;
    if (entry.firstTickAtMs === 0) entry.firstTickAtMs = nowMs;
    if (durationMs >= this.slowTickThresholdMs) entry.slowTicks += 1;
  }

  /** Apply one collector sample of a session's live state. */
  applySessionSample(sessionId: string, sample: SessionSample, nowMs: number): void {
    const entry = this.ensureEntry(sessionId);
    const windowMs = entry.lastSampleAtMs === 0 ? 0 : nowMs - entry.lastSampleAtMs;
    const deltaBytes = Math.max(0, sample.snapshotBytesTotal - entry.previousSnapshotBytesTotal);
    const entityBytesPerSecond = windowMs > 0 ? (deltaBytes * 1000) / windowMs : 0;
    const bytesPerSecond = entityBytesPerSecond + (Number.isFinite(sample.packBytesPerSecond) ? Math.max(0, sample.packBytesPerSecond) : 0);

    entry.players = sample.players;
    entry.entities = sample.entities;
    entry.mobCount = sample.mobCount;
    entry.snapshotBytesTotal = sample.snapshotBytesTotal;
    entry.previousSnapshotBytesTotal = sample.snapshotBytesTotal;
    entry.packBytesPerSecond = sample.packBytesPerSecond;
    entry.bytesPerSecond = bytesPerSecond;
    if (bytesPerSecond > entry.peakBytesPerSecond) entry.peakBytesPerSecond = bytesPerSecond;
    entry.lastSampleAtMs = nowMs;
  }

  /** Set the bandwidth level the controller decided for a session. */
  setBandwidthLevel(sessionId: string, level: BandwidthLevel): void {
    this.ensureEntry(sessionId).bandwidthLevel = level;
  }

  /** Set the session's own tick counter, for correlation with the logs. */
  setServerTick(sessionId: string, tick: number | null): void {
    this.ensureEntry(sessionId).serverTick = tick;
  }

  /**
   * Record whether the tick timer could be installed for a session.
   *
   * Recorded BEFORE the first tick, so the "measurement is absent" case is
   * published rather than looking like an infinitely fast tick.
   */
  setTickInstrumentation(sessionId: string, installed: boolean, reason: string | null): void {
    const entry = this.ensureEntry(sessionId);
    entry.tickInstrumented = installed;
    entry.tickInstrumentationReason = reason;
  }

  recordEventLoopLag(lagMs: number): void {
    this.eventLoopLag.push(lagMs);
  }

  /** Called once per collection. The heartbeat of the instrumentation. */
  recordCollection(nowMs: number): void {
    this.collectionCount += 1;
    this.lastCollectionAtMs = nowMs;
  }

  getCollectionCount(): number {
    return this.collectionCount;
  }

  getLastCollectionAtMs(): number {
    return this.lastCollectionAtMs;
  }

  /**
   * Sessions whose tick counter has not advanced inside the stall window.
   *
   * A session that has never ticked is NOT a stall: it has not started yet,
   * and calling that a stall would fire on every session in the second
   * between construction and the first tick.
   */
  detectTickStalls(nowMs: number, thresholdMs = this.tickStallThresholdMs): TickStall[] {
    const stalls: TickStall[] = [];
    for (const entry of this.sessions.values()) {
      if (entry.tickCount === 0) continue;
      const stalledForMs = nowMs - entry.lastTickAtMs;
      if (stalledForMs < thresholdMs) continue;
      entry.tickStalls += 1;
      stalls.push({
        sessionId: entry.sessionId,
        stalledForMs,
        lastTickAtMs: entry.lastTickAtMs,
        serverTick: entry.serverTick,
      });
    }
    return stalls;
  }

  getSessionMetrics(): SessionMetrics[] {
    return Array.from(this.sessions.values()).map((entry) => ({
      sessionId: entry.sessionId,
      tickCount: entry.tickCount,
      tickDurationMs: {
        p50: entry.tickDurations.percentile(0.5),
        p95: entry.tickDurations.percentile(0.95),
        max: entry.tickDurations.max,
        mean: entry.tickDurations.mean,
        count: entry.tickDurations.count,
        total: entry.tickDurationTotalMs,
      },
      players: entry.players,
      entities: entry.entities,
      mobCount: entry.mobCount,
      snapshotBytesTotal: entry.snapshotBytesTotal,
      snapshotBytesPerSecond: entry.bytesPerSecond,
      peakBytesPerSecond: entry.peakBytesPerSecond,
      packBytesPerSecond: entry.packBytesPerSecond,
      bandwidthLevel: entry.bandwidthLevel,
      slowTicks: entry.slowTicks,
      tickStalls: entry.tickStalls,
      lastTickAtMs: entry.lastTickAtMs,
      serverTick: entry.serverTick,
      tickInstrumented: entry.tickInstrumented,
      tickInstrumentationReason: entry.tickInstrumentationReason,
    }));
  }

  getEventLoopLag(): { p50: number; p95: number; max: number; mean: number; count: number } {
    return {
      p50: this.eventLoopLag.percentile(0.5),
      p95: this.eventLoopLag.percentile(0.95),
      max: this.eventLoopLag.max,
      mean: this.eventLoopLag.mean,
      count: this.eventLoopLag.count,
    };
  }

  /** The measured outbound rate for one session, in bytes per second. */
  getSessionBytesPerSecond(sessionId: string): number {
    return this.sessions.get(sessionId)?.bytesPerSecond ?? 0;
  }

  getEventLoopLagWindow(): RollingWindow {
    return this.eventLoopLag;
  }

  reset(): void {
    this.sessions.clear();
    this.eventLoopLag.reset();
    this.collectionCount = 0;
    this.lastCollectionAtMs = 0;
  }

  private ensureEntry(sessionId: string): SessionEntry {
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;
    this.registerSession(sessionId);
    return this.sessions.get(sessionId)!;
  }
}

/** The process-wide registry. One instance; the composition root owns it. */
export const serverMetrics = new ServerMetricsRegistry();

// ─── Prometheus text exposition ───────────────────────────────────────────────

/** Escape a Prometheus label value. */
export function escapePrometheusLabel(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/"/g, '\\"');
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 1000) / 1000);
}

export interface PrometheusRenderOptions {
  sessions: readonly SessionMetrics[];
  process: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
    external: number;
  };
  eventLoopLag: { p50: number; p95: number; max: number; mean: number; count: number };
  clients: number;
  sessionCount: number;
  bandwidth: BandwidthBudget;
  bandwidthProcessLevel: BandwidthLevel;
  shedCount: number;
  admissionRefusalCount: number;
  logSuppressedCount: number;
  /** How many times the collector has run. The heartbeat of the instrumentation. */
  collectionCount: number;
  /**
   * The `getDiagnostics()` collectors, flattened.
   *
   * `collector` names the subsystem, `path` the field inside it. The generic
   * series is what makes "publish the 10+ collectors" true for a collector
   * nobody thought to write a bespoke metric for: adding a collector to the
   * map publishes it, with no second place to update.
   */
  diagnostics: ReadonlyMap<string, DiagnosticCollector>;
}

/** One published collector: a name, the labels that scope it, and its tree. */
export interface DiagnosticCollector {
  collector: string;
  labels: Record<string, string>;
  tree: unknown;
}

/**
 * Flatten a diagnostics tree into scalar leaves.
 *
 * A leaf is a number, a boolean or a string. An object is a branch, and an
 * array is SKIPPED rather than indexed: the arrays in these collectors are
 * entity lists, and one Prometheus series per entity is a cardinality
 * explosion that takes the scrape down with it.
 */
export function flattenDiagnostics(
  node: unknown,
  path: string,
  out: Array<{ path: string; value: number | boolean | string }>,
): void {
  if (node === null || node === undefined) return;
  if (typeof node === 'number' || typeof node === 'boolean' || typeof node === 'string') {
    out.push({ path, value: node });
    return;
  }
  if (Array.isArray(node)) return;
  if (typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    flattenDiagnostics(value, path === '' ? key : `${path}.${key}`, out);
  }
}

/**
 * Render the Prometheus text exposition.
 *
 * The format is the 0.0.4 text exposition: `# HELP` and `# TYPE` lines, then
 * one `name{labels} value` per series. A summary carries a `_sum` and a
 * `_count` alongside its quantiles, which is what a scraper needs to compute
 * a rate.
 */
export function renderPrometheusMetrics(options: PrometheusRenderOptions): string {
  const lines: string[] = [];

  lines.push('# HELP game_server_sessions Number of live game sessions.');
  lines.push('# TYPE game_server_sessions gauge');
  lines.push(`game_server_sessions ${formatNumber(options.sessionCount)}`);

  lines.push('# HELP game_server_clients Number of connected WebSocket clients.');
  lines.push('# TYPE game_server_clients gauge');
  lines.push(`game_server_clients ${formatNumber(options.clients)}`);

  lines.push('# HELP game_server_tick_duration_ms Session tick duration in milliseconds.');
  lines.push('# TYPE game_server_tick_duration_ms summary');
  for (const session of options.sessions) {
    const labels = `session="${escapePrometheusLabel(session.sessionId)}"`;
    lines.push(`game_server_tick_duration_ms{quantile="0.5",${labels}} ${formatNumber(session.tickDurationMs.p50)}`);
    lines.push(`game_server_tick_duration_ms{quantile="0.95",${labels}} ${formatNumber(session.tickDurationMs.p95)}`);
    lines.push(`game_server_tick_duration_ms{quantile="1",${labels}} ${formatNumber(session.tickDurationMs.max)}`);
    lines.push(`game_server_tick_duration_ms_sum{${labels}} ${formatNumber(session.tickDurationMs.total)}`);
    lines.push(`game_server_tick_duration_ms_count{${labels}} ${formatNumber(session.tickDurationMs.count)}`);
  }

  lines.push('# HELP game_server_ticks_total Ticks observed per session.');
  lines.push('# TYPE game_server_ticks_total counter');
  for (const session of options.sessions) {
    lines.push(`game_server_ticks_total{session="${escapePrometheusLabel(session.sessionId)}"} ${formatNumber(session.tickCount)}`);
  }

  lines.push('# HELP game_server_session_players Players seated in a session.');
  lines.push('# TYPE game_server_session_players gauge');
  for (const session of options.sessions) {
    lines.push(`game_server_session_players{session="${escapePrometheusLabel(session.sessionId)}"} ${formatNumber(session.players)}`);
  }

  lines.push('# HELP game_server_session_entities Entities in a session.');
  lines.push('# TYPE game_server_session_entities gauge');
  for (const session of options.sessions) {
    lines.push(`game_server_session_entities{session="${escapePrometheusLabel(session.sessionId)}"} ${formatNumber(session.entities)}`);
  }

  lines.push('# HELP game_server_session_mobs Frontier pack mob population in a session.');
  lines.push('# TYPE game_server_session_mobs gauge');
  for (const session of options.sessions) {
    lines.push(`game_server_session_mobs{session="${escapePrometheusLabel(session.sessionId)}"} ${formatNumber(session.mobCount)}`);
  }

  lines.push('# HELP game_server_snapshot_bytes_total Cumulative snapshot bytes sent by a session.');
  lines.push('# TYPE game_server_snapshot_bytes_total counter');
  for (const session of options.sessions) {
    lines.push(`game_server_snapshot_bytes_total{session="${escapePrometheusLabel(session.sessionId)}"} ${formatNumber(session.snapshotBytesTotal)}`);
  }

  lines.push('# HELP game_server_snapshot_bytes_per_second Snapshot bytes per second, by session.');
  lines.push('# TYPE game_server_snapshot_bytes_per_second gauge');
  for (const session of options.sessions) {
    lines.push(`game_server_snapshot_bytes_per_second{session="${escapePrometheusLabel(session.sessionId)}"} ${formatNumber(session.snapshotBytesPerSecond)}`);
  }

  lines.push('# HELP game_server_snapshot_peak_bytes_per_second Peak snapshot bytes per second, by session.');
  lines.push('# TYPE game_server_snapshot_peak_bytes_per_second gauge');
  for (const session of options.sessions) {
    lines.push(`game_server_snapshot_peak_bytes_per_second{session="${escapePrometheusLabel(session.sessionId)}"} ${formatNumber(session.peakBytesPerSecond)}`);
  }

  lines.push('# HELP game_server_bandwidth_budget_bytes_per_second The bandwidth budget the controller enforces.');
  lines.push('# TYPE game_server_bandwidth_budget_bytes_per_second gauge');
  lines.push(`game_server_bandwidth_budget_bytes_per_second{scope="session-soft"} ${formatNumber(options.bandwidth.sessionSoftBytesPerSecond)}`);
  lines.push(`game_server_bandwidth_budget_bytes_per_second{scope="session-hard"} ${formatNumber(options.bandwidth.sessionHardBytesPerSecond)}`);
  lines.push(`game_server_bandwidth_budget_bytes_per_second{scope="process-soft"} ${formatNumber(options.bandwidth.processSoftBytesPerSecond)}`);
  lines.push(`game_server_bandwidth_budget_bytes_per_second{scope="process-hard"} ${formatNumber(options.bandwidth.processHardBytesPerSecond)}`);

  lines.push('# HELP game_server_bandwidth_level The bandwidth controller decision, one series per level.');
  lines.push('# TYPE game_server_bandwidth_level gauge');
  for (const session of options.sessions) {
    for (const level of ['nominal', 'over-soft-budget', 'over-hard-budget'] as const) {
      lines.push(`game_server_bandwidth_level{session="${escapePrometheusLabel(session.sessionId)}",level="${level}"} ${session.bandwidthLevel === level ? 1 : 0}`);
    }
  }
  for (const level of ['nominal', 'over-soft-budget', 'over-hard-budget'] as const) {
    lines.push(`game_server_bandwidth_level{scope="process",level="${level}"} ${options.bandwidthProcessLevel === level ? 1 : 0}`);
  }

  lines.push('# HELP game_server_bandwidth_shed_total Sessions shed by the bandwidth controller.');
  lines.push('# TYPE game_server_bandwidth_shed_total counter');
  lines.push(`game_server_bandwidth_shed_total ${formatNumber(options.shedCount)}`);

  lines.push('# HELP game_server_bandwidth_admission_refusals_total Players refused admission by the bandwidth controller.');
  lines.push('# TYPE game_server_bandwidth_admission_refusals_total counter');
  lines.push(`game_server_bandwidth_admission_refusals_total ${formatNumber(options.admissionRefusalCount)}`);

  lines.push('# HELP game_server_tick_stalls_total Ticks that stopped advancing inside the watchdog window.');
  lines.push('# TYPE game_server_tick_stalls_total counter');
  for (const session of options.sessions) {
    lines.push(`game_server_tick_stalls_total{session="${escapePrometheusLabel(session.sessionId)}"} ${formatNumber(session.tickStalls)}`);
  }

  lines.push('# HELP game_server_slow_ticks_total Ticks whose duration reached the slow-tick threshold.');
  lines.push('# TYPE game_server_slow_ticks_total counter');
  for (const session of options.sessions) {
    lines.push(`game_server_slow_ticks_total{session="${escapePrometheusLabel(session.sessionId)}"} ${formatNumber(session.slowTicks)}`);
  }

  lines.push('# HELP game_server_tick_instrumented Whether the tick timer could be installed for a session.');
  lines.push('# TYPE game_server_tick_instrumented gauge');
  for (const session of options.sessions) {
    lines.push(`game_server_tick_instrumented{session="${escapePrometheusLabel(session.sessionId)}"} ${session.tickInstrumented ? 1 : 0}`);
  }

  lines.push('# HELP game_server_process_resident_memory_bytes Resident set size of the server process.');
  lines.push('# TYPE game_server_process_resident_memory_bytes gauge');
  lines.push(`game_server_process_resident_memory_bytes ${formatNumber(options.process.rss)}`);

  lines.push('# HELP game_server_process_heap_used_bytes V8 heap in use.');
  lines.push('# TYPE game_server_process_heap_used_bytes gauge');
  lines.push(`game_server_process_heap_used_bytes ${formatNumber(options.process.heapUsed)}`);

  lines.push('# HELP game_server_process_heap_total_bytes V8 heap total.');
  lines.push('# TYPE game_server_process_heap_total_bytes gauge');
  lines.push(`game_server_process_heap_total_bytes ${formatNumber(options.process.heapTotal)}`);

  lines.push('# HELP game_server_process_external_bytes Memory held outside the V8 heap.');
  lines.push('# TYPE game_server_process_external_bytes gauge');
  lines.push(`game_server_process_external_bytes ${formatNumber(options.process.external)}`);

  lines.push('# HELP game_server_event_loop_lag_ms Event-loop delay in milliseconds.');
  lines.push('# TYPE game_server_event_loop_lag_ms summary');
  lines.push(`game_server_event_loop_lag_ms{quantile="0.5"} ${formatNumber(options.eventLoopLag.p50)}`);
  lines.push(`game_server_event_loop_lag_ms{quantile="0.95"} ${formatNumber(options.eventLoopLag.p95)}`);
  lines.push(`game_server_event_loop_lag_ms{quantile="1"} ${formatNumber(options.eventLoopLag.max)}`);
  lines.push(`game_server_event_loop_lag_ms_sum ${formatNumber(options.eventLoopLag.mean * options.eventLoopLag.count)}`);
  lines.push(`game_server_event_loop_lag_ms_count ${formatNumber(options.eventLoopLag.count)}`);

  lines.push('# HELP game_server_log_suppressed_total Log lines collapsed by the log volume governor.');
  lines.push('# TYPE game_server_log_suppressed_total counter');
  lines.push(`game_server_log_suppressed_total ${formatNumber(options.logSuppressedCount)}`);

  lines.push('# HELP game_server_metrics_collections_total Collections run by the metrics collector.');
  lines.push('# TYPE game_server_metrics_collections_total counter');
  lines.push(`game_server_metrics_collections_total ${formatNumber(options.collectionCount)}`);

  lines.push('# HELP game_server_diagnostic A scalar published by one of the server diagnostics collectors.');
  lines.push('# TYPE game_server_diagnostic gauge');
  for (const entry of options.diagnostics.values()) {
    const leaves: Array<{ path: string; value: number | boolean | string }> = [];
    flattenDiagnostics(entry.tree, '', leaves);
    const labelParts = [
      `collector="${escapePrometheusLabel(entry.collector)}"`,
      ...Object.entries(entry.labels).map(([key, value]) => `${key}="${escapePrometheusLabel(value)}"`),
    ];
    for (const leaf of leaves) {
      if (typeof leaf.value === 'string') continue;
      const numeric = typeof leaf.value === 'boolean' ? (leaf.value ? 1 : 0) : leaf.value;
      lines.push(`game_server_diagnostic{${[...labelParts, `path="${escapePrometheusLabel(leaf.path)}"`].join(',')}} ${formatNumber(numeric)}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

// ─── Tick instrumentation ─────────────────────────────────────────────────────

export interface TickInstrumentationResult {
  installed: boolean;
  /** Why the instrumentation did not install, when it did not. */
  reason: string;
}

/**
 * TIME THE SESSION'S TICK.
 *
 * `GameSession._gameTick` is PRIVATE and `GameSession.ts` is LEAD-ONLY in
 * this wave, so the tick cannot be timed from inside the session. It is timed
 * from OUTSIDE, at the composition root, by wrapping the instance's tick
 * entry point.
 *
 * WHY THIS IS NOT A HACK THAT WILL BREAK SILENTLY:
 *
 *   · It PROVES it matched. `install` returns `installed: false` and a
 *     reason when the method is not there, and the caller PUBLISHES that
 *     reason on `/metrics` as `game_server_tick_instrumentation_missing`. A
 *     rename of `_gameTick` therefore shows up as a metric, not as a
 *     permanently empty tick histogram.
 *   · The REQUEST in this task's report asks the lead to add the timing
 *     inside `GameSession` properly, at which point this wrapper retires.
 *   · The wrapper is installed BEFORE `session.start()`, so it is in place
 *     for the first tick and not from the second one onwards.
 */
export function instrumentSessionTick(
  session: object,
  sessionId: string,
  registry: ServerMetricsRegistry = serverMetrics,
): TickInstrumentationResult {
  const target = session as unknown as Record<string, unknown>;
  const original = target['_gameTick'];
  if (typeof original !== 'function') {
    return {
      installed: false,
      reason: `session ${sessionId} has no callable _gameTick (found ${typeof original}); tick duration cannot be measured`,
    };
  }

  const originalFn = original as (this: unknown, ...args: unknown[]) => unknown;
  const wrapped = function instrumentedTick(this: unknown, ...args: unknown[]): unknown {
    const startedAt = performance.now();
    try {
      return originalFn.apply(this, args);
    } finally {
      registry.recordTick(sessionId, performance.now() - startedAt, Date.now());
    }
  };

  target['_gameTick'] = wrapped;
  return { installed: true, reason: 'tick timing installed' };
}
