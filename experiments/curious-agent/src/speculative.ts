/**
 * SPECULATIVE DIRECTOR — one API call, three competing candidates.
 *
 * Instead of burning one horizon per model request, the SpeculativeDirector
 * asks the model for a portfolio of up to three candidates, caches it, and
 * returns the next candidate on each nextHorizon call without a new API call.
 *
 * Post-hoc falsification: after a candidate's horizon executes, the next
 * nextHorizon call receives the post-execution snapshot and compares the
 * candidate's predict against the observed world. A violated prediction
 * (residual above epsilon) logs a surprise and invalidates the portfolio so
 * the next call re-requests.
 *
 * Honest bounds: no headless engine clone, no logprobs, no n = k. Scoring is
 * purely post-hoc against real engine state.
 */

import type {
  IntentHorizon,
  StateDelta,
  Vec3,
  WorldSnapshot,
} from './types';
import type { Director, LlmClient, DirectorMemory } from './director';
import type { PhaseId } from './phases';
import type { SurpriseRecord } from './artifacts';
import { formatWorldAsText } from './describeWorld';
import { distance } from './math';

export const DEFAULT_PORTFOLIO_SIZE = 3;
export const SURPRISE_POSITION_EPSILON = 0.5;
export const SURPRISE_INVENTORY_EPSILON = 1;

export type CandidateStrategy = 'consolidate' | 'push_edge' | 'falsify';

export interface PortfolioCandidate {
  id: string;
  strategy: CandidateStrategy;
  horizon: IntentHorizon;
  predict: StateDelta | undefined;
}

export interface ParsedPortfolio {
  candidates: PortfolioCandidate[];
  hasPredictions: boolean;
}

export interface SpeculativeOptions {
  portfolioSize?: number;
  systemPrompt?: string;
  onSurprise?: ((record: SurpriseRecord) => void);
}

const DEFAULT_SPECULATIVE_SYSTEM_PROMPT = [
  'You are a Generational Invariant Probe inside a 3D engine.',
  'Return exactly one JSON object: {"candidates":[...]} with three entries.',
  'Each entry: {id, strategy ("consolidate"|"push_edge"|"falsify"), horizon: {objective, durationMs, subroutines:[...]}, predict?: {positionDelta?: {x,y,z}, inventoryDelta?: number}}.',
  'predict is optional: omit it when the model cannot foresee the outcome.',
].join(' ');

const DEFAULT_HORIZON: IntentHorizon = {
  objective: 'consolidate: default portfolio slot',
  durationMs: 1000,
  subroutines: [{ input: { durationMs: 1000 }, until: { kind: 'timeout' } }],
};

function dummyCandidate(index: number): PortfolioCandidate {
  return {
    id: `pad-${index}`,
    strategy: 'consolidate',
    horizon: DEFAULT_HORIZON,
    predict: undefined,
  };
}

export function parsePortfolio(raw: string): ParsedPortfolio {
  let data: unknown;
  try {
    data = JSON.parse(raw.trim());
  } catch {
    return singleCandidatePortfolio(dummyCandidate(0));
  }

  if (!isPortfolioShape(data)) return singleCandidatePortfolio(dummyCandidate(0));

  const entries: unknown[] = Array.isArray(data.candidates) ? data.candidates : [data];

  const candidates: PortfolioCandidate[] = [];
  for (const entry of entries) {
    const parsed = parseCandidateEntry(entry);
    if (parsed !== null) candidates.push(parsed);
  }

  if (candidates.length === 0) return singleCandidatePortfolio(dummyCandidate(0));

  while (candidates.length < DEFAULT_PORTFOLIO_SIZE) {
    candidates.push(dummyCandidate(candidates.length));
  }

  const trimmed = candidates.slice(0, DEFAULT_PORTFOLIO_SIZE);
  return { candidates: trimmed, hasPredictions: trimmed.some((c) => c.predict !== undefined) };
}

function singleCandidatePortfolio(candidate: PortfolioCandidate): ParsedPortfolio {
  return { candidates: [candidate], hasPredictions: false };
}

