/**
 * 2-systems/gameplay/systems/motion/ScriptedPath.ts
 * Scripted path motion — an authored patrol with deterministic phases.
 *
 * Used by: Manchester (q4_manchester) — goalie is a scripted opponent.
 *
 * Moves along a path defined by waypoints with per-segment durations and
 * optional easing. The path is fully scripted — no randomness.
 */

export interface ScriptedWaypoint {
  x: number;
  y: number;
  z: number;
  /** Time to reach this waypoint from the previous one, in seconds. */
  duration: number;
  /** Ease function name: 'linear' | 'easeInOut' | 'easeIn' | 'easeOut'. */
  ease: 'linear' | 'easeInOut' | 'easeIn' | 'easeOut';
}

export interface ScriptedPathConfig {
  waypoints: ScriptedWaypoint[];
  /** Whether to loop the path. */
  loop: boolean;
}

export const DEFAULT_SCRIPTED_PATH_CONFIG: ScriptedPathConfig = {
  waypoints: [],
  loop: true,
};

export interface ScriptedPathState {
  /** Current position along the path. */
  position: { x: number; y: number; z: number };
  /** Current waypoint index. */
  currentWaypoint: number;
  /** Progress within the current segment [0,1]. */
  segmentProgress: number;
  /** Whether the path is complete (non-loop only). */
  complete: boolean;
}

export class ScriptedPath {
  private readonly config: Required<ScriptedPathConfig>;
  private state: ScriptedPathState;
  private timeInSegment: number;

  constructor(config: ScriptedPathConfig = DEFAULT_SCRIPTED_PATH_CONFIG) {
    this.config = { ...DEFAULT_SCRIPTED_PATH_CONFIG, ...config };
    this.state = {
      position: config.waypoints[0] ?? { x: 0, y: 0, z: 0 },
      currentWaypoint: 0,
      segmentProgress: 0,
      complete: false,
    };
    this.timeInSegment = 0;
  }

  /** Ease functions. */
  private ease(t: number, type: string): number {
    if (type === 'linear') return t;
    if (type === 'easeIn') return t * t;
    if (type === 'easeOut') return 1 - (1 - t) * (1 - t);
    if (type === 'easeInOut') return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    return t;
  }

  /** Advance one fixed dt step. Returns true if a waypoint was reached. */
  step(dt: number): boolean {
    if (this.config.waypoints.length === 0) return false;
    if (this.state.complete && !this.config.loop) return false;

    const wpCount = this.config.waypoints.length;
    const from = this.config.waypoints[this.state.currentWaypoint];
    const toIndex = (this.state.currentWaypoint + 1) % wpCount;
    const to = this.config.waypoints[toIndex];

    this.timeInSegment += dt;
    const t = this.ease(Math.min(1, this.timeInSegment / from.duration), from.ease);

    this.state.position = {
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      z: from.z + (to.z - from.z) * t,
    };
    this.state.segmentProgress = t;

    if (t >= 1) {
      this.timeInSegment = 0;
      this.state.currentWaypoint = toIndex;
      this.state.segmentProgress = 0;
      if (toIndex === 0 && !this.config.loop) {
        this.state.complete = true;
      }
      return true;
    }
    return false;
  }

  getState(): ScriptedPathState {
    return { ...this.state };
  }

  getPosition(): { x: number; y: number; z: number } {
    return { ...this.state.position };
  }

  reset(): void {
    this.state = {
      position: this.config.waypoints[0] ?? { x: 0, y: 0, z: 0 },
      currentWaypoint: 0,
      segmentProgress: 0,
      complete: false,
    };
    this.timeInSegment = 0;
  }
}
