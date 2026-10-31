import { describe, expect, it } from 'vitest';
import { getAureliaSurfaceHeight } from '../../packages/shared-contracts/src/spatial/aurelia-terrain';

describe('aurelia terrain elevation', () => {
  it('spawn point height ~3.9m', () => {
    const h = getAureliaSurfaceHeight(181, 128);
    expect(h).toBeCloseTo(3.9, 0);
  });

  it('mid-range terrace plateaus quantize with >15m cliff drops', () => {
    // Find a mid-range height and a neighbor with a drop >15
    let found = false;
    for (let x = -2000; x <= 2000; x += 50) {
      for (let z = -2000; z <= 2000; z += 50) {
        const h = getAureliaSurfaceHeight(x, z);
        if (h > 10 && h < 60) {
          // quantized to nearest 30
          expect(h % 30).toBe(0);
          found = true;
        }
      }
    }
    expect(found).toBe(true);
    // cliff drop check: adjacent samples differ by >15 somewhere
    let maxDrop = 0;
    for (let z = -2000; z <= 2000; z += 500) {
      for (let x = -2000; x < 2000; x += 1) {
        const a = getAureliaSurfaceHeight(x, z);
        const b = getAureliaSurfaceHeight(x + 1, z);
        maxDrop = Math.max(maxDrop, Math.abs(a - b));
      }
    }
    expect(maxDrop).toBeGreaterThan(15);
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
