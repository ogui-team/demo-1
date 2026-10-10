/**
 * DeterministicHash + PerlinNoise — the only randomness this layer is allowed.
 *
 * WHY NOT Engine.random
 * ---------------------
 * `Engine.random` is a shared stream. If trauma shake, pitch jitter and hit-flash
 * all drew from it, they would consume draws in whatever order the engine
 * happened to call them, and a frame that produced one extra draw would shift
 * every subsequent noise value. That destroys replay determinism, which this
 * repo gates on (`npm run validate:replay`, `DeterminismChaosGate.test.ts`).
 *
 * So: no stream at all. Every value here is a PURE FUNCTION of (seed, inputs).
 * Shake at tick 900 with trauma 0.4 is the same number on every machine, every
 * run, forever. That also means the shake can be asserted in a headless test
 * instead of being eyeballed.
 *
 * The integer hash is the xorshift-multiply finalizer (Wang-style avalanche on
 * 32 bits). It is cheap, has no table, and `Math.imul` keeps the multiply in
 * 32-bit space so results do not depend on float precision.
 */

/** 32-bit avalanche. Same inputs always give the same output, on every engine. */
export function hash32(value: number): number {
  let h = value | 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = h ^ (h >>> 16);
  return h >>> 0;
}

/** Two-input variant, for salts like (entityId, tick). */
export function hash32Pair(a: number, b: number): number {
  return hash32((Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b)) | 0);
}

/**
 * FNV-1a over a string, folded into 32 bits. Used where the salt IS a string
 * key — an entity id, a sound key, a weapon id — and the caller needs a stable
 * integer out of it. This runs on the audio path, so it is written to touch
 * each character once and allocate nothing.
 */
export function hashString(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Signed hash in [-1, 1]. Used for pitch jitter and any offset that has to be
 * signed. Derived from `hash32Pair` so it stays allocation- and table-free.
 */
export function signedNoise(a: number, b: number): number {
  return (hash32Pair(a, b) / 0x7fffffff) - 1;
}

// ─── Perlin noise ─────────────────────────────────────────────────────────────

const GRAD3 = new Int8Array([
   1,  1,  0,  -1,  1,  0,   1, -1,  0,  -1, -1,  0,
   1,  0,  1,  -1,  0,  1,   1,  0, -1,  -1,  0, -1,
   0,  1,  1,   0, -1,  1,   0,  1, -1,   0, -1, -1,
]);

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + t * (b - a);
}

function grad(hash: number, x: number, y: number, z: number): number {
  const h = (hash % 12) * 3;
  return GRAD3[h] * x + GRAD3[h + 1] * y + GRAD3[h + 2] * z;
}

/**
 * Improved Perlin noise, 3D, in roughly [-1, 1].
 *
 * The permutation table is derived from the seed with `hash32` rather than
 * shuffled, so the whole class is a pure function of its seed — which is what
 * lets a test pin exact shake offsets instead of asserting a range.
 */
export class PerlinNoise {
  private readonly perm = new Uint8Array(512);

  constructor(seed: number = 0x5eed) {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    // Fisher-Yates driven by the deterministic hash, not Math.random.
    for (let i = 255; i > 0; i--) {
      const j = hash32Pair(seed, i) % (i + 1);
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  noise3(x: number, y: number, z: number): number {
    const perm = this.perm;
    const xi = Math.floor(x) & 255;
    const yi = Math.floor(y) & 255;
    const zi = Math.floor(z) & 255;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);
    const zf = z - Math.floor(z);
    const u = fade(xf);
    const v = fade(yf);
    const w = fade(zf);

    const a = perm[xi] + yi;
    const aa = perm[a & 255] + zi;
    const ab = perm[(a + 1) & 255] + zi;
    const b = perm[(xi + 1) & 255] + yi;
    const ba = perm[b & 255] + zi;
    const bb = perm[(b + 1) & 255] + zi;

    const x1 = lerp(
      grad(perm[aa & 255], xf, yf, zf),
      grad(perm[ba & 255], xf - 1, yf, zf),
      u,
    );
    const x2 = lerp(
      grad(perm[ab & 255], xf, yf - 1, zf),
      grad(perm[bb & 255], xf - 1, yf - 1, zf),
      u,
    );
    const y1 = lerp(x1, x2, v);

    const x3 = lerp(
      grad(perm[(aa + 1) & 255], xf, yf, zf - 1),
      grad(perm[(ba + 1) & 255], xf - 1, yf, zf - 1),
      u,
    );
    const x4 = lerp(
      grad(perm[(ab + 1) & 255], xf, yf - 1, zf - 1),
      grad(perm[(bb + 1) & 255], xf - 1, yf - 1, zf - 1),
      u,
    );
    const y2 = lerp(x3, x4, v);

    return lerp(y1, y2, w);
  }

  /**
   * Two-octave fBm. One octave reads as a clean directional jolt; the second
   * adds the low rumble that makes a heavy hit feel like it has mass. More than
   * two starts to sound (and look) like noise rather than impact.
   */
  fbm3(x: number, y: number, z: number, octaves: number = 2): number {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    let fx = x, fy = y, fz = z;
    const n = Math.max(1, Math.min(4, Math.floor(octaves)));
    for (let i = 0; i < n; i++) {
      sum += this.noise3(fx, fy, fz) * amp;
      norm += amp;
      amp *= 0.5;
      fx *= 2.03;
      fy *= 2.01;
      fz *= 1.97;
    }
    return norm > 0 ? sum / norm : 0;
  }
}
