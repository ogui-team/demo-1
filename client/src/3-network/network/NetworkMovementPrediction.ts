import { PHYSICS_CONSTANTS } from '../../PhysicsConstants';
import { Entity, Vector3 } from '../../1-kernel/core/Entity';
import { TerrainHeightProvider } from '../../0-foundation/foundation/TerrainHeightProvider';
import type { MovementFeelDebugConfig, MovementTuningConfig, ResolvedMovementTuningConfig } from './MovementTuningConfig';
import {
  applyMovementFeelDebugConfig,
  DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG,
  DEFAULT_MOVEMENT_TUNING_CONFIG,
} from './MovementTuningConfig';
import type { StatusMovementModifier } from './MovementModifierContracts';
import { assertFiniteVec3Dev } from './SimulationGuards';

/**
 * The player capsule's half-height on the client, i.e. how far the capsule
 * centre sits above the feet.
 *
 * IT IS `PLAYER_STANDING_HALF_HEIGHT`, NOT THE COLLISION RADIUS.
 *
 * This constant was `PLAYER_COLLISION_RADIUS` (0.8) with a docblock claiming
 * that was deliberate — "the server carries its own copy … on purpose". It is
 * not: both sides read the SAME `PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT`
 * (1.0), and the server clamps the authoritative position to
 * `surface + PLAYER_STANDING_HALF_HEIGHT` every tick
 * (`GameSession.sampleGroundHeight` → `MovementRuntime`). The avatar mesh
 * (`AvatarBuilder.avatarRootOffsetY`), the camera
 * (`syncCameraToLocalPlayerEntity`) and the spawn ground-correction all use
 * the same half-height too. This file was the only consumer that did not.
 *
 * Why nobody caught it: 0.8 == 1.6 / 2, so the radius-based half-height and
 * the literal capsule height agreed with each other to the digit — the client
 * was internally consistent and wrong ONLY against the server. Standing still
 * therefore held prediction 0.2 m below the authoritative Y: the avatar
 * rendered sunken into the ground, every reconciliation correction snapped it
 * back up, and gravity sank it again. "Character sinks into the ground every
 * couple of seconds."
 *
 * A recovery that re-seats the capsule centre on the ground must add exactly
 * this back — and `MovementCollisionContext.height` is a TOTAL height (the
 * collision authority halves it), which is what the two `*_CAPSULE_HEIGHT`
 * constants below express.
 */
const CLIENT_CAPSULE_HALF_HEIGHT = PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT;

/**
 * Total capsule heights to hand the collision authority (`height` is halved
 * there: `(options.height ?? …) * 0.5`). Derived from the same shared halves
 * the SERVER passes as halves to its `resolveMovement`, so prediction and
 * authority resolve against an identical body — including the crouch state,
 * where the old literals (0.9 vs half-height 0.9) disagreed by a full 0.45 m.
 */
const CLIENT_STANDING_CAPSULE_HEIGHT = PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT * 2;
const CLIENT_CROUCH_CAPSULE_HEIGHT = PHYSICS_CONSTANTS.PLAYER_CROUCH_HALF_HEIGHT * 2;

export interface MovementRuntimeState {
  velocity: Vector3;
  lastCorrectionDistance: number;
  lastCorrectionTick: number;
  sustainedHighDriftFrames: number;
  groundHeight: number;
  isAirborne: boolean;
  isCrouching: boolean;
  jumpRequested: boolean;
  sprintRequested: boolean;
  airControlEnabled: boolean;
  jumpBufferRemaining: number;
  coyoteTimeRemaining: number;
  /**
   * Air jumps left in this airborne spell. Client-side twin of the server's counter — both
   * reset from `PHYSICS_CONSTANTS.PLAYER_AIR_JUMPS_MAX` on landing, both spent by the same
   * rule. A buff that refunds air jumps writes this field (and the server's twin).
   */
  airJumpsRemaining: number;
  lastJumpImpulse: number;
  positionError: Vector3;
  positionErrorDecayRemaining: number;
  lastReconciliationTime: number;
  /**
   * The last position that was a real, finite place the player was standing.
   *
   * Kept so a position that goes non-finite can be recovered to where the
   * player actually was, instead of to a hard-coded origin. See the recovery
   * branch in `applyInput`.
   */
  lastValidPosition: Vector3 | null;
}

export interface MovementCollisionContext {
  entity: Entity;
  currentPosition: Vector3;
  desiredMovement: Vector3;
  input: Record<string, unknown>;
  dt: number;
  radius: number;
  height: number;
}

export interface MovementBinding {
  playerId: string;
  entity: Entity;
  movementSpeed?: number;
  acceleration?: number;
  collisionRadius?: number;
}

export interface MovementIntent {
  horizontalImpulse: number;
  direction: Vector3;
  jump?: boolean;
  crouch?: boolean;
  verticalImpulse?: number;
}

