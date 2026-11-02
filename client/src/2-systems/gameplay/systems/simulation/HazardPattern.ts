/**
 * 2-systems/gameplay/systems/simulation/HazardPattern.ts
 * Seeded hazard spawn pattern — deterministic replays.
 *
 * Used by: Storm Over The Desert (q3_storm_over_desert) — lightning follows a pattern.
 *
 * Generates a sequence of hazard spawn positions/times from a seeded RNG.
 * The same seed always produces the same pattern, so replays are deterministic.
 */

export interface HazardPatternConfig {
  /** Number of hazards in the pattern. */
  count: number;
  /** Spawn area half-size, in metres. */
  areaHalfSize: number;
  /** Min time between spawns, in seconds. */
  minSpawnInterval: number;
  /** Max time between spawns, in seconds. */
  maxSpawnInterval: number;
  /** Seed for the RNG. */
  seed: number;
}

export const DEFAULT_HAZARD_PATTERN_CONFIG: HazardPatternConfig = {
  count: 20,
  areaHalfSize: 8,
  minSpawnInterval: 0.5,
  maxSpawnInterval: 2.0,
  seed: 7,
};

export interface HazardSpawnEvent {
  /** Index in the pattern. */
  index: number;
  /** X position. */
  x: number;
  /** Z position. */
  z: number;
  /** Time at which this hazard should spawn, in seconds. */
  spawnTime: number;
}

export class HazardPattern {
  private readonly config: Required<HazardPatternConfig>;
  private seed: number;
  private index = 0;

  constructor(config: HazardPatternConfig = DEFAULT_HAZARD_PATTERN_CONFIG) {
    this.config = { ...DEFAULT_HAZARD_PATTERN_CONFIG, ...config };
    this.seed = config.seed;
  }

  /** Seeded random [0,1). */
  private random(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return (this.seed >>> 0) / 0xffffffff;
  }

  /** Generate the next spawn event in the pattern. */
  next(): HazardSpawnEvent | null {
    if (this.index >= this.config.count) return null;

    const x = (this.random() - 0.5) * 2 * this.config.areaHalfSize;
    const z = (this.random() - 0.5) * 2 * this.config.areaHalfSize;
    const interval = this.config.minSpawnInterval + this.random() * (this.config.maxSpawnInterval - this.config.minSpawnInterval);

    const event: HazardSpawnEvent = {
      index: this.index,
      x,
      z,
      spawnTime: this.index === 0 ? 0 : interval, // relative time; caller accumulates
    };

    this.index++;
    return event;
  }

  /** Check if there are more events. */
  hasMore(): boolean {
    return this.index < this.config.count;
  }

  /** Restart the pattern from the beginning. */
  reset(): void {
    this.index = 0;
    this.seed = this.config.seed;
  }

  getCount(): number {
    return this.config.count;
  }
}
