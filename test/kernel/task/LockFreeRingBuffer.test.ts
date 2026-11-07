import { describe, expect, it } from 'vitest';
import { LockFreeRingBuffer, defaultLockFreeRingBuffer } from '../../../client/src/1-kernel/task/LockFreeRingBuffer';

describe('LockFreeRingBuffer — construction', () => {
  it('defaults capacity 65536 and is empty', () => {
    const b = new LockFreeRingBuffer(65536);
    expect(b.capacityBytes).toBe(65536);
    expect(b.isEmpty).toBe(true);
    expect(b.availableReadBytes).toBe(0);
    expect(b.availableWriteBytes).toBe(65536);
  });

  it('rejects non-power-of-two capacity', () => {
    expect(() => new LockFreeRingBuffer(100)).toThrow(/power of two/);
    expect(() => new LockFreeRingBuffer(1000)).toThrow(/power of two/);
  });

  it('rejects capacity below 64', () => {
    expect(() => new LockFreeRingBuffer(32)).toThrow(/>= 64/);
    expect(() => new LockFreeRingBuffer(0)).toThrow();
  });

  it('accepts power-of-two capacities', () => {
    for (const cap of [64, 128, 256, 1024, 65536]) {
      const b = new LockFreeRingBuffer(cap);
      expect(b.capacityBytes).toBe(cap);
    }
  });
});

describe('LockFreeRingBuffer — write / read round-trip', () => {
  const b = new LockFreeRingBuffer(1024);

  beforeEach(() => {
    b.clear();
  });

  it('writes and reads a single message', () => {
    const data = new Uint8Array([1, 2, 3, 4, 5]);
    expect(b.write(data)).toBe(true);
    expect(b.isEmpty).toBe(false);
    const out = b.read();
    expect(out).not.toBeNull();
    expect(Array.from(out!)).toEqual([1, 2, 3, 4, 5]);
    expect(b.isEmpty).toBe(true);
  });

  it('read returns null when empty', () => {
    expect(b.read()).toBeNull();
  });

  it('returns a copy independent of the buffer', () => {
    const data = new Uint8Array([9, 9, 9]);
    b.write(data);
    const out = b.read()!;
    out[0] = 0;
    const again = b.read();
    // already consumed; second read is null
    expect(again).toBeNull();
    // verify the buffer isn't corrupted
    b.clear();
    b.write(new Uint8Array([1]));
    expect(Array.from(b.read()!)).toEqual([1]);
  });

  it('handles multiple messages in order (FIFO)', () => {
    b.write(new Uint8Array([1]));
    b.write(new Uint8Array([2, 3]));
    b.write(new Uint8Array([4, 5, 6]));
    expect(Array.from(b.read()!)).toEqual([1]);
    expect(Array.from(b.read()!)).toEqual([2, 3]);
    expect(Array.from(b.read()!)).toEqual([4, 5, 6]);
    expect(b.read()).toBeNull();
  });

  it('handles empty payload', () => {
    const data = new Uint8Array(0);
    expect(b.write(data)).toBe(true);
    const out = b.read();
    expect(out).not.toBeNull();
    expect(out!.length).toBe(0);
  });

  it('handles payload larger than one segment (wrap-around)', () => {
    const b2 = new LockFreeRingBuffer(128);
    // fill most of the buffer so the next write wraps
    const big = new Uint8Array(100);
    for (let i = 0; i < big.length; i += 1) big[i] = i % 256;
    expect(b2.write(big)).toBe(true);
    const out = b2.read();
    expect(Array.from(out!)).toEqual(Array.from(big));
  });

  it('wraps around after multiple write/read cycles', () => {
    const b2 = new LockFreeRingBuffer(128);
    const msg = new Uint8Array([10, 20, 30]);
    for (let cycle = 0; cycle < 50; cycle += 1) {
      expect(b2.write(msg)).toBe(true);
      const out = b2.read();
      expect(Array.from(out!)).toEqual([10, 20, 30]);
    }
    expect(b2.isEmpty).toBe(true);
  });
});

describe('LockFreeRingBuffer — backpressure', () => {
  it('write returns false when not enough space', () => {
    const b = new LockFreeRingBuffer(128);
    const msg = new Uint8Array(30); // 34 bytes with header
    expect(b.write(msg)).toBe(true);  // 34 used, 94 free
    expect(b.write(msg)).toBe(true);  // 68 used, 60 free
    expect(b.write(msg)).toBe(true);  // 102 used, 26 free
    expect(b.write(msg)).toBe(false); // need 34, only 26 free
  });

  it('read frees space for more writes', () => {
    const b = new LockFreeRingBuffer(64);
    const msg = new Uint8Array(30);
    expect(b.write(msg)).toBe(true);
    expect(b.write(msg)).toBe(false); // full
    b.read(); // consume one
    expect(b.write(msg)).toBe(true); // now there's room again
  });

  it('isFull reflects near-full state', () => {
    const b = new LockFreeRingBuffer(64);
    const msg = new Uint8Array(59); // 63 bytes total, leaves 1 free → isFull
    expect(b.write(msg)).toBe(true);
    expect(b.isFull).toBe(true);
  });
});

describe('LockFreeRingBuffer — peek / drop / clear / stats', () => {
  const b = new LockFreeRingBuffer(256);

  beforeEach(() => b.clear());

  it('peekLength reads without consuming', () => {
    b.write(new Uint8Array([7, 8, 9]));
    expect(b.peekLength()).toBe(3);
    expect(b.availableReadBytes).toBe(7); // still there
    const out = b.read();
    expect(Array.from(out!)).toEqual([7, 8, 9]);
    expect(b.peekLength()).toBeNull();
  });

  it('drop discards without reading', () => {
    b.write(new Uint8Array([1]));
    b.write(new Uint8Array([2]));
    expect(b.drop()).toBe(true);
    expect(Array.from(b.read()!)).toEqual([2]);
    expect(b.drop()).toBe(false); // empty now
  });

  it('clear discards everything', () => {
    b.write(new Uint8Array([1]));
    b.write(new Uint8Array([2]));
    b.clear();
    expect(b.isEmpty).toBe(true);
    expect(b.read()).toBeNull();
  });

  it('stats reports consistent values', () => {
    const s0 = b.stats();
    expect(s0.availableReadBytes).toBe(0);
    expect(s0.availableWriteBytes).toBe(256);
    b.write(new Uint8Array([1, 2, 3]));
    const s1 = b.stats();
    expect(s1.availableReadBytes).toBe(7);
    expect(s1.availableWriteBytes).toBe(249);
    expect(s1.isEmpty).toBe(false);
  });
});

describe('LockFreeRingBuffer — default singleton', () => {
  it('defaultLockFreeRingBuffer is a LockFreeRingBuffer', () => {
    expect(defaultLockFreeRingBuffer).toBeInstanceOf(LockFreeRingBuffer);
    expect(defaultLockFreeRingBuffer.capacityBytes).toBe(65536);
  });
});
