/**
 * 2-systems/gameplay/systems/pickup/PickupMagnet.ts
 * Pickup radius — items are drawn in when close to the player.
 *
 * Used by: Hambo's Adventures (q4_hambos_adventures) — bananas drawn in when close.
 *
 * Given a list of pickup positions and a player position, returns the positions
 * adjusted to move toward the player when within the magnet radius.
 */

export interface PickupMagnetConfig {
  /** Radius within which items are pulled, in metres. */
  radius: number;
  /** Pull strength, in m/s² applied toward the player. */
  pullStrength: number;
}

export const DEFAULT_PICKUP_MAGNET_CONFIG: PickupMagnetConfig = {
  radius: 3.0,
  pullStrength: 6.0,
};

export interface PickupMagnetResult {
  /** Adjusted position after magnet pull. */
  position: { x: number; y: number; z: number };
  /** Whether the item is within the magnet radius. */
  attracted: boolean;
}

export class PickupMagnet {
  private readonly config: Required<PickupMagnetConfig>;

  constructor(config: PickupMagnetConfig = DEFAULT_PICKUP_MAGNET_CONFIG) {
    this.config = { ...DEFAULT_PICKUP_MAGNET_CONFIG, ...config };
  }

  /**
   * Apply magnet pull to a pickup position toward the player.
   * @param pickupPos Current pickup position.
   * @param playerPos Player position.
   * @param dt Fixed time step.
   */
  apply(pickupPos: { x: number; y: number; z: number }, playerPos: { x: number; y: number; z: number }, dt: number): PickupMagnetResult {
    const dx = playerPos.x - pickupPos.x;
    const dy = playerPos.y - pickupPos.y;
    const dz = playerPos.z - pickupPos.z;
    const dist = Math.hypot(dx, dy, dz);

    if (dist > this.config.radius || dist === 0) {
      return { position: { ...pickupPos }, attracted: false };
    }

    const pull = this.config.pullStrength * dt;
    const move = Math.min(pull, dist);

    return {
      position: {
        x: pickupPos.x + (dx / dist) * move,
        y: pickupPos.y + (dy / dist) * move,
        z: pickupPos.z + (dz / dist) * move,
      },
      attracted: true,
    };
  }
}
