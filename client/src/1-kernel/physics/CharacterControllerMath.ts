// File: client/src/1-kernel/physics/CharacterControllerMath.ts
// Phase 3 — Physics & Collision Core.
//
// Kinematic Character Controller math: step height, slope limits, wall
// sliding and ground detection. Pure vector math operating on `Vec3` from the
// kernel runtime math module — no render, DOM or three.js imports.
//
// Design rules:
//  - Data-driven only: pure functions, same inputs → same outputs.
//  - All angles in degrees (public API); radians internally.
//  - Deterministic, allocation-light (fresh Vec3 per call only).

import { Vec3 } from '@engine/1-kernel/core/runtime';

export type Vec3Like = { x: number; y: number; z: number };

function toVec3(v: Vec3Like): Vec3 {
  return new Vec3(v.x, v.y, v.z);
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EPS = 1e-6;

/** Result of ground detection. */
export interface GroundResult {
  readonly grounded: boolean;
  readonly groundNormal: Vec3;
  /** Cosine of the slope angle (1 = flat, 0 = vertical). */
  readonly slopeCosine: number;
  readonly slopeAngleDeg: number;
  /** Whether the slope exceeds maxSlopeAngle (too steep to stand on). */
  readonly tooSteep: boolean;
}

/** Result of sliding a motion vector against a wall. */
export interface SlideResult {
  readonly slide: Vec3; // motion projected onto the plane perpendicular to normal
  readonly normal: Vec3;
  readonly dotWithNormal: number; // cos of angle between motion and normal
}

/**
 * Compute the slide vector: the component of `motion` perpendicular to
 * `wallNormal`. Used when the controller hits a wall — the motion slides
 * along the wall instead of stopping dead.
 *
 * @param motion   Intended motion vector.
 * @param wallNormal Unit normal of the surface hit (points out of the surface).
 * @returns The motion projected onto the tangent plane.
 */
export function slideVector(motion: Vec3Like, wallNormal: Vec3Like): SlideResult {
  const m = toVec3(motion);
  const n = toVec3(wallNormal).normalize();
  const dot = m.dot(n);
  const slide = m.subtract(n.scale(dot));
  return { slide, normal: n, dotWithNormal: dot };
}

/**
 * Ground detection from a surface normal.
 *
 * @param groundNormal Unit normal of the surface beneath the controller.
 * @param maxSlopeAngle Maximum walkable slope angle in degrees.
 * @returns GroundResult with grounded flag, slope angle and steepness.
 */
export function detectGround(
  groundNormal: Vec3Like,
  maxSlopeAngle: number,
): GroundResult {
  const n = toVec3(groundNormal).normalize();
  // Slope cosine = dot of normal with world up (0,1,0). 1 = flat, 0 = vertical.
  const slopeCosine = n.y;
  const slopeAngleDeg = Math.acos(Math.max(-1, Math.min(1, slopeCosine))) * RAD_TO_DEG;
  const tooSteep = slopeAngleDeg > maxSlopeAngle + EPS;
  const grounded = n.y > 0 && !tooSteep;
  return {
    grounded,
    groundNormal: n,
    slopeCosine,
    slopeAngleDeg,
    tooSteep,
  };
}

/**
 * Slide a motion vector down a slope while respecting maxSlopeAngle.
 *
 * When standing on a slope steeper than maxSlopeAngle, the controller should
 * slide downhill. This computes the downhill slide direction and magnitude
 * scaled by how far the slope exceeds the limit.
 *
 * @param groundNormal Unit normal of the surface.
 * @param maxSlopeAngle Maximum walkable slope angle in degrees.
 * @returns Slide vector (downhill, zero when flat or below limit).
 */
export function slopeSlide(groundNormal: Vec3Like, maxSlopeAngle: number): Vec3 {
  const n = toVec3(groundNormal).normalize();
  const slopeCosine = n.y;
  const slopeAngleDeg = Math.acos(Math.max(-1, Math.min(1, slopeCosine))) * RAD_TO_DEG;
  if (slopeAngleDeg <= maxSlopeAngle + EPS) return new Vec3(0, 0, 0);

  // Downhill direction = normalize(projection of world-down onto the tangent plane).
  const down = new Vec3(0, -1, 0);
  const downhill = down.subtract(n.scale(down.dot(n))).normalize();
  // Scale by excess steepness (0 at the limit, 1 at vertical).
  const excess = Math.min(1, (slopeAngleDeg - maxSlopeAngle) / (90 - maxSlopeAngle));
  return downhill.scale(excess);
}

/**
 * Attempt a step-up: given horizontal motion and a vertical step, return the
 * adjusted motion if the step fits within stepHeight, else the original
 * horizontal motion.
 *
 * Used when the controller walks into a low ledge: try moving up by
 * stepHeight while keeping the horizontal component.
 *
 * @param horizontalMotion  Intended horizontal movement (x/z).
 * @param stepUp            Desired vertical step (positive = up).
 * @param stepHeight        Maximum allowed step height.
 * @param ledgeHeight       Actual height of the ledge in front.
 * @returns { motion, stepped } — adjusted motion and whether a step occurred.
 */
export function stepUp(
  horizontalMotion: Vec3Like,
  stepUp: number,
  stepHeight: number,
  ledgeHeight: number,
): { motion: Vec3; stepped: boolean } {
  const hm = toVec3(horizontalMotion);
  const canStep = ledgeHeight > 0 && ledgeHeight <= stepHeight + EPS && stepUp <= stepHeight + EPS;
  if (!canStep) {
    // No step: keep horizontal motion, zero vertical.
    return { motion: new Vec3(hm.x, 0, hm.z), stepped: false };
  }
  return { motion: new Vec3(hm.x, stepUp, hm.z), stepped: true };
}

/**
 * Snap a position to the ground: given a downward raycast hit, return the
 * adjusted position resting on the surface with a small offset to prevent
 * sinking.
 *
 * @param position    Controller position (feet center).
 * @param hitPoint    Raycast hit point on the ground.
 * @param hitNormal   Ground normal at the hit.
 * @param skinWidth   Small offset above the surface (default 0.01).
 * @returns Adjusted position resting on the ground.
 */
export function snapToGround(
  position: Vec3Like,
  hitPoint: Vec3Like,
  hitNormal: Vec3Like,
  skinWidth = 0.01,
): Vec3 {
  const p = toVec3(position);
  const hp = toVec3(hitPoint);
  const n = toVec3(hitNormal).normalize();
  return hp.add(n.scale(skinWidth));
}

/**
 * Clamp a motion vector's vertical component so the controller cannot move
 * faster than maxStepSpeed vertically (e.g. to prevent tunneling through
 * ceilings when stepping up).
 *
 * @param motion    Intended motion.
 * @param maxStepSpeed Max vertical speed per step.
 * @returns Motion with vertical component clamped.
 */
export function clampVertical(motion: Vec3Like, maxStepSpeed: number): Vec3 {
  const m = toVec3(motion);
  const y = Math.max(-maxStepSpeed, Math.min(maxStepSpeed, m.y));
  return new Vec3(m.x, y, m.z);
}
