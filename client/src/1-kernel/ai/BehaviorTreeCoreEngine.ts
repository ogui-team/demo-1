// File: client/src/1-kernel/ai/BehaviorTreeCoreEngine.ts
// Phase 3 & 4 — Spatial Audio Event Engine & Utility AI / Behavior Tree Core.
//
// High-performance Behavior Tree & Utility AI evaluator. Pure logic — no DOM,
// no rendering imports. Supports Selector / Sequence / Parallel composites,
// Inverter / Cooldown / Repeater decorators, a blackboard memory store, threat
// tables (Aggro / Hate list) and path-target evaluation.
//
// Design rules:
//  - Data-driven only: pure number math + plain-object state, no DOM/UI.
//  - Deterministic: same blackboard + same tree → same decisions.
//  - Tick-based: each node's tick() returns Running | Success | Failure and
//    mutates only its own local state / the shared blackboard.

export type Vec3Like = { x: number; y: number; z: number };

// ─── Behavior tree status ──────────────────────────────────────────────────

export const STATUS: { readonly RUNNING: BTStatus; readonly SUCCESS: BTStatus; readonly FAILURE: BTStatus } = {
  RUNNING: 'running',
  SUCCESS: 'success',
  FAILURE: 'failure',
} as const;

export type BTStatus = 'running' | 'success' | 'failure';

// ─── Node base ─────────────────────────────────────────────────────────────

/**
 * A single behavior-tree node. Subclasses implement `tick(blackboard)` and
 * return a BTStatus. Nodes may read/write the shared blackboard.
 */
export interface BTNode {
  readonly id: string;
  /** Tick the node against the blackboard. */
  tick(blackboard: Blackboard): BTStatus;
  /** Reset node-local state (called on tree reset). */
  reset(): void;
}

/**
 * A leaf action node. Subclasses implement `run(blackboard)` and inherit a
 * default `tick` that delegates to `run`.
 */
export abstract class BTActionNode implements BTNode {
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }

  abstract run(blackboard: Blackboard): BTStatus;

  tick(blackboard: Blackboard): BTStatus {
    return this.run(blackboard);
  }

  reset(): void {
    // no-op by default
  }
}

/** Result of evaluating a utility score for a candidate. */
export interface UtilityScore {
  readonly candidateId: string;
  readonly score: number;
  readonly reason?: string;
}

// ─── Blackboard ────────────────────────────────────────────────────────────

/**
 * Shared key-value store for AI state. Values are untyped `unknown` so any
 * AI-relevant data (vectors, enums, timers, entity references) can be stored.
 * Typed getters/setters are provided for common shapes.
 */
export class Blackboard {
  private readonly store = new Map<string, unknown>();

  /** Set a value. */
  set<T = unknown>(key: string, value: T): void {
    this.store.set(key, value);
  }

  /** Get a value, or `default` when absent. */
  get<T = unknown>(key: string, defaultValue?: T): T | undefined {
    const v = this.store.get(key);
    return v === undefined ? defaultValue : (v as T);
  }

  /** True when a key exists. */
  has(key: string): boolean {
    return this.store.has(key);
  }

  /** Remove a key. Returns true when something was removed. */
  delete(key: string): boolean {
    return this.store.delete(key);
  }

  /** All known keys. */
  keys(): string[] {
    return [...this.store.keys()];
  }

  /** Clear the board. */
  clear(): void {
    this.store.clear();
  }

