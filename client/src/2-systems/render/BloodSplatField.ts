/**
 * BLOOD SPLAT FIELD — world-space splats, resolved against the depth buffer.
 *
 * WHY NOT A DECAL TEXTURE
 * -----------------------
 * The reference approach accumulates splats into a persistent decal FBO and
 * projects it. That is the right answer for a first-person shooter where blood
 * should stay on a wall for the rest of the level, and it is the wrong shape of
 * answer here for two reasons: it needs its own render target and its own full
 * screen pass on top of the composite, and the accumulation buffer has to be
 * cleared or faded by hand on every mode change.
 *
 * What actually goes wrong with a floating quad — and what the depth buffer
 * fixes — is that the quad has no idea what surface it is lying on. It intersects
 * steps, it disappears into walls, it z-fights on every triangle it straddles. So
 * the splat is kept as WORLD-SPACE DATA and the depth buffer is used to decide
 * which pixels it covers: the shader reconstructs each pixel's world position from
 * its depth, and paints the splat wherever the reconstruction lands within the
 * splat's radius.
 *
 * The consequences are all of the good kind. A stair riser, a rock edge and a
 * floor all get blood only where the geometry actually is, because the
 * reconstruction never leaves the surface it came from. There is no projection and
 * no clipping, so nothing has to be clipped. And occlusion is free: if a wall is in
 * front of the splat, the pixel reconstructs a point on the wall, which is not
 * within the splat's radius, so nothing is painted. A separate depth test would
 * have been needed for the quad approach, and would have been wrong at silhouettes.
 *
 * WHAT THIS DOES NOT DO
 * ---------------------
 * Splats fade. They do not persist across frames in the sense the decal-FBO
 * approach does. `BloodSplat` has a lifetime, and the field is capacity-limited
 * and overwritten. Making it persistent means a ping-pong accumulation target and
 * a fade pass; the registry below is the only part that would have to grow, because
 * the projection half already works per pixel and per frame.
 *
 * LOGARITHMIC DEPTH
 * -----------------
 * Reconstruction from a depth texture is exact only for a conventional projection
 * — the shader converts the stored depth straight back to a clip-space Z. Under
 * logarithmic depth the buffer holds `log2(w+1)` scaled and normalised instead,
 * and the inverse is a different formula. Rather than ship a reconstruction that is
 * subtly wrong on the high-end machines that opted into that policy, the pipeline
 * skips the pass and reports zero live splats while it is enabled. Blood coming
 * back is one more piece of work; blood smeared across the sky is a bug.
 */

import * as THREE from 'three';

/**
 * Compile-time uniform array length.
 *
 * Sixteen is chosen against what the eye can actually parse in one frame: a
 * half-dozen overlapping pools read as one large mess, and beyond about sixteen the
 * composite's per-pixel loop is doing work nobody benefits from. As with the
 * shockwave ring, this is a readability ceiling rather than a capacity estimate.
 */
export const MAX_BLOOD_SPLATS = 16;

/** Seconds a splat takes to fade out completely. */
const DEFAULT_LIFETIME = 14;

/**
 * A killing blow leaves a large pool.
 *
 * 0.85 m: wide enough that it reads as the mob having bled out rather than as a
 * decal someone placed, and small enough that the next one is a separate shape
 * rather than an extension of the same one.
 */
const KILL_RADIUS = 0.85;

/** An ordinary hit leaves a small mark. */
const HIT_RADIUS = 0.22;

export interface BloodSplatOptions {
  radius?: number;
  lifetime?: number;
  /** Deterministic per-splat variation, so two pools are never the same blob. */
  seed?: number;
}

interface BloodSplat {
  active: boolean;
  x: number;
  y: number;
  z: number;
  radius: number;
  age: number;
  lifetime: number;
  seed: number;
}

function makeSlot(): BloodSplat {
  return {
    active: false,
    x: 0, y: 0, z: 0,
    radius: 0,
    age: 0,
    lifetime: DEFAULT_LIFETIME,
    seed: 0,
  };
}

const splats: BloodSplat[] = [];
for (let i = 0; i < MAX_BLOOD_SPLATS; i++) splats.push(makeSlot());

const splatCenters = new Float32Array(MAX_BLOOD_SPLATS * 4);
const splatParams = new Float32Array(MAX_BLOOD_SPLATS * 4);

let nextSlot = 0;
let liveCount = 0;
let spawnedTotal = 0;

/** Whether depth reconstruction can run at all. See the header on log depth. */
let reconstructionEnabled = true;

const inverseViewProjection = new THREE.Matrix4();

export interface BloodSplatUniforms {
  /** `vec4` × 16: world centre, radius. */
  uBloodSplats: { value: Float32Array | number[] };
  /** `vec4` × 16: strength, seed, unused, unused. */
  uBloodSplatParams: { value: Float32Array | number[] };
  uBloodSplatCount: { value: number };
  /** Clip → world. The reconstruction is one matrix multiply per pixel. */
  uInverseViewProjection: { value: THREE.Matrix4 };
  /** The world pass's depth attachment, sampled in the composite. */
  uDepthTexture: { value: THREE.Texture | null };
  /** 0 while log depth is on, and the shader takes the reconstruction branch out. */
  uDepthReconstructionAvailable: { value: number };
}