function isPortfolioShape(data: unknown): data is { candidates?: unknown; objective?: unknown; subroutines?: unknown } {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return false;
  const o = data as Record<string, unknown>;
  return Array.isArray(o.candidates) || looksLikeIntentHorizon(o);
}

function looksLikeIntentHorizon(o: Record<string, unknown>): boolean {
  return typeof o.objective === 'string' && Array.isArray(o.subroutines);
}

function parseCandidateEntry(entry: unknown): PortfolioCandidate | null {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const o = entry as Record<string, unknown>;
  const id = typeof o.id === 'string' && o.id.length > 0 ? o.id : undefined;
  if (id === undefined) return null;
  const strategy =
    o.strategy === 'consolidate' || o.strategy === 'push_edge' || o.strategy === 'falsify' ? o.strategy : 'consolidate';
  const horizon = parseIntentHorizon(o.horizon);
  if (horizon === null) return null;
  const predict = parsePredict(o.predict);
  return { id, strategy, horizon, predict };
}

function parseIntentHorizon(value: unknown): IntentHorizon | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  if (typeof o.objective !== 'string') return null;
  if (!Array.isArray(o.subroutines)) return null;
  return {
    objective: o.objective,
    durationMs: typeof o.durationMs === 'number' ? o.durationMs : 3000,
    subroutines: o.subroutines as unknown as IntentHorizon['subroutines'],
  };
}

function parsePredict(value: unknown): StateDelta | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const o = value as Record<string, unknown>;
  const delta: StateDelta = {};
  const positionDelta = parseVec3(o.positionDelta);
  if (positionDelta !== undefined) delta.positionDelta = positionDelta;
  if (typeof o.inventoryDelta === 'number') delta.inventoryDelta = o.inventoryDelta;
  return Object.keys(delta).length > 0 ? delta : undefined;
}

function parseVec3(value: unknown): Vec3 | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const o = value as Record<string, unknown>;
  if (typeof o.x !== 'number' || typeof o.y !== 'number' || typeof o.z !== 'number') return undefined;
  return { x: o.x, y: o.y, z: o.z };
}

export function positionalResidual(predicted: Vec3, actual: Vec3): number {
  return distance(predicted, actual);
}

type PredictionCheck =
  | { kind: 'satisfied'; record: null }
  | { kind: 'surprise'; record: SurpriseRecord }
  | { kind: 'no-prediction'; record: SurpriseRecord };

export function checkPrediction(
  candidate: PortfolioCandidate,
  before: { position: Vec3; inventoryCount: number },
  after: { position: Vec3; inventoryCount: number },
  epoch: number,
): PredictionCheck {
  const predict = candidate.predict;
  if (predict === undefined) {
    return {
      kind: 'no-prediction',
      record: {
        epoch,
        candidateId: candidate.id,
        predictedPositionDelta: null,
        actualPositionDelta: null,
        residualM: null,
        horizonId: candidate.id,
      },
    };
  }

  let surprise: SurpriseRecord | null = null;

  if (predict.positionDelta !== undefined && surprise === null) {
    const actual: Vec3 = {
      x: after.position.x - before.position.x,
      y: after.position.y - before.position.y,
      z: after.position.z - before.position.z,
    };
    const residual = positionalResidual(predict.positionDelta, actual);
    if (residual > SURPRISE_POSITION_EPSILON) {
      surprise = {
        epoch,
        candidateId: candidate.id,
        predictedPositionDelta: predict.positionDelta,
        actualPositionDelta: actual,
        residualM: Math.round(residual * 1000) / 1000,
        horizonId: candidate.id,
      };
    }
  }

  if (predict.inventoryDelta !== undefined && surprise === null) {
    const actualDelta = after.inventoryCount - before.inventoryCount;
    if (Math.abs(actualDelta - predict.inventoryDelta) > SURPRISE_INVENTORY_EPSILON) {
      surprise = {
        epoch,
        candidateId: candidate.id,
        predictedPositionDelta: null,
        actualPositionDelta: null,
        residualM: null,
        horizonId: candidate.id,
      };
    }
  }

  return surprise === null ? { kind: 'satisfied', record: null } : { kind: 'surprise', record: surprise };
}

