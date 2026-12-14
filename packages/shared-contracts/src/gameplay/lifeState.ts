/**
 * LIFE STATE — the authoritative downed/revive vocabulary.
 *
 * The server owns every field derived from these constants. They live in
 * contracts (not on either side) for the same reason the protocol version
 * does: a revive range or duration implemented twice is a divergence
 * waiting for its first playtest.
 */

/** Server-authoritative life state of a player. */
export type PlayerLifeState = 'ALIVE' | 'DOWNED' | 'RESPAWNING';

/** Wire codes for the binary snapshot (schema v3+). */
export const LIFE_STATE_CODE: Readonly<Record<PlayerLifeState, number>> = {
  ALIVE: 0,
  DOWNED: 1,
  RESPAWNING: 2,
};

const LIFE_STATE_BY_CODE: readonly PlayerLifeState[] = ['ALIVE', 'DOWNED', 'RESPAWNING'];

/** Decode a wire code; unknown codes degrade to ALIVE rather than failing the snapshot. */
export function lifeStateFromCode(code: number): PlayerLifeState {
  return LIFE_STATE_BY_CODE[code] ?? 'ALIVE';
}

/** Hub bleedout window: five minutes to be revived before auto-respawn. */
export const DOWNED_DURATION_HUB_MS = 300_000;

/** Dungeon bleedout window (shorter: the instance is not the hub). */
export const DOWNED_DURATION_DUNGEON_MS = 120_000;

/** Revive channel length. Held still, in range, uninterrupted. */
export const REVIVE_DURATION_MS = 2_500;

/** Max reviver→target distance to START a revive (server positions). */
export const REVIVE_RANGE_M = 3.5;

/** Distance beyond which an active channel cancels immediately. */
export const REVIVE_CANCEL_RANGE_M = 4.0;

/** Post-revive invulnerability grace. */
export const POST_REVIVE_GRACE_MS = 3_000;

/** HP fraction restored by a completed revive. */
export const POST_REVIVE_HP_FRACTION = 0.4;

/** Dungeon-exit standoff: metres in front of the gate the anchor sits. */
export const RETURN_ANCHOR_EXIT_DISTANCE_M = 5.5;

/**
 * Where a player re-appears when leaving a dungeon — always outside the
 * gate they entered through, never at the origin and never inside the
 * portal trigger. Computed server-side at entry (portal position plus
 * the approach direction scaled by RETURN_ANCHOR_EXIT_DISTANCE_M,
 * terrain-seated), carried on the player session, and consumed on exit.
 */
export interface WorldReturnAnchor {
  /** Map/world the anchor belongs to (e.g. `aurelia_frontier`). */
  worldId: string;
  x: number;
  y: number;
  z: number;
  /** Facing away from the gate, radians. */
  yaw: number;
  /** Portal/landmark id the anchor was derived from, when known. */
  landmarkId?: string;
}
