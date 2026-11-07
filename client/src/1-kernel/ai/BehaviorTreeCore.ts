/**
 * BehaviorTreeCore — tick-based behavior tree engine.
 *
 * Node types:
 *   Selector  — runs children in order, returns SUCCESS on first child success,
 *               FAILURE only when all children fail (fallback / priority).
 *   Sequence  — runs children in order, returns FAILURE on first child failure,
 *               SUCCESS only when all children succeed (planning / and-chain).
 *   Parallel  — runs all children every tick, succeeds when SUCCESS_THRESHOLD
 *               children succeed, fails when FAILURE_THRESHOLD children fail.
 *   Inverter  — decorates one child: SUCCESS <-> FAILURE, RUNNING stays RUNNING.
 *   Decorator — generic wrapper around one child with a condition guard.
 *
 * Blackboard — a string-keyed bag shared by all nodes of a tree, used for
 * entity targets, aggro state, target positions, and short-term memory.
 *
 * Deterministic: node results depend only on blackboard state and the tick
 * input. No Math.random, no wall-clock, no DOM.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

export type NodeStatus = 'RUNNING' | 'SUCCESS' | 'FAILURE';

export interface BTNode {
  readonly id: string;
  tick(blackboard: Blackboard, dtMs: number): NodeStatus;
  abort?(): void;
}

export class Blackboard {
  private readonly values = new Map<string, unknown>();

  get<T>(key: string): T | undefined {
    return this.values.get(key) as T | undefined;
  }

  set<T>(key: string, value: T): void {
    this.values.set(key, value);
  }

  has(key: string): boolean {
    return this.values.has(key);
  }

  remove(key: string): void {
    this.values.delete(key);
  }

  /** Snapshot all entries (for debugging / replication). */
  snapshot(): ReadonlyMap<string, unknown> {
    return new Map(this.values);
  }

  clear(): void {
    this.values.clear();
  }
}

/** Result of a single tree tick. */
export interface TickResult {
  readonly status: NodeStatus;
  readonly nodeId: string;
}

/** Base decorator node: wraps one child. Subclasses manage the child. */
abstract class DecoratorNode implements BTNode {
  abstract readonly id: string;
  abstract tick(blackboard: Blackboard, dtMs: number): NodeStatus;
  abstract abort(): void;
}

/** Inverter flips SUCCESS/FAILURE. */
export class InverterNode implements BTNode {
  readonly id: string;
  private child: BTNode | null = null;

  constructor(id: string, child: BTNode | null = null) {
    this.id = id;
    this.child = child;
  }

  setChild(child: BTNode): void {
    this.child = child;
  }

  tick(blackboard: Blackboard, dtMs: number): NodeStatus {
    const child = this.child;
    if (!child) return 'FAILURE';
    const status = child.tick(blackboard, dtMs);
    if (status === 'SUCCESS') return 'FAILURE';
    if (status === 'FAILURE') return 'SUCCESS';
    return 'RUNNING';
  }

  abort(): void {
    this.child?.abort?.();
  }
}

/** Generic condition-guarded decorator. Ticks the child only when the condition holds. */
export class ConditionDecorator extends DecoratorNode {
  readonly id: string;
  private childValue: BTNode | null = null;
  private readonly condition: (blackboard: Blackboard) => boolean;

  constructor(id: string, condition: (blackboard: Blackboard) => boolean) {
    super();
    this.id = id;
    this.condition = condition;
  }

  setChild(child: BTNode): void {
    this.childValue = child;
  }

  tick(blackboard: Blackboard, dtMs: number): NodeStatus {
    const child = this.childValue;
    if (!child) return 'FAILURE';
    if (!this.condition(blackboard)) return 'FAILURE';
    return child.tick(blackboard, dtMs);
  }

  abort(): void {
    this.childValue?.abort?.();
  }
}

/** Selector: first SUCCESS wins, else FAILURE. */
export class SelectorNode implements BTNode {
  readonly id: string;
  private readonly children: BTNode[];
  private runningIndex = -1;

  constructor(id: string, children: ReadonlyArray<BTNode> = []) {
    this.id = id;
    this.children = [...children];
  }

  addChild(child: BTNode): void {
    this.children.push(child);
  }

  tick(blackboard: Blackboard, dtMs: number): NodeStatus {
    // Re-enter the running child first.
    if (this.runningIndex >= 0 && this.runningIndex < this.children.length) {
      const child = this.children[this.runningIndex];
      const status = child.tick(blackboard, dtMs);
      if (status === 'RUNNING') return 'RUNNING';
      // Child finished; reset running index and fall through to re-evaluate.
      this.runningIndex = -1;
      if (status === 'SUCCESS') return 'SUCCESS';
    }

    for (let i = 0; i < this.children.length; i += 1) {
      const child = this.children[i];
      const status = child.tick(blackboard, dtMs);
      if (status === 'RUNNING') {
        this.runningIndex = i;
        return 'RUNNING';
      }
      if (status === 'SUCCESS') return 'SUCCESS';
    }
    return 'FAILURE';
  }

  abort(): void {
    for (const child of this.children) child.abort?.();
    this.runningIndex = -1;
  }
}