export function selectCandidateForPhase(
  phase: PhaseId,
  candidates: PortfolioCandidate[],
): PortfolioCandidate {
  const first = candidates[0];
  if (first === undefined) return dummyCandidate(0);

  switch (phase) {
    case 'cartography':
    case 'testament':
      return first;

    case 'boundary-stress': {
      const contenders: Array<{ candidate: PortfolioCandidate; delta: Vec3 }> = [];
      for (const candidate of candidates) {
        if (candidate.predict?.positionDelta !== undefined) {
          contenders.push({ candidate, delta: candidate.predict.positionDelta });
        }
      }
      if (contenders.length === 0) return first;

      let mx = 0;
      let my = 0;
      let mz = 0;
      for (const contender of contenders) {
        mx += contender.delta.x;
        my += contender.delta.y;
        mz += contender.delta.z;
      }
      const n = contenders.length;
      const mean = { x: mx / n, y: my / n, z: mz / n };

      let bestIdx = 0;
      let bestDist = -1;
      for (let i = 0; i < n; i++) {
        const dist = positionalResidual(contenders[i]!.delta, mean);
        if (dist >= bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      return contenders[bestIdx]?.candidate ?? first;
    }

    default:
      return first;
  }
}

export class SpeculativeDirector implements Director {
  private readonly client: LlmClient;
  private readonly systemPrompt: string;
  private readonly portfolioSize: number;
  private readonly onSurprise: ((record: SurpriseRecord) => void) | undefined;

  private pool: PortfolioCandidate[] | null = null;
  private lastCandidate: PortfolioCandidate | null = null;
  private lastBefore: { position: Vec3; inventoryCount: number } | null = null;

  constructor(client: LlmClient, options: SpeculativeOptions = {}) {
    this.client = client;
    this.systemPrompt = options.systemPrompt ?? DEFAULT_SPECULATIVE_SYSTEM_PROMPT;
    this.portfolioSize = options.portfolioSize ?? DEFAULT_PORTFOLIO_SIZE;
    this.onSurprise = options.onSurprise;
  }

  async nextHorizon(snapshot: WorldSnapshot, memory: DirectorMemory): Promise<IntentHorizon> {
    if (this.lastCandidate !== null && this.lastBefore !== null) {
      const check = checkPrediction(this.lastCandidate, this.lastBefore, snapshot.player, snapshot.epoch);
      if (check.kind === 'surprise') {
        this.onSurprise?.(check.record);
        this.pool = null;
      }
      if (check.kind === 'no-prediction') {
        this.onSurprise?.(check.record);
      }
    }

    if (this.pool === null || this.pool.length === 0) {
      const parsed = await this.requestNewPortfolio(snapshot, memory);
      this.pool = parsed.candidates;
    }

    const selected = selectCandidateForPhase(memory.phase, this.pool ?? []);
    this.removeFromPool(selected);

    this.lastCandidate = selected;
    this.lastBefore = {
      position: { x: snapshot.player.position.x, y: snapshot.player.position.y, z: snapshot.player.position.z },
      inventoryCount: snapshot.player.inventoryCount,
    };

    return selected.horizon;
  }

  private async requestNewPortfolio(snapshot: WorldSnapshot, memory: DirectorMemory): Promise<ParsedPortfolio> {
    const user = [
      formatWorldAsText(snapshot),
      '',
      `## PHASE ${memory.phase} · EPOCH ${snapshot.epoch}`,
      'Return ONLY a JSON object {"candidates":[...]} with up to three entries. Each entry:',
      '{id, strategy ("consolidate"|"push_edge"|"falsify"), horizon: {objective, durationMs, subroutines:[...]}, predict?: {positionDelta?: {x,y,z}, inventoryDelta?: number}}.',
      'predict is optional — omit it when the outcome cannot be foreseen.',
    ].join('\n');

    const raw = await this.client.complete(this.systemPrompt, user);
    return parsePortfolio(raw);
  }

  private removeFromPool(selected: PortfolioCandidate): void {
    if (this.pool === null) return;
    const index = this.pool.indexOf(selected);
    if (index >= 0) this.pool.splice(index, 1);
  }
}
