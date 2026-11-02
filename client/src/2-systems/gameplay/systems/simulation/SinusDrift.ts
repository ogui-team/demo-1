/**
 * 2-systems/gameplay/systems/simulation/SinusDrift.ts
 * Seeded sine drift field — shared lateral drift for falling hazards.
 *
 * Used by: Crybaby (q3_crybaby) — falling tears drift on a seeded sine field.
 *
 * Given a position and time, returns a drift offset computed from seeded sine
 * waves. All objects at the same position/time get the same drift, so the
 * field is shared and consistent.
 */

export interface SinusDriftConfig {
  /** Base drift speed, in m/s. */
  speed: number;
  /** Drift amplitude, in metres. */
  amplitude: number;
  /** Frequency of the sine field, in cycles per metre. */
  frequency: number;
  /** Seed for the phase offset. */
  seed: number;
}

export const DEFAULT_SINUS_DRIFT_CONFIG: SinusDriftConfig = {
  speed: 1.0,
  amplitude: 0.5,
  frequency: 2.0,
  seed: 42,
};

export class SinusDrift {
  private readonly config: Required<SinusDriftConfig>;
  private phaseX: number;
  private phaseZ: number;

  constructor(config: SinusDriftConfig = DEFAULT_SINUS_DRIFT_CONFIG) {
    this.config = { ...DEFAULT_SINUS_DRIFT_CONFIG, ...config };
    this.phaseX = (this.config.seed * 0.1) % (2 * Math.PI);
    this.phaseZ = ((this.config.seed * 0.1) + 1) % (2 * Math.PI);
  }

  /**
   * Get the drift offset at a world position and time.
   * Returns { x, z } offset in metres.
   */
  getDrift(x: number, z: number, time: number): { x: number; z: number } {
    const cfg = this.config;
    const t = time * cfg.speed;

    const dx = Math.sin(x * cfg.frequency + t + this.phaseX) * cfg.amplitude;
    const dz = Math.cos(z * cfg.frequency + t + this.phaseZ) * cfg.amplitude;

    return { x: dx, z: dz };
  }

  /** Advance the internal phase by dt. */
  advance(dt: number): void {
    this.phaseX += dt * this.config.speed;
    this.phaseZ += dt * this.config.speed;
  }
}