const MOVEMENT_JUMP_BUFFER_SECONDS = PHYSICS_CONSTANTS.PLAYER_JUMP_BUFFER_SECONDS;
const MOVEMENT_COYOTE_TIME_SECONDS = PHYSICS_CONSTANTS.PLAYER_COYOTE_TIME_SECONDS;

export interface SpatialPartitionAdapter {
  updateEntry(id: string, position: Vector3, options?: {
    radius?: number;
    tags?: string[];
    isActive?: boolean;
    lastUsedTime?: number;
  }): void;
}

export interface ApplyInputParams {
  binding: MovementBinding;
  input: Record<string, unknown>;
  dt: number;
  currentTick: number;
  movementState: Map<string, MovementRuntimeState>;
  collisionResolver: ((context: MovementCollisionContext) => Vector3) | null;
  movementFeelDebugConfigs: Map<string, MovementFeelDebugConfig>;
  resolvedMovementTuningScratch: ResolvedMovementTuningConfig;
  pendingMovementIntent: Map<string, MovementIntent>;
  resolveStatusMovementModifier: (playerId: string) => ResolvedStatusMovementModifier;
  localPlayerId: string | null;
  spatialPartition: SpatialPartitionAdapter;
}

export interface ApplyRotationParams {
  binding: MovementBinding;
  input: Record<string, unknown>;
  movementState: Map<string, MovementRuntimeState>;
  currentTick: number;
}

export interface ResolvedStatusMovementModifier {
  speedMultiplier: number;
  blockMovement: boolean;
  impulseOverride: Vector3 | null;
}

export function createMovementRuntimeState(tick: number): MovementRuntimeState {
  return {
    velocity: { x: 0, y: 0, z: 0 },
    lastCorrectionDistance: 0,
    lastCorrectionTick: tick,
    sustainedHighDriftFrames: 0,
    groundHeight: -999,
    isAirborne: false,
    isCrouching: false,
    jumpRequested: false,
    sprintRequested: false,
    airControlEnabled: true,
    jumpBufferRemaining: 0,
    coyoteTimeRemaining: 0,
    airJumpsRemaining: PHYSICS_CONSTANTS.PLAYER_AIR_JUMPS_MAX,
    lastJumpImpulse: 0,
    positionError: { x: 0, y: 0, z: 0 },
    positionErrorDecayRemaining: 0,
    lastValidPosition: null,
    lastReconciliationTime: Engine.time.now(),
  };
}

export function buildBaseMovementTuning(binding: MovementBinding | undefined): MovementTuningConfig {
  return {
    acceleration: binding?.acceleration ?? DEFAULT_MOVEMENT_TUNING_CONFIG.acceleration,
    deceleration: DEFAULT_MOVEMENT_TUNING_CONFIG.deceleration,
    maxSpeed: binding?.movementSpeed ?? DEFAULT_MOVEMENT_TUNING_CONFIG.maxSpeed,
    airControl: DEFAULT_MOVEMENT_TUNING_CONFIG.airControl,
    friction: DEFAULT_MOVEMENT_TUNING_CONFIG.friction,
    jumpImpulse: DEFAULT_MOVEMENT_TUNING_CONFIG.jumpImpulse,
    gravityScale: DEFAULT_MOVEMENT_TUNING_CONFIG.gravityScale,
  };
}

export function resolveMovementTuning(
  binding: MovementBinding | undefined,
  movementFeelDebugConfigs: Map<string, MovementFeelDebugConfig>,
  scratch: ResolvedMovementTuningConfig,
): ResolvedMovementTuningConfig {
  return applyMovementFeelDebugConfig(
    buildBaseMovementTuning(binding),
    movementFeelDebugConfigs.get(binding?.playerId ?? '') ?? DEFAULT_MOVEMENT_FEEL_DEBUG_CONFIG,
    scratch,
  );
}

export function normalizeStatusMovementModifier(modifier: StatusMovementModifier | null | undefined): StatusMovementModifier | null {
  if (!modifier) return null;

  const normalized: StatusMovementModifier = {};
  if (typeof modifier.speedMultiplier === 'number' && Number.isFinite(modifier.speedMultiplier)) {
    normalized.speedMultiplier = Math.max(0, modifier.speedMultiplier);
  }
  if (modifier.blockMovement === true) {
    normalized.blockMovement = true;
  }

  const impulseOverride = modifier.impulseOverride;
  if (impulseOverride
    && typeof impulseOverride.x === 'number'
    && typeof impulseOverride.y === 'number'
    && typeof impulseOverride.z === 'number') {
    normalized.impulseOverride = {
      x: impulseOverride.x,
      y: impulseOverride.y,
      z: impulseOverride.z,
    };
  }

  return normalized.speedMultiplier !== undefined
    || normalized.blockMovement === true
    || normalized.impulseOverride !== undefined
    ? normalized
    : null;
}

