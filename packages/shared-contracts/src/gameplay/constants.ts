/**
 * UNIFIED DOD CONSTANTS
 * 
 * Shared Data-Oriented Design constants for Client/Server entity parity.
 * These constants define buffer sizes, physics values, and entity type constraints.
 * 
 * CRITICAL: Changes here must maintain Client/Server CRC32 determinism!
 * Any byte-offset or component layout change breaks determinism.
 */

/**
 * PHYSICS CONSTANTS - Client/Server Parity
 * Single source of truth for movement, gravity, and collision values.
 * Used by both CLIENT (prediction) and SERVER (authority).
 */
export const PHYSICS_CONSTANTS = {
  // ─ PLAYER MOVEMENT ─
  PLAYER_MOVE_SPEED: 6, // units/sec - max horizontal speed
  PLAYER_MOVE_ACCELERATION: 28, // units/sec² - horizontal acceleration
  PLAYER_DECELERATION: 28, // units/sec² - deceleration when no input
  PLAYER_FRICTION: 0, // friction multiplier (0 = no friction)
  
  // ─ PLAYER GRAVITY & JUMPING ─
  PLAYER_GRAVITY: 9.8, // units/sec² - downward acceleration
  PLAYER_JUMP_IMPULSE: 3.8, // units/sec - jump velocity applied
  PLAYER_JUMP_BUFFER_SECONDS: 0.12, // 120ms - grace window for buffered jumps
  PLAYER_COYOTE_TIME_SECONDS: 0.09, // 90ms - grace time after leaving ground
  /**
   * Air jumps granted per airborne spell. 1 = double jump (one extra jump mid-air).
   *
   * Read by BOTH client prediction and server authority — a predicted body must be two
   * reads of one definition, and a jump the server does not know is a correction waiting
   * to happen. THE HOOK FOR EMERGENT SYNERGIES: future buffs (air-dash resetting the
   * count, +1 jump boots) modify the RUNTIME counter, never this constant.
   */
  PLAYER_AIR_JUMPS_MAX: 1,
  
  // ─ PLAYER PHYSICS PROPERTIES ─
  PLAYER_COLLISION_RADIUS: 0.8, // units - collision sphere radius
  PLAYER_EYE_HEIGHT: 1.65, // units - standing camera height (not crouch)
  PLAYER_CROUCH_HALF_HEIGHT: 0.9, // units - crouch capsule half-height
  PLAYER_CROUCH_SPEED_MULTIPLIER: 0.5, // 50% speed when crouching

  /**
   * STANDING CAPSULE HALF-HEIGHT — the collision body, NOT the camera.
   *
   * The arena maps author their ground floor as a slab spanning y −1 … 0, and
   * every default spawn point sits at y = 1 — the CENTRE convention: a standing
   * capsule of half-height 1 rests exactly on the slab's top surface, which is
   * also what `CollisionAuthoritySystem.isPositionValid` defaults its
   * `playerHalfHeight` parameter to. Passing `PLAYER_EYE_HEIGHT` (1.65) into
   * that path instead pinned every player on `map_default`/`forest_arena` at
   * spawn: the ground slab counted as an obstacle the capsule stood inside, so
   * `resolveMovement` had no valid candidate and wrote velocity 0,0,0 forever.
   * `aurelia_frontier` escaped only because it sets `blocksMovement: false`.
   *
   * The eye height stays the right number for aiming and hit-scan origins.
   * Two constants for two different jobs is the point.
   */
  PLAYER_STANDING_HALF_HEIGHT: 1, // units - standing capsule half-height (centre convention)

  // ─ BOUNDING ─
  /**
   * Maximum correction distance the server may apply to a player in one tick.
   * Prevents a desync spiral: if collision resolution or ground snapping would
   * displace the player farther than this, the step is clamped instead.
   * Default 2.0 m — generous against a 50 ms tick at 6 m/s (0.3 m per step).
   */
  PLAYER_MAX_CORRECTION_DISTANCE: 2.0,

  // ─ AIR CONTROL ─
  PLAYER_AIR_CONTROL_FACTOR: 0.45, // 45% movement control while airborne
  
  // ─ ABILITY IMPULSES ─
  SHIELD_DASH_HORIZONTAL_IMPULSE: 10, // units/sec - shield dash velocity
  
  // ─ GROUND DETECTION ─
  GROUND_DETECTION_THRESHOLD: 0.01, // units - epsilon for ground raycast

  // ─ CONTINUOUS COLLISION DETECTION ─
  // Longest distance a body may travel in one collision sub-step. Derived from
  // the thinnest blocker the engine must catch: at 0.35 m a projectile moving
  // at PLAYER_MOVE_SPEED (6 m/s) crosses 0.06 m per 60 Hz frame — well under
  // the step — while a body at terminal velocity (42 m/s) still gets 7 sub-steps
  // per frame. The minecraft_slice solver used this exact value against 1 m
  // voxels; the main path never subdivided, so a fast body's single full step
  // carried it clean through a thin wall and `isPositionValid` at the far side
  // returned true. See audit gap #24.
  CCD_MAX_SUB_STEP: 0.35, // units - per-sub-step movement ceiling
  
  // ─ CLIENT-SIDE RECONCILIATION ─
  // These are client-only for prediction smoothing (not gameplay-critical)
  CLIENT_POSITION_ERROR_DECAY_MS: 100, // milliseconds - decay window
  CLIENT_POSITION_ERROR_DECAY_FACTOR: 0.1, // exponential falloff per frame
  CLIENT_POSITION_ERROR_MAX_DRIFT_PER_FRAME: 0.2, // 20cm max drift
  CLIENT_CORRECTION_THRESHOLD: 0.20, // 20cm minimum to trigger correction
  CLIENT_LOCAL_VELOCITY_STOP_THRESHOLD: 0.001, // velocity near-zero threshold
  CLIENT_RECONCILIATION_LERP_FACTOR: 0.35, // blend factor for corrections
  CLIENT_DESYNC_WARNING_DISTANCE: 0.35, // 35cm before warning
  CLIENT_DESYNC_WARNING_STREAK: 8, // frames before warning triggers
} as const;

