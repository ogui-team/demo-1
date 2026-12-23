import { type PlayerStatusMovementModifier } from '../rules/AbilityRules';
import { PHYSICS_CONSTANTS } from '@shared/contracts';
import { type PlayerMovementIntent } from '../gameplay/GameplayTypes';
import { type Vec3 } from '../sessionContracts';

export interface PlayerInputState {
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
  jump: boolean;
  crouch: boolean;
  sprint: boolean;
  airControl: boolean;
  yaw: number;
  pitch: number;
  /**
   * Analog speed scale from the touch movement stick, 0..1.
   *
   * Optional with a default of 1 at every reader, because the wire is shared
   * with clients that have no analog dimension (keyboard) and with older
   * builds: "absent" must mean "full speed", never "stand still". The client
   * computes it from the same deadzone remap its prediction uses, so
   * authority and prediction agree by construction rather than by tuning.
   */
  moveMagnitude?: number;
}

export interface MovementRuntimePlayer {
  id: string;
  position: Vec3;
  rotation: Vec3;
  velocity: Vec3;
  isCrouching: boolean;
  isAirborne: boolean;
  groundHeight: number;
  currentInput: PlayerInputState;
  pendingMovementIntent?: PlayerMovementIntent | null;
  jumpBufferRemaining: number;
  coyoteTimeRemaining: number;
  /**
   * Air jumps left in this airborne spell. Reset to `PLAYER_AIR_JUMPS_MAX` on every landing
   * (and on spawn); decremented by each mid-air jump. A buff that grants or refunds air jumps
   * writes THIS field — the constant is the grant, this is the wallet.
   */
  airJumpsRemaining: number;
  statusMovementModifier?: PlayerStatusMovementModifier | null;
}

export interface MovementRuntimeConfig {
  playerMoveSpeed: number;
  playerMoveAcceleration: number;
  playerJumpImpulse: number;
  playerGravity: number;
  playerJumpBufferSeconds: number;
  playerCoyoteTimeSeconds: number;
  playerAirControlFactor: number;
  playerCollisionRadius: number;
  playerCrouchHalfHeight: number;
  /**
   * STANDING capsule half-height — the collision body, measured from the entity's
   * centre (the arena maps' spawn points at y = 1 rest on a ground slab whose top
   * face is y = 0 through a capsule of half-height 1).
   *
   * RENAMED FROM `playerEyeHeight`, and the rename is the fix rather than a
   * tidy-up. This field was only ever read as the capsule half-height handed to
   * `resolveMovement`, and it was fed `PLAYER_EYE_HEIGHT` — a camera offset — so
   * the standing capsule reached 0.65 BELOW the ground it stood on, the slab
   * counted as a blocker, and `resolveMovement` had no legal candidate anywhere.
   * The authoritative velocity was then written as exactly `0,0,0` on every
   * tick, which is a player who cannot move and a log full of nothing.
   *
   * A field named for one quantity and read as another is how that survived
   * review; the eye height is still correct for muzzle origins and bot aim, which
   * live in `playerValidationRuntime` and read `PLAYER_EYE_HEIGHT` directly.
   */
  playerStandingHalfHeight: number;
  /**
   * Maximum distance the server may move a player in a single movement step,
   * in world units. Bounds the correction distance so a desync spiral cannot
   * grow: if collision resolution or ground snapping would displace the player
   * farther than this, the step is clamped and a warning is emitted. Default
   * 2.0 m — generous against a 50 ms tick at 5 m/s (0.25 m per step), but far
   * below the distance that would tear a player from the ground they stand on.
   */
  maxCorrectionDistance: number;
}

interface SanitizePlayerInputOptions {
  input: Record<string, unknown>;
  currentRotation: Vec3;
  readFiniteNumber: (value: unknown) => number | undefined;
  sanitizeAngle: (value: number | undefined, fallback: number) => number;
  sanitizePitch: (value: number | undefined, fallback: number) => number;
}