export function parseStatusMovementModifier(raw: unknown): StatusMovementModifier | null {
  if (!raw || typeof raw !== 'object') return null;
  return normalizeStatusMovementModifier(raw as StatusMovementModifier);
}

export function resolveStatusMovementModifier(
  playerId: string,
  statusMovementModifiers: Map<string, StatusMovementModifier>,
  derivedStatusMovementModifiers: Map<string, StatusMovementModifier>,
  debugStatusMovementModifiers: Map<string, StatusMovementModifier>,
): ResolvedStatusMovementModifier {
  const resolved: ResolvedStatusMovementModifier = {
    speedMultiplier: 1,
    blockMovement: false,
    impulseOverride: null,
  };

  mergeResolvedStatusMovementModifier(resolved, statusMovementModifiers.get(playerId));
  mergeResolvedStatusMovementModifier(resolved, derivedStatusMovementModifiers.get(playerId));
  mergeResolvedStatusMovementModifier(resolved, debugStatusMovementModifiers.get(playerId));
  return resolved;
}

export function mergeResolvedStatusMovementModifier(
  target: ResolvedStatusMovementModifier,
  modifier: StatusMovementModifier | undefined,
): void {
  if (!modifier) return;

  if (typeof modifier.speedMultiplier === 'number') {
    target.speedMultiplier = Math.min(target.speedMultiplier, Math.max(0, modifier.speedMultiplier));
  }
  if (modifier.blockMovement === true) {
    target.blockMovement = true;
    target.speedMultiplier = 0;
  }
  if (modifier.impulseOverride) {
    target.impulseOverride = {
      x: modifier.impulseOverride.x,
      y: modifier.impulseOverride.y,
      z: modifier.impulseOverride.z,
    };
  }
}

export function toStatusMovementModifier(resolved: ResolvedStatusMovementModifier): StatusMovementModifier | null {
  if (!resolved.blockMovement && resolved.speedMultiplier >= 0.999 && !resolved.impulseOverride) {
    return null;
  }

  const modifier: StatusMovementModifier = {};
  if (resolved.blockMovement) {
    modifier.blockMovement = true;
  }
  if (resolved.speedMultiplier < 0.999) {
    modifier.speedMultiplier = resolved.speedMultiplier;
  }
  if (resolved.impulseOverride) {
    modifier.impulseOverride = {
      x: resolved.impulseOverride.x,
      y: resolved.impulseOverride.y,
      z: resolved.impulseOverride.z,
    };
  }
  return modifier;
}

export function normalizePlanarIntentDirection(direction: Vector3): Vector3 {
  const length = Math.hypot(direction.x, direction.z);
  if (length <= 0.00001) {
    return { x: 0, y: 0, z: 0 };
  }
  return {
    x: direction.x / length,
    y: 0,
    z: direction.z / length,
  };
}