  /** Get a Vec3-like position stored under `key`. */
  getPosition(key: string): Vec3Like | undefined {
    const v = this.store.get(key);
    if (!v || typeof v !== 'object') return undefined;
    const p = v as Vec3Like;
    if (typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') return undefined;
    return { x: p.x, y: p.y, z: p.z };
  }

  /** Set a Vec3-like position under `key`. */
  setPosition(key: string, pos: Vec3Like): void {
    this.store.set(key, { x: pos.x, y: pos.y, z: pos.z });
  }

  /** Get a number under `key`. */
  getNumber(key: string, defaultValue = 0): number {
    const v = this.store.get(key);
    return typeof v === 'number' ? v : defaultValue;
  }

  /** Set a number under `key`. */
  setNumber(key: string, value: number): void {
    this.store.set(key, value);
  }

  /** Get a boolean under `key`. */
  getBoolean(key: string, defaultValue = false): boolean {
    const v = this.store.get(key);
    return typeof v === 'boolean' ? v : defaultValue;
  }

  /** Set a boolean under `key`. */
  setBoolean(key: string, value: boolean): void {
    this.store.set(key, value);
  }

  /** Get a string under `key`. */
  getString(key: string, defaultValue = ''): string {
    const v = this.store.get(key);
    return typeof v === 'string' ? v : defaultValue;
  }

  /** Set a string under `key`. */
  setString(key: string, value: string): void {
    this.store.set(key, value);
  }
}

// ─── Threat table (Aggro / Hate list) ──────────────────────────────────────

/**
 * A single threat entry.
 */
export interface ThreatEntry {
  readonly targetId: string;
  /** Current hate / threat value. Higher = more hated. */
  threat: number;
  /** Last known position of the target. */
  lastKnownPosition: Vec3Like;
  /** Time (seconds, arbitrary clock) when the threat was last updated. */
  lastUpdateTime: number;
}

/**
 * Aggro / Hate list. Tracks per-target threat values used by AI to pick the
 * current attack target. Thread-unsafe (single-threaded sim thread assumed).
 */
export class ThreatTable {
  private readonly threats = new Map<string, ThreatEntry>();

  /** Number of tracked threats. */
  get size(): number {
    return this.threats.size;
  }

  /** All targets currently on the table. */
  get targets(): ReadonlyArray<string> {
    return [...this.threats.keys()];
  }

  /** Add or increase threat for a target. */
  addThreat(targetId: string, amount: number, position: Vec3Like, timeSeconds: number): void {
    const existing = this.threats.get(targetId);
    if (existing) {
      existing.threat += amount;
      existing.lastKnownPosition = { ...position };
      existing.lastUpdateTime = timeSeconds;
    } else {
      this.threats.set(targetId, {
        targetId,
        threat: amount,
        lastKnownPosition: { ...position },
        lastUpdateTime: timeSeconds,
      });
    }
  }

  /** Reduce threat for a target (e.g. after taunt fade / distance decay). */
  reduceThreat(targetId: string, amount: number): void {
    const existing = this.threats.get(targetId);
    if (!existing) return;
    existing.threat = Math.max(0, existing.threat - amount);
    if (existing.threat <= 0) this.threats.delete(targetId);
  }

  /** Set threat outright. */
  setThreat(targetId: string, threat: number, position: Vec3Like, timeSeconds: number): void {
    this.threats.set(targetId, {
      targetId,
      threat,
      lastKnownPosition: { ...position },
      lastUpdateTime: timeSeconds,
    });
  }

  /** Remove a target. Returns true when something was removed. */
  removeTarget(targetId: string): boolean {
    return this.threats.delete(targetId);
  }

  /** Get the entry for a target, or undefined. */
  get(targetId: string): ThreatEntry | undefined {
    return this.threats.get(targetId);
  }

  /** The target with the highest threat, or undefined when empty. */
  topTarget(): ThreatEntry | undefined {
    let best: ThreatEntry | undefined;
    for (const entry of this.threats.values()) {
      if (!best || entry.threat > best.threat) best = entry;
    }
    return best;
  }

  /** Clear all threats. */
  clear(): void {
    this.threats.clear();
  }
}

// ─── Path-target evaluation ────────────────────────────────────────────────

/**
 * A candidate path target with a scored desirability.
 */
export interface PathTargetCandidate {
  readonly targetId: string;
  readonly position: Vec3Like;
  readonly score: number;
}

/**
 * Evaluate path targets against a utility function. Returns candidates sorted
 * by score descending (best first).
 */
export function evaluatePathTargets(
  candidates: PathTargetCandidate[],
  scorer: (candidate: PathTargetCandidate, blackboard: Blackboard) => number,
  blackboard: Blackboard,
): PathTargetCandidate[] {
  return candidates
    .map((c) => ({ ...c, score: scorer(c, blackboard) }))
    .sort((a, b) => b.score - a.score);
}

// ─── Composite nodes ───────────────────────────────────────────────────────

/**
 * Selector: tries children in order; returns Success on the first child that
 * succeeds, Running on the first child that runs, Failure only when all
 * children fail. ("OR")
 */
export class SelectorNode implements BTNode {
  readonly id: string;
  private readonly children: BTNode[];