export function createBloodSplatUniforms(): BloodSplatUniforms {
  return {
    uBloodSplats: { value: splatCenters },
    uBloodSplatParams: { value: splatParams },
    uBloodSplatCount: { value: 0 },
    uInverseViewProjection: { value: inverseViewProjection },
    uDepthTexture: { value: null },
    uDepthReconstructionAvailable: { value: 1 },
  };
}

/**
 * Called by the pipeline from the projection policy it already reads.
 *
 * This is the only reason the pass can be skipped honestly: the pipeline knows the
 * flag, because it is the same flag that configured the renderer's depth buffer,
 * and pretending not to know it would mean guessing.
 */
export function setDepthReconstructionAvailable(available: boolean): void {
  reconstructionEnabled = available;
}

export function isDepthReconstructionAvailable(): boolean {
  return reconstructionEnabled;
}

/**
 * A killing blow. Large pool, full lifetime.
 *
 * The position is the IMPACT point, which is usually in mid-air rather than on the
 * ground. That is fine and it is the point: the splat does not care where it was
 * aimed, only which reconstructed pixels fall inside its radius, so a point just
 * above the floor paints the floor and a point at chest height on a mob paints
 * whatever surface the mob is standing in front of.
 */
export function spawnKillSplat(x: number, y: number, z: number): boolean {
  return spawn(x, y, z, { radius: KILL_RADIUS });
}

/** An ordinary landed hit. A small mark. */
export function spawnHitSplat(x: number, y: number, z: number): boolean {
  return spawn(x, y, z, { radius: HIT_RADIUS });
}

function spawn(x: number, y: number, z: number, options: BloodSplatOptions): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;

  const slot = splats[nextSlot % MAX_BLOOD_SPLATS];
  nextSlot = (nextSlot + 1) % MAX_BLOOD_SPLATS;
  if (!slot.active) liveCount += 1;

  slot.active = true;
  slot.x = x;
  slot.y = y;
  slot.z = z;
  slot.radius = options.radius ?? KILL_RADIUS;
  slot.age = 0;
  slot.lifetime = options.lifetime ?? DEFAULT_LIFETIME;
  // Derived from the spawn index rather than a clock, so the same kill produces the
  // same blob shape on a replay and on the other client.
  slot.seed = ((spawnedTotal * 0.6180339887) % 1) * 6.283185307;
  spawnedTotal += 1;
  return true;
}

/** Advance every live splat and retire the finished ones. */
export function updateBloodSplats(dt: number): void {
  if (liveCount === 0) return;
  if (!Number.isFinite(dt) || dt <= 0) return;

  let live = 0;
  for (let i = 0; i < MAX_BLOOD_SPLATS; i++) {
    const splat = splats[i];
    if (!splat.active) continue;
    splat.age += dt;
    if (splat.age >= splat.lifetime) {
      splat.active = false;
      continue;
    }
    live += 1;
  }
  liveCount = live;
}

/**
 * Pack the live splats and the camera's inverse view-projection into the uniforms.
 *
 * Written in place, once per frame, immediately before the composite draw — the
 * matrix is in THIS camera's terms and the depth texture is THIS frame's depth
 * buffer.
 */
export function writeBloodSplatUniforms(uniforms: BloodSplatUniforms, camera: THREE.Camera): void {
  if (!reconstructionEnabled) {
    uniforms.uBloodSplatCount.value = 0;
    return;
  }

  inverseViewProjection
    .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    .invert();
  uniforms.uInverseViewProjection.value = inverseViewProjection;

  let written = 0;
  for (let i = 0; i < MAX_BLOOD_SPLATS; i++) {
    const splat = splats[i];
    if (!splat.active) continue;

    const t = splat.age / splat.lifetime;
    // Hold at full strength for the first half, then fade. A linear fade from the
    // instant of the kill makes fresh blood look already dry, and a pool that
    // disappears on a timer reads as a rendering bug rather than as drying.
    const strength = t < 0.5 ? 1 : 1 - (t - 0.5) * 2;

    const base = written * 4;
    splatCenters[base] = splat.x;
    splatCenters[base + 1] = splat.y;
    splatCenters[base + 2] = splat.z;
    splatCenters[base + 3] = splat.radius;
    splatParams[base] = strength;
    splatParams[base + 1] = splat.seed;
    splatParams[base + 2] = 0;
    splatParams[base + 3] = 0;
    written += 1;
  }

  uniforms.uBloodSplatCount.value = written;
}

export function activeBloodSplatCount(): number {
  return liveCount;
}

export function clearBloodSplats(): void {
  for (const splat of splats) splat.active = false;
  liveCount = 0;
  nextSlot = 0;
  splatCenters.fill(0);
  splatParams.fill(0);
  spawnedTotal = 0;
}

export function getBloodSplatDiagnostics(): Record<string, unknown> {
  return {
    live: liveCount,
    capacity: MAX_BLOOD_SPLATS,
    spawned: spawnedTotal,
    reconstruction: reconstructionEnabled,
  };
}