interface ApplyPlayerMovementStepOptions<TPlayer extends MovementRuntimePlayer> {
  player: TPlayer;
  step: number;
  now: number;
  tick: number;
  config: MovementRuntimeConfig;
  resolveMovement: (playerId: string, position: Vec3, desiredMovement: Vec3, radius: number, playerHalfHeight: number) => Vec3;
  /**
   * The terrain floor, in the same CONVENTION as `player.groundHeight` — the
   * capsule-centre height the clamp below snaps to — sampled at the position
   * the step just resolved to. `null` (or a non-finite value) means "this map
   * has no terrain"; the spawn-constant floor then applies, which is correct
   * for the arena maps' slab.
   *
   * Without this the server writes `groundHeight` only at spawn/respawn and
   * simulates the whole map as a flat plane at spawn height: authoritative Y
   * ignores the landscape while the client's prediction follows it, and every
   * snapshot drags players off the hills they are standing on — sunk into
   * slopes, floating over dips. See `GameSession.tick` for the Aurelia wiring.
   */
  sampleGroundHeight?: (position: Vec3) => number | null;
  refreshPlayerStatusMovementModifier: (player: TPlayer, now: number) => void;
  syncPlayerEntity: (playerId: string) => void;
}

/**
 * Ceiling for a status speed multiplier. The legitimate maximum is a mounted
 * strider (`baseSpeedMult` 3.2 in the shared mount table) galloping
 * (`GALLOP_SPEED_MULT` 1.5): 4.8. 5.0 leaves headroom for a future faster
 * mount without letting a corrupt or hand-edited modifier turn into a teleport.
 */
export const MAX_STATUS_SPEED_MULTIPLIER = 5;

/**
 * The multiplier exactly as the movement step may consume it: a finite number
 * clamped into `0..MAX_STATUS_SPEED_MULTIPLIER`, where anything else reads as
 * the unmodified `1`. One sanitiser, called at the one consumption site, so
 * "absent", "NaN" and "negative" can never disagree about meaning — and a
 * multiplier ABOVE 1 (a mount) is a real speed, not a reduction to discard.
 */
export function sanitizeSpeedMultiplier(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  return Math.min(MAX_STATUS_SPEED_MULTIPLIER, Math.max(0, value));
}

export function createIdleInputState(): PlayerInputState {
  return {
    forward: false,
    backward: false,
    left: false,
    right: false,
    jump: false,
    crouch: false,
    sprint: false,
    airControl: true,
    yaw: 0,
    pitch: 0,
  };
}

export function sanitizePlayerInput(options: SanitizePlayerInputOptions): PlayerInputState {
  const movementIntent = options.input.movementIntent && typeof options.input.movementIntent === 'object'
    ? options.input.movementIntent as { jump?: unknown; crouch?: unknown }
    : null;
  // Analog magnitude, clamped into the same 0..1 range the client computed.
  // Absent or non-finite is 1 (full speed) — a keyboard input, an older
  // client, or a replay must not be read as "stand still".
  const rawMagnitude = options.input.moveMagnitude;
  const moveMagnitude = typeof rawMagnitude === 'number' && Number.isFinite(rawMagnitude)
    ? Math.min(1, Math.max(0, rawMagnitude))
    : 1;
  return {
    forward: !!options.input.forward,
    backward: !!options.input.backward,
    left: !!options.input.left,
    right: !!options.input.right,
    jump: typeof movementIntent?.jump === 'boolean' ? movementIntent.jump : !!options.input.jump,
    crouch: typeof movementIntent?.crouch === 'boolean' ? movementIntent.crouch : !!options.input.crouch,
    sprint: !!options.input.sprint,
    airControl: options.input.airControl !== false,
    moveMagnitude,
    yaw: options.sanitizeAngle(options.readFiniteNumber(options.input.yaw), options.currentRotation.y),
    pitch: options.sanitizePitch(options.readFiniteNumber(options.input.pitch), options.currentRotation.x),
  };
}