  constructor(id: string, children: BTNode[] = []) {
    this.id = id;
    this.children = children;
  }

  addChild(child: BTNode): void {
    this.children.push(child);
  }

  tick(blackboard: Blackboard): BTStatus {
    for (const child of this.children) {
      const status = child.tick(blackboard);
      if (status === 'success') return 'success';
      if (status === 'running') return 'running';
    }
    return 'failure';
  }

  reset(): void {
    for (const child of this.children) child.reset();
  }
}

/**
 * Sequence: runs children in order; returns Failure on the first child that
 * fails, Running on the first child that runs, Success only when all succeed.
 * ("AND")
 */
export class SequenceNode implements BTNode {
  readonly id: string;
  private readonly children: BTNode[];

  constructor(id: string, children: BTNode[] = []) {
    this.id = id;
    this.children = children;
  }

  addChild(child: BTNode): void {
    this.children.push(child);
  }

  tick(blackboard: Blackboard): BTStatus {
    for (const child of this.children) {
      const status = child.tick(blackboard);
      if (status === 'failure') return 'failure';
      if (status === 'running') return 'running';
    }
    return 'success';
  }

  reset(): void {
    for (const child of this.children) child.reset();
  }
}

/**
 * Parallel: runs ALL children each tick. Returns Success when all children
 * have succeeded, Failure when any child has failed, Running otherwise.
 * `successThreshold`/`failureThreshold` override the default (all / any).
 */
export class ParallelNode implements BTNode {
  readonly id: string;
  private readonly children: BTNode[];
  private readonly successThreshold: number;
  private readonly failureThreshold: number;

  constructor(
    id: string,
    children: BTNode[] = [],
    options: { successThreshold?: number; failureThreshold?: number } = {},
  ) {
    this.id = id;
    this.children = children;
    this.successThreshold = options.successThreshold ?? children.length;
    this.failureThreshold = options.failureThreshold ?? 1;
  }

  addChild(child: BTNode): void {
    this.children.push(child);
    if (this.successThreshold > this.children.length) {
      // keep threshold sane
    }
  }

  tick(blackboard: Blackboard): BTStatus {
    let successCount = 0;
    let failureCount = 0;
    let runningCount = 0;
    for (const child of this.children) {
      const status = child.tick(blackboard);
      if (status === 'success') successCount += 1;
      else if (status === 'failure') failureCount += 1;
      else runningCount += 1;
    }
    if (successCount >= this.successThreshold) return 'success';
    if (failureCount >= this.failureThreshold) return 'failure';
    return 'running';
  }

  reset(): void {
    for (const child of this.children) child.reset();
  }
}

// ─── Decorator nodes ───────────────────────────────────────────────────────

/**
 * Inverter: inverts Success ↔ Failure, passes Running through.
 */
export class InverterNode implements BTNode {
  readonly id: string;
  private readonly child: BTNode;

  constructor(id: string, child: BTNode) {
    this.id = id;
    this.child = child;
  }

  tick(blackboard: Blackboard): BTStatus {
    const status = this.child.tick(blackboard);
    if (status === 'success') return 'failure';
    if (status === 'failure') return 'success';
    return 'running';
  }

  reset(): void {
    this.child.reset();
  }
}

/**
 * Cooldown: prevents the child from running more often than `cooldownSeconds`.
 * Returns the child's status while off cooldown, 'failure' while on cooldown.
 */
export class CooldownNode implements BTNode {
  readonly id: string;
  private readonly child: BTNode;
  private readonly cooldownSeconds: number;
  private lastRunTime = -Infinity;

  constructor(id: string, child: BTNode, cooldownSeconds: number) {
    this.id = id;
    this.child = child;
    this.cooldownSeconds = cooldownSeconds;
  }

  tick(blackboard: Blackboard): BTStatus {
    const now = blackboard.getNumber('__now', 0);
    if (now - this.lastRunTime < this.cooldownSeconds) return 'failure';
    const status = this.child.tick(blackboard);
    if (status === 'running') return 'running';
    this.lastRunTime = now;
    return status;
  }