export function applyInput(params: ApplyInputParams): void {
  const {
    binding,
    input,
    dt,
    currentTick,
    movementState,
    collisionResolver,
    movementFeelDebugConfigs,
    resolvedMovementTuningScratch,
    pendingMovementIntent,
    resolveStatusMovementModifier,
    localPlayerId,
    spatialPartition,
  } = params;

  const runtime = movementState.get(binding.playerId) ?? createMovementRuntimeState(currentTick);
  const currentPosition = binding.entity.getPosition();
  /**
   * The raw coordinates, read BEFORE the validity guard.
   *
   * `isFiniteVector` is a type predicate, so inside `if (!isFiniteVector(...))`
   * the compiler has concluded this is `never` — the branch exists precisely
   * because the position is NOT a valid vector. Reading `.x` there is a type
   * error, and it is correct to be one: `Vector3` promises three finite
   * numbers, and the whole reason this branch runs is that the promise was
   * broken at runtime.
   *
   * So the numbers are lifted out first, where the type is still honest about
   * what it has. The alternative — dropping the predicate, or widening its
   * parameter — would buy the compiler's silence by making the type stop
   * describing the thing, and a recovery path that assumes its input was valid
   * is the exact bug this branch exists to handle.
   *
   * NOT `currentPosition?.x`. `Entity.getPosition()` returns a non-optional
   * `Vector3` (`Entity.ts:134`), so the optional chain adds nothing: these are
   * plain `number`s. What makes them unsafe is NaN and Infinity, not null —
   * `?.` guards the wrong failure and reads as if it guarded the real one.
   */
  const rawX = currentPosition.x;
  const rawZ = currentPosition.z;

  // THE WRITE BOUNDARY.
  //
  // `applyInput` is where a coordinate ENTERS the simulation from outside it — the
  // entity's transform, which a network snapshot, a teleport or a deserialised
  // state has already written. That makes this the one place where the guard
  // knows whose fault a NaN is, and therefore the only place where reporting it
  // is worth anything.
  //
  // It is a LOG and not a throw, and that is the whole argument for the pattern:
  // the branch below already recovers from exactly this condition, so an
  // exception here would replace a working recovery with a dead main loop and do
  // it at 60 Hz. The stack in the log is the part worth paying for — "a NaN
  // reached the solver" describes forty mistakes, and the stack names one.
  //
  // Compiles away entirely in production: the branch is on a module-level
  // constant, so the three `Number.isFinite` calls do not exist in a release
  // build either.
  assertFiniteVec3Dev(
    currentPosition.x, currentPosition.y, currentPosition.z,
    'NetworkMovementPrediction.applyInput(entity.getPosition())',
  );

  // The terrain sampler is NOT guarded here, and its absence is worth stating
  // rather than papering over: `ApplyInputParams` has no terrain sampler, because
  // the collision resolver owns the ground and this file only sees the movement
  // it produced. So the second boundary — a sampler answering NaN or a height
  // from a world that was just torn down — is NOT covered by this guard and
  // cannot be, without threading the sampler through the movement interface.
  //
  // That is a real gap rather than an oversight, and the honest place to close it
  // is where the sampler is REGISTERED (`NetworkSyncSystem.setTerrainHeightSampler`):
  // a sampler that has no heightfield yet can be refused there, once, instead of
  // being checked on every frame from inside the solver. It is noted here so the
  // next person looking for the missing guard finds that it was a decision.
  const safeDt = Number.isFinite(dt) ? Math.min(Math.max(dt, 1 / 240), 0.1) : 1 / 60;
  const entityRotation = binding.entity.getRotation();
  const yawCandidate = typeof input.yaw === 'number' ? input.yaw : entityRotation.y;
  const pitchCandidate = typeof input.pitch === 'number' ? input.pitch : entityRotation.x;
  const yaw = Number.isFinite(yawCandidate) ? yawCandidate : 0;
  const pitch = Number.isFinite(pitchCandidate) ? pitchCandidate : 0;
  if (!isFiniteVector(currentPosition)) {
    // Recover to the last position that was real ground, re-seated on the
    // terrain — NOT to a hard-coded origin.
    //
    // The old recovery was `setPosition({ x: 0, y: 0, z: 0 })`, which is a
    // single sentence describing three separate bugs: it put the player at the
    // geometric centre of the map, which on Aurelia is the middle of the
    // Crownspire keep; it wrote a constant Y of 0, ignoring the terrain
    // entirely, so the feet ended up below the courtyard floor; and it threw
    // away up to a full second of movement to do it. A player walking away
    // from spawn would suddenly be inside the castle, underground, and unable
    // to move — with the cause several files away from the symptom.
    //
    // Entity Y is the capsule centre, so the recovered Y needs the capsule's
    // half-height added back on top of the ground.
    console.error('[MovementDebug] Resetting invalid player position', {
      playerId: binding.playerId,
      currentPosition,
      lastValidPosition: runtime.lastValidPosition,
      input,
    });
    const fallback = runtime.lastValidPosition;
    const groundY = TerrainHeightProvider.getHeightAt(
      fallback ? fallback.x : rawX,
      fallback ? fallback.z : rawZ,
    );
    const recovered: Vector3 = {
      x: fallback ? fallback.x : rawX,
      y: Number.isFinite(groundY)
        ? groundY + CLIENT_CAPSULE_HALF_HEIGHT
        : PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
      z: fallback ? fallback.z : rawZ,
    };
    runtime.velocity = { x: 0, y: 0, z: 0 };
    runtime.groundHeight = recovered.y - CLIENT_CAPSULE_HALF_HEIGHT;
    runtime.isAirborne = false;
    runtime.airJumpsRemaining = PHYSICS_CONSTANTS.PLAYER_AIR_JUMPS_MAX;

    // THE RECOVERY MAY NOT POISON ITS OWN FALLBACK, and that was the bug in
    // this branch before it was guarded here.
    //
    // `rawX`/`rawZ` are NaN whenever the position is not finite — which is the
    // ONLY condition this branch runs under. And on the very first tick after a
    // rebind `lastValidPosition` is null, so `fallback` is null and `recovered`
    // is `{NaN, something, NaN}`. Writing THAT back made the fallback truthy and
    // NaN simultaneously, and from then on every later recovery took the
    // `fallback` branch and produced NaN again — a permanent loop that logs once
    // per frame and never converges, with a player who cannot move and a console
    // full of the same error.
    //
    // So the write is CONDITIONAL on the value being worth remembering. A
    // recovery that failed to produce a real position leaves the previous one
    // alone, which is strictly better: the next tick has a real fallback to try.
    if (isFiniteVector(recovered)) {
      runtime.lastValidPosition = { ...recovered };
      binding.entity.setPosition(recovered);
    } else {
      console.error(
        '[MovementDebug] Recovery produced a non-finite position; '
        + 'leaving the previous fallback in place rather than replacing it with NaN',
        { playerId: binding.playerId, recovered },
      );
    }
    movementState.set(binding.playerId, runtime);
    return;
  }
  // Recorded once the position is known good, so the recovery above has a real
  // place to return to. Only the local player is tracked: the recovery is
  // applied to this player's own entity, and tracking every remote player's
  // history would cost a vector per player for no consumer.
  if (binding.playerId === localPlayerId) {
    runtime.lastValidPosition = { ...currentPosition };
  }
  if (!isFiniteVector(runtime.velocity)) {
    console.error('[MovementDebug] Resetting invalid player velocity', {
      playerId: binding.playerId,
      velocity: runtime.velocity,
      input,
    });
    runtime.velocity = { x: 0, y: 0, z: 0 };
  }
  const tuning = resolveMovementTuning(binding, movementFeelDebugConfigs, resolvedMovementTuningScratch);
  const sprintRequested = input.sprint === true;
  const inlineMovementIntent = readInlineMovementIntent(input);
  const jumpRequested = inlineMovementIntent.jump;
  const crouchRequested = inlineMovementIntent.crouch
    && (!runtime.isAirborne || runtime.velocity.y <= 0 || currentPosition.y <= runtime.groundHeight + 0.05);
  // Crouch changes the capsule half-height (standing 1.0 → crouch 0.9).
  // position.y is the capsule CENTRE, so adjust it by the half-height delta to
  // keep the feet planted on the stand↔crouch toggle — without this the avatar
  // zips 0.1 m up on crouch and down on stand.
  const wasCrouching = runtime.isCrouching === true;
  if (crouchRequested !== wasCrouching) {
    const oldHalfHeight = wasCrouching
      ? PHYSICS_CONSTANTS.PLAYER_CROUCH_HALF_HEIGHT
      : PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT;
    const newHalfHeight = crouchRequested
      ? PHYSICS_CONSTANTS.PLAYER_CROUCH_HALF_HEIGHT
      : PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT;
    currentPosition.y += newHalfHeight - oldHalfHeight;
  }
  const airControlEnabled = input.airControl !== false;
  const sprintSpeedMultiplier = resolveSprintSpeedMultiplier(sprintRequested);
  const sprintAccelerationMultiplier = resolveSprintAccelerationMultiplier(sprintRequested);
  const crouchSpeedMultiplier = crouchRequested ? 0.5 : 1;
  // Analog stick magnitude. Default 1 (full speed) when absent — keyboard
  // input, an older emitter, or a replay — because "no magnitude" means "the
  // input has no analog dimension", NOT "stand still". The server's
  // `sanitizePlayerInput` clamps the SAME field into the same 0..1 range, so
  // prediction and authority read one definition of it; a client that scaled
  // speed while its authority did not would drift and reconcile forever.
  const rawAnalogMagnitude = input.moveMagnitude;
  const analogMagnitude = typeof rawAnalogMagnitude === 'number' && Number.isFinite(rawAnalogMagnitude)
    ? Math.min(1, Math.max(0, rawAnalogMagnitude))
    : 1;
  const speed = Number.isFinite(tuning.maxSpeed)
    ? Math.max(0, tuning.maxSpeed * sprintSpeedMultiplier * crouchSpeedMultiplier * analogMagnitude)
    : 0;
  const acceleration = Number.isFinite(tuning.acceleration)
    ? Math.max(0, tuning.acceleration * sprintAccelerationMultiplier * crouchSpeedMultiplier * analogMagnitude)
    : 0;
  const jumpPressed = jumpRequested && !runtime.jumpRequested;
  runtime.sprintRequested = sprintRequested;
  runtime.jumpRequested = jumpRequested;
  runtime.airControlEnabled = airControlEnabled;
  runtime.isCrouching = crouchRequested;

  const resolveCollision = (context: MovementCollisionContext): Vector3 => {
    if (!collisionResolver) return context.desiredMovement;
    try {
      const resolved = collisionResolver({ ...context, dt: safeDt });
      return isFiniteVector(resolved) ? resolved : context.desiredMovement;
    } catch (error) {
      console.error('[MovementDebug] Collision resolver failed; using uncoupled movement', {
        playerId: binding.playerId,
        error,
      });
      return context.desiredMovement;
    }
  };

  if (runtime.groundHeight < -100) {
    runtime.groundHeight = currentPosition.y;
  }

  // Cached height is only a fallback without geometry. Probe support every
  // step so elevated spawns and walking off ledges can actually fall.
  const supportProbe = 0.02;
  const supported = collisionResolver
    ? resolveCollision({
        entity: binding.entity,
        currentPosition,
        desiredMovement: { x: 0, y: -supportProbe, z: 0 },
        input,
        dt: safeDt,
        radius: binding.collisionRadius ?? 0.8,
        height: crouchRequested ? CLIENT_CROUCH_CAPSULE_HEIGHT : CLIENT_STANDING_CAPSULE_HEIGHT,
      }).y > -supportProbe + 0.000001
    : currentPosition.y <= runtime.groundHeight + PHYSICS_CONSTANTS.GROUND_DETECTION_THRESHOLD
      && runtime.velocity.y <= 0;
  if (supported) {
    runtime.groundHeight = currentPosition.y;
    runtime.velocity.y = 0;
    runtime.isAirborne = false;
    runtime.coyoteTimeRemaining = MOVEMENT_COYOTE_TIME_SECONDS;
    runtime.airJumpsRemaining = PHYSICS_CONSTANTS.PLAYER_AIR_JUMPS_MAX;
  } else {
    runtime.isAirborne = true;
    runtime.coyoteTimeRemaining = Math.max(0, runtime.coyoteTimeRemaining - safeDt);
  }

  if (jumpPressed) {
    runtime.jumpBufferRemaining = MOVEMENT_JUMP_BUFFER_SECONDS;
  } else {
    runtime.jumpBufferRemaining = Math.max(0, runtime.jumpBufferRemaining - safeDt);
  }

  let wishVelocity: Vector3 = { x: 0, y: 0, z: 0 };
  if (input.forward) { wishVelocity.x -= Math.sin(yaw) * speed; wishVelocity.z -= Math.cos(yaw) * speed; }
  if (input.backward) { wishVelocity.x += Math.sin(yaw) * speed; wishVelocity.z += Math.cos(yaw) * speed; }
  if (input.left) { wishVelocity.x -= Math.cos(yaw) * speed; wishVelocity.z += Math.sin(yaw) * speed; }
  if (input.right) { wishVelocity.x += Math.cos(yaw) * speed; wishVelocity.z -= Math.sin(yaw) * speed; }
  wishVelocity = clampMagnitude(wishVelocity, speed);

  if (Math.abs(wishVelocity.x) > 0.00001 || Math.abs(wishVelocity.z) > 0.00001) {
    const controlFactor = runtime.isAirborne
      ? (runtime.airControlEnabled ? tuning.airControl : 0)
      : 1;
    const velocityDelta = {
      x: wishVelocity.x - runtime.velocity.x,
      y: 0,
      z: wishVelocity.z - runtime.velocity.z,
    };
    const maxVelocityDelta = acceleration * Math.max(0, controlFactor) * safeDt;
    const appliedVelocityDelta = clampMagnitude(velocityDelta, maxVelocityDelta);
    const planarVelocity = clampMagnitude({
      x: runtime.velocity.x + appliedVelocityDelta.x,
      y: 0,
      z: runtime.velocity.z + appliedVelocityDelta.z,
    }, speed);
    runtime.velocity = {
      x: planarVelocity.x,
      y: runtime.velocity.y,
      z: planarVelocity.z,
    };
  } else {
    const planarVelocity = applyPlanarDamping(
      runtime.velocity,
      PHYSICS_CONSTANTS.PLAYER_DECELERATION,
      PHYSICS_CONSTANTS.PLAYER_FRICTION,
      safeDt,
    );

    if (Math.abs(planarVelocity.x) < 0.01 && Math.abs(planarVelocity.z) < 0.01) {
      runtime.velocity.x = 0;
      runtime.velocity.z = 0;
    } else {
      runtime.velocity.x = planarVelocity.x;
      runtime.velocity.z = planarVelocity.z;
    }
  }

  const intent = pendingMovementIntent.get(binding.playerId);
  let jumpImpulse = tuning.jumpImpulse;
  if (intent && (intent.horizontalImpulse > 0 || intent.jump || intent.crouch)) {
    if (intent.horizontalImpulse > 0) {
      const intentDirectionMagnitude = Math.hypot(intent.direction.x, intent.direction.z);
      if (intentDirectionMagnitude > 0.00001) {
        runtime.velocity.x += intent.direction.x * intent.horizontalImpulse;
        runtime.velocity.z += intent.direction.z * intent.horizontalImpulse;
      } else {
        console.warn('[MovementDebug] Ignored queued horizontal impulse with zero planar direction', {
          playerId: binding.playerId,
          intent,
          currentPosition,
        });
      }
    }
    if (intent.jump) {
      runtime.jumpBufferRemaining = MOVEMENT_JUMP_BUFFER_SECONDS;
      jumpImpulse = intent.verticalImpulse ?? tuning.jumpImpulse;
    }
    if (intent.crouch) {
      runtime.isCrouching = true;
    }
    pendingMovementIntent.delete(binding.playerId);
  }

  if (runtime.jumpBufferRemaining > 0 && (!runtime.isAirborne || runtime.coyoteTimeRemaining > 0)) {
    runtime.lastJumpImpulse = jumpImpulse;
    runtime.velocity.y = jumpImpulse;
    runtime.isAirborne = true;
    runtime.jumpBufferRemaining = 0;
    runtime.coyoteTimeRemaining = 0;
  } else if (
    runtime.jumpBufferRemaining > 0 &&
    runtime.isAirborne &&
    runtime.coyoteTimeRemaining <= 0 &&
    runtime.airJumpsRemaining > 0
  ) {
    // THE DOUBLE JUMP — the client twin of the server's air-jump branch. Identical rule,
    // identical impulse: a predicted jump the server would not take is a correction, so this
    // mirrors `MovementRuntime.ts` exactly rather than improvising.
    runtime.lastJumpImpulse = jumpImpulse;
    runtime.velocity.y = jumpImpulse;
    runtime.jumpBufferRemaining = 0;
    runtime.airJumpsRemaining -= 1;
  }

  // Gravity only applies while airborne. When supported on the ground the
  // collision resolver already seats the player on the surface; applying
  // gravity every frame pulls the player down into the ground and the
  // resolver has to push them back up, which is exactly the "gentle slide
  // into the floor" symptom when the visual terrain (placeholder) and the
  // collision heightfield (analytic) disagree during async terrain load.
  if (runtime.isAirborne) {
    runtime.velocity.y -= tuning.gravityScale * PHYSICS_CONSTANTS.PLAYER_GRAVITY * safeDt;
  }

  const statusMovementModifier = resolveStatusMovementModifier(binding.playerId);
  if (statusMovementModifier.blockMovement) {
    runtime.velocity.x = 0;
    runtime.velocity.z = 0;
  } else if (statusMovementModifier.speedMultiplier < 0.999) {
    runtime.velocity.x *= statusMovementModifier.speedMultiplier;
    runtime.velocity.z *= statusMovementModifier.speedMultiplier;
  }
  if (statusMovementModifier.impulseOverride) {
    runtime.velocity.x = statusMovementModifier.impulseOverride.x;
    runtime.velocity.z = statusMovementModifier.impulseOverride.z;
  }

  let movement: Vector3 = {
    x: runtime.velocity.x * safeDt,
    y: runtime.velocity.y * safeDt,
    z: runtime.velocity.z * safeDt,
  };
  if (collisionResolver) {
    const desiredYBeforeResolver = movement.y;
    movement = resolveCollision({
      entity: binding.entity,
      currentPosition,
      desiredMovement: movement,
      input,
      dt: safeDt,
      radius: binding.collisionRadius ?? 0.8,
      height: crouchRequested ? CLIENT_CROUCH_CAPSULE_HEIGHT : CLIENT_STANDING_CAPSULE_HEIGHT,
    });
    runtime.velocity = safeDt > 0
      ? { x: movement.x / safeDt, y: movement.y / safeDt, z: movement.z / safeDt }
      : runtime.velocity;

    // Floor detection via collision resolver: if the resolver clamped Y upward
    // (i.e., returned a less-negative delta than requested), the player's feet
    // hit a box surface.  Update groundHeight so the movement system knows where
    // the floor is — critical for elevated spawns and multi-level geometry.
    if (desiredYBeforeResolver < 0 && movement.y > desiredYBeforeResolver + 0.000001) {
      const detectedGroundY = currentPosition.y + movement.y;
      runtime.groundHeight = detectedGroundY;
      runtime.velocity.y = 0;
      runtime.isAirborne = false;
      runtime.coyoteTimeRemaining = MOVEMENT_COYOTE_TIME_SECONDS;
      runtime.airJumpsRemaining = PHYSICS_CONSTANTS.PLAYER_AIR_JUMPS_MAX;
    }
  }

  if (!isFiniteVector(movement) || !isFiniteVector(runtime.velocity)) {
    movement = { x: 0, y: 0, z: 0 };
    runtime.velocity = { x: 0, y: 0, z: 0 };
    runtime.jumpBufferRemaining = 0;
    runtime.coyoteTimeRemaining = 0;
    runtime.isAirborne = false;
  }

  const nextPosition: Vector3 = {
    x: currentPosition.x + movement.x,
    y: currentPosition.y + movement.y,
    z: currentPosition.z + movement.z,
  };
  if (!Number.isFinite(nextPosition.x) || !Number.isFinite(nextPosition.y) || !Number.isFinite(nextPosition.z)) {
    nextPosition.x = currentPosition.x;
    nextPosition.y = currentPosition.y;
    nextPosition.z = currentPosition.z;
    runtime.velocity = { x: 0, y: 0, z: 0 };
  }

  if (!collisionResolver && nextPosition.y <= runtime.groundHeight + PHYSICS_CONSTANTS.GROUND_DETECTION_THRESHOLD) {
    nextPosition.y = runtime.groundHeight;
    if (runtime.velocity.y <= 0) {
      runtime.velocity.y = 0;
      runtime.isAirborne = false;
      runtime.coyoteTimeRemaining = MOVEMENT_COYOTE_TIME_SECONDS;
      runtime.airJumpsRemaining = PHYSICS_CONSTANTS.PLAYER_AIR_JUMPS_MAX;
    }
  } else if (runtime.velocity.y < 0) {
    runtime.isAirborne = true;
  }

  binding.entity.setPosition(nextPosition);
  binding.entity.setRotation({
    ...binding.entity.getRotation(),
    x: pitch,
    y: yaw,
  });

  movementState.set(binding.playerId, runtime);
  spatialPartition.updateEntry(binding.entity.id, binding.entity.getPosition(), {
    radius: binding.collisionRadius ?? 0.8,
    tags: [binding.entity.type, binding.playerId === localPlayerId ? 'local' : 'networked'],
    isActive: binding.entity.isActive,
    lastUsedTime: binding.entity.lastUsedTime,
  });
}

