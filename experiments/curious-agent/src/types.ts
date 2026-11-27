/**
 * THE AGENT IS A GENERATIONAL INVARIANT PROBE.
 *
 * Not a pet. Not a vibe. A persistent entity whose existence is a bet that the
 * engine does not break — and which is killed on purpose every epoch so that
 * only what it *proved* survives.
 *
 * The three pillars, made of types:
 *
 *   LOGOS  — every belief is a Theorem with a falsification condition. A claim
 *            without a probe cannot enter the Codex.
 *   ETHOS  — the agent sees only a WorldSnapshot projected through the facade,
 *            acts only through SyntheticInputVector, and treats inherited
 *            theorems as untrusted code (confidence < 1, re-litigated first).
 *   MYTHOS — the epoch cycle. The body dissolves at the P-cycle; the Codex and
 *            the Defect Census cross the threshold into the next generation.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** One object in the warehouse, exactly as the Director is allowed to see it. */
export interface WorldObjectSummary {
  id: string;
  /** prefab key / archetype / 'player' / 'prop'. */
  kind: string;
  name: string;
  position: Vec3;
  /** Axis-aligned bounding size. The agent knows extent, never mesh. */
  size: Vec3;
  /** Hex colour, as authored. */
  color: string;
  interactive: boolean;
  components: string[];
}

/** The whole of the agent's perception. No pixels. No scene graph. */
export interface WorldSnapshot {
  epoch: number;
  tick: number;
  timeSeconds: number;
  player: {
    id: string;
    position: Vec3;
    velocity: Vec3;
    yaw: number;
    pitch: number;
    health: number;
    grounded: boolean;
    inventoryCount: number;
  };
  objects: WorldObjectSummary[];
  metrics: {
    /** |clientPos - serverPos| from the reconciliation path, in metres. */
    correctionDistance: number;
    frameMs: number;
    drawCalls: number;
  };
}

// ─── LOGOS: the executable belief ───────────────────────────────────────────

export type ActionBit =
  | 'forward'
  | 'back'
  | 'left'
  | 'right'
  | 'jump'
  | 'crouch'
  | 'interact'
  | 'grab'
  | 'throw'
  | 'primaryFire';

/** A single frame-batch of intent, expressed the way a body receives it. */
export interface SyntheticInputVector {
  /** Local move axes, each -1..1. */
  move?: { x: number; z: number };
  /** Look delta in radians, applied this batch. */
  look?: { yaw: number; pitch: number };
  /** Buttons held for the whole batch. */
  buttons?: ActionBit[];
  durationMs: number;
}

export type TerminationPredicate =
  | { kind: 'distanceTo'; target: Vec3; radius: number }
  | { kind: 'timeout' }
  | { kind: 'named'; name: string };

export interface Subroutine {
  input: SyntheticInputVector;
  until: TerminationPredicate;
}

/** What the Executor reports about the horizon it just burned. */
export type HorizonStatus = 'idle' | 'running' | 'completed';

export interface FalsifiableHypothesis {
  statement: string;
  /** Human name of the probe that could prove it wrong. */
  probe: string;
}

/** A Director's chosen horizon. The world never stops for it. */
export interface IntentHorizon {
  objective: string;
  hypothesis?: FalsifiableHypothesis;
  durationMs: number;
  subroutines: Subroutine[];
}

/** A small declarative expectation a probe checks against the world. */
export interface StateDelta {
  positionDelta?: Vec3;
  inventoryDelta?: number;
  flagSet?: string;
  flagCleared?: string;
}

export interface VerificationProbe {
  actionSequence: SyntheticInputVector[];
  expectedDelta: StateDelta;
  timeoutTicks: number;
}

export interface WorldPredicate {
  /** Named predicate resolved by the host's predicate registry. */
  name: string;
}

export type TheoremStatus = 'unverified' | 'proven' | 'falsified';

export interface Theorem {
  id: string;
  /** e.g. "aurelia:teleporter_pad", "aurelia:spire_ramp". */
  targetAffordance: string;
  claim: string;
  precondition: WorldPredicate;
  falsificationCondition: WorldPredicate;
  verificationProbe: VerificationProbe;
  /** 0..1. Inherited theorems start < 1 and are re-litigated first. */
  confidenceScore: number;
  lastTestedEpoch: number;
  status: TheoremStatus;
}

// ─── MYTHOS: what crosses the threshold ─────────────────────────────────────

export type DefectCategory =
  | 'spatial-tear'
  | 'interaction-race'
  | 'floating-origin'
  | 'collision-leak'
  | 'input-drop'
  | 'perf-hitch'
  | 'other';

export interface DefectRecord {
  id: string;
  epoch: number;
  tick: number;
  category: DefectCategory;
  severity: 'low' | 'medium' | 'high';
  coordinates?: Vec3;
  evidence: string;
  reproHint?: string;
}

/** One 10 Hz telemetry sample, kept in the executor's ring buffer. */
export interface TelemetrySample {
  tick: number;
  t: number;
  position: Vec3;
  velocity: Vec3;
  correctionDistance: number;
  frameMs: number;
}

/** The three artifacts a generation leaves for the next. */
export interface GenerationRecords {
  epoch: number;
  codex: Theorem[];
  census: DefectRecord[];
  chronicle: string;
  summary: {
    ticksLived: number;
    theoremsProven: number;
    theoremsFalsified: number;
    defectsLogged: number;
  };
}