/**
 * virtualStickMath — the pure geometry behind the on-screen movement knobs.
 *
 * WHY THIS IS A MODULE AND NOT METHODS ON PlayController
 * -----------------------------------------------------
 * The stick's feel is the part of the touch controls that must be TESTABLE
 * without a DOM: a deadzone curve cannot be verified by clicking a button in a
 * browser and saying "feels right". Every decision below is a pure function of
 * (pointer offset, settings), so the knob can be pinned by unit tests — the
 * same standard the rest of the engine holds its math to.
 *
 * WHAT THE OLD KNOBS GOT WRONG
 * -----------------------------
 * The sticks used to feed `forward/backward/left/right` BOOLEANS through a
 * deadzone: a stick deflected 30% was a stick deflected 100%, so walking was
 * impossible and every step was a full-speed step. The look stick had NO
 * deadzone at all, so a resting finger centimetres off centre rotated the
 * camera forever. Both are fixed here:
 *
 *   move stick → radial deadzone, then the remaining deflection IS the speed
 *                (analog magnitude, 0..1, carried alongside the booleans),
 *   look stick → radial deadzone plus a squared response curve, so fine aim
 *                near the centre is possible and the rim stays fast.
 */

/** Radial deadzone for the MOVE stick, as a fraction of the pad radius. */
export const VIRTUAL_STICK_MOVE_DEADZONE = 0.2;

/**
 * Radial deadzone for the LOOK stick. Larger than the move deadzone because a
 * resting thumb sits closer to centre on the look pad than a walking thumb
 * does on the move pad, and camera drift is far more noticeable than a slight
 * delay before walking starts.
 */
export const VIRTUAL_STICK_LOOK_DEADZONE = 0.15;

/**
 * Response exponent for the look stick. 2 = quadratic: half deflection is a
 * quarter of the turn rate, which is what makes fine aim possible, while the
 * pad rim still delivers the full rate for fast turns.
 */
export const VIRTUAL_STICK_LOOK_RESPONSE = 2;

export interface StickAxis {
  /** Signed horizontal axis, −1..1 after the deadzone remap. */
  x: number;
  /** Signed vertical axis, −1..1 after the deadzone remap. */
  y: number;
  /** Radial magnitude of the axis, 0..1 after the deadzone remap. */
  magnitude: number;
}

const NEUTRAL_AXIS: StickAxis = { x: 0, y: 0, magnitude: 0 };

/**
 * Apply a RADIAL deadzone to a stick offset and re-normalise what is left.
 *
 * Radial rather than per-axis, because a per-axis deadzone makes the diagonal
 * directions dead in a square and alive along the axes — the classic "the
 * diagonals feel sticky" knob bug. The returned magnitude is the analog speed
 * the stick is asking for: 0 inside the deadzone, 1 at the rim.
 */
export function applyRadialDeadzone(x: number, y: number, deadzone: number): StickAxis {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return NEUTRAL_AXIS;
  const length = Math.hypot(x, y);
  if (length <= 0) return NEUTRAL_AXIS;
  if (length > 1) {
    // Beyond the rim: clamp direction, full magnitude.
    return { x: x / length, y: y / length, magnitude: 1 };
  }
  if (length <= deadzone) return NEUTRAL_AXIS;
  const magnitude = (length - deadzone) / (1 - deadzone);
  return { x: (x / length) * magnitude, y: (y / length) * magnitude, magnitude };
}

/**
 * The look rate for a deflected axis after the response curve.
 *
 * `sign * |value|^exponent`: the sign is applied AFTER the exponent, so the
 * curve is symmetric about zero and a negative deflection cannot come back
 * positive (a `Math.pow` of a negative base is NaN — the classic).
 */
export function applyLookResponse(value: number, exponent: number = VIRTUAL_STICK_LOOK_RESPONSE): number {
  if (!Number.isFinite(value) || value === 0) return 0;
  const sign = value < 0 ? -1 : 1;
  return sign * Math.pow(Math.min(1, Math.abs(value)), exponent);
}

/**
 * The analog speed magnitude for the movement payload.
 *
 * Keyboard input has no magnitude — a key is either down or it is not — so a
 * keyboard-driven frame is always full speed (1). The stick contributes its
 * remapped magnitude. The keyboard WINS when both are active: a player
 * pressing W while leaning the stick is asking to run, and a half-deflected
 * stick must not silently slow a keyboard run.
 */
