/**
 * THE ANIMATION STATE MACHINE: a state → clip map with a transition table.
 *
 * ── WHAT IT IS FOR ────────────────────────────────────────────────────────────
 *
 * The AI behaviour layer writes `animation.state` — `'idle'`, `'chase'`, `'attack'`,
 * whatever the behaviour state machine calls it. (The historical writer,
 * `AIBehaviorSystem`, was deleted 2026-12-14: it was never constructed, so
 * nothing writes this state today. The mapping below is the contract a revived
 * writer must honour — delete this note when one lands.) Something has to turn that
 * string into a clip, and something has to decide whether a change of state is
 * ALLOWED. This module is that something, and it is the only place that maps a
 * state name to a clip: a second reader of that mapping is a second owner of
 * it, and the second owner is where the next drift starts.
 *
 * ── THE TRANSITION TABLE IS NOT DECORATIVE ───────────────────────────────────
 *
 * A state machine that accepts every transition is not a state machine; it is a
 * variable that changes. The table below says which states may follow which,
 * and `transitionTo` REFUSES a transition that is not in the table. A refusal
 * is observable — the caller is told the transition did not happen and the
 * current state is unchanged — rather than silently reinterpreting the
 * request.
 *
 * ── UNKNOWN STATES STAY UNKNOWN ──────────────────────────────────────────────
 *
 * `resolve` returns `null` for a state that is not in the table. It does not
 * fall back to a default state: a fallback would file every typo and every
 * stale state name under one clip, and the mistake would be invisible. The
 * caller counts the unknown state and keeps the current clip.
 */

export interface AnimationTransitionOptions {
  /**
   * How long the cross-fade into the target state takes, in seconds.
   *
   * Overrides the target state's own `blendTime` when present.
   */
  blendTime?: number;
}

export interface AnimationStateDefinition {
  /** The NAME of the clip this state plays. */
  clip: string;

  /** Whether the clip loops in this state. */
  loop?: boolean;

  /** The playback rate in this state. */
  speed?: number;

  /** The cross-fade duration into this state, in seconds. */
  blendTime?: number;

  /**
   * The transition table: the states this one may move to, keyed by the
   * TARGET state name.
   *
   * Absent means "this state is terminal" — no transition out of it is
   * allowed. An empty object means the same thing, so the two are not
   * distinguished.
   */
  transitions?: Record<string, AnimationTransitionOptions>;
}

export type AnimationStateTable = Record<string, AnimationStateDefinition>;

export class AnimationStateMachine {
  private readonly states: AnimationStateTable;
  private readonly initialState: string | null;
  private current: string | null;

  /**
   * @param states The state table.
   * @param initialState The state to start in. When omitted, the first state
   *   in the table is used; when the table is empty there is no state at all,
   *   which is not an error — it means "this entity has no state machine".
   */
  constructor(states: AnimationStateTable = {}, initialState?: string) {
    this.states = states;
    const first = Object.keys(states)[0];
    this.initialState = initialState ?? first ?? null;
    this.current = this.initialState !== null && states[this.initialState] ? this.initialState : null;
  }

  /** The current state, or null when there is none. */
  get state(): string | null {
    return this.current;
  }

  /** The definition of the current state, or null. */
  get definition(): AnimationStateDefinition | null {
    return this.current ? this.states[this.current] ?? null : null;
  }

  /** The state names in the table. */
  get stateNames(): string[] {
    return Object.keys(this.states);
  }

  /** True when the state machine has a state to play. */
  get hasState(): boolean {
    return this.current !== null;
  }

  /** The definition for a state name, or null when it is not in the table. */
  resolve(stateName: string | null | undefined): AnimationStateDefinition | null {
    if (!stateName) return null;
    return this.states[stateName] ?? null;
  }

  /** The clip a state plays, or null when the state is unknown. */
  clipFor(stateName: string | null | undefined): string | null {
    return this.resolve(stateName)?.clip ?? null;
  }

  /**
   * Whether a transition to `target` is allowed from the current state.
   *
   * A transition to the CURRENT state is always allowed: it is not a
   * transition, and refusing it would make "the state did not change" an
   * error.
   */
  canTransitionTo(target: string): boolean {
    if (!target) return false;
    if (this.current === null) return this.states[target] !== undefined;
    if (this.current === target) return true;
    const definition = this.states[this.current];
    if (!definition) return false;
    const transitions = definition.transitions;
    if (!transitions) return false;
    return Object.prototype.hasOwnProperty.call(transitions, target);
  }

  /**
   * Moves to `target` if the transition table allows it.
   *
   * Returns the new state, or `null` when the transition was REFUSED — the
   * current state is then unchanged, and the caller is expected to count the
   * refusal rather than to pretend the state moved.
   */
  transitionTo(target: string): string | null {
    if (!this.canTransitionTo(target)) return null;
    if (!this.states[target]) return null;
    this.current = target;
    return target;
  }

  /**
   * The blend time for a transition into `target`, in seconds.
   *
   * The transition's own `blendTime` wins over the target state's, and the
   * target state's wins over the caller's fallback. `null` when the target is
   * unknown.
   */
  blendTimeFor(target: string, fallback: number): number | null {
    const definition = this.states[target];
    if (!definition) return null;
    const transition = this.current ? this.states[this.current]?.transitions?.[target] : undefined;
    if (transition?.blendTime !== undefined) return transition.blendTime;
    if (definition.blendTime !== undefined) return definition.blendTime;
    return fallback;
  }

  /** Resets to the initial state. */
  reset(): void {
    this.current = this.initialState;
  }
}
