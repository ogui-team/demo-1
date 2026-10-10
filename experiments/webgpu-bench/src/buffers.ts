/**
 * SoA entity schema for 1000 dummy entities using ArrayBuffer.
 * Layout (float32):
 * - pos: [px, py, pz, pad] x N
 * - vel: [vx, vy, vz, pad] x N
 * - col: [r,  g,  b,  a]   x N (colors)
 */
export const ENTITY_COUNT = 1_000;

export const BYTES_PER_VEC4F = 4 * 4;

export const OFF_POS = 0;
export const OFF_VEL = ENTITY_COUNT * BYTES_PER_VEC4F;
export const OFF_COL = 2 * ENTITY_COUNT * BYTES_PER_VEC4F;
export const TOTAL_BYTES = 3 * ENTITY_COUNT * BYTES_PER_VEC4F;

export function createBuffers(sab?: ArrayBuffer): {
  sab: ArrayBuffer;
  pos: Float32Array;
  vel: Float32Array;
  col: Float32Array;
} {
  const buf = sab ?? new ArrayBuffer(TOTAL_BYTES);
  return {
    sab: buf,
    pos: new Float32Array(buf, OFF_POS, 4 * ENTITY_COUNT),
    vel: new Float32Array(buf, OFF_VEL, 4 * ENTITY_COUNT),
    col: new Float32Array(buf, OFF_COL, 4 * ENTITY_COUNT),
  };
}
