import { describe, expect, it } from 'vitest';
import { BumpArrayAllocator, bumpArrayAllocator } from '@engine/1-kernel/memory/BumpArrayAllocator';

describe('BumpArrayAllocator', () => {
  it('allocates Float32Array views contiguously', () => {
    const a = new BumpArrayAllocator({ capacityBytes: 256 });
    const v1 = a.alloc(4, 'f32');
    const v2 = a.alloc(2, 'f32');
    expect(v1.length).toBe(4);
    expect(v2.length).toBe(2);
    v1[0] = 1.5; v1[1] = 2.5; v1[2] = 3.5; v1[3] = 4.5;
    v2[0] = 5.5; v2[1] = 6.5;
    expect(v1[0]).toBe(1.5);
    expect(v2[1]).toBe(6.5);
  });

  it('usedBytes grows with allocations and alignment', () => {
    const a = new BumpArrayAllocator({ capacityBytes: 1024, alignment: 64 });
    a.alloc(16, 'f32'); // 64 bytes, offset 0 already aligned
    expect(a.usedBytes).toBe(64);
    // next 1-byte alloc starts at offset 64 (already aligned), ends at 65
    a.alloc(1, 'u8');
    expect(a.usedBytes).toBe(65);
  });

  it('allocInt32 / allocUint32 / allocBytes', () => {
    const a = new BumpArrayAllocator({ capacityBytes: 256 });
    const i32 = a.alloc(2, 'i32');
    i32[0] = -1; i32[1] = 2;
    const u32 = a.alloc(2, 'u32');
    u32[0] = 3; u32[1] = 4;
    const bytes = a.allocBytes(3);
    bytes[0] = 1; bytes[1] = 2; bytes[2] = 3;
    expect(i32[0]).toBe(-1);
    expect(u32[1]).toBe(4);
    expect(bytes[2]).toBe(3);
  });

  it('reset() frees all memory instantly (zero GC)', () => {
    const a = new BumpArrayAllocator({ capacityBytes: 256 });
    a.alloc(64, 'f32');
    expect(a.usedBytes).toBeGreaterThan(0);
    a.reset();
    expect(a.usedBytes).toBe(0);
    expect(a.resetCount).toBe(1);
    const v2 = a.alloc(64, 'f32');
    expect(v2.byteOffset).toBe(0);
    v2[0] = 7;
    expect(v2[0]).toBe(7);
  });

  it('checkpoint / restore scoped allocation', () => {
    const a = new BumpArrayAllocator({ capacityBytes: 256 });
    const first = a.alloc(4, 'f32');
    first[0] = 1;
    const cp = a.checkpoint();
    const second = a.alloc(4, 'f32');
    second[0] = 2;
    a.restore(cp);
    expect(a.usedBytes).toBe(first.byteOffset + 4 * 4);
    const third = a.alloc(4, 'f32');
    third[0] = 3;
    expect(third[0]).toBe(3);
  });

  it('copy() writes values', () => {
    const a = new BumpArrayAllocator({ capacityBytes: 256 });
    const v = a.copy([10, 20, 30], 'f32');
    expect(v[0]).toBe(10);
    expect(v[1]).toBe(20);
    expect(v[2]).toBe(30);
    expect(a.usedBytes).toBe(3 * 4);
  });

  it('throws when out of memory and no growth', () => {
    const a = new BumpArrayAllocator({ capacityBytes: 16, maxGrowthBytes: 0 });
    a.alloc(4, 'f32'); // 16 bytes exactly
    expect(() => a.alloc(1, 'f32')).toThrow(/out of memory/);
  });

  it('growth works when maxGrowthBytes set', () => {
    const a = new BumpArrayAllocator({ capacityBytes: 16, maxGrowthBytes: 256 });
    const big = a.alloc(100, 'f32');
    expect(big.length).toBe(100);
    expect(a.capacityBytes).toBeGreaterThan(16);
  });

  it('usageRatio and peakBytes', () => {
    const a = new BumpArrayAllocator({ capacityBytes: 100, alignment: 1 });
    a.alloc(10, 'f32'); // 40 bytes
    expect(a.usageRatio).toBeCloseTo(0.4, 4);
    expect(a.peakBytes).toBe(40);
    a.alloc(10, 'f32'); // 80 bytes
    expect(a.peakBytes).toBe(80);
    a.reset(); // peak stays
    expect(a.usedBytes).toBe(0);
    expect(a.peakBytes).toBe(80);
  });

  it('allocCount and resetCount tracked', () => {
    const a = new BumpArrayAllocator({ capacityBytes: 256 });
    a.alloc(1, 'f32');
    a.alloc(1, 'i32');
    expect(a.allocCount).toBe(2);
    a.reset();
    expect(a.resetCount).toBe(1);
  });

  it('singleton bumpArrayAllocator is an instance', () => {
    expect(bumpArrayAllocator).toBeInstanceOf(BumpArrayAllocator);
  });
});
