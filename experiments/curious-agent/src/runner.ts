/**
 * THE RUNNER — the epoch cycle made executable.
 *
 * One instance lives for one page-load and drives as many generations as the
 * clock allows. Each tick it (1) advances the phase clock, (2) asks the Director
 * for a horizon only when the body is idle, (3) lets the Executor burn that
 * horizon into synthetic input, and (4) samples the ring for defects. When the
 * epoch clock expires it writes the three artifacts, persists the Codex, and
 * issues a reload intent — the P-cycle. The next generation wakes, runs the
 * Inquisition over the inherited Codex, and the world is fresh again.
 *
 * The Director is never on the tick path: while it thinks, the previous horizon
 * keeps burning; if it blows its budget, a stabilize horizon holds the body and
 * logs a Cognitive Latency Incident rather than freezing mid-stride.
 */

import type { WorldReader } from './describeWorld';
import type { Director, DirectorMemory } from './director';
import type { IntentExecutor } from './executor';
import { stabilizeHorizon } from './executor';
import type { ArtifactSink, MemoryStore } from './artifacts';
import { collectNewDefects, filterFresh } from './census';
import { TheoremStore } from './logos';
import type { DefectRecord, GenerationRecords } from './types';
import { EPOCH_DURATION_MS, phaseForElapsed, type PhaseDef } from './phases';

/** A per-frame subscription. Returns an unsubscribe. dt is in milliseconds. */
export type TickSource = (callback: (dtMs: number) => void) => () => void;

export interface RunnerDeps {
  reader: WorldReader;
  executor: IntentExecutor;
  director: Director;
  store: TheoremStore;
  sink: ArtifactSink;
  memory: MemoryStore;
  tickSource: TickSource;
  epochDurationMs?: number;
  /** How long the Director may stall before the body stabilizes. */
  directorBudgetMs?: number;
  /** The P-cycle. Default is a no-op so a test run can span generations in-page. */
  reload?: () => void;
}

const DIRECTOR_BUDGET_MS = 8000;

export class CuriousAgentRunner {
  private readonly reader: WorldReader;
  private readonly executor: IntentExecutor;
  private readonly director: Director;
  private readonly sink: ArtifactSink;
  private readonly memory: MemoryStore;
  private readonly epochDurationMs: number;
  private readonly directorBudgetMs: number;
  private readonly reload: () => void;
  private readonly tickSource: TickSource;

  private store: TheoremStore;
  private unsubscribe: (() => void) | null = null;

  private epoch = 1;
  private elapsedMs = 0;
  private phase: PhaseDef = phaseForElapsed(0);
  private defects: DefectRecord[] = [];
  /** Highest telemetry tick already scanned; detection only looks forward. */
  private lastScannedTick = -1;
  /** Defect ids already recorded this run, so a transient glitch is counted once. */
  private readonly seenDefectIds = new Set<string>();
  private ticksLived = 0;

  private directorBusy = false;
  private directorRequestStart = 0;
  private running = false;

  constructor(deps: RunnerDeps) {
    this.reader = deps.reader;
    this.executor = deps.executor;
    this.director = deps.director;
    this.sink = deps.sink;
    this.memory = deps.memory;
    this.store = deps.store;
    this.epochDurationMs = deps.epochDurationMs ?? EPOCH_DURATION_MS;
    this.directorBudgetMs = deps.directorBudgetMs ?? DIRECTOR_BUDGET_MS;
    this.reload = deps.reload ?? (() => {});
    this.tickSource = deps.tickSource;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.epoch = this.memory.loadEpoch();
    this.store = new TheoremStore(this.memory.loadCodex());
    this.elapsedMs = 0;
    this.defects = [];
    this.lastScannedTick = -1;
    this.seenDefectIds.clear();
    this.ticksLived = 0;
    this.phase = phaseForElapsed(0);

    this.log(
      `Epoch ${this.epoch} wakes. Inquisition over ${this.store.all().length} inherited theorems ` +
        `(weakest: ${this.store.inquisitionOrder()[0]?.claim ?? 'none'}).`,
    );

    this.unsubscribe = this.tickSource((dtMs) => this.onTick(dtMs));
  }

