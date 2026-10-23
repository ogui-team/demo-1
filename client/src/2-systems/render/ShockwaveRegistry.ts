/**
 * SHOCKWAVE REGISTRY — up to eight global pressure waves, evaluated in the
 * existing fullscreen composite pass.
 *
 * WHY NO NEW POST-PROCESSING PASS
 * -------------------------------
 * The instinct for a refraction effect is a dedicated pass with its own framebuffer
 * and its own fullscreen quad. That would mean a second read of the colour buffer,
 * a second full-screen fill, and — in this engine — a second place where the
 * floating-origin window and the GPU timer bracket have to be opened and closed.
 * `PS1RenderingPipeline` already owns a fullscreen composite that samples the
 * world exactly once, so the distortion is twenty lines inside a shader that is
 * already running. The wave costs one `normalize`, one `length` and one `sin` per
 * pixel, and zero extra passes.
 *
 * WHY THE RING IS FIXED AT EIGHT
 * ------------------------------
 * Because a uniform array has to have a compile-time length. Eight is not a
 * guess about how many explosions a fight contains — it is a ceiling on how much
 * screen can be distorted at once before the effect stops being readable. A ninth
 * wave steals the eighth one's pixels; both would be wrong and neither would be
 * noticed. The registry therefore EVICTS the oldest rather than dropping the
 * newest, because the newest is the one the player is looking at.
 *
 * WHY THE CENTRE IS PROJECTED ON THE CPU
 * ---------------------------------------
 * The shader could take the world position and the view-projection matrix and do
 * it there, but the wave's RADIUS is in metres and has to become a screen radius,
 * and that conversion is not a projective quantity — it is the perspective divide
 * of a sphere's silhouette, which needs the projection scale and the clip depth.
 * Doing it once per wave per frame on the CPU is eight divides instead of
 * eight divides per pixel, and it keeps the shader's branch count down.
 */

import * as THREE from 'three';

/**
 * The compile-time uniform array length. See the note above: this is the point
 * where more distortion stops being readable, not a capacity estimate.
 */
export const MAX_SHOCKWAVES = 8;

/**
 * How fast the wave front travels, m/s.
 *
 * Slow enough that the front takes about a quarter second to cross the screen at
 * combat distances. Faster than that and the refraction is a single-frame flash
 * the eye cannot track — the player sees the screen jump once, which reads as a
 * glitch rather than as a pressure wave leaving an explosion.
 */
const DEFAULT_WAVE_SPEED = 34;

/** How long a wave lives at all, in seconds. */
const DEFAULT_WAVE_LIFETIME = 0.9;

/**
 * Peak displacement of the refraction, in UV units at the wave front.
 *
 * 0.012 is roughly one percent of the screen width. Small, and deliberately so:
 * the effect is supposed to be noticed as the world bending, not as the picture
 * breaking. A value an order of magnitude larger distorts so hard that the
 * quantiser downstream turns the bent image into visible banding, and the PS1
 * look — which is the entire aesthetic of this pipeline — is the first thing
 * that breaks.
 */
const DEFAULT_AMPLITUDE = 0.012;

/** Half-width of the wave front in screen units. Thin: a shell, not a disc. */
const DEFAULT_WIDTH = 0.045;

/**
 * Ripple frequency across the front.
 *
 * A wave with no frequency is a plain ring of blur. The sine is what makes it
 * read as a pressure front with structure in it.
 */
const DEFAULT_FREQUENCY = 26;

interface Shockwave {
  active: boolean;
  /** Age in seconds. The radius comes from this, not from an integrated velocity. */
  age: number;
  x: number;
  y: number;
  z: number;
  /** Radius at the moment of the blast, in metres. */
  baseRadius: number;
  /** Largest radius it reaches, in metres. */
  maxRadius: number;
  lifetime: number;
  amplitude: number;
  width: number;
  frequency: number;
}

export interface ShockwaveTriggerOptions {
  /** Radius the front starts at. Below this the wave is inside its own source. */
  radius?: number;
  /** Largest radius, in metres. The wave dies when it reaches it. */
  maxRadius?: number;
  lifetime?: number;
  amplitude?: number;
  width?: number;
  frequency?: number;
}

function makeSlot(): Shockwave {
  return {
    active: false,
    age: 0,
    x: 0, y: 0, z: 0,
    baseRadius: 0,
    maxRadius: 0,
    lifetime: DEFAULT_WAVE_LIFETIME,
    amplitude: DEFAULT_AMPLITUDE,
    width: DEFAULT_WIDTH,
    frequency: DEFAULT_FREQUENCY,
  };
}

/** Preallocated. Nothing in this module allocates after construction. */
const waves: Shockwave[] = [];
for (let i = 0; i < MAX_SHOCKWAVES; i++) waves.push(makeSlot());

/** Monotonic, so eviction can drop the oldest without scanning for it. */
let nextSlot = 0;
let liveCount = 0;
let triggeredTotal = 0;
let evictedTotal = 0;

