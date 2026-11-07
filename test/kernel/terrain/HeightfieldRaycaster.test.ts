import { describe, expect, it } from 'vitest';
import { raycastHeightfield, type RaycastHit } from '../../../client/src/1-kernel/terrain/HeightfieldRaycaster';

describe('HeightfieldRaycaster', () => {
  // Flat plane at y = 0.
  const flat = (_x: number, _z: number) => 0;

  it('hits a flat plane head-on', () => {
    const hit = raycastHeightfield(
      { x: 0, y: 10, z: 0 },
      { x: 0, y: -1, z: 0 },
      20,
      flat,
    );
    expect(hit).toBeDefined();
    expect(hit!.hit.y).toBeCloseTo(0, 4);
    expect(hit!.hit.x).toBeCloseTo(0, 4);
    expect(hit!.hit.z).toBeCloseTo(0, 4);
    expect(hit!.normal.y).toBeCloseTo(1, 4);
  });

  it('returns null when the ray points away from terrain', () => {
    const hit = raycastHeightfield(
      { x: 0, y: 10, z: 0 },
      { x: 0, y: 1, z: 0 },
      20,
      flat,
    );
    expect(hit).toBeNull();
  });

  it('returns null beyond maxDistance', () => {
    const hit = raycastHeightfield(
      { x: 0, y: 10, z: 0 },
      { x: 0, y: -1, z: 0 },
      5,
      flat,
    );
    expect(hit).toBeNull();
  });

  it('hits a sloped plane', () => {
    // y = x (rises toward +x). Ray from above at x=0 should hit near x=0.
    const slope = (x: number) => x;
    const hit = raycastHeightfield(
      { x: 0, y: 10, z: 0 },
      { x: 0, y: -1, z: 0 },
      20,
      slope,
    );
    expect(hit).toBeDefined();
    expect(hit!.hit.y).toBeCloseTo(0, 2);
  });

  it('computes a non-vertical normal on a slope', () => {
    // y = 2*x. Ray straight down at x=5 hits y=10; normal should tilt.
    const slope = (x: number) => 2 * x;
    const hit = raycastHeightfield(
      { x: 5, y: 100, z: 0 },
      { x: 0, y: -1, z: 0 },
      200,
      slope,
    );
    expect(hit).toBeDefined();
    expect(hit!.hit.y).toBeCloseTo(10, 1);
    // Normal on y=2x plane: (-2, 1, 0) normalised → x ≈ -0.894, y ≈ 0.447
    expect(hit!.normal.x).toBeCloseTo(-0.894, 2);
    expect(hit!.normal.y).toBeCloseTo(0.447, 2);
  });

  it('reports distance and t', () => {
    const hit = raycastHeightfield(
      { x: 0, y: 10, z: 0 },
      { x: 0, y: -1, z: 0 },
      20,
      flat,
    );
    expect(hit).toBeDefined();
    expect(hit!.t).toBeCloseTo(10, 4);
    expect(hit!.distance).toBeCloseTo(10, 4);
  });

  it('null heightfield regions do not false-hit', () => {
    const sparse = (x: number, z: number) => (x > 5 ? x : null);
    const hit = raycastHeightfield(
      { x: 0, y: 10, z: 0 },
      { x: 0, y: -1, z: 0 },
      20,
      sparse,
    );
    // No height at x<=5, so the ray passes through without hitting until x>5,
    // but it's falling straight down at x=0 which is null → no hit.
    expect(hit).toBeNull();
  });

  it('validates cellSize > 0', () => {
    expect(() =>
      raycastHeightfield({ x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }, 10, flat, { cellSize: 0 }),
    ).toThrow(/cellSize/);
  });
});
