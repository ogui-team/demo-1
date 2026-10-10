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
 * `Float32Array` view can write past a region without faulting. `EntityBuffer`
 * is the only thing that knows where each region starts; every consumer goes
 * through it, so an out-of-range write shows up as a corrupt canary rather than
 * as a wrong colour.
 *
 * The length invariant is what makes the non-null assertions in the update and
 * upload loops honest: `EntityBuffer` refuses a buffer that is not exactly
 * `TOTAL_BYTES`, and every index used against these views is derived from
 * `ENTITY_COUNT`, so `0 <= index < 4 * ENTITY_COUNT` holds by construction.
 * Indexing therefore never returns `undefined` in practice — but TypeScript
 * cannot see that, so the call sites assert the invariant explicitly instead of
 * substituting a default value that would render a black quad and call it fine.
 */
import {
  GUARD_WORDS_PER_REGION,
  writeRegionGuards,
  assertRegionCanaryValid,
} from './metrics';

export const ENTITY_COUNT = 1_000;

export const BYTES_PER_VEC4F = 4 * 4;
export const BYTES_PER_REGION = ENTITY_COUNT * BYTES_PER_VEC4F;

/** One head guard + one tail guard, 4 bytes each, around every region. */
const GUARD_BYTES_PER_REGION = GUARD_WORDS_PER_REGION * 4;

const OFF_POS = 4; // first guard word occupies bytes 0..3
const OFF_VEL = OFF_POS + BYTES_PER_REGION + GUARD_BYTES_PER_REGION;
const OFF_COL = OFF_VEL + BYTES_PER_REGION + GUARD_BYTES_PER_REGION;

/** 3 regions of data + 2 guards (head+tail) around each. */
export const TOTAL_BYTES = OFF_COL + BYTES_PER_REGION + 4;

export function isSharedArrayBufferSupported(): boolean {
  return typeof SharedArrayBuffer !== 'undefined';
}

/**
 * Allocates the SoA schema and writes the initial canary words.
 *
 * Passing an existing `SharedArrayBuffer` is the multi-worker path: every
 * caller must hand back a buffer of exactly `TOTAL_BYTES`, because the region
 * offsets are constants and a short buffer would make the tail guard read land
 * in a different object's memory.
 */
export function createBuffers(sab?: SharedArrayBuffer): {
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

  const buf = sab ?? new SharedArrayBuffer(TOTAL_BYTES);
  if (buf.byteLength !== TOTAL_BYTES) {
    throw new RangeError(
      `SoA buffer must be exactly ${TOTAL_BYTES} bytes, got ${buf.byteLength}`
    );
  }

  const guards = new Uint32Array(buf);
  const pos = new Float32Array(buf, OFF_POS, ENTITY_COUNT * 4);
  const vel = new Float32Array(buf, OFF_VEL, ENTITY_COUNT * 4);
  const col = new Float32Array(buf, OFF_COL, ENTITY_COUNT * 4);

  const posWords = OFF_POS / 4;
  const velWords = OFF_VEL / 4;
  const colWords = OFF_COL / 4;
  const regionWords = BYTES_PER_REGION / 4;

  writeRegionGuards(guards, posWords, regionWords);
  writeRegionGuards(guards, velWords, regionWords);
  writeRegionGuards(guards, colWords, regionWords);

  const audit = (): void => {
    assertRegionCanaryValid(guards, posWords, regionWords, 'pos');
    assertRegionCanaryValid(guards, velWords, regionWords, 'vel');
    assertRegionCanaryValid(guards, colWords, regionWords, 'col');
  };

  return { sab: buf, guards, pos, vel, col, audit };
}

export { OFF_POS, OFF_VEL, OFF_COL };
export { GUARD_HEAD as GUARD_WORD_HEAD, GUARD_TAIL as GUARD_WORD_TAIL } from './metrics';
