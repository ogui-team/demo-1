/**
 * 2-systems/gameplay/systems/ai/PatrolHazard.ts
 * Seeded patrol path for hazard AI — robots patrol while batteries reward.
 *
 * Used by: Robbie and the Robots (q4_robbie_and_robots).
 *
 * Moves an entity along a waypoint path with a seeded random offset per waypoint,
 * so the patrol is deterministic but not perfectly linear.
 */

export interface PatrolHazardConfig {
  /** Waypoints in world space. */
  waypoints: { x: number; y: number; z: number }[];
  /** Patrol speed, in m/s. */
  speed: number;
  /** Seeded random offset applied to each waypoint, in metres. */
  waypointJitter: number;
  /** Whether to loop the patrol. */
  loop: boolean;
  /**
   * Random source returning [0, 1), used to generate waypoint jitter offsets.
   * Defaults to `Math.random` for backward compatibility; pass a seeded source
   * (e.g. `() => rng.next()`) for deterministic patrol paths.
   */
  random?: () => number;
}

export const DEFAULT_PATROL_HAZARD_CONFIG: PatrolHazardConfig = {
  waypoints: [],
  speed: 2.0,
  waypointJitter: 0.5,
  loop: true,
};

export interface PatrolHazardState {
  /** Current waypoint index. */
  currentWaypoint: number;
  /** Progress toward the next waypoint [0,1]. */
  progress: number;
  /** Whether the patrol is complete (non-loop only). */
  complete: boolean;
}

export class PatrolHazard {
  private readonly config: PatrolHazardConfig & { speed: number; waypointJitter: number; loop: boolean };
  private readonly random: () => number;
  private state: PatrolHazardState;
  private readonly seededOffsets: { x: number; y: number; z: number }[];

  constructor(config: PatrolHazardConfig = DEFAULT_PATROL_HAZARD_CONFIG) {
    this.config = { ...DEFAULT_PATROL_HAZARD_CONFIG, ...config };
    this.random = this.config.random ?? Math.random;
    this.state = {
      currentWaypoint: 0,
      progress: 0,
      complete: false,
    };
    this.seededOffsets = this.config.waypoints.map(() => ({
      x: (this.random() - 0.5) * 2 * this.config.waypointJitter,
      y: 0,
      z: (this.random() - 0.5) * 2 * this.config.waypointJitter,
    }));
  }

  /** Advance one fixed dt step. Returns the entity's new position. */
  step(dt: number): { x: number; y: number; z: number } | null {
    if (this.config.waypoints.length === 0) return null;
    if (this.state.complete && !this.config.loop) return null;

    const wpCount = this.config.waypoints.length;
    const from = this.config.waypoints[this.state.currentWaypoint];
    const toIndex = (this.state.currentWaypoint + 1) % wpCount;
    const to = this.config.waypoints[toIndex];

    const fromJitter = this.seededOffsets[this.state.currentWaypoint];
    const toJitter = this.seededOffsets[toIndex];

    const start = { x: from.x + fromJitter.x, y: from.y + fromJitter.y, z: from.z + fromJitter.z };
    const end = { x: to.x + toJitter.x, y: to.y + toJitter.y, z: to.z + toJitter.z };

    const dist = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
    const step = this.config.speed * dt;

    this.state.progress += step / Math.max(dist, 0.001);

    if (this.state.progress >= 1) {
      this.state.progress = 0;
      this.state.currentWaypoint = toIndex;
      if (toIndex === 0 && !this.config.loop) {
        this.state.complete = true;
      }
    }

    const t = Math.min(1, this.state.progress);
    return {
      x: start.x + (end.x - start.x) * t,
      y: start.y + (end.y - start.y) * t,
      z: start.z + (end.z - start.z) * t,
    };
  }

  getState(): PatrolHazardState {
    return { ...this.state };
  }

  reset(): void {
    this.state = {
      currentWaypoint: 0,
      progress: 0,
      complete: false,
    };
  }
}
