/**
 * 2-systems/gameplay/systems/state/RunState.ts
 * Explicit run state machine — run ends through state transitions, not frozen tick.
 *
 * Used by: Sharks (q2_sharks) — ends the run through an explicit state machine.
 */

export type RunStateId = 'playing' | 'gameOver' | 'paused';

export interface RunStateConfig {
  /** Initial state. */
  initial: RunStateId;
}

export const DEFAULT_RUN_STATE_CONFIG: RunStateConfig = {
  initial: 'playing',
};

export interface RunStateTransition {
  from: RunStateId;
  to: RunStateId;
  /** Optional guard — if provided, the transition only happens when guard() returns true. */
  guard?: () => boolean;
}

export class RunState {
  private readonly config: Required<RunStateConfig>;
  private current: RunStateId;
  private readonly transitions: Map<string, RunStateTransition> = new Map();

  constructor(config: RunStateConfig = DEFAULT_RUN_STATE_CONFIG) {
    this.config = { ...DEFAULT_RUN_STATE_CONFIG, ...config };
    this.current = config.initial;
  }

  /** Register a transition. */
  addTransition(transition: RunStateTransition): void {
    const key = `${transition.from}->${transition.to}`;
    this.transitions.set(key, transition);
  }

  /** Attempt to transition to a new state. Returns true if the transition happened. */
  transitionTo(next: RunStateId): boolean {
    const key = `${this.current}->${next}`;
    const transition = this.transitions.get(key);
    if (!transition) return false;
    if (transition.guard && !transition.guard()) return false;
    this.current = next;
    return true;
  }

  /** Get the current state. */
  getState(): RunStateId {
    return this.current;
  }

  /** Check if currently in a state. */
  is(state: RunStateId): boolean {
    return this.current === state;
  }

  /** Check if the run is over. */
  isGameOver(): boolean {
    return this.current === 'gameOver';
  }

  /** Check if the run is playing. */
  isPlaying(): boolean {
    return this.current === 'playing';
  }

  reset(): void {
    this.current = this.config.initial;
  }
}
