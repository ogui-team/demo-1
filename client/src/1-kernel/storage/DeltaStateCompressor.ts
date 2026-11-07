// File: client/src/1-kernel/storage/DeltaStateCompressor.ts
// Phase 4 — Save/Load & World Serialization Core.
//
// Run-length (RLE) and delta compression for terrain modification maps and
// entity state diffs. RLE excels at flat/constant regions (e.g. untouched
// terrain cells); delta encoding excels at smooth gradients (e.g. heightfields
// or sorted entity IDs). Combining delta-then-RLE gives the best ratio for
// terrain heightmaps.
//
// Design rules:
//  - Data-driven only: pure typed-array transforms, no DOM / IndexedDB / UI.
//  - Deterministic: same input → same output; no Math.random.
//  - Allocation-friendly: callers supply output buffers where sensible; the
//    worst-case expansion is bounded and documented.
//  - Round-trip exact: decode(encode(x)) === x for all inputs.

// ─── RLE (PackBits-style) ───────────────────────────────────────────────────

/** Control byte flags for the RLE packet format. */
const RLE_RUN = 0x80; // bit 7 set → run-length packet

/**
 * Maximum run / literal packet length encoded in one control byte
 * (lower 7 bits = length − 1, so 1..128).
 */
const RLE_MAX_PACKET = 128;

/**
 * Run-length encode a byte array.
 *
 * Packet format (PackBits-style):
 *   - Run packet: [0x80 | (runLength − 1)][value]  — value repeated runLength times
 *   - Literal packet: [(literalCount − 1)][byte × literalCount]
 *
 * Worst-case expansion: +1 byte per 128 input bytes (~0.8%).
 */
export function encodeRLE(data: Uint8Array): Uint8Array {
  const n = data.length;
  // Worst case: every 128 bytes becomes a literal packet (+1 control byte).
  const out = new Uint8Array(Math.ceil(n / 128) * 129 + 2);
  let write = 0;
  let read = 0;

  while (read < n) {
    // Count a run of identical bytes starting at `read`.
    const value = data[read];
    let runEnd = read + 1;
    while (runEnd < n && data[runEnd] === value && runEnd - read < RLE_MAX_PACKET) {
      runEnd += 1;
    }
    const runLen = runEnd - read;

    if (runLen >= 2) {
      // Emit a run packet.
      out[write] = RLE_RUN | (runLen - 1);
      write += 1;
      out[write] = value;
      write += 1;
      read = runEnd;
    } else {
      // Emit a literal packet of non-repeating bytes.
      const litStart = read;
      let litEnd = read + 1;
      while (
        litEnd < n &&
        litEnd - litStart < RLE_MAX_PACKET &&
        !(litEnd + 1 < n && data[litEnd + 1] === data[litEnd])
      ) {
        litEnd += 1;
      }
      const litLen = litEnd - litStart;
      out[write] = litLen - 1;
      write += 1;
      out.set(data.subarray(litStart, litEnd), write);
      write += litLen;
      read = litEnd;
    }
  }

  return out.subarray(0, write);
}

/**
 * Run-length decode a byte array produced by `encodeRLE`.
 *
 * @param data   Encoded bytes.
 * @param expectedLength Optional exact output length; throws if mismatch.
 * @returns The decoded byte array.
 */
