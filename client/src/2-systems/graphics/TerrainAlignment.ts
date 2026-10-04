/**
 * TERRAIN ALIGNMENT — how a body is stood on a slope without a bone chain.
 *
 * WHAT IT REPLACES
 * ----------------
 * Two-bone IK. The correct answer to "the mob's left foot is 30 cm into the
 * hillside" is to solve for the leg, and doing that per frame for 200 mobs costs
 * more than the entire rest of the crowd. What actually reads on screen is much
 * coarser: a body that visibly follows the ground it is standing on, at three
 * hundred mobs, for the cost of four height samples and a quaternion.
 *
 * WHY FOUR SAMPLES AND NOT THREE
 * ------------------------------
 * The classic "three-point" version samples the left foot, the right foot and the
 * root, then takes `(P_L - P_C) × (P_R - P_C)`. On a heightfield with the feet
 * offset along a single axis and the root directly above the midpoint, all three
 * points lie in one vertical plane, the two edge vectors span that plane, and
 * their cross product comes out with a ZERO Y component — it is the plane's own
 * normal, not the terrain's. The construction only yields a usable normal when
 * the three points are genuinely non-collinear, which on a heightfield means the
 * root has to be lifted off the ground by a leg length rather than sampled from
 * the terrain at all.
 *
 * A central difference takes the same information straight off the field instead
 * of reconstructing it from samples: `n = normalize(-∂h/∂x, 1, -∂h/∂z)`. That is
 * exactly the analytic surface normal, it cannot degenerate, and central rather
 * than forward differences matter here — a forward difference is offset by half a
 * span, so the mob's tilt always lags the hill it is walking across by exactly
 * half a stride.
 *
 * WHY A MAXIMUM TILT
 * ------------------
 * A cliff face produces a normal pointing nearly sideways, and a body aligned to
 * it lies down. That is mathematically right and visually absurd: the mob is
 * standing on a path, not falling off a wall, and a tilted mob also reads as
 * damaged — which is a state the engine already spends on the hit flash and
 * cannot spend twice.
 */

import * as THREE from 'three';

/**
 * Metres either side of the body that the slope is sampled at.
 *
 * Not the mob's foot spacing. A half-metre span is roughly a stride, which is the
 * distance over which a walking body's height should follow the ground; sampling
 * exactly at the feet makes the tilt twitch with every footstep instead of
 * describing the hill the mob is standing on.
 */
const DEFAULT_SAMPLE_SPAN = 0.5;

/**
 * Hard limit on the tilt, radians. About 35°.
 *
 * Beyond this the slope is steep enough that a mob standing on it is sliding, and
 * the visual answer is a mob that has given up on the terrain rather than one
 * lying at an angle: this engine has no slide state, so it would produce a frozen,
 * tilted, inexplicable pose.
 */
const MAX_TILT_RADIANS = (35 * Math.PI) / 180;

/** Horizontal component a normal is scaled down to when the tilt is clamped. */
const MAX_TILT_HORIZONTAL = Math.sin(MAX_TILT_RADIANS);

export type TerrainHeightSampler = (x: number, z: number) => number;

const UP = new THREE.Vector3(0, 1, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);
const scratchNormal = new THREE.Vector3();
const scratchAlign = new THREE.Quaternion();
const scratchYaw = new THREE.Quaternion();
const scratchLean = new THREE.Quaternion();

/**
 * The orientation that stands a body whose facing is `yaw` on the slope at
 * `(x, z)`, written into `out` and returned.
 *
 * TWO QUATERNIONS, IN THIS ORDER, and the order is the whole thing:
 *
 *   out = align ∘ yaw      →   out.copy(align).multiply(yaw)
 *
 * The yaw is applied FIRST, in the body's own frame, and the terrain alignment is
 * applied to the result. That is what makes a mob walking across a slope have its
 * facing follow the contour instead of staying rigidly level: its local up axis
 * is what gets aligned, and a local up axis only means anything once the body has
 * been spun.
 *
 * The other order — `out.copy(yaw).multiply(align)` — produces a mob that is
 * correctly tilted but whose heading ignores the slope. That is the subtly wrong
 * version that looks almost right in a still frame and turns out to be walking
 * diagonally uphill the moment it moves.
 *
 * THIS REPLACES THE MESH'S ROTATION rather than augmenting it. The ECS transform
 * above it keeps pure yaw on purpose: that is the authoritative facing the
 * interaction and combat code reads, and a mob whose gameplay facing was tilted
 * would aim its attacks at a point it is not standing on.
 */
export function composeAlignedOrientation(
  out: THREE.Quaternion,
  yaw: number,
  x: number,
  z: number,
  heightAt: TerrainHeightSampler,
  rollRadians: number = 0,
): THREE.Quaternion {
  const span = DEFAULT_SAMPLE_SPAN;
  const dzdx = (heightAt(x + span, z) - heightAt(x - span, z)) / (2 * span);
  const dzdz = (heightAt(x, z + span) - heightAt(x, z - span)) / (2 * span);

  // The roll is composed INSIDE the alignment — a body leans relative to its own
  // up axis, not relative to the world's — so it has to be applied to the yaw
  // before the tilt, whatever the slope turns out to be.
  const lean = Math.abs(rollRadians) > 0 ? scratchLean.setFromAxisAngle(FORWARD, rollRadians) : null;

  // A non-finite slope means a height function that has not been wired yet, or a
  // position that is not a number. Falling back to pure yaw is the honest answer:
  // the body is level, and level is what it was before this existed.
  if (!Number.isFinite(dzdx) || !Number.isFinite(dzdz)) {
    return applyLean(out, yaw, lean);
  }

  const nx = -dzdx;
  const nz = -dzdz;
  const horizontalSq = nx * nx + nz * nz;

  // Perfectly flat ground. The exact yaw, so a mob on a floor does not pay for two
  // quaternion multiplies and does not drift a fraction of a degree per frame from
  // repeated normalise-and-round. The lean still applies: a body leaning on flat
  // ground is exactly as correct as one leaning on a slope.
  if (horizontalSq < 1e-8) {
    return applyLean(out, yaw, lean);
  }

  const horizontal = Math.sqrt(horizontalSq);
  // Clamp the NORMAL rather than the resulting angles. Clamping angles after the
  // fact would leave the up axis pointing somewhere that no longer matches the
  // ground, and the yaw would then be composed about a tilted axis — which is a
  // different and much harder bug to see.
  const scale = horizontal > MAX_TILT_HORIZONTAL
    ? MAX_TILT_HORIZONTAL / horizontal
    : 1;
  scratchNormal.set(nx * scale, 1, nz * scale).normalize();

  scratchAlign.setFromUnitVectors(UP, scratchNormal);
  scratchYaw.setFromAxisAngle(UP, yaw);
  if (lean === null) return out.copy(scratchAlign).multiply(scratchYaw);
  return out.copy(scratchAlign).multiply(scratchYaw).multiply(lean);
}

/**
 * `out = yaw ∘ lean`, for the flat-ground and no-slope paths.
 *
 * Both orders agree on flat ground, which is why this is a helper rather than an
 * extra branch at each call site — but only because the alignment is the identity
 * there. The moment the terrain is not flat, the lean must be the INNER factor.
 */
function applyLean(
  out: THREE.Quaternion,
  yaw: number,
  lean: THREE.Quaternion | null,
): THREE.Quaternion {
  out.setFromAxisAngle(UP, yaw);
  return lean === null ? out : out.multiply(lean);
}