// Reused projection scratch. `applyMatrix4` on a Vector4 is the whole reason
// three exposes it: no matrix multiply written out by hand, no allocation.
const scratchClip = new THREE.Vector4();
let lastAspect = 1;
let lastProjectionScale = 1;

/**
 * `uShockwaves[i] = vec4(centerUvX, centerUvY, screenRadiusY, strength)`.
 *
 * Filled in place every frame rather than reallocated, because three uploads a
 * uniform array by value: replacing the array object would also mean re-finding
 * its location in the program.
 */
const uniformCenters = new Float32Array(MAX_SHOCKWAVES * 4);
const uniformParams = new Float32Array(MAX_SHOCKWAVES * 4);

export interface ShockwaveUniforms {
  /** `vec4` × 8: centre UV, screen radius, strength. */
  uShockwaves: { value: Float32Array | number[] };
  /** `vec4` × 8: width, amplitude, frequency, unused. */
  uShockwaveParams: { value: Float32Array | number[] };
  /** Number of slots holding a live wave. Everything past it is ignored. */
  uShockwaveCount: { value: number };
  /** Viewport width / height. Corrects the ring from an ellipse back to a circle. */
  uShockwaveAspect: { value: number };
}

export function createShockwaveUniforms(): ShockwaveUniforms {
  return {
    uShockwaves: { value: uniformCenters },
    uShockwaveParams: { value: uniformParams },
    uShockwaveCount: { value: 0 },
    uShockwaveAspect: { value: 1 },
  };
}

/**
 * Start a pressure wave at a world position.
 *
 * Returns the slot index, or -1 if the ring was full and eviction could not
 * happen — which cannot occur with a monotonic cursor, but is reported rather
 * than swallowed so a caller that cares can see it.
 */
export function triggerShockwave(x: number, y: number, z: number, options: ShockwaveTriggerOptions = {}): number {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return -1;

  let slot = -1;
  for (let i = 0; i < MAX_SHOCKWAVES; i++) {
    const candidate = nextSlot % MAX_SHOCKWAVES;
    if (!waves[candidate].active) {
      slot = candidate;
      nextSlot = candidate + 1;
      break;
    }
    nextSlot++;
  }

  // Every slot live: the cursor wrapped without finding one, which means the ring
  // is full. Overwrite the slot the cursor points at and count the eviction —
  // this path exists so a burst of eight explosions does not silently stop
  // producing waves.
  if (slot < 0) {
    slot = nextSlot % MAX_SHOCKWAVES;
    nextSlot = slot + 1;
    waves[slot].active = false;
    evictedTotal += 1;
  }

  const wave = waves[slot];
  const baseRadius = options.radius ?? 0;
  const maxRadius = options.maxRadius ?? baseRadius + DEFAULT_WAVE_SPEED * (options.lifetime ?? DEFAULT_WAVE_LIFETIME);

  if (wave.active === false && liveCount < MAX_SHOCKWAVES) liveCount += 1;

  wave.active = true;
  wave.age = 0;
  wave.x = x;
  wave.y = y;
  wave.z = z;
  wave.baseRadius = Math.max(0, baseRadius);
  wave.maxRadius = Math.max(wave.baseRadius + 0.01, maxRadius);
  wave.lifetime = options.lifetime !== undefined && Number.isFinite(options.lifetime) && options.lifetime > 0
    ? options.lifetime
    : DEFAULT_WAVE_LIFETIME;
  wave.amplitude = options.amplitude ?? DEFAULT_AMPLITUDE;
  wave.width = options.width ?? DEFAULT_WIDTH;
  wave.frequency = options.frequency ?? DEFAULT_FREQUENCY;

  triggeredTotal += 1;
  return slot;
}

/** Advance every live wave and retire the finished ones. */
export function updateShockwaves(dt: number): void {
  if (liveCount === 0) return;
  if (!Number.isFinite(dt) || dt <= 0) return;

  let live = 0;
  for (let i = 0; i < MAX_SHOCKWAVES; i++) {
    const wave = waves[i];
    if (!wave.active) continue;
    wave.age += dt;
    if (wave.age >= wave.lifetime) {
      wave.active = false;
      continue;
    }
    live += 1;
  }
  liveCount = live;
}

/**
 * Project the live waves into the composite's uniforms.
 *
 * Called once per frame from the pipeline, immediately before the composite
 * draw, and only there — the projection is in the camera's terms, so a value
 * cached from an earlier camera would bend the wrong part of the screen.
 *
 * THE RADIUS CONVERSION
 * ---------------------
 * A sphere of radius `r` at clip depth `w` covers `r * projectionScale / w` in
 * normalised device units, where `projectionScale` is `1 / tan(fovY / 2)`.
 * That is read straight out of the projection matrix's `[5]` element rather than
 * recomputed from a field of view, so it stays correct whatever projection the
 * camera is using — including the logarithmic policy this engine can switch on.
 *
 * A wave whose centre is behind the camera is skipped rather than projected: its
 * clip `w` is negative, and dividing by it would mirror the wave to the opposite
 * side of the screen, which is worse than not drawing it.
 */
