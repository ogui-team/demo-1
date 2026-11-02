/**
 * 2-systems/gameplay/systems/ai/ScriptedOpponent.ts
 * Scripted opponent with an authored patrol — not an inline sine.
 *
 * Used by: Manchester (q4_manchester) — goalie is a scripted opponent.
 */

export interface ScriptedOpponentConfig {
  /** Patrol points in world space. */
  patrolPoints: { x: number; y: number; z: number }[];
  /** Patrol speed, in m/s. */
  speed: number;
  /** Whether to loop the patrol. */
  loop: boolean;
}

export const DEFAULT_SCRIPTED_OPPONENT_CONFIG: ScriptedOpponentConfig = {
  patrolPoints: [],
  speed: 2.0,
  loop: true,
};

export interface ScriptedOpponentState {
  /** Current position. */
  position: { x: number; y: number; z: number };
  /** Current patrol point index. */
  currentPoint: number;
  /** Whether the patrol is complete (non-loop only). */
  complete: boolean;
}

export class ScriptedOpponent {
  private readonly config: Required<ScriptedOpponentConfig>;
  private state: ScriptedOpponentState;
  private progress: number;

  constructor(config: ScriptedOpponentConfig = DEFAULT_SCRIPTED_OPPONENT_CONFIG) {
    this.config = { ...DEFAULT_SCRIPTED_OPPONENT_CONFIG, ...config };
    this.state = {
      position: config.patrolPoints[0] ?? { x: 0, y: 0, z: 0 },
      currentPoint: 0,
      complete: false,
    };
    this.progress = 0;
  }

  /** Advance one fixed dt step. Returns the new position. */
  step(dt: number): { x: number; y: number; z: number } {
    if (this.config.patrolPoints.length === 0) return this.state.position;
    if (this.state.complete && !this.config.loop) return this.state.position;

    const pp = this.config.patrolPoints;
    const from = pp[this.state.currentPoint];
    const toIndex = (this.state.currentPoint + 1) % pp.length;
    const to = pp[toIndex];

    const dist = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    const step = this.config.speed * dt;

    this.progress += step / Math.max(dist, 0.001);

    if (this.progress >= 1) {
      this.progress = 0;
      this.state.currentPoint = toIndex;
      this.state.position = { ...to };
      if (toIndex === 0 && !this.config.loop) {
        this.state.complete = true;
      }
    } else {
      const t = this.progress;
      this.state.position = {
        x: from.x + (to.x - from.x) * t,
        y: from.y + (to.y - from.y) * t,
        z: from.z + (to.z - from.z) * t,
      };
    }

    return { ...this.state.position };
  }

  getState(): ScriptedOpponentState {
    return { ...this.state };
  }

  reset(): void {
    this.state = {
      position: this.config.patrolPoints[0] ?? { x: 0, y: 0, z: 0 },
      currentPoint: 0,
      complete: false,
    };
    this.progress = 0;
  }
}