export function applyRotation(params: ApplyRotationParams): void {
  const runtime = params.movementState.get(params.binding.playerId) ?? createMovementRuntimeState(params.currentTick);
  const entityRotation = params.binding.entity.getRotation();
  const yawCandidate = typeof params.input.yaw === 'number' ? params.input.yaw : entityRotation.y;
  const pitchCandidate = typeof params.input.pitch === 'number' ? params.input.pitch : entityRotation.x;
  const yaw = Number.isFinite(yawCandidate) ? yawCandidate : 0;
  const pitch = Number.isFinite(pitchCandidate) ? pitchCandidate : 0;
  const inlineMovementIntent = readInlineMovementIntent(params.input);
  runtime.velocity = { x: 0, y: 0, z: 0 };
  runtime.isCrouching = inlineMovementIntent.crouch;
  params.binding.entity.setRotation({
    ...params.binding.entity.getRotation(),
    x: pitch,
    y: yaw,
  });
  params.movementState.set(params.binding.playerId, runtime);
}

function readInlineMovementIntent(input: Record<string, unknown>): { jump: boolean; crouch: boolean } {
  const movementIntent = input.movementIntent;
  if (movementIntent && typeof movementIntent === 'object') {
    const raw = movementIntent as { jump?: unknown; crouch?: unknown };
    return {
      jump: typeof raw.jump === 'boolean' ? raw.jump : input.jump === true,
      crouch: typeof raw.crouch === 'boolean' ? raw.crouch : input.crouch === true,
    };
  }
  return {
    jump: input.jump === true,
    crouch: input.crouch === true,
  };
}