export function writeShockwaveUniforms(uniforms: ShockwaveUniforms, camera: THREE.Camera): void {
  // `THREE.Camera` has no `aspect` — it is declared on the concrete projection
  // classes — so the aspect is read out of the projection matrix instead of off the
  // camera. `m[5]` is the y scale and `m[0]` the x scale, and for any camera this
  // pipeline passes, their ratio IS the aspect. Reading it this way also means a
  // caller passing the orthographic composite camera gets a correct answer rather
  // than a `undefined` that would collapse the wave into a vertical line.
  const m = camera.projectionMatrix.elements;
  const projectionScale = Math.abs(m[5]);
  const aspect = Math.abs(m[0]) > 1e-8 ? projectionScale / Math.abs(m[0]) : 1;

  uniforms.uShockwaveAspect.value = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  lastAspect = uniforms.uShockwaveAspect.value;
  lastProjectionScale = projectionScale > 1e-8 ? projectionScale : 1;

  let written = 0;
  for (let i = 0; i < MAX_SHOCKWAVES; i++) {
    const wave = waves[i];
    if (!wave.active) continue;

    scratchClip.set(wave.x, wave.y, wave.z, 1);
    scratchClip.applyMatrix4(camera.matrixWorldInverse); // doctrine-allow: scratchClip is a module scratch Vector4, set() then mutated once per wave
    scratchClip.applyMatrix4(camera.projectionMatrix); // doctrine-allow: scratchClip is a module scratch Vector4, set() then mutated once per wave

    const w = scratchClip.w;
    if (!(w > 0)) continue;

    const invW = 1 / w;
    const uvX = scratchClip.x * invW * 0.5 + 0.5;
    const uvY = scratchClip.y * invW * 0.5 + 0.5;

    // Off-screen entirely: writing it would cost a pixel of distortion budget on
    // a wave nobody can see.
    if (uvX < -0.5 || uvX > 1.5 || uvY < -0.5 || uvY > 1.5) continue;

    const t = wave.age / wave.lifetime;
    const radius = wave.baseRadius + (wave.maxRadius - wave.baseRadius) * t;
    const ndcRadius = radius * lastProjectionScale * invW;
    const screenRadius = ndcRadius * 0.5;

    // Envelope: full strength at the front, gone by the end. A wave that decayed
    // linearly would still be bending pixels in its last frame, which reads as a
    // second, weaker wave rather than as the first one dying.
    const strength = (1 - t) * (1 - t);

    const base = written * 4;
    uniformCenters[base] = uvX;
    uniformCenters[base + 1] = uvY;
    uniformCenters[base + 2] = screenRadius;
    uniformCenters[base + 3] = strength;
    uniformParams[base] = wave.width;
    uniformParams[base + 1] = wave.amplitude;
    uniformParams[base + 2] = wave.frequency;
    uniformParams[base + 3] = 0;
    written += 1;
  }

  uniforms.uShockwaveCount.value = written;
}

/** Live waves. Cheap enough to call from a test or an admin readout. */
export function activeShockwaveCount(): number {
  return liveCount;
}

/**
 * The convenience entry point: a blast of a given radius, with its optics scaled
 * to that radius.
 *
 * The scaling is the reason this exists instead of every caller assembling four
 * options. A 1 m fireball and a 12 m siege explosion both produce a wave, but a
 * fixed amplitude would make the small one invisible and the large one shatter
 * the frame — and it is not obvious at the call site that amplitude has to grow
 * with the blast, so it is decided once, here, next to the constants it relates.
 */
export function triggerExplosionShockwave(x: number, y: number, z: number, radius: number): number {
  const r = Number.isFinite(radius) && radius > 0 ? radius : 1;
  return triggerShockwave(x, y, z, {
    radius: r,
    maxRadius: r * 3.2,
    lifetime: 0.75,
    // Displacement grows with the blast, but well under the radius: a wave whose
    // amplitude reached its own radius would fold the image back over itself.
    amplitude: Math.min(0.03, DEFAULT_AMPLITUDE * (0.6 + r * 0.5)),
    // A bigger blast has a wider front in world terms, and roughly the same
    // apparent thickness on screen — so the screen width barely moves.
    width: DEFAULT_WIDTH * (0.8 + Math.min(2.0, r * 0.12)),
  });
}

export function resetShockwaves(): void {
  for (const wave of waves) wave.active = false;
  liveCount = 0;
  nextSlot = 0;
  uniformCenters.fill(0);
  uniformParams.fill(0);
  triggeredTotal = 0;
  evictedTotal = 0;
}

export function getShockwaveDiagnostics(): Record<string, unknown> {
  return {
    capacity: MAX_SHOCKWAVES,
    live: liveCount,
    triggered: triggeredTotal,
    evicted: evictedTotal,
    aspect: lastAspect,
    projectionScale: lastProjectionScale,
  };
}