/**
 * Structure-of-Arrays entity schema, guarded by canary words.
 *
 * Byte layout (all regions are 4-byte aligned so a Uint32Array can address
 * every guard word directly):
 *
 *   [guard HEAD][pos: N x vec4f][guard TAIL]
 *   [guard HEAD][vel: N x vec4f][guard TAIL]
 *   [guard HEAD][col: N x vec4f][guard TAIL]
 *
 * The backing store is a SharedArrayBuffer, which means a worker or a stray
 * `Float32Array` view can write past a region without faulting. `createBuffers`
 * is the only thing that knows where each region starts; every consumer goes
 * through it, so an out-of-range write shows up as a corrupt canary rather than
 * as a wrong colour.
 *
 * The length invariant is what makes the non-null assertions in the update and
 * upload loops honest: `createBuffers` refuses a buffer that is not exactly
 * `totalBytes(count)`, and every index used against these views is derived from
 * the same `count`, so `0 <= index < 4 * count` holds by construction. Indexing
 * therefore never returns `undefined` in practice — but TypeScript cannot see
 * that, so the call sites assert the invariant explicitly instead of
 * substituting a default value that would render a black quad and call it fine.
 *
 * `count` is a parameter, not a module constant, because the scale this bench
 * exists to measure is a variable. The offsets are per-allocation constants
 * derived from it; the entity count is not a fact about the program.
 */
import {
  GUARD_BYTES_PER_REGION,
  GUARD_HEAD_BYTES,
  GUARD_TAIL_BYTES,
  writeRegionGuards,
  assertRegionCanaryValid,
} from './metrics';

export const DEFAULT_ENTITY_COUNT = 1_000;

export const BYTES_PER_VEC4F = 4 * 4;

/** The layout for a given count. Pure, so a caller can assert on it. */
export function soaLayout(count: number): {
  bytesPerRegion: number;
  offPos: number;
  offVel: number;
  offCol: number;
  totalBytes: number;
} {
  const bytesPerRegion = count * BYTES_PER_VEC4F;
  // The head guard before `pos` owns bytes 0..3, so `pos` starts at 4.
  const offPos = GUARD_HEAD_BYTES;
  const offVel = offPos + bytesPerRegion + GUARD_BYTES_PER_REGION;
  const offCol = offVel + bytesPerRegion + GUARD_BYTES_PER_REGION;
  return {
    bytesPerRegion,
    offPos,
    offVel,
    offCol,
    totalBytes: offCol + bytesPerRegion + GUARD_TAIL_BYTES,
  };
}

export function isSharedArrayBufferSupported(): boolean {
  return typeof SharedArrayBuffer !== 'undefined';
}

/**
 * Allocates the SoA schema and writes the initial canary words.
 *
 * Passing an existing `SharedArrayBuffer` is the multi-worker path: every
 * caller must hand back a buffer of exactly `totalBytes(count)`, because region
 * offsets are derived from `count` and a short buffer would make the tail guard
 * read land in a different object's memory.
 */
export function createBuffers(
  count: number = DEFAULT_ENTITY_COUNT,
  sab?: SharedArrayBuffer
): {
  sab: SharedArrayBuffer;
  /** Whole buffer as uint32, for the canary audit only. */
  guards: Uint32Array;
  pos: Float32Array;
  vel: Float32Array;
  col: Float32Array;
  /** Re-reads all three guard pairs; throws on any corruption. */
  audit(): void;
} {
  if (!isSharedArrayBufferSupported()) {
    throw new Error(
      'SharedArrayBuffer is unavailable. The SoA schema is defined over a ' +
        'SharedArrayBuffer; a plain ArrayBuffer fallback would silently drop ' +
        'the guard audit, so this fails loudly instead. The page must be ' +
        'cross-origin isolated (COOP: same-origin + ' +
        'COEP: require-corp) to expose it.'
    );
  }

  const layout = soaLayout(count);
  const buf = sab ?? new SharedArrayBuffer(layout.totalBytes);
  if (buf.byteLength !== layout.totalBytes) {
    throw new RangeError(
      `SoA buffer for ${count} entities must be exactly ${layout.totalBytes} bytes, ` +
        `got ${buf.byteLength}`
    );
  }

  const guards = new Uint32Array(buf);
  const pos = new Float32Array(buf, layout.offPos, count * 4);
  const vel = new Float32Array(buf, layout.offVel, count * 4);
  const col = new Float32Array(buf, layout.offCol, count * 4);

  const regionWords = layout.bytesPerRegion / 4;
  writeRegionGuards(guards, layout.offPos / 4, regionWords);
  writeRegionGuards(guards, layout.offVel / 4, regionWords);
  writeRegionGuards(guards, layout.offCol / 4, regionWords);

  const audit = (): void => {
    assertRegionCanaryValid(guards, layout.offPos / 4, regionWords, 'pos');
    assertRegionCanaryValid(guards, layout.offVel / 4, regionWords, 'vel');
    assertRegionCanaryValid(guards, layout.offCol / 4, regionWords, 'col');
  };

  return { sab: buf, guards, pos, vel, col, audit };
}

/**
 * The layout constants for the default population, exported as numbers for the
 * callers that want to assert against them. They are derived, not authored: the
 * general function above is the source, and these are its values at
 * `DEFAULT_ENTITY_COUNT`.
 */
const DEFAULT_LAYOUT = soaLayout(DEFAULT_ENTITY_COUNT);

export const TOTAL_BYTES = DEFAULT_LAYOUT.totalBytes;
export const BYTES_PER_REGION = DEFAULT_LAYOUT.bytesPerRegion;
export const OFF_POS = DEFAULT_LAYOUT.offPos;
export const OFF_VEL = DEFAULT_LAYOUT.offVel;
export const OFF_COL = DEFAULT_LAYOUT.offCol;
