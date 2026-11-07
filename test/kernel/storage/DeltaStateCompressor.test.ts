import { describe, expect, it } from 'vitest';
import {
  encodeRLE,
  decodeRLE,
  encodeDeltaInt32,
  decodeDeltaInt32,
  encodeDeltaFloat32,
  decodeDeltaFloat32,
  encodeDeltaThenRLE,
  decodeDeltaThenRLE,
  compressionRatio,
} from '../../../client/src/1-kernel/storage/DeltaStateCompressor';

describe('encodeRLE / decodeRLE', () => {
  it('round-trips a flat (constant) array', () => {
    const data = new Uint8Array(1000).fill(7);
    const encoded = encodeRLE(data);
    expect(encoded.length).toBeLessThan(data.length); // compression
    const decoded = decodeRLE(encoded, data.length);
    expect(Array.from(decoded)).toEqual(Array.from(data));
  });

  it('round-trips random-ish data', () => {
    const data = new Uint8Array([1, 2, 3, 4, 5, 1, 2, 3, 4, 5]);
    const encoded = encodeRLE(data);
    const decoded = decodeRLE(encoded, data.length);
    expect(Array.from(decoded)).toEqual(Array.from(data));
  });

  it('round-trips empty array', () => {
    const data = new Uint8Array(0);
    const encoded = encodeRLE(data);
    expect(encoded.length).toBe(0);
    const decoded = decodeRLE(encoded, 0);
    expect(decoded.length).toBe(0);
  });

  it('handles single-byte runs', () => {
    const data = new Uint8Array([5]);
    const encoded = encodeRLE(data);
    const decoded = decodeRLE(encoded, 1);
    expect(Array.from(decoded)).toEqual([5]);
  });

  it('throws on length mismatch', () => {
    const data = new Uint8Array([1, 2, 3]);
    const encoded = encodeRLE(data);
    expect(() => decodeRLE(encoded, 999)).toThrow(/expected 999 bytes, decoded 3/);
  });

  it('worst-case expansion is bounded (~0.8%)', () => {
    const data = new Uint8Array(1280);
    for (let i = 0; i < data.length; i += 1) data[i] = i % 256; // no runs
    const encoded = encodeRLE(data);
    expect(encoded.length).toBeLessThanOrEqual(data.length + Math.ceil(data.length / 128) + 2);
  });
});

describe('encodeDeltaInt32 / decodeDeltaInt32', () => {
  it('round-trips a monotonic series', () => {
    const data = new Int32Array([10, 12, 15, 15, 20, 100, 101]);
    const encoded = encodeDeltaInt32(data);
    expect(encoded[0]).toBe(10);
    expect(encoded[1]).toBe(2);
    expect(encoded[2]).toBe(3);
    expect(encoded[3]).toBe(0);
    const decoded = decodeDeltaInt32(encoded);
    expect(Array.from(decoded)).toEqual(Array.from(data));
  });

  it('round-trips empty array', () => {
    const data = new Int32Array(0);
    const encoded = encodeDeltaInt32(data);
    expect(encoded.length).toBe(0);
    const decoded = decodeDeltaInt32(encoded);
    expect(decoded.length).toBe(0);
  });

  it('handles negative deltas', () => {
    const data = new Int32Array([100, 90, 80, 85]);
    const encoded = encodeDeltaInt32(data);
    expect(encoded[1]).toBe(-10);
    const decoded = decodeDeltaInt32(encoded);
    expect(Array.from(decoded)).toEqual(Array.from(data));
  });
});

describe('encodeDeltaFloat32 / decodeDeltaFloat32', () => {
  it('round-trips a smooth heightfield', () => {
    const data = new Float32Array([0, 0.001, 0.002, 0.003, 0.004, 0.005]);
    const encoded = encodeDeltaFloat32(data, 1000);
    const decoded = decodeDeltaFloat32(encoded, 1000);
    for (let i = 0; i < data.length; i += 1) {
      expect(decoded[i]).toBeCloseTo(data[i], 4);
    }
  });

  it('round-trips negative values', () => {
    const data = new Float32Array([-1.5, -1.2, -0.8, 0, 0.4]);
    const encoded = encodeDeltaFloat32(data, 1000);
    const decoded = decodeDeltaFloat32(encoded, 1000);
    for (let i = 0; i < data.length; i += 1) {
      expect(decoded[i]).toBeCloseTo(data[i], 4);
    }
  });

  it('throws on non-positive precision', () => {
    expect(() => encodeDeltaFloat32(new Float32Array([1]), 0)).toThrow(/precision/);
    expect(() => decodeDeltaFloat32(new Int32Array([1]), -1)).toThrow(/precision/);
  });
});

describe('encodeDeltaThenRLE / decodeDeltaThenRLE', () => {
  it('compresses a smooth heightmap well', () => {
    const n = 1000;
    const data = new Float32Array(n);
    for (let i = 0; i < n; i += 1) data[i] = Math.sin(i * 0.01) * 10 + 50;
    const encoded = encodeDeltaThenRLE(data, 1000);
    const ratio = compressionRatio(data.byteLength, encoded.length);
    expect(ratio).toBeLessThan(1); // compression
    const decoded = decodeDeltaThenRLE(encoded, 1000, n);
    expect(decoded.length).toBe(n);
    for (let i = 0; i < n; i += 1) {
      expect(decoded[i]).toBeCloseTo(data[i], 3);
    }
  });

  it('round-trips small arrays', () => {
    const data = new Float32Array([1, 2, 3]);
    const encoded = encodeDeltaThenRLE(data, 100);
    const decoded = decodeDeltaThenRLE(encoded, 100, 3);
    for (let i = 0; i < 3; i += 1) {
      expect(decoded[i]).toBeCloseTo(data[i], 4);
    }
  });

  it('throws on wrong expected length', () => {
    const data = new Float32Array([1, 2, 3]);
    const encoded = encodeDeltaThenRLE(data, 100);
    expect(() => decodeDeltaThenRLE(encoded, 100, 5)).toThrow(/expected 5 values/);
  });

  it('throws on non-positive precision', () => {
    expect(() => encodeDeltaThenRLE(new Float32Array([1]), 0)).toThrow(/precision/);
  });
});

describe('compressionRatio', () => {
  it('returns 1 when sizes match', () => {
    expect(compressionRatio(100, 100)).toBe(1);
  });
  it('returns <1 when compressed', () => {
    expect(compressionRatio(100, 50)).toBe(0.5);
  });
  it('handles zero original', () => {
    expect(compressionRatio(0, 0)).toBe(1);
    expect(compressionRatio(0, 10)).toBe(0);
  });
});