export function applyPlayerMovementStep<TPlayer extends MovementRuntimePlayer>(options: ApplyPlayerMovementStepOptions<TPlayer>): void {
  const { player, step, now, tick, config } = options;
  const input = player.currentInput ?? createIdleInputState();
  const movementIntent = player.pendingMovementIntent;
  const crouchRequested = input.crouch || movementIntent?.crouch === true;
  const wasCrouching = player.isCrouching;

  // Crouch changes the capsule half-height (standing 1.0 → crouch 0.9).
  // position.y is the capsule CENTRE, so without an adjustment the feet pop
  // 0.1 m up on crouch and down on stand — the ducking zip. Shift the centre
  // by the half-height delta so the feet stay planted on both transitions.
  if (crouchRequested !== wasCrouching) {
    const oldHalfHeight = wasCrouching ? config.playerCrouchHalfHeight : config.playerStandingHalfHeight;
    const newHalfHeight = crouchRequested ? config.playerCrouchHalfHeight : config.playerStandingHalfHeight;
    const halfHeightDelta = newHalfHeight - oldHalfHeight;
    player.position.y += halfHeightDelta;
    player.groundHeight += halfHeightDelta;
  }

  if (player.position.y <= player.groundHeight + PHYSICS_CONSTANTS.GROUND_DETECTION_THRESHOLD && player.velocity.y <= 0) {
    player.velocity.y = 0;
    player.isAirborne = false;
    player.coyoteTimeRemaining = config.playerCoyoteTimeSeconds;
  } else {
    player.isAirborne = true;
    player.coyoteTimeRemaining = Math.max(0, player.coyoteTimeRemaining - step);
  }
  player.jumpBufferRemaining = Math.max(0, player.jumpBufferRemaining - step);

  let wishVelocity: Vec3 = { x: 0, y: 0, z: 0 };
  const crouchSpeedMultiplier = crouchRequested ? 0.5 : 1;
  // Analog magnitude from the touch stick, defaulted to 1 like every other
  // reader. Same clamp, same field name, same default as the client's
  // prediction path — the two must never disagree about how fast a
  // half-deflected stick walks.
  const analogMagnitude = typeof input.moveMagnitude === 'number' && Number.isFinite(input.moveMagnitude)
    ? Math.min(1, Math.max(0, input.moveMagnitude))
    : 1;
  // The status modifier is refreshed BEFORE the speed is derived, and the
  // multiplier is folded into the speed itself. It used to be applied after
  // the wish-velocity clamp, and only when < 1 — so a mount multiplier above 1
  // was silently discarded here and only the client's prediction ever moved a
  // mounted player at mount speed (server authority disagreed by design).
  // Folding it in makes the clamp, the acceleration and the displacement all
  // agree on the one effective speed, for reductions and mounts alike.
  options.refreshPlayerStatusMovementModifier(player, now);
  const speedMultiplier = sanitizeSpeedMultiplier(player.statusMovementModifier?.speedMultiplier);
  const movementSpeed = config.playerMoveSpeed * crouchSpeedMultiplier * analogMagnitude * speedMultiplier;
  const movementAcceleration = config.playerMoveAcceleration * crouchSpeedMultiplier * analogMagnitude * Math.max(speedMultiplier, 0.0001);
  if (input.forward) { wishVelocity.x -= Math.sin(input.yaw) * movementSpeed; wishVelocity.z -= Math.cos(input.yaw) * movementSpeed; }
  if (input.backward) { wishVelocity.x += Math.sin(input.yaw) * movementSpeed; wishVelocity.z += Math.cos(input.yaw) * movementSpeed; }
  if (input.left) { wishVelocity.x -= Math.cos(input.yaw) * movementSpeed; wishVelocity.z += Math.sin(input.yaw) * movementSpeed; }
  if (input.right) { wishVelocity.x += Math.cos(input.yaw) * movementSpeed; wishVelocity.z -= Math.sin(input.yaw) * movementSpeed; }
  wishVelocity = clampHorizontalMagnitude(wishVelocity, movementSpeed);

  const controlFactor = player.isAirborne ? (input.airControl ? config.playerAirControlFactor : 0) : 1;
  const velocityDelta = {
    x: wishVelocity.x - player.velocity.x,
    y: 0,
    z: wishVelocity.z - player.velocity.z,
  };
  const appliedVelocityDelta = clampHorizontalMagnitude(
    velocityDelta,
    movementAcceleration * Math.max(0, controlFactor) * step,
  );
  let nextVelocity = clampHorizontalMagnitude({
    x: player.velocity.x + appliedVelocityDelta.x,
    y: player.velocity.y,
    z: player.velocity.z + appliedVelocityDelta.z,
  }, movementSpeed);

  const noHorizontalInput = Math.abs(wishVelocity.x) <= 0.00001 && Math.abs(wishVelocity.z) <= 0.00001;
  if (noHorizontalInput && !player.isAirborne) {
    nextVelocity = applyHorizontalDeceleration(nextVelocity, PHYSICS_CONSTANTS.PLAYER_DECELERATION, PHYSICS_CONSTANTS.PLAYER_FRICTION, step);
    if (Math.abs(nextVelocity.x) < 0.01) nextVelocity.x = 0;
    if (Math.abs(nextVelocity.z) < 0.01) nextVelocity.z = 0;
  }

  let jumpImpulse = config.playerJumpImpulse;
  let consumedMovementIntent = false;
  if (movementIntent && movementIntent.horizontalImpulse > 0) {
    nextVelocity.x += movementIntent.direction.x * movementIntent.horizontalImpulse;
    nextVelocity.z += movementIntent.direction.z * movementIntent.horizontalImpulse;
    consumedMovementIntent = true;
  }
  if (movementIntent?.jump) {
    player.jumpBufferRemaining = Math.max(player.jumpBufferRemaining, config.playerJumpBufferSeconds);
    jumpImpulse = movementIntent.verticalImpulse ?? config.playerJumpImpulse;
    consumedMovementIntent = true;
  }
  if (movementIntent?.crouch) {
    consumedMovementIntent = true;
  }
  if (consumedMovementIntent) {
    player.pendingMovementIntent = null;
  }

  const statusMovementModifier = player.statusMovementModifier;
  if (statusMovementModifier?.blockMovement) {
    nextVelocity.x = 0;
    nextVelocity.z = 0;
  }
  // No post-clamp multiplication: the multiplier already shaped
  // `movementSpeed` above, so multiplying again here would apply it twice.
  if (statusMovementModifier?.impulseOverride) {
    nextVelocity.x = statusMovementModifier.impulseOverride.x;
    nextVelocity.z = statusMovementModifier.impulseOverride.z;
  }

  const canConsumeJump = !player.isAirborne || player.coyoteTimeRemaining > 0;
  if (player.jumpBufferRemaining > 0 && canConsumeJump) {
    nextVelocity.y = jumpImpulse;
    player.jumpBufferRemaining = 0;
    player.coyoteTimeRemaining = 0;
    player.isAirborne = true;
    console.log('[MovementResolve] jump applied', {
      playerId: player.id,
      tick,
      crouch: crouchRequested,
      jumpImpulse,
    });
  } else if (
    player.jumpBufferRemaining > 0 &&
    player.isAirborne &&
    player.coyoteTimeRemaining <= 0 &&
    player.airJumpsRemaining > 0
  ) {
    // THE DOUBLE JUMP. Same impulse as the ground jump (parity: client and server resolve the
    // identical value, so no reconciliation sawtooth), one wallet charge spent. Landing refills
    // the wallet — and a future air-dash buff refills it mid-air, which is the emergent synergy.
    nextVelocity.y = jumpImpulse;
    player.jumpBufferRemaining = 0;
    player.airJumpsRemaining -= 1;
    console.log('[MovementResolve] air jump applied', {
      playerId: player.id,
      tick,
      jumpImpulse,
      remaining: player.airJumpsRemaining,
    });
  }

  if (player.isAirborne) {
    nextVelocity.y -= config.playerGravity * step;
  }

  const resolvedPosition = options.resolveMovement(
    player.id,
    player.position,
    {
      x: nextVelocity.x * step,
      y: nextVelocity.y * step,
      z: nextVelocity.z * step,
    },
    config.playerCollisionRadius,
    crouchRequested ? config.playerCrouchHalfHeight : config.playerStandingHalfHeight,
  );

  // Bound the correction distance so a desync spiral cannot grow. If collision
  // resolution or ground snapping would displace the player farther than the
  // configured max in a single step, clamp the displacement to the bound and
  // emit a warning so the desync is observable rather than silently compounding.
  const correctionDx = resolvedPosition.x - player.position.x;
  const correctionDy = resolvedPosition.y - player.position.y;
  const correctionDz = resolvedPosition.z - player.position.z;
  const correctionDistance = Math.sqrt(correctionDx * correctionDx + correctionDy * correctionDy + correctionDz * correctionDz);
  const maxCorrection = config.maxCorrectionDistance;
  if (correctionDistance > maxCorrection && maxCorrection > 0) {
    const scale = maxCorrection / correctionDistance;
    resolvedPosition.x = player.position.x + correctionDx * scale;
    resolvedPosition.y = player.position.y + correctionDy * scale;
    resolvedPosition.z = player.position.z + correctionDz * scale;
    console.warn('[MovementResolve] correction distance clamped', {
      playerId: player.id,
      correctionDistance,
      maxCorrectionDistance: maxCorrection,
    });
  }

  // Terrain, sampled at the RESOLVED position and BEFORE the clamp: the
  // clamp below must decide against the ground the player just walked onto,
  // and this sample becomes `player.groundHeight` for the NEXT tick's
  // grounded check — which compares the current position, i.e. exactly this
  // one. One sample, both reads exact.
  if (options.sampleGroundHeight) {
    const sampledGroundHeight = options.sampleGroundHeight(resolvedPosition);
    if (sampledGroundHeight !== null && Number.isFinite(sampledGroundHeight)) {
      // sampleGroundHeight returns surface + standingHalfHeight (centre
      // convention, see GameSession). When crouching the centre-on-ground is
      // surface + crouchHalfHeight, so shift groundHeight down by the
      // half-height delta. Otherwise the ground clamp below would re-raise the
      // capsule to standing height and undo the crouch adjustment above.
      player.groundHeight = sampledGroundHeight - (crouchRequested
        ? config.playerStandingHalfHeight - config.playerCrouchHalfHeight
        : 0);
    }
  }

  if (resolvedPosition.y <= player.groundHeight + PHYSICS_CONSTANTS.GROUND_DETECTION_THRESHOLD) {
    resolvedPosition.y = player.groundHeight;
    player.groundHeight = Math.max(player.groundHeight, resolvedPosition.y);
    if (nextVelocity.y <= 0) {
      nextVelocity.y = 0;
      player.isAirborne = false;
      player.coyoteTimeRemaining = config.playerCoyoteTimeSeconds;
      // Landed: the air-jump wallet refills. Both the ground jump (above) and the air jump set
      // isAirborne, so every landing passes through here — exactly one refill site.
      player.airJumpsRemaining = PHYSICS_CONSTANTS.PLAYER_AIR_JUMPS_MAX;
    }
  } else if (nextVelocity.y < 0) {
    player.isAirborne = true;
  }

  const finalVelocity = {
    x: (resolvedPosition.x - player.position.x) / step,
    y: (resolvedPosition.y - player.position.y) / step,
    z: (resolvedPosition.z - player.position.z) / step,
  };
  if (resolvedPosition.y === player.groundHeight && nextVelocity.y === 0) {
    finalVelocity.y = 0;
  }
  player.velocity = finalVelocity;
  player.position = resolvedPosition;
  player.rotation.x = input.pitch;
  player.rotation.y = input.yaw;
  player.isCrouching = crouchRequested;
  if (wasCrouching !== player.isCrouching) {
    console.log('[MovementResolve] crouch state', {
      playerId: player.id,
      tick,
      crouching: player.isCrouching,
      grounded: !player.isAirborne,
    });
  }
  options.syncPlayerEntity(player.id);
}

