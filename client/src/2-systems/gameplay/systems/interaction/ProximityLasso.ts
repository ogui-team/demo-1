/**
 * 2-systems/gameplay/systems/interaction/ProximityLasso.ts
 * Proximity interaction with a press — lassoing requires being close AND pressing.
 *
 * Used by: Billy Bob (q4_billy_bob) — lassoing is a proximity interaction.
 */

export interface ProximityLassoConfig {
  /** Lasso radius, in metres. */
  radius: number;
}

export const DEFAULT_PROXIMITY_LASSO_CONFIG: ProximityLassoConfig = {
  radius: 2.0,
};

export interface ProximityLassoResult {
  /** Whether the target is within lasso radius. */
  inRange: boolean;
  /** Distance to the target. */
  distance: number;
  /** True on the frame the lasso was activated while in range. */
  lassoed: boolean;
}

export class ProximityLasso {
  private readonly config: Required<ProximityLassoConfig>;
  private wasPressed = false;

  constructor(config: ProximityLassoConfig = DEFAULT_PROXIMITY_LASSO_CONFIG) {
    this.config = { ...DEFAULT_PROXIMITY_LASSO_CONFIG, ...config };
  }

  /**
   * Check proximity and lasso activation.
   * @param playerPos Player position.
   * @param targetPos Target position.
   * @param pressed Whether the lasso button is currently pressed.
   */
  update(
    playerPos: { x: number; y: number; z: number },
    targetPos: { x: number; y: number; z: number },
    pressed: boolean,
  ): ProximityLassoResult {
    const dx = targetPos.x - playerPos.x;
    const dy = targetPos.y - playerPos.y;
    const dz = targetPos.z - playerPos.z;
    const distance = Math.hypot(dx, dy, dz);
    const inRange = distance <= this.config.radius;

    const lassoPressed = pressed && !this.wasPressed;
    this.wasPressed = pressed;

    const lassoed = inRange && lassoPressed;

    return { inRange, distance, lassoed };
  }

  reset(): void {
    this.wasPressed = false;
  }
}