function applyPlanarDamping(velocity: Vector3, deceleration: number, friction: number, dt: number): Vector3 {
  const planarSpeed = Math.hypot(velocity.x, velocity.z);
  if (planarSpeed <= 0.00001) {
    return { x: 0, y: 0, z: 0 };
  }

  const speedDrop = Math.min(planarSpeed, (deceleration + planarSpeed * friction) * dt);
  const nextSpeed = Math.max(0, planarSpeed - speedDrop);
  const scale = planarSpeed > 0 ? nextSpeed / planarSpeed : 0;
  return {
    x: velocity.x * scale,
    y: 0,
    z: velocity.z * scale,
  };
}

function resolveSprintSpeedMultiplier(_sprintRequested: boolean): number {
  return 1;
}

function resolveSprintAccelerationMultiplier(_sprintRequested: boolean): number {
  return 1;
}

export function normalize(vector: Vector3): Vector3 {
  const length = Math.hypot(vector.x, vector.y, vector.z) || 1;
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
}

export function subtract(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function magnitude(vector: Vector3): number {
  return Math.hypot(vector.x, vector.y, vector.z);
}

export function lerpVector(from: Vector3, to: Vector3, alpha: number): Vector3 {
  return {
    x: from.x + (to.x - from.x) * alpha,
    y: from.y + (to.y - from.y) * alpha,
    z: from.z + (to.z - from.z) * alpha,
  };
}

export function isFiniteVector(vector: Vector3 | null | undefined): vector is Vector3 {
  return !!vector
    && Number.isFinite(vector.x)
    && Number.isFinite(vector.y)
    && Number.isFinite(vector.z);
}

export function angleDelta(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

function clampMagnitude(vector: Vector3, maxValue: number): Vector3 {
  const current = magnitude(vector);
  if (!Number.isFinite(current) || !Number.isFinite(maxValue) || maxValue <= 0) {
    return { x: 0, y: 0, z: 0 };
  }
  if (current <= maxValue || current <= 0.00001) {
    return { ...vector };
  }
  const scale = maxValue / current;
  return {
    x: vector.x * scale,
    y: vector.y * scale,
    z: vector.z * scale,
  };
}