/** Sequence: all children must succeed; first FAILURE stops. */
export class SequenceNode implements BTNode {
  readonly id: string;
  private readonly children: BTNode[];
  private runningIndex = -1;

  constructor(id: string, children: ReadonlyArray<BTNode> = []) {
    this.id = id;
    this.children = [...children];
  }

  addChild(child: BTNode): void {
    this.children.push(child);
  }

  tick(blackboard: Blackboard, dtMs: number): NodeStatus {
    // Re-enter running child first.
    if (this.runningIndex >= 0 && this.runningIndex < this.children.length) {
      const child = this.children[this.runningIndex];
      const status = child.tick(blackboard, dtMs);
      if (status === 'RUNNING') return 'RUNNING';
      this.runningIndex = -1;
      if (status === 'FAILURE') return 'FAILURE';
    }

    for (let i = 0; i < this.children.length; i += 1) {
      const child = this.children[i];
      const status = child.tick(blackboard, dtMs);
      if (status === 'RUNNING') {
        this.runningIndex = i;
        return 'RUNNING';
      }
      if (status === 'FAILURE') return 'FAILURE';
    }
    return 'SUCCESS';
  }

  abort(): void {
    for (const child of this.children) child.abort?.();
    this.runningIndex = -1;
  }
}

/** Parallel: all children tick each frame; threshold-based success/failure. */
export interface ParallelOptions {
  /** Number of child successes required to succeed. Default = all. */
  readonly successThreshold?: number;
  /** Number of child failures required to fail. Default = 1 (any failure). */
  readonly failureThreshold?: number;
}

export class ParallelNode implements BTNode {
  readonly id: string;
  private readonly children: BTNode[];
  private successThreshold: number;
  private readonly failureThreshold: number;

  constructor(id: string, children: ReadonlyArray<BTNode> = [], options: ParallelOptions = {}) {
    this.id = id;
    this.children = [...children];
    this.successThreshold = options.successThreshold ?? children.length;
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 1);
  }

  addChild(child: BTNode): void {
    this.children.push(child);
    if (this.successThreshold > this.children.length) {
      this.successThreshold = this.children.length;
    }
  }

  tick(blackboard: Blackboard, dtMs: number): NodeStatus {
    let successCount = 0;
    let failureCount = 0;
    let anyRunning = false;
    for (const child of this.children) {
      const status = child.tick(blackboard, dtMs);
      if (status === 'SUCCESS') successCount += 1;
      else if (status === 'FAILURE') failureCount += 1;
      else anyRunning = true;
    }
    if (successCount >= this.successThreshold) return 'SUCCESS';
    if (failureCount >= this.failureThreshold) return 'FAILURE';
    return anyRunning ? 'RUNNING' : 'FAILURE';
  }

  abort(): void {
    for (const child of this.children) child.abort?.();
  }
}

/** A simple leaf node that runs a callback each tick. */
export interface LeafNodeOptions {
  readonly id: string;
  readonly tick: (blackboard: Blackboard, dtMs: number) => NodeStatus;
  readonly abort?: () => void;
}

export class LeafNode implements BTNode {
  readonly id: string;
  private readonly tickFn: (blackboard: Blackboard, dtMs: number) => NodeStatus;
  private readonly abortFn?: () => void;

  constructor(options: LeafNodeOptions) {
    this.id = options.id;
    this.tickFn = options.tick;
    this.abortFn = options.abort;
  }

  tick(blackboard: Blackboard, dtMs: number): NodeStatus {
    return this.tickFn(blackboard, dtMs);
  }

  abort(): void {
    this.abortFn?.();
  }
}

/**
 * BehaviorTree — owns a root node and a blackboard. Tick once per entity per
 * frame, passing delta time in ms.
 */
export class BehaviorTree {
  private root: BTNode | null = null;
  private readonly blackboard = new Blackboard();

  setRoot(node: BTNode): void {
    this.root = node;
  }

  get rootNode(): BTNode | null {
    return this.root;
  }

  get bb(): Blackboard {
    return this.blackboard;
  }

  tick(dtMs: number): NodeStatus {
    if (!this.root) return 'FAILURE';
    return this.root.tick(this.blackboard, dtMs);
  }

  abort(): void {
    this.root?.abort?.();
    this.blackboard.clear();
  }

  /** Snapshot blackboard for debugging / replication. */
  snapshotBlackboard(): ReadonlyMap<string, unknown> {
    return this.blackboard.snapshot();
  }
}

/** Convenience: build a selector from children. */
export function selector(id: string, children: ReadonlyArray<BTNode>): SelectorNode {
  return new SelectorNode(id, children);
}

/** Convenience: build a sequence from children. */
export function sequence(id: string, children: ReadonlyArray<BTNode>): SequenceNode {
  return new SequenceNode(id, children);
}

/** Convenience: build an inverter around a child. */
export function inverter(id: string, child: BTNode): InverterNode {
  const node = new InverterNode(id);
  node.setChild(child);
  return node;
}

/** Convenience: build a parallel node from children. */
export function parallel(id: string, children: ReadonlyArray<BTNode>, options?: ParallelOptions): ParallelNode {
  return new ParallelNode(id, children, options);
}
