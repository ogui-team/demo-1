import { describe, expect, it } from 'vitest';
import { getAureliaSurfaceHeight } from '../../packages/shared-contracts/src/spatial/aurelia-terrain';

describe('aurelia terrain elevation', () => {
  it('spawn point height ~3.9m', () => {
    const h = getAureliaSurfaceHeight(181, 128);
    expect(h).toBeCloseTo(3.9, 0);
  });

  it('leaves the mid-range relief authored instead of snapping it to 30 m shelves', () => {
    // THE REGRESSION GUARD. `cca6cb94` shipped
    //   if (height > 10 && height < 60) height = Math.round(height / 30) * 30;
    // and a test asserting the resulting >15 m cliffs were desirable. Two
    // things make that shape dangerous: the quantiser ran AFTER the road, pad
    // and river carves, so it silently undid them (the authored channel came
    // back refilled and `verdant-basin` lost its relief - both pinned in
    // `test/shared/aurelia-landforms.test.ts`), and the accompanying test made
    // the damage look intentional.
    //
    // So this asserts the property the quantiser destroyed rather than the one
    // it created: mid-range heights are NOT a small set of multiples of 30. A
    // plateau field has one remainder; authored relief has many.
    const remainders = new Set<number>();
    for (let x = -2000; x <= 2000; x += 50) {
      for (let z = -2000; z <= 2000; z += 50) {
        const h = getAureliaSurfaceHeight(x, z);
        if (h > 12 && h < 58) remainders.add(Math.round(h % 30));
      }
    }
    expect(
      remainders.size,
      `mid-range heights take only ${remainders.size} value(s) mod 30 (${[...remainders].join(', ')}) - a quantiser is back`,
    ).toBeGreaterThan(5);
    expect([...remainders].some((r) => r !== 0), 'every mid-range height is a multiple of 30').toBe(true);
  });

  it('mountain peaks reach >80m', () => {
    let max = -Infinity;
    for (let x = -4900; x <= 4900; x += 100) {
      for (let z = -4900; z <= 4900; z += 100) {
        const h = getAureliaSurfaceHeight(x, z);
        if (h > max) max = h;
      }
    }
    expect(max).toBeGreaterThan(80);
  });
});