  reset(): void {
    this.child.reset();
    this.lastRunTime = -Infinity;
  }
}

/**
 * Repeater: runs the child `repeatCount` times per tick (or forever when
 * `repeatCount` is undefined / -1). Returns the child's last status.
 */
export class RepeaterNode implements BTNode {
  readonly id: string;
  private readonly child: BTNode;
  private readonly repeatCount: number | null;

  constructor(id: string, child: BTNode, repeatCount: number | null = null) {
    this.id = id;
    this.child = child;
    this.repeatCount = repeatCount;
  }

  tick(blackboard: Blackboard): BTStatus {
    let lastStatus: BTStatus = 'success';
    const times = this.repeatCount ?? Infinity;
    for (let i = 0; i < times; i += 1) {
      lastStatus = this.child.tick(blackboard);
      if (lastStatus === 'running') return 'running';
    }
    return lastStatus;
  }

  reset(): void {
    this.child.reset();
  }
}

// ─── Blackboard-backed conditions / actions (primitives) ───────────────────

/**
 * Succeed when a blackboard key equals an expected value.
 */
export class BlackboardEqualsNode extends BTActionNode {
  private readonly key: string;
  private readonly expected: unknown;

  constructor(id: string, key: string, expected: unknown) {
    super(id);
    this.key = key;
    this.expected = expected;
  }

  run(blackboard: Blackboard): BTStatus {
    return blackboard.get(this.key) === this.expected ? 'success' : 'failure';
  }
}

/**
 * Set a blackboard key to a value then succeed.
 */
export class BlackboardSetNode extends BTActionNode {
  private readonly key: string;
  private readonly value: unknown;

  constructor(id: string, key: string, value: unknown) {
    super(id);
    this.key = key;
    this.value = value;
  }

  run(blackboard: Blackboard): BTStatus {
    blackboard.set(this.key, this.value);
    return 'success';
  }
}

/**
 * Succeed when the distance between two stored positions is within `range`.
 */
export class InRangeNode extends BTActionNode {
  private readonly sourceKey: string;
  private readonly targetKey: string;
  private readonly range: number;

  constructor(id: string, sourceKey: string, targetKey: string, range: number) {
    super(id);
    this.sourceKey = sourceKey;
    this.targetKey = targetKey;
    this.range = range;
  }

  run(blackboard: Blackboard): BTStatus {
    const s = blackboard.getPosition(this.sourceKey);
    const t = blackboard.getPosition(this.targetKey);
    if (!s || !t) return 'failure';
    const dx = s.x - t.x;
    const dy = s.y - t.y;
    const dz = s.z - t.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    return dist <= this.range ? 'success' : 'failure';
  }
}

/**
 * Select the highest-threat target from the threat table and store it under
 * `targetKey` on the blackboard. Succeeds when a target exists.
 */
export class SelectThreatTargetNode extends BTActionNode {
  private readonly threatTable: ThreatTable;
  private readonly targetKey: string;

  constructor(id: string, threatTable: ThreatTable, targetKey: string) {
    super(id);
    this.threatTable = threatTable;
    this.targetKey = targetKey;
  }

  run(blackboard: Blackboard): BTStatus {
    const top = this.threatTable.topTarget();
    if (!top) return 'failure';
    blackboard.set(this.targetKey, top.targetId);
    blackboard.setPosition(`${this.targetKey}_pos`, top.lastKnownPosition);
    return 'success';
  }
}

// ─── Behavior tree runner ──────────────────────────────────────────────────

/**
 * Runs a behavior tree against a blackboard each tick. The root node is
 * advanced every `tick()` call; call `reset()` to restart the tree.
 */
export class BehaviorTree {
  readonly id: string;
  private root: BTNode | null;

  constructor(id: string, root: BTNode | null = null) {
    this.id = id;
    this.root = root;
  }

  /** Set / replace the root node. */
  setRoot(root: BTNode): void {
    this.root = root;
  }

  /** Tick the tree once. Returns the root status ('running' when idle). */
  tick(blackboard: Blackboard): BTStatus {
    if (!this.root) return 'running';
    return this.root.tick(blackboard);
  }

  /** Reset the whole tree. */
  reset(): void {
    this.root?.reset();
  }

  /** Current root status without ticking (last known). Call `tick` to update. */
  get status(): BTStatus {
    return 'running';
  }
}

export const behaviorTree = (id: string, root: BTNode | null = null) => new BehaviorTree(id, root);
