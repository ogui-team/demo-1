/**
 * StateTreeTCA — Trigger-Condition-Action state machine engine.
 *
 * A lightweight, modular rule-evaluation layer for abilities, status effects,
 * and character states. Each state in the tree owns a set of TCA rules:
 *
 *   TRIGGER   — the event that wakes the rule (e.g. 'onHit', 'onTick', 'onCast')
 *   CONDITION — a pure predicate over the execution context
 *   ACTION    — the effect that runs when the condition passes
 *
 * Rules are evaluated in priority order. A rule may optionally carry a
 * `transitionTo` target, in which case firing it also drives the state tree
 * to a new node (running onExit/onEnter hooks). Global rules apply in every
 * state; node-local rules apply only while that node is active.
 *
 * Deterministic by construction: given the same trigger sequence and context
 * values, the same actions fire in the same order. No Math.random, no
 * wall-clock, no DOM.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import { EventBus, type Listener } from '@engine/0-foundation/public-api';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export interface TCAContext {
  /** Entity the rule is evaluating for. */
  readonly entityId: string;
  /** Free-form data carried through rule evaluation (stats, targets, …). */
  readonly data: Record<string, unknown>;
  /** Monotonic tick counter supplied by the caller each frame/tick. */
  readonly tick: number;
}

export interface TCARule<TContext extends TCAContext = TCAContext> {
  /** Stable rule id, used for teardown and debugging. */
  readonly id: string;
  /** Event name that wakes this rule. */
  readonly trigger: string;
  /** Priority — higher evaluates first. Default 0. */
  readonly priority?: number;
  /** Fire at most once per activation of its owning state. */
  readonly once?: boolean;
  /** When present, firing this rule transitions the tree to this node id. */
  readonly transitionTo?: string;
  /** Guard evaluated before the action runs. */
  readonly condition: (ctx: TContext) => boolean;
  /** The effect, runs only when condition returns true. */
  readonly action: (ctx: TContext) => void;
}

export interface StateTreeNode<TContext extends TCAContext = TCAContext> {
  readonly id: string;
  /** Rules local to this node (evaluated in addition to global rules). */
  readonly rules: TCARule<TContext>[];
  /** trigger -> target node id transitions. */
  readonly transitions: ReadonlyMap<string, string>;
  /** Runs when the tree enters this node. */
  readonly onEnter?: (ctx: TContext) => void;
  /** Runs when the tree leaves this node. */
  readonly onExit?: (ctx: TContext) => void;
}

export interface StateTreeOptions<TContext extends TCAContext = TCAContext> {
  /** Starting node id. */
  readonly initialNode: string;
  /** Whether unknown triggers are silently ignored (default true). */
  readonly tolerant?: boolean;
}

interface ActiveRule<TContext extends TCAContext> {
  rule: TCARule<TContext>;
  fired: boolean; // for `once` rules
}

/**
 * Trigger-Condition-Action state machine.
 *
 *   const tree = new StateTreeTCA({ initialNode: 'idle' });
 *   tree.registerNode({ id: 'idle', rules: [ ... ] });
 *   tree.registerNode({ id: 'stunned', rules: [ ... ], transitions: new Map([['recover', 'idle']]) });
 *   tree.enter('stunned', ctx);
 *   tree.fire('onDamage', ctx);   // evaluates idle/stunned rules for 'onDamage'
 */
export class StateTreeTCA<TContext extends TCAContext = TCAContext> {
  private readonly nodes = new Map<string, StateTreeNode<TContext>>();
  private readonly globalRules = new Array<ActiveRule<TContext>>();
  private readonly ruleSubscriptions = new Map<string, Listener<unknown>>();

  private current: StateTreeNode<TContext> | null = null;
  private activeRules = new Array<ActiveRule<TContext>>();
  private readonly tolerant: boolean;

  constructor(options: StateTreeOptions<TContext>) {
    this.tolerant = options.tolerant ?? true;
  }

  /** Register a node in the tree. Re-registering overwrites the previous node. */
  registerNode(node: StateTreeNode<TContext>): void {
    this.nodes.set(node.id, node);
  }

