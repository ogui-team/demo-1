/**
 * 2-systems/gameplay/systems/interaction/SmashTrigger.ts
 * Timed trigger on a falling object — smashing requires timing.
 *
 * Used by: City of Doom (q4_city_of_doom) — smashing debris is a timed trigger.
 */

export interface SmashTriggerConfig {
  /** Time window during which a smash is valid, in seconds. */
  window: number;
}

export const DEFAULT_SMASH_TRIGGER_CONFIG: SmashTriggerConfig = {
  window: 0.3,
};

export type SmashResult = 'tooEarly' | 'smashed' | 'tooLate';

export interface SmashTriggerState {
  /** Time when the object became smashable. */
  smashableTime: number;
  /** Whether the object is currently smashable. */
  active: boolean;
}

export class SmashTrigger {
  private readonly config: Required<SmashTriggerConfig>;
  private state: SmashTriggerState = { smashableTime: 0, active: false };

  constructor(config: SmashTriggerConfig = DEFAULT_SMASH_TRIGGER_CONFIG) {
    this.config = { ...DEFAULT_SMASH_TRIGGER_CONFIG, ...config };
  }

  /** Mark the object as smashable starting at the given time. */
  setSmashable(smashableTime: number): void {
    this.state = { smashableTime, active: true };
  }

  /** End the smashable window. */
  end(): void {
    this.state.active = false;
  }

  /**
   * Evaluate a smash attempt at the given time.
   * @param attemptTime Current time in seconds.
   */
  evaluate(attemptTime: number): SmashResult {
    if (!this.state.active) return 'tooLate';

    const offset = attemptTime - this.state.smashableTime;
    if (offset < 0) return 'tooEarly';
    if (offset > this.config.window) return 'tooLate';
    return 'smashed';
  }

  getState(): SmashTriggerState {
    return { ...this.state };
  }

  reset(): void {
    this.state = { smashableTime: 0, active: false };
  }
}
