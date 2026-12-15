/**
 * The Crownspire square seat registry — one definition shared by the world
 * builder (which draws the benches), the interaction (which sits the player)
 * and the server (which will arbitrate).
 */

export interface AureliaSeat {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  /** Heading convention: forward = (-sin yaw, -cos yaw). */
  readonly facing: number;
}

/** The well at the centre of the square. Benches face it. */
export const AURELIA_SQUARE_WELL = { x: 0, z: 70 } as const;

export const AURELIA_SEAT_INTERACT_RADIUS = 2.4;

export const AURELIA_SEATS: readonly AureliaSeat[] = [
  { id: 'bench_south', x: 0, z: 60, facing: Math.PI },
  { id: 'bench_north', x: 0, z: 80, facing: 0 },
  { id: 'bench_east', x: 10, z: 70, facing: Math.PI / 2 },
  { id: 'bench_west', x: -10, z: 70, facing: -Math.PI / 2 },
];

/**
 * The Crownspire square notice board's plan position. The world builder
 * places the mesh at the same coordinates (its literal stays the builder's);
 * the RP layer reads THIS for its interact radius so board, prompt and
 * posting range cannot drift apart.
 */
export const AURELIA_BOARD_XZ = { x: 0, z: 50 } as const;
export const AURELIA_BOARD_INTERACT_RADIUS_M = 4;

/** Where the avatar sits: in front of the bench, on the well side. */
export function seatSitPosition(seat: AureliaSeat, distance = 0.9): { x: number; z: number } {
  return {
    x: seat.x - Math.sin(seat.facing) * distance,
    z: seat.z - Math.cos(seat.facing) * distance,
  };
}

export function findNearestAureliaSeat(
  x: number,
  z: number,
  radius = AURELIA_SEAT_INTERACT_RADIUS,
): AureliaSeat | null {
  let best: AureliaSeat | null = null;
  let bestDistanceSq = radius * radius;
  for (const seat of AURELIA_SEATS) {
    const dx = seat.x - x;
    const dz = seat.z - z;
    const distanceSq = dx * dx + dz * dz;
    if (distanceSq <= bestDistanceSq) {
      best = seat;
      bestDistanceSq = distanceSq;
    }
  }
  return best;
}

export interface AureliaSeatInteractionHandler {
  tryInteract(seat: AureliaSeat): boolean;
}

let seatInteractionHandler: AureliaSeatInteractionHandler | null = null;

export function setAureliaSeatInteractionHandler(handler: AureliaSeatInteractionHandler | null): void {
  seatInteractionHandler = handler;
}

export function getAureliaSeatInteractionHandler(): AureliaSeatInteractionHandler | null {
  return seatInteractionHandler;
}
