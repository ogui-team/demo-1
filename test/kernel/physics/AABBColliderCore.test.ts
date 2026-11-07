import { describe, expect, it } from 'vitest';
import {
  sweptAABB,
  raySphere,
  rayAABB,
  capsuleAABB,
  aabb,
  type SweptHit,
  type RaySphereHit,
  type RayAABBHit,
  type CapsuleAABBHit,
} from '../../../client/src/1-kernel/physics/AABBColliderCore';

const box = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number) =>
  aabb({ x: minX, y: minY, z: minZ }, { x: maxX, y: maxY, z: maxZ });

describe('sweptAABB — continuous collision detection', () => {
  it('detects a head-on hit and reports t + normal', () => {
    const moving = box(-1, -1, -1, 1, 1, 1); // 2x2x2 box centred at origin
    const other = box(5, -1, -1, 7, 1, 1); // wall at x in [5,7]
    const hit = sweptAABB(moving, { x: 1, y: 0, z: 0 }, 10, other);
    expect(hit).toBeDefined();
    expect(hit!.hit).toBe(true);
    // Centre travels from 0 to 5 (other's min x minus moving half-extent 1) = 4
    expect(hit!.t).toBeCloseTo(4 / 10, 4);
    expect(hit!.normal).toEqual({ x: -1, y: 0, z: 0 });
    expect(hit!.point.x).toBeCloseTo(4, 4);
  });

  it('returns null when moving away from the target', () => {
    const moving = box(0, 0, 0, 2, 2, 2);
    const other = box(5, 0, 0, 7, 2, 2);
    const hit = sweptAABB(moving, { x: -1, y: 0, z: 0 }, 10, other);
    expect(hit).toBeNull();
  });

  it('returns null beyond maxDistance', () => {
    const moving = box(0, 0, 0, 2, 2, 2);
    const other = box(5, 0, 0, 7, 2, 2);
    const hit = sweptAABB(moving, { x: 1, y: 0, z: 0 }, 2.9, other);
    expect(hit).toBeNull();
  });

  it('detects a hit from above (normal points up)', () => {
    const moving = box(0, 8, 0, 2, 10, 2); // falling down onto a floor
    const other = box(0, 0, 0, 10, 2, 10); // floor at y in [0,2]
    const hit = sweptAABB(moving, { x: 0, y: -1, z: 0 }, 20, other);
    expect(hit).toBeDefined();
    expect(hit!.hit).toBe(true);
    expect(hit!.normal.y).toBeCloseTo(1, 4); // floor normal points up
  });

  it('reports penetration at end of motion', () => {
    const moving = box(0, 0, 0, 2, 2, 2);
    const other = box(1, 0, 0, 3, 2, 2); // overlapping at start already
    // Even overlapping at start: sweptAABB reports hit if entry within range.
    const hit = sweptAABB(moving, { x: 1, y: 0, z: 0 }, 10, other);
    // Moving box already overlaps other at t=0 → entry time 0 → hit at t=0.
    expect(hit).toBeDefined();
    expect(hit!.t).toBeCloseTo(0, 4);
  });

  it('no hit when boxes miss each other', () => {
    const moving = box(0, 10, 0, 2, 12, 2);
    const other = box(5, 0, 0, 7, 2, 2);
    const hit = sweptAABB(moving, { x: 1, y: 0, z: 0 }, 10, other);
    expect(hit).toBeNull();
  });
});

describe('raySphere', () => {
  it('hits a sphere head-on', () => {
    const hit = raySphere(
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 5, y: 0, z: 0 },
      2,
      20,
    );
    expect(hit).toBeDefined();
    expect(hit!.hit).toBe(true);
    expect(hit!.t).toBeCloseTo(3, 4); // centre at 5, radius 2 → first contact at 3
    expect(hit!.normal).toEqual({ x: -1, y: 0, z: 0 });
  });

  it('misses when ray passes to the side', () => {
    const hit = raySphere(
      { x: 0, y: 10, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 5, y: 0, z: 0 },
      2,
      20,
    );
    expect(hit).toBeNull();
  });

  it('returns null beyond maxDistance', () => {
    const hit = raySphere(
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 5, y: 0, z: 0 },
      2,
      2,
    );
    expect(hit).toBeNull();
  });

  it('reports correct hit point and outward normal', () => {
    const hit = raySphere(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 5, z: 0 },
      3,
      20,
    );
    expect(hit).toBeDefined();
    expect(hit!.t).toBeCloseTo(2, 4); // first contact at y = 2 (bottom of sphere)
    expect(hit!.point.y).toBeCloseTo(2, 4);
    expect(hit!.normal).toEqual({ x: 0, y: -1, z: 0 });
  });
});

describe('rayAABB', () => {
  it('hits the front face of a box', () => {
    const hit = rayAABB(
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      box(5, -1, -1, 7, 1, 1),
      20,
    );
    expect(hit).toBeDefined();
    expect(hit!.hit).toBe(true);
    expect(hit!.t).toBeCloseTo(5, 4);
    expect(hit!.face).toBe('left'); // ray moving +x hits the -x face (left)
  });

  it('misses a box above the ray', () => {
    const hit = rayAABB(
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      box(5, 10, -1, 7, 12, 1),
      20,
    );
    expect(hit).toBeNull();
  });

  it('returns null beyond maxDistance', () => {
    const hit = rayAABB(
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      box(5, -1, -1, 7, 1, 1),
      3,
    );
    expect(hit).toBeNull();
  });

  it('reports the correct normal per face', () => {
    const hitTop = rayAABB(
      { x: 0, y: 10, z: 0 },
      { x: 0, y: -1, z: 0 },
      box(-1, 5, -1, 1, 7, 1),
      20,
    );
    expect(hitTop).toBeDefined();
    expect(hitTop!.face).toBe('top');
    expect(hitTop!.normal.y).toBeCloseTo(1, 4);
  });
});

describe('capsuleAABB', () => {
  it('detects a capsule overlapping a box', () => {
    const hit = capsuleAABB(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 2, z: 0 },
      1,
      box(-1, -1, -1, 1, 1, 1),
    );
    expect(hit).toBeDefined();
    expect(hit!.hit).toBe(true);
  });

  it('returns null when the capsule is far from the box', () => {
    const hit = capsuleAABB(
      { x: 20, y: 0, z: 0 },
      { x: 20, y: 2, z: 0 },
      1,
      box(-1, -1, -1, 1, 1, 1),
    );
    expect(hit).toBeNull();
  });

  it('reports a normal pointing out of the box', () => {
    const hit = capsuleAABB(
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 2, z: 0 },
      0.5,
      box(-1, -1, -1, 1, 1, 1),
    );
    expect(hit).toBeDefined();
    expect(hit!.hit).toBe(true);
    expect(hit!.normal).toEqual({ x: 0, y: 1, z: 0 });
    expect(hit!.penetration).toBeCloseTo(0.5, 4);
  });
});