  /**
   * Register a rule active in every state. Global rules are evaluated after
   * node-local rules, at the same priority ordering.
   */
  addGlobalRule(rule: TCARule<TContext>): void {
    this.globalRules.push({ rule, fired: false });
    this.globalRules.sort((a, b) => (b.rule.priority ?? 0) - (a.rule.priority ?? 0));
  }

  /** Remove a global rule by id. */
  removeGlobalRule(ruleId: string): void {
    const idx = this.globalRules.findIndex((r) => r.rule.id === ruleId);
    if (idx >= 0) this.globalRules.splice(idx, 1);
  }

  /** Enter a node, running its onExit/onEnter hooks and resetting `once` rule state. */
  enter(nodeId: string, ctx: TContext): void {
    const target = this.nodes.get(nodeId);
    if (!target) {
      if (this.tolerant) return;
      throw new Error(`StateTreeTCA: unknown node '${nodeId}'`);
    }

    if (this.current && this.current.onExit) {
      this.current.onExit(ctx);
    }
    this.current = target;
    this.activeRules = [...target.rules]
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
      .map((rule) => ({ rule, fired: false }));

    if (target.onEnter) {
      target.onEnter(ctx);
    }
  }

  /** The currently active node id, or null if the tree hasn't been entered. */
  get currentNode(): string | null {
    return this.current?.id ?? null;
  }

  /** True if the given trigger has at least one evaluable rule right now. */
  canFire(trigger: string, ctx: TContext): boolean {
    const candidates = this.candidateRules(trigger);
    return candidates.some((r) => r.rule.condition(ctx));
  }

  /**
   * Fire a trigger: evaluate all rules matching `trigger` whose conditions
   * pass, run their actions in priority order, and transition if a rule (or
   * the node's transition table) names a target.
   *
   * Returns true if any rule fired.
   */
  fire(trigger: string, ctx: TContext): boolean {
    if (!this.current) {
      if (this.tolerant) return false;
      throw new Error('StateTreeTCA: tree has not been entered');
    }

    const candidates = this.candidateRules(trigger);
    let firedAny = false;
    let transitionTarget: string | null = null;

    for (const active of candidates) {
      if (active.fired && active.rule.once) continue;
      try {
        if (!active.rule.condition(ctx)) continue;
      } catch (error) {
        getEngineLogger().error('StateTreeTCA', `condition threw for rule '${active.rule.id}':`, error);
        continue;
      }
      active.fired = true;
      firedAny = true;
      try {
        active.rule.action(ctx);
      } catch (error) {
        getEngineLogger().error('StateTreeTCA', `action threw for rule '${active.rule.id}':`, error);
      }
      if (active.rule.transitionTo && transitionTarget === null) {
        transitionTarget = active.rule.transitionTo;
      }
    }

    // Declarative transition table on the current node takes precedence if no
    // rule already claimed a transition.
    if (transitionTarget === null && this.current.transitions.has(trigger)) {
      transitionTarget = this.current.transitions.get(trigger) ?? null;
    }

    if (transitionTarget) {
      this.enter(transitionTarget, ctx);
    }

    return firedAny;
  }

  /** Evaluate conditions for every rule matching `trigger` without running actions. */
  evaluate(trigger: string, ctx: TContext): boolean {
    return this.candidateRules(trigger).some((r) => r.rule.condition(ctx));
  }

  /** Number of live nodes. */
  get nodeCount(): number {
    return this.nodes.size;
  }

  /** Teardown — clear all nodes and rules. */
  destroy(): void {
    this.nodes.clear();
    this.globalRules.length = 0;
    this.activeRules.length = 0;
    this.current = null;
  }

  // ─── Internal ────────────────────────────────────────────────────────────

  private candidateRules(trigger: string): ActiveRule<TContext>[] {
    const nodeRules = this.current ? this.activeRules : [];
    return [...nodeRules, ...this.globalRules].filter((r) => r.rule.trigger === trigger);
  }
}

/** Build a `TCAContext` from primitive inputs. */
export function makeTCAContext(
  entityId: string,
  data: Record<string, unknown> = {},
  tick = 0,
): TCAContext {
  return { entityId, data, tick };
}
