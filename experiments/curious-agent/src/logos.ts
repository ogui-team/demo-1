/**
 * LOGOS — the empirical machine.
 *
 * A belief is not a sentence in a diary; it is a Theorem with a falsification
 * condition and a verification probe. No claim enters the Codex without one.
 *
 * The Inquisition is the antidote to the black-hole classifier that killed Eko's
 * Agent 12 ("climbing is a dead end") and Agent 7 ("blocks cannot be placed"):
 * inherited theorems start at confidence < 1, and the first act of every new
 * generation is to attack the weakest ones — a parameter sweep meant to prove
 * the ancestor wrong. A note that survives an active attempt to break it is
 * worth more than a note that was merely never contradicted.
 */

import type { StateDelta, Theorem, TheoremStatus, Vec3 } from './types';

export interface ProbeState {
  position: Vec3;
  inventoryCount: number;
  flags: ReadonlySet<string>;
}

const PROVEN_GAIN = 0.2;
const FALSIFIED_LOSS = 0.35;
const EPSILON = 1e-6;

export class TheoremStore {
  private readonly theorems = new Map<string, Theorem>();

  constructor(seed: readonly Theorem[] = []) {
    for (const theorem of seed) this.add(theorem);
  }

  add(theorem: Theorem): void {
    this.theorems.set(theorem.id, theorem);
  }

  get(id: string): Theorem | undefined {
    return this.theorems.get(id);
  }

  all(): Theorem[] {
    return [...this.theorems.values()];
  }

  /**
   * The Inquisition order: weakest first, and among equals the least-recently
   * tested. A theorem proven last epoch with high confidence sinks to the back;
   * a falsified or unverified one rises to the front to be re-litigated.
   */
  inquisitionOrder(): Theorem[] {
    return [...this.theorems.values()].sort((a, b) => {
      if (a.confidenceScore !== b.confidenceScore) {
        return a.confidenceScore - b.confidenceScore;
      }
      return a.lastTestedEpoch - b.lastTestedEpoch;
    });
  }

  /** Record a verdict and move the confidence accordingly. */
  recordVerdict(id: string, verdict: Exclude<TheoremStatus, 'unverified'>, epoch: number): Theorem | undefined {
    const theorem = this.theorems.get(id);
    if (theorem === undefined) return undefined;
    theorem.status = verdict;
    theorem.lastTestedEpoch = epoch;
    theorem.confidenceScore =
      verdict === 'proven'
        ? Math.min(1, theorem.confidenceScore + PROVEN_GAIN)
        : Math.max(0, theorem.confidenceScore - FALSIFIED_LOSS);
    return theorem;
  }

  provenCount(): number {
    return this.all().filter((t) => t.status === 'proven').length;
  }

  falsifiedCount(): number {
    return this.all().filter((t) => t.status === 'falsified').length;
  }
}

/**
 * Pure falsification check: does the observed world satisfy the delta the probe
 * predicted? This is the whole of Logos in one function — a probe is only
 * meaningful if this can return false.
 */
export function deltaSatisfied(expected: StateDelta, before: ProbeState, after: ProbeState): boolean {
  if (expected.positionDelta) {
    const dx = after.position.x - before.position.x;
    const dy = after.position.y - before.position.y;
    const dz = after.position.z - before.position.z;
    if (!approx(dx, expected.positionDelta.x)) return false;
    if (!approx(dy, expected.positionDelta.y)) return false;
    if (!approx(dz, expected.positionDelta.z)) return false;
  }
  if (expected.inventoryDelta !== undefined) {
    const actual = after.inventoryCount - before.inventoryCount;
    if (actual !== expected.inventoryDelta) return false;
  }
  if (expected.flagSet !== undefined && !after.flags.has(expected.flagSet)) return false;
  if (expected.flagCleared !== undefined && after.flags.has(expected.flagCleared)) return false;
  return true;
}

function approx(a: number, b: number): boolean {
  return Math.abs(a - b) <= EPSILON;
}