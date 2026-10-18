/**
 * 0-foundation/memory/TransformSABLayout.ts
 *
 * SharedArrayBuffer layout for the simulation -> render transform packet.
 *
 * Bulk transform data (previous + current position per entity) lives in
 * contiguous SoA Float32 regions so the worker can stream a whole frame of
 * transforms with a single transferable. Independently-written atomics
 * (frame counter, head index, ready flag) each own a cache line via
 * {@link CacheLineLayoutBuilder} to avoid false sharing between the worker
 * (writer) and the main thread (reader).
 *
 * Atomics.wait is never used on the main thread; the render thread polls the
 * atomic head index between frames.
 */

import {
  CacheLineLayoutBuilder,
  CACHE_LINE_BYTES,
  type CacheLineLayout,
} from '../foundation/CacheLine';

export interface TransformSABLayout {
  /** Total byte length of the SharedArrayBuffer to allocate. */
  readonly byteLength: number;
  /** Element count the layout was built for. */
  readonly capacity: number;
  /** Offsets (in elements) into the shared Int32/Float views. */
  readonly offsets: {
    headIndex: number; // Int32 element index (atomic)
    frameCounter: number; // Int32 element index (atomic)
    readyFlag: number; // Int32 element index (atomic)
    prevX: number; // Float32 element index
    prevY: number;
    prevZ: number;
    currX: number;
    currY: number;
    currZ: number;
  };
  /** View factories over a provided SharedArrayBuffer/ArrayBuffer. */
  views: (buffer: ArrayBuffer | SharedArrayBuffer) => TransformSABViews;
}

export interface TransformSABViews {
  readonly head: Int32Array;
  readonly frameCounter: Int32Array;
  readonly readyFlag: Int32Array;
  readonly prevX: Float32Array;
  readonly prevY: Float32Array;
  readonly prevZ: Float32Array;
  readonly currX: Float32Array;
  readonly currY: Float32Array;
  readonly currZ: Float32Array;
}

/** Per-transform SoA stride in floats (prev + curr, 6 floats). */
const TRANSFORM_STRIDE = 6;

/**
 * Build a layout for `capacity` entities.
 *
 * Layout (bytes): [cache-line atomics] [prevX][prevY][prevZ][currX][currY][currZ]
 * Bulk fields are 4-byte aligned; atomics are cache-line separated.
 */
export function buildTransformSABLayout(capacity: number): TransformSABLayout {
  if (!Number.isInteger(capacity) || capacity <= 0) {
    throw new Error(`[TransformSABLayout] capacity must be a positive integer (got ${capacity})`);
  }

  const floatsPerEntity = TRANSFORM_STRIDE;
  const totalFloats = capacity * floatsPerEntity;

  // Bulk SoA blocks, each `capacity` floats, laid out contiguously.
  // prevX | prevY | prevZ | currX | currY | currZ
  const prevXFloats = 0;
  const prevYFloats = capacity;
  const prevZFloats = capacity * 2;
  const currXFloats = capacity * 3;
  const currYFloats = capacity * 4;
  const currZFloats = capacity * 5;

  const bulkBytes = totalFloats * Float32Array.BYTES_PER_ELEMENT;

  // Atomics: each gets its own cache line to avoid false sharing between the
  // simulation worker (writer) and the render thread (reader).
  const layout = new CacheLineLayoutBuilder({ headerBytes: 0 })
    .addInt32('headIndex')
    .addInt32('frameCounter')
    .addInt32('readyFlag')
    .build();

  const atomicsBytes = layout.totalBytes;

  const byteLength = atomicsBytes + bulkBytes;

  const offsets = {
    headIndex: layout.byteOffsetOf('headIndex') / Int32Array.BYTES_PER_ELEMENT,
    frameCounter: layout.byteOffsetOf('frameCounter') / Int32Array.BYTES_PER_ELEMENT,
    readyFlag: layout.byteOffsetOf('readyFlag') / Int32Array.BYTES_PER_ELEMENT,
    prevX: prevXFloats,
    prevY: prevYFloats,
    prevZ: prevZFloats,
    currX: currXFloats,
    currY: currYFloats,
    currZ: currZFloats,
  };

  return {
    byteLength,
    capacity,
    offsets,
    views: (buffer) => {
      const bytes = new Int32Array(buffer, 0, atomicsBytes / Int32Array.BYTES_PER_ELEMENT);
      const floats = new Float32Array(buffer, atomicsBytes, totalFloats);
      return {
        head: new Int32Array(bytes.buffer, bytes.byteOffset + offsets.headIndex * 4, 1),
        frameCounter: new Int32Array(bytes.buffer, bytes.byteOffset + offsets.frameCounter * 4, 1),
        readyFlag: new Int32Array(bytes.buffer, bytes.byteOffset + offsets.readyFlag * 4, 1),
        prevX: new Float32Array(floats.buffer, floats.byteOffset + prevXFloats * 4, capacity),
        prevY: new Float32Array(floats.buffer, floats.byteOffset + prevYFloats * 4, capacity),
        prevZ: new Float32Array(floats.buffer, floats.byteOffset + prevZFloats * 4, capacity),
        currX: new Float32Array(floats.buffer, floats.byteOffset + currXFloats * 4, capacity),
        currY: new Float32Array(floats.buffer, floats.byteOffset + currYFloats * 4, capacity),
        currZ: new Float32Array(floats.buffer, floats.byteOffset + currZFloats * 4, capacity),
      };
    },
  };
}

// Re-export layout primitives for consumers building the atomic protocol.
export { CacheLineLayoutBuilder, CACHE_LINE_BYTES };
export type { CacheLineLayout };