export function resolveMoveMagnitude(keyboardActive: boolean, stickMagnitude: number): number {
  if (keyboardActive) return 1;
  if (!Number.isFinite(stickMagnitude) || stickMagnitude <= 0) return 0;
  return Math.min(1, stickMagnitude);
}

/**
 * The touch look speed in px/second, from the settings slider.
 *
 * `touchSensitivity` is a multiplier the settings panel has always offered
 * (0.5–2.0) and that NOTHING read — a control that changed nothing. This is
 * its consumer. The clamp keeps a corrupted or hand-edited localStorage value
 * from turning the look pad into either a brick or a spinning top.
 */
export function resolveTouchLookSpeed(basePixelsPerSecond: number, touchSensitivity: number): number {
  const sensitivity = Number.isFinite(touchSensitivity) ? Math.min(3, Math.max(0.25, touchSensitivity)) : 1;
  return basePixelsPerSecond * sensitivity;
}

/**
 * Pitch clamp for a mouse/drag look: a little short of straight up.
 *
 * Exactly `PI / 2` would put the camera on the gimbal singularity Euler angles
 * exist to avoid, where the view flips 180° for zero input; the margin keeps a
 * player who looks straight up from dislocating their own horizon.
 */
export const MAX_LOOK_PITCH = Math.PI / 2.5;

/**
 * The mouse-look sensitivity multiplier, clamped.
 *
 * The clamp is not decoration: the value round-trips through localStorage, so
 * a hand-edited or half-written `mouseSensitivity` is data the engine will
 * eventually read. 0.1…3 is the range the settings slider offers.
 */
export function resolveLookSensitivity(mouseSensitivity: number): number {
  return Number.isFinite(mouseSensitivity) ? Math.min(3, Math.max(0.1, mouseSensitivity)) : 1;
}

export interface LookDeltaOptions {
  /** Base radians turned per pixel of mouse travel. */
  rotationSpeed: number;
  /** Player multiplier from the settings panel. Defaults to 1. */
  sensitivity?: number;
  /** Invert the vertical axis (mouse up = look down). */
  invertY?: boolean;
  /** Invert the horizontal axis (mouse right = look left). */
  invertX?: boolean;
}

export interface LookRotation {
  pitch: number;
  yaw: number;
}

/**
 * Apply a mouse/drag look delta, with the settings panel's invert and
 * sensitivity knobs applied.
 *
 * Pure so the two knobs the settings panel offers can be pinned by tests:
 * until the invert existed, "Invert" was a word on a button that flipped a
 * sign nobody read. The sign flip lived here and nowhere else, and the
 * sensitivity multiplies the SAME per-pixel rate rather than re-tuning the
 * controller's own `rotationSpeed` — one base rate, one player multiplier.
 *
 * The pitch clamp is the gimbal guard from {@link MAX_LOOK_PITCH}; yaw is
 * unbounded because a full turn is a full turn.
 */
export function applyLookDeltaToRotation(
  pitch: number,
  yaw: number,
  movementX: number,
  movementY: number,
  options: LookDeltaOptions,
): LookRotation {
  if (!Number.isFinite(movementX) || !Number.isFinite(movementY)) return { pitch, yaw };
  const scale = options.rotationSpeed * resolveLookSensitivity(options.sensitivity ?? 1);
  const dx = options.invertX ? -movementX : movementX;
  const dy = options.invertY ? -movementY : movementY;
  return {
    pitch: Math.max(-MAX_LOOK_PITCH, Math.min(MAX_LOOK_PITCH, pitch - dy * scale)),
    yaw: yaw - dx * scale,
  };
}

/** The two joystick layouts the settings panel offers. */
export type VirtualJoystickStyle = 'Fixed' | 'Dynamic';

/**
 * Where a DYNAMIC pad is placed so it stays fully on screen.
 *
 * A dynamic joystick spawns where the finger lands, which near a screen edge
 * would put half the pad off-viewport — and the thumb would then be measuring
 * against a centre it cannot see. Clamping the CENTRE (not the corner) keeps
 * the whole pad visible while still honouring "where I touched".
 */
export function clampDynamicPadCenter(
  touchX: number,
  touchY: number,
  padRadius: number,
  viewportWidth: number,
  viewportHeight: number,
  bottomInset: number,
): { x: number; y: number } {
  const minX = padRadius;
  const maxX = Math.max(padRadius, viewportWidth - padRadius);
  const minY = padRadius;
  const maxY = Math.max(padRadius, viewportHeight - bottomInset - padRadius);
  return {
    x: Math.min(maxX, Math.max(minX, touchX)),
    y: Math.min(maxY, Math.max(minY, touchY)),
  };
}