/**
 * Castle repair resource ID — credits gathered castle stone to gather quests.
 * Shared so client and server agree on the resource string.
 */
export const CASTLE_REPAIR_RESOURCE_ID = 'castle_stone';

/**
 * Plant X resource ID — credits gathered plant resource to gather quests.
 * Shared so client and server agree on the resource string.
 */
export const PLANT_X_RESOURCE_ID = 'plant_x';

/**
 * Castle fragment spawn positions — authoritative spawn points for the
 * flying tower fragments in the castle repair quest. Shared so client
 * proximity checks and server visit validation use the same coordinates.
 */
export const CASTLE_REPAIR_FRAGMENT_POSITIONS: readonly { readonly x: number; readonly y: number; readonly z: number }[] = [
  { x: 48, y: 2, z: 120 },
  { x: 52, y: 2, z: 118 },
  { x: 44, y: 2, z: 114 },
];

export type PhysicsConstantsType = typeof PHYSICS_CONSTANTS;

/**
 * Entity Type Constants - Server Authority
 * Defines which entity types are allowed in snapshots and game logic.
 */
export const SNAPSHOT_ALLOWED_ENTITY_TYPES = new Set(['player']);

/**
 * Validate constants are reasonable (used in both environments)
 */
export function validatePhysicsConstants(): void {
  const c = PHYSICS_CONSTANTS;
  
  // Jump should be positive and reasonable
  if (c.PLAYER_JUMP_IMPULSE <= 0 || c.PLAYER_JUMP_IMPULSE > 50) {
    throw new Error(`Invalid PLAYER_JUMP_IMPULSE: ${c.PLAYER_JUMP_IMPULSE}`);
  }
  
  // Gravity should be positive
  if (c.PLAYER_GRAVITY <= 0) {
    throw new Error(`Invalid PLAYER_GRAVITY: ${c.PLAYER_GRAVITY}`);
  }
  
  // Speed should be reasonable
  if (c.PLAYER_MOVE_SPEED <= 0 || c.PLAYER_MOVE_SPEED > 100) {
    throw new Error(`Invalid PLAYER_MOVE_SPEED: ${c.PLAYER_MOVE_SPEED}`);
  }
  
  // Air control between 0 and 1
  if (c.PLAYER_AIR_CONTROL_FACTOR < 0 || c.PLAYER_AIR_CONTROL_FACTOR > 1) {
    throw new Error(`Invalid PLAYER_AIR_CONTROL_FACTOR: ${c.PLAYER_AIR_CONTROL_FACTOR}`);
  }
}