export function decodeRLE(data: Uint8Array, expectedLength?: number): Uint8Array {
  const n = data.length;
  const chunks: Uint8Array[] = [];
  let total = 0;
  let read = 0;

  while (read < n) {
    const ctrl = data[read];
    read += 1;
    if (ctrl & RLE_RUN) {
      const runLen = (ctrl & 0x7f) + 1;
      const value = data[read];
      read += 1;
      const run = new Uint8Array(runLen);
      run.fill(value);
      chunks.push(run);
      total += runLen;
    } else {
      const litLen = (ctrl & 0x7f) + 1;
      const lit = data.subarray(read, read + litLen);
      chunks.push(lit);
      total += litLen;
      read += litLen;
    }
  }

  if (expectedLength !== undefined && total !== expectedLength) {
    throw new RangeError(
      `DeltaStateCompressor.decodeRLE: expected ${expectedLength} bytes, decoded ${total}.`,
    );
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

// ─── Delta encoding ─────────────────────────────────────────────────────────

/**
 * Delta-encode an Int32 array: element 0 is stored absolutely; every later
 * element is stored as (value − previous value). Decode with `decodeDeltaInt32`.
 *
 * Useful for sorted entity IDs, monotonic timestamps, or any series where
 * consecutive values are close together.
 */
export function encodeDeltaInt32(data: Int32Array): Int32Array {
  const n = data.length;
  if (n === 0) return new Int32Array(0);
  const out = new Int32Array(n);
  out[0] = data[0];
  for (let i = 1; i < n; i += 1) {
    out[i] = data[i] - data[i - 1];
  }
  return out;
}

/**
 * Decode an Int32 array produced by `encodeDeltaInt32`.
 */
export function decodeDeltaInt32(data: Int32Array): Int32Array {
  const n = data.length;
  if (n === 0) return new Int32Array(0);
  const out = new Int32Array(n);
  out[0] = data[0];
  let running = data[0];
  for (let i = 1; i < n; i += 1) {
    running += data[i];
    out[i] = running;
  }
  return out;
}

/**
 * Delta-encode a Float32 array by first quantizing to Int32 (multiply by
 * `precision`, e.g. 1000 for millimetre precision), then applying delta
 * encoding. Use `decodeDeltaFloat32` to reverse.
 *
 * @param precision  Quantization factor. Heights stored to the nearest
 *                   `1 / precision` metre.
 */
export function encodeDeltaFloat32(data: Float32Array, precision: number): Int32Array {
  if (precision <= 0) throw new RangeError('encodeDeltaFloat32: precision must be > 0');
  const n = data.length;
  if (n === 0) return new Int32Array(0);
  const out = new Int32Array(n);
  let prev = Math.round(data[0] * precision);
  out[0] = prev;
  for (let i = 1; i < n; i += 1) {
    const cur = Math.round(data[i] * precision);
    out[i] = cur - prev;
    prev = cur;
  }
  return out;
}

/**
 * Decode a Float32 array produced by `encodeDeltaFloat32`.
 *
 * @param precision  Same quantization factor used at encode time.
 */
export function decodeDeltaFloat32(data: Int32Array, precision: number): Float32Array {
  if (precision <= 0) throw new RangeError('decodeDeltaFloat32: precision must be > 0');
  const n = data.length;
  if (n === 0) return new Float32Array(0);
  const out = new Float32Array(n);
  let running = data[0];
  out[0] = running / precision;
  for (let i = 1; i < n; i += 1) {
    running += data[i];
    out[i] = running / precision;
  }
  return out;
}

// ─── Delta-then-RLE (best for terrain heightmaps) ──────────────────────────

/**
 * Best-compression path for smooth numeric arrays such as terrain heightmaps:
 * quantize to Int32, delta-encode, then run-length encode the delta bytes.
 *
 * Adjacent terrain heights are usually similar → small deltas → many repeated
 * delta bytes → RLE compresses them well.
 *
 * @param precision  Quantization factor (e.g. 1000 = millimetre precision).
 * @returns RLE-compressed bytes of the delta-encoded, quantized int32 stream.
 */
export function encodeDeltaThenRLE(data: Float32Array, precision: number): Uint8Array {
  const delta = encodeDeltaFloat32(data, precision);
  // Reinterpret the Int32 stream as bytes (little-endian).
  const bytes = new Uint8Array(delta.buffer, delta.byteOffset, delta.byteLength);
  return encodeRLE(bytes);
}

/**
 * Decode bytes produced by `encodeDeltaThenRLE`.
 *
 * @param precision  Same quantization factor used at encode time.
 * @param expectedLength Expected number of float32 values; throws if mismatch.
 */
export function decodeDeltaThenRLE(
  data: Uint8Array,
  precision: number,
  expectedLength: number,
): Float32Array {
  if (precision <= 0) throw new RangeError('decodeDeltaThenRLE: precision must be > 0');
  const bytes = decodeRLE(data);
  const byteLen = bytes.byteLength;
  if (byteLen % 4 !== 0) {
    throw new RangeError(
      `DeltaStateCompressor.decodeDeltaThenRLE: decoded byte length ${byteLen} is not a multiple of 4.`,
    );
  }
  const intCount = byteLen / 4;
  if (intCount !== expectedLength) {
    throw new RangeError(
      `DeltaStateCompressor.decodeDeltaThenRLE: expected ${expectedLength} values, decoded ${intCount}.`,
    );
  }
  const delta = new Int32Array(bytes.buffer, bytes.byteOffset, intCount);
  return decodeDeltaFloat32(delta, precision);
}

/** Compression ratio achieved by the last encode/decode (informational). */
export function compressionRatio(originalBytes: number, compressedBytes: number): number {
  if (originalBytes === 0) return compressedBytes === 0 ? 1 : 0;
  return compressedBytes / originalBytes;
}