  stop(): void {
    this.running = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private onTick(dtMs: number): void {
    if (!this.running) return;
    this.elapsedMs += dtMs;
    this.ticksLived += 1;

    if (this.elapsedMs >= this.epochDurationMs) {
      this.endEpoch();
      return;
    }

    const nextPhase = phaseForElapsed(this.elapsedMs);
    if (nextPhase.id !== this.phase.id) {
      this.phase = nextPhase;
      this.executor.clear();
      this.log(`Phase → ${nextPhase.label}.`);
    }

    // Director budget: if it has not answered in time, stabilize and move on.
    if (this.directorBusy && now() - this.directorRequestStart > this.directorBudgetMs) {
      this.directorBusy = false;
      this.executor.setHorizon(stabilizeHorizon());
      this.log('Cognitive Latency Incident — Director over budget; body stabilized.');
    }

    const before = this.executor.tick(dtMs);
    if ((before === 'idle' || before === 'completed') && !this.directorBusy) {
      this.requestHorizon();
    }

    this.collectDefects();
  }

  private requestHorizon(): void {
    this.directorBusy = true;
    this.directorRequestStart = now();
    const snapshot = this.reader.read();
    const memory: DirectorMemory = {
      epoch: this.epoch,
      phase: this.phase.id,
      codex: this.store.all(),
    };

    void this.director
      .nextHorizon(snapshot, memory)
      .then((horizon) => {
        if (!this.running) return;
        this.executor.setHorizon(horizon);
        this.directorBusy = false;
      })
      .catch((error: unknown) => {
        if (!this.running) return;
        this.directorBusy = false;
        this.executor.setHorizon(stabilizeHorizon());
        this.log(`Director error — stabilize. ${String(error)}`);
      });
  }

  private collectDefects(): void {
    const telemetry = this.executor.getTelemetry();
    const fresh = filterFresh(telemetry, this.lastScannedTick);
    if (fresh.length < 2) return;

    collectNewDefects(fresh, this.epoch, this.seenDefectIds, this.defects);

    const last = fresh[fresh.length - 1];
    if (last !== undefined) this.lastScannedTick = last.tick;
  }

  private endEpoch(): void {
    const codex = this.store.all();
    const records: GenerationRecords = {
      epoch: this.epoch,
      codex,
      census: this.defects,
      chronicle: this.writeChronicle(codex.length, this.defects.length),
      summary: {
        ticksLived: this.ticksLived,
        theoremsProven: this.store.provenCount(),
        theoremsFalsified: this.store.falsifiedCount(),
        defectsLogged: this.defects.length,
      },
    };

    this.sink.write(records);
    this.memory.save(records);
    this.log(
      `Testament written. Codex=${codex.length} census=${this.defects.length}. Issuing P-cycle reload intent.`,
    );
    this.reload();

    // Begin the next generation. If reload() actually reloaded the page this is
    // moot; if it is a no-op (test mode) the loop continues seamlessly.
    this.epoch += 1;
    this.elapsedMs = 0;
    this.defects = [];
    this.ticksLived = 0;
    this.phase = phaseForElapsed(0);
    this.store = new TheoremStore(codex);
    this.executor.clear();
  }

  private writeChronicle(theorems: number, defects: number): string {
    return [
      `# Generation ${this.epoch} — Chronicle`,
      ``,
      `Lived ${this.ticksLived} ticks across ${this.phase.label.toLowerCase()} and its predecessors.`,
      `Proved ${this.store.provenCount()} theorems; falsified ${this.store.falsifiedCount()}; carried ${theorems} across the threshold.`,
      `Logged ${defects} defects. The body dissolves; the Codex endures.`,
      ``,
      `## Mandate for Generation ${this.epoch + 1}`,
      `- Re-litigate the weakest inherited theorem first (the Inquisition).`,
      `- A note that survived an attempt to break it is worth more than one never contradicted.`,
    ].join('\n');
  }

  private log(message: string): void {
    console.info(`[curious-agent] ${message}`);
  }
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}