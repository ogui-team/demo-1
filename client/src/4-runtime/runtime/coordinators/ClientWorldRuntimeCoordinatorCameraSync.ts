import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { getCameraStateAdapter } from '../../../2-systems/camera/CameraStateAdapter';
import { PHYSICS_CONSTANTS } from '../../../PhysicsConstants';
import { LeanBank, MAX_LEAN_RADIANS } from '../../../2-systems/gameplay/systems/feel/LeanBank';
import type { NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';

export interface CameraSyncContext {
  engineController: { is(state: string): boolean };
  networkSyncSystem: NetworkSyncSystem;
  getLocalPlayerEntity: () => { getPosition(): { x: number; y: number; z: number }; getRotation(): { x: number; y: number; z: number } } | null;
  localStandCameraOffset: number;
  localCrouchCameraOffset: number;
  cameraMode: 'firstperson' | 'thirdperson' | 'hybrid';
  /**
   * The player's configured third-person boom length, in metres.
   *
   * Optional because callers that never enter third person do not have one.
   * When absent the historical constant applies; when present it is THE boom,
   * so the settings value and the drawn camera cannot disagree.
   */
  cameraBoomDistance?: number;
}

/** Boom distance behind the player for the third-person camera. */
export const THIRD_PERSON_BOOM_DISTANCE = 4.0;
/** Boom height above the player's feet for the third-person camera. */
export const THIRD_PERSON_BOOM_HEIGHT = 1.8;

/**
 * THE LEAN BANK, AND WHY IT IS SMALLER THAN THE SPEC'S EIGHT DEGREES
 * -----------------------------------------------------------------
 * The spec for this effect says the CHARACTER leans into a turn. There is no
 * character: `PlayerModelSystem` builds a six-box avatar for the local player and
 * then hides it, because the frontier camera rides inside the capsule's head and
 * the mode is first-person for everything except RTS (`cameraMode` below). A bank
 * written to a body nobody can see is a bank that does not exist.
 *
 * So it goes on the camera, which is the substitution every first-person game
 * makes, and it is the correct one here for a reason worth stating plainly:
 *
 *   A ROLL DOES NOT MOVE THE FORWARD AXIS.
 *
 * The camera still points exactly where it did. The aim raycast is built from the
 * camera through the centre of the screen, so the crosshair still resolves to the
 * same world point it did before — the horizon tilts around the aim, instead of
 * the aim tilting inside the horizon. That is precisely why this can be a
 * cosmetic spring here and could not be a spring on yaw or pitch: a lagged YAW
 * would put the reticle somewhere other than where the player is pointing.
 *
 * WHY A TENTH OF THE CEILING
 * --------------------------
 * `MAX_LEAN_RADIANS` is eight degrees, and that number is sized for a MOB body
 * that the player can see tip over — at ten the feet leave the ground on a mesh
 * with any width to it. None of that reasoning transfers to the camera. A bank
 * sized for a visible body is a large roll here, because the thing that reads as
 * weight on a body three metres away reads as a broken horizon from inside a
 * head: sweeping the mouse left to right tilted the world far enough to be
 * disorienting, which is the opposite of the "settles while you turn" the effect
 * exists for.
 *
 * The feed makes that worse than it looks, and this is the part worth knowing
 * before anyone tunes it: the bank is meant to follow changes in RUNNING
 * DIRECTION, and it is fed `localTransform.rotation.y` on the theory that this is
 * the body's facing rather than the view's. For the local player that transform
 * carries the view yaw — `syncPlayControllerToLocalRotation` below reads the view
 * back OUT of it — so a fast mouse sweep banks exactly as hard as a sprint pivot.
 * The lever is therefore the mouse, and the ceiling has to be small enough to
 * survive that.
 *
 * At 0.8° a hard flick still reads as the camera settling into a turn, and the
 * horizon is level enough to aim on. `LeanBank` scales its gain with the ceiling,
 * so this one constant is the whole dial: raising it brings the mob-sized eight
 * degrees back, and it applies to first- and third-person alike.
 *
 * THE RULE THIS SITS UNDER
 * ------------------------
 * `feel/INTEGRATION.md` §3: no spring on anything that feeds the input payload,
 * because a lagged yaw diverged multiplayer prediction and reconciliation yanked
 * the player backwards. A camera-ONLY spring is explicitly allowed by that same
 * note, and this is one: the roll is added on the way OUT to
 * `cameraAdapter.applySnapshot` and never read back by anything that produces
 * input. The `playViewRotation` above is untouched.
 *
 * Module-scoped because there is exactly one local camera. Handing it an instance
 * would mean threading a constructor parameter through the coordinator for a value
 * with one owner.
 */
const cameraLeanBank = new LeanBank({ maxLeanRadians: MAX_LEAN_RADIANS / 10 });

/** The one key this bank has; a bank is per-body and there is one body. */
const CAMERA_LEAN_KEY = 'local';

/** Real seconds, for the yaw rate. See the note in `advanceCameraLean`. */
let lastCameraLeanAt = 0;

/** Debug: world-space line marking the local camera's current view ray. */
let cameraDebugLine: THREE.Line | null = null;
let cameraDebugLineTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Draw a world-space debug line from `origin` along `direction` for `maxDistance`.
 *
 * Debug-only LOS aid: marks the camera's current view ray so the player can see
 * what they are actually aiming at. The line is transient — removed on a timer.
 */
export function drawCameraDebugLine(origin: THREE.Vector3, direction: THREE.Vector3, maxDistance: number): void {
  try {
    const scene = Engine.getEngineScene();
    if (!scene) return;

    // ONE reused line, updated in place. This is called every frame from
    // camera sync; the previous version disposed the old geometry/material
    // and allocated fresh ones (plus a setTimeout) per call — continuous
    // GPU alloc/free churn in the shipped play path for a debug aid.
    if (!cameraDebugLine) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        'position',
        new THREE.BufferAttribute(new Float32Array(6), 3).setUsage(THREE.DynamicDrawUsage),
      );
      const material = new THREE.LineBasicMaterial({ color: 0x00ff00, depthTest: false });
      cameraDebugLine = new THREE.Line(geometry, material);
      cameraDebugLine.name = '__debugCameraLos__';
      cameraDebugLine.frustumCulled = false;
    }
    const line = cameraDebugLine;
    if (line.parent !== scene) scene.add(line);

    const positions = line.geometry.getAttribute('position') as THREE.BufferAttribute;
    positions.setXYZ(0, origin.x, origin.y, origin.z);
    positions.setXYZ(1,
      origin.x + direction.x * maxDistance,
      origin.y + direction.y * maxDistance,
      origin.z + direction.z * maxDistance);
    positions.needsUpdate = true;

    // Single re-armed expiry timer (was one uncleared setTimeout per call).
    if (cameraDebugLineTimer !== null) clearTimeout(cameraDebugLineTimer);
    cameraDebugLineTimer = setTimeout(() => {
      if (cameraDebugLine === line) {
        line.removeFromParent();
        cameraDebugLineTimer = null;
      }
    }, 1000);
  } catch {
    return;
  }
}

