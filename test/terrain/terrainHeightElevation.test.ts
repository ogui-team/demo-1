import { describe, expect, it } from 'vitest';
import { terrainHeight } from '@engine/2-systems/render/cinematic/ShowcaseLandscape';

describe('terrain height elevation', () => {
  it('river spline produces depressed canyon trench', () => {
    const river = terrainHeight(0, 0);
    const nearby = terrainHeight(0, 50);
    expect(river).toBeLessThan(nearby);
  });

  it('mid-range heights quantize into terrace plateaus', () => {
    let found = false;
    for (let x = -200; x <= 200; x += 10) {
      for (let z = -200; z <= 200; z += 10) {
        const h = terrainHeight(x, z);
        if (h > 20 && h < 60) {
          // quantized to nearest 10
          expect(h % 10).toBe(0);
          found = true;
        }
      }
    }
    expect(found).toBe(true);
  });

  it('mountain bounds exceed 80m', () => {
    let max = -Infinity;
    for (let x = -400; x <= 400; x += 5) {
      for (let z = -400; z <= 400; z += 5) {
        const h = terrainHeight(x, z);
        if (h > max) max = h;
      }
    }
    expect(max).toBeGreaterThan(80);
  });
});
