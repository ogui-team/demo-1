/**
 * UNIFIED PHYSICS CONSTANTS
 * 
 * Single source of truth for all physics values.
 * Used by both CLIENT (prediction) and SERVER (authority).
 * 
 * CRITICAL: Any change here must maintain client-server parity!
 * 
 * NOTE: This file is duplicated between server/src and client/src
 * to avoid TypeScript rootDir issues. Keep both versions synchronized!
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
   * WHY THIS IS A SEPARATE CONSTANT AND NOT `PLAYER_EYE_HEIGHT`
   * ---------------------------------------------------------
   * The arena maps author their ground floor as a slab spanning y −1 … 0, and
   * every default spawn point sits at y = 1. That is the CENTRE convention: a
   * standing capsule of half-height 1 rests exactly on the slab's top surface,
   * which is also the number `CollisionAuthoritySystem.isPositionValid` defaults
   * its `playerHalfHeight` parameter to.
   *
   * The movement path used to pass `PLAYER_EYE_HEIGHT` (1.65) there instead —
   * a camera offset standing in for a collision dimension. `isPositionValid`
   * compares |Δy| against `boxHalfHeight + playerHalfHeight`, so a 1.65
   * half-height puts the capsule's underside at y = −0.65 and the ground slab
   * counts as an obstacle the player is standing inside. `resolveMovement` then
   * has no valid candidate at all, returns the current position, and the
   * authoritative velocity is written as exactly `0,0,0` — every tick, forever.
   *
   * The measured symptom: on `map_default` and `forest_arena` a player cannot
   * walk one step from spawn, and nothing anywhere reports an error. The
   * frontier escaped by accident — `aurelia_frontier` sets `blocksMovement:
   * false`, so its static boxes never reach this test.
   *
   * The eye height is still the right number for aiming, hit-scan origins and
   * sanitised muzzle positions (`playerValidationRuntime`, bot aiming), and it
   * stays where it is. Two constants for two different jobs is the point.
   */
  PLAYER_STANDING_HALF_HEIGHT: 1, // units - standing capsule half-height (centre convention)
  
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

export type PhysicsConstantsType = typeof PHYSICS_CONSTANTS;

/**
 * Validate constants are reasonable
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

  // The capsule must be TALLER than the crouched one and no taller than the
  // authored floor clearance. The upper bound is what keeps the camera constant
  // out of this slot: at 1.65 the standing capsule's underside sits below the
  // ground slab's top face and every player is pinned at spawn. See
  // PLAYER_STANDING_HALF_HEIGHT for the measured failure.
  if (c.PLAYER_STANDING_HALF_HEIGHT <= c.PLAYER_CROUCH_HALF_HEIGHT) {
    throw new Error(
      `Invalid PLAYER_STANDING_HALF_HEIGHT: ${c.PLAYER_STANDING_HALF_HEIGHT} `
      + `(must exceed the crouch half-height ${c.PLAYER_CROUCH_HALF_HEIGHT})`,
    );
  }
  if (c.PLAYER_STANDING_HALF_HEIGHT >= c.PLAYER_EYE_HEIGHT) {
    throw new Error(
      `Invalid PLAYER_STANDING_HALF_HEIGHT: ${c.PLAYER_STANDING_HALF_HEIGHT} `
      + `(must stay below PLAYER_EYE_HEIGHT ${c.PLAYER_EYE_HEIGHT}; that is a camera offset, not a collision half-height)`,
    );
  }
}