/**
 * Bank the camera for one frame.
 *
 * Fed the BODY yaw rather than the view yaw. The spec is about changing running
 * direction, and the view yaw leads the body in every first-person game — feeding
 * it would make a mouse flick lean the player into a turn they never made.
 * `localTransform.rotation` is the body's own facing, and it is the honest feed
 * even where the engine also folds the view into it. Read the note above: for the
 * LOCAL player the engine does fold the view in, which is why the ceiling is a
 * tenth of the mob figure and not equal to it.
 *
 * Returns 0 outside play mode and in fly mode. Fly is not a stylistic choice:
 * `PlayController.updateFlyMode` derives its strafe basis from
 * `camera.getWorldDirection()` crossed with world up, so a rolled camera would
 * tilt the flight plane and make strafing depend on how the horizon happened to
 * be leaning.
 */
function advanceCameraLean(yaw: number, leanDt: number): number {
  if (!Number.isFinite(yaw) || !(leanDt > 0)) return 0;
  return cameraLeanBank.update(CAMERA_LEAN_KEY, yaw, leanDt);
}

export function syncCameraToLocalPlayerEntity(context: CameraSyncContext): void {
  if (Engine.getEngineMode() !== 'play' || !context.engineController.is('in_game')) {
    return;
  }

  // Fly mode drives the camera transform directly (PlayController.updateFlyMode);
  // the sync-back to the player entity must not fight it, or the camera snaps
  // back to the player every frame while flying. Reuse the existing inFlyMode
  // read (also used below for the lean roll) as the guard.
  const inFlyMode = Engine.getPlayController()?.isFlyModeEnabled() === true;
  if (inFlyMode) return;

  const localTransform = context.networkSyncSystem.getLocalPlayerTransform();
  const localEntity = context.getLocalPlayerEntity();
  const cameraAdapter = getCameraStateAdapter();
  if (!cameraAdapter || (!localTransform && !localEntity)) return;

  const playViewRotation = Engine.getPlayController()?.getViewRotation();
  const isCrouching = context.networkSyncSystem.getLocalResolvedMovementState()?.isCrouching ?? false;
  // Eye height ABOVE THE PLAYER'S FEET. Both branches below are heights above
  // the ground the player stands on, so they are measured from the FEET.
  const cameraHeightOffset = isCrouching
    ? context.localCrouchCameraOffset
    : context.localStandCameraOffset;

  const cameraMode = context.cameraMode ?? 'firstperson';

  const playerPosition = localTransform?.position ?? localEntity?.getPosition() ?? { x: 0, y: 0, z: 0 };
  //
  // THE CENTRE → FEET CONVERSION. `playerPosition.y` is the capsule's CENTRE:
  // `PLAYER_STANDING_HALF_HEIGHT` documents the convention outright ("centre
  // convention"), the arena spawns sit at `y = 1` on a slab whose top is `y = 0`,
  // and Aurelia's spawn is `surface(2.9) + 1.0 = 3.9`. The docblock above this
  // function USED TO CLAIM "the player entity's origin is at the feet", and that
  // claim was false — which is why the camera floated a metre above every
  // player: adding an eye height of 1.65 to a centre at `surface + 1.0` put the
  // eye at `surface + 2.65`, one whole half-height too high, on top of the
  // avatar-root bug (see AvatarBuilder.avatarRootOffsetY — the same wrong
  // premise, a second consumer).
  //
  // The conversion is one subtraction, applied once per frame. Crouch changes
  // the capsule half-height, so the centre-→-feet conversion must use the
  // half-height of the CURRENT stance: standing centre is surface + 1.0,
  // crouch centre is surface + 0.9, and either way subtracting that stance's
  // half-height lands the feet on the surface the eye height is measured from.
  const playerFeetY = playerPosition.y - (isCrouching
    ? PHYSICS_CONSTANTS.PLAYER_CROUCH_HALF_HEIGHT
    : PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT);
  const viewRotation = playViewRotation
    ?? localTransform?.rotation
    ?? localEntity?.getRotation()
    ?? { x: 0, y: 0, z: 0 };

  // The bank, computed BEFORE either camera branch below and applied to the
  // rotation that both of them hand to the adapter. Rolling in one place means
  // first-person and third-person bank identically; rolling inside each branch
  // would guarantee they drift apart the first time one of them changes.
  const nowSeconds = typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now() / 1000
    : 0;
  // REAL seconds, not a frame delta handed in: this function has none, and the
  // loop's own delta is scaled by the engine time scale and by the bullet-time
  // ramp, so a lean would change strength every time the game slowed down.
  const leanDt = nowSeconds > 0 && lastCameraLeanAt > 0
    ? Math.min(Math.max(nowSeconds - lastCameraLeanAt, 0), 0.1)
    : 0;
  if (nowSeconds > 0) lastCameraLeanAt = nowSeconds;

  const leanRoll = inFlyMode ? 0 : advanceCameraLean(localTransform?.rotation?.y ?? viewRotation.y, leanDt);
  const leanedRotation = leanRoll === 0
    ? viewRotation
    : { x: viewRotation.x, y: viewRotation.y, z: viewRotation.z + leanRoll };

  // --- First-Person Camera: the camera rides inside the capsule's head ---
  if (cameraMode === 'firstperson') {
    // WAS `Math.max(playerPosition.y, 1.6)`: an ABSOLUTE world-space floor. Any
    // spawn below y=1.6 (Aurelia's coastline and lowlands sit around y=0, and
    // the meadow outpost is flattened to 2.9 but the terrain around it is not)
    // put the camera ABOVE the player's head instead of in it, and the crouch
    // offset was ignored entirely. A relative eye height is both the correct
    // quantity and the one that tracks the capsule on hills.
    const cameraPosition = {
      x: playerPosition.x,
      y: playerFeetY + cameraHeightOffset,
      z: playerPosition.z,
    };
    const forwardFromView = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(viewRotation.x, viewRotation.y, viewRotation.z, 'YXZ'));
    drawCameraDebugLine(new THREE.Vector3(cameraPosition.x, cameraPosition.y, cameraPosition.z), forwardFromView, 150);

    cameraAdapter.applySnapshot({
      position: cameraPosition,
      rotation: leanedRotation,
    }, 'game');
    return;
  }

  // --- Third-Person Camera: boom behind the player along the aim direction ---
  //
  // The old branch offset by the TRANSFORM's body yaw, discarded the
  // `lookAtTarget` it had just computed, and hard-clamped the player's Y to
  // `>= 1.0`. The result was a camera parked on a ring around the capsule
  // pointing wherever the body happened to face. Deriving the boom from the
  // VIEW rotation instead keeps the aim intact, so the player stays framed in
  // front of the camera, and the vertical component is taken from the fixed
  // boom height so looking down cannot drive the camera through the floor.
  // A roll about the forward axis does not move that axis, so the boom is derived
  // from the UNROLLED view rotation and the bank is applied to the orientation the
  // camera ends up in. Deriving the boom from the rolled rotation would work — the
  // forward vector is unchanged — but it would make the boom depend on a cosmetic
  // value, and the next person to change the lean would then be editing camera
  // placement without being told.
  const viewEuler = new THREE.Euler(viewRotation.x, viewRotation.y, viewRotation.z, 'YXZ');
  const forward = new THREE.Vector3(0, 0, -1).applyEuler(viewEuler);
  const horizontalLength = Math.hypot(forward.x, forward.z);
  // The settings value when the caller has one. A second hardcoded boom here
  // meant the player could change the boom in the menu and watch the camera
  // ignore it -- the constant was the only thing this branch ever read.
  const boomDistance = context.cameraBoomDistance ?? THIRD_PERSON_BOOM_DISTANCE;
  const boomScale = horizontalLength > 1e-4 ? boomDistance / horizontalLength : 0;

  const cameraPosition = {
    x: playerPosition.x - forward.x * boomScale,
    y: playerFeetY + THIRD_PERSON_BOOM_HEIGHT,
    z: playerPosition.z - forward.z * boomScale,
  };

  drawCameraDebugLine(new THREE.Vector3(cameraPosition.x, cameraPosition.y, cameraPosition.z), forward, 150);

  cameraAdapter.applySnapshot({
    position: cameraPosition,
    rotation: leanedRotation,
  }, 'game');
}

export function syncPlayControllerToLocalRotation(context: CameraSyncContext): void {
  const localTransform = context.networkSyncSystem.getLocalPlayerTransform();
  if (!localTransform) return;
  Engine.getPlayController()?.setViewRotation(localTransform.rotation);
}