export function applyHorizontalDeceleration(vector: Vec3, deceleration: number, friction: number, step: number): Vec3 {
  // Squared zero-check first: avoids the sqrt for a stopped vector, and the
  // single sqrt below is intentionally Math.sqrt(magSq) — Math.hypot(x, z) is
  // ~1.5-2x slower here (measured on Node 24) and buys overflow safety this
  // range (velocities ~ tens of m/s) never needs.
  const magnitudeSquared = vector.x * vector.x + vector.z * vector.z;
  if (magnitudeSquared <= 0.00001 * 0.00001) {
    return { x: 0, y: vector.y, z: 0 };
  }
  const planarSpeed = Math.sqrt(magnitudeSquared);

  const speedDrop = Math.min(planarSpeed, (deceleration + planarSpeed * friction) * step);
  const nextSpeed = Math.max(0, planarSpeed - speedDrop);
  const scale = planarSpeed > 0 ? nextSpeed / planarSpeed : 0;
  return {
    x: vector.x * scale,
    y: vector.y,
    z: vector.z * scale,
  };
}

export function clampHorizontalMagnitude(vector: Vec3, maxMagnitude: number): Vec3 {
  // Hot path: called 3x per player per tick. The common case is "within the
  // limit", which needs NO root at all — compare squares and return before the
  // sqrt. Only the rare over-limit case pays for one sqrt. Math.hypot would be
  // slower here, not faster (measured ~1.5-2x vs sqrt on Node 24).
  const magnitudeSquared = vector.x * vector.x + vector.z * vector.z;
  if (magnitudeSquared <= maxMagnitude * maxMagnitude || magnitudeSquared <= 0.00001 * 0.00001) {
    return { ...vector };
  }
  const magnitude = Math.sqrt(magnitudeSquared);
  const scale = maxMagnitude / magnitude;
  return { x: vector.x * scale, y: vector.y, z: vector.z * scale };
}