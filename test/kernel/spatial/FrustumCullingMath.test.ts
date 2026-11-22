import { describe, expect, it } from 'vitest';
import {
  extractFrustumPlanes,
  createFrustumPlanes,
  testAABB,
  testSphere,
  testSphereCenterRadius,
  cullAABBs,
  cullSpheres,
  type FrustumClassification,
  FRUSTUM_PLANE,
} from '../../../client/src/1-kernel/spatial/FrustumCullingMath';
import { Matrix4, Plane, Vec3, AABB, BoundingSphere } from '../../../client/src/1-kernel/core/runtime';

const plane = (nx: number, ny: number, nz: number, dist: number): Plane =>
  new Plane(new Vec3(nx, ny, nz), dist);

const box = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): AABB =>
  new AABB(new Vec3(minX, minY, minZ), new Vec3(maxX, maxY, maxZ));

describe('FrustumCullingMath', () => {
  describe('FRUSTUM_PLANE order', () => {
    it('defines six distinct plane indices', () => {
      expect(FRUSTUM_PLANE.LEFT).toBe(0);
      expect(FRUSTUM_PLANE.RIGHT).toBe(1);
      expect(FRUSTUM_PLANE.BOTTOM).toBe(2);
      expect(FRUSTUM_PLANE.TOP).toBe(3);
      expect(FRUSTUM_PLANE.NEAR).toBe(4);
      expect(FRUSTUM_PLANE.FAR).toBe(5);
    });
  });

  describe('extractFrustumPlanes', () => {
    it('produces six normalized planes from a matrix', () => {
      const m = new Matrix4();
      const out: Plane[] = [new Plane(), new Plane(), new Plane(), new Plane(), new Plane(), new Plane()];
      extractFrustumPlanes(m, out);
      expect(out).toHaveLength(6);
      for (const p of out) {
        const len = Math.sqrt(p.normal.x ** 2 + p.normal.y ** 2 + p.normal.z ** 2);
        expect(len).toBeCloseTo(1, 6);
      }
    });

    it('createFrustumPlanes returns a fresh six-plane array', () => {
      const m = new Matrix4();
      const planes = createFrustumPlanes(m);
      expect(planes).toHaveLength(6);
      expect(planes[0]).toBeInstanceOf(Plane);
    });
  });

  describe('testAABB', () => {
    // Frustum: inside is y >= 0 (ground plane) and x between -10 and 10.
    const planes: Plane[] = [
      plane(1, 0, 0, 10),    // right: x <= 10  (normal +x, dist +10 -> inside x<=-10? check)
      // Let's define: inside = -10 <= x <= 10, y >= 0, -10 <= z <= 10
      plane(1, 0, 0, 10),   // x + 10 >= 0 -> x >= -10  (left wall, normal +x... )
    ];
    // Simpler: single-plane tests.
    it('inside: box fully on positive side of plane', () => {
      const p = [plane(0, 1, 0, 0)]; // inside: y >= 0
      expect(testAABB(p, box(1, 1, 1, 3, 3, 3))).toBe('inside');
    });

    it('outside: box fully on negative side of plane', () => {
      const p = [plane(0, 1, 0, 0)]; // inside: y >= 0
      expect(testAABB(p, box(1, -5, 1, 3, -1, 3))).toBe('outside');
    });

    it('intersects: box straddles the plane', () => {
      const p = [plane(0, 1, 0, 0)]; // inside: y >= 0
      expect(testAABB(p, box(1, -1, 1, 3, 1, 3))).toBe('intersects');
    });

    it('intersects: box centered exactly on plane', () => {
      const p = [plane(0, 1, 0, 0)]; // inside: y >= 0
      expect(testAABB(p, box(1, -1, 1, 3, 1, 3))).toBe('intersects');
    });

    it('combined planes: box inside all', () => {
      // inside: -10 <= x <= 10 AND y >= 0 AND -10 <= z <= 10
      const p = [
        plane(1, 0, 0, 10),   // x + 10 >= 0  -> x >= -10
        plane(-1, 0, 0, 10),  // -x + 10 >= 0 -> x <= 10
        plane(0, 1, 0, 0),    // y >= 0
        plane(0, 0, 1, 10),   // z >= -10
        plane(0, 0, -1, 10),  // z <= 10
      ];
      expect(testAABB(p, box(0, 1, 0, 5, 5, 5))).toBe('inside');
    });

    it('combined planes: box outside one plane', () => {
      const p = [
        plane(1, 0, 0, 10),
        plane(-1, 0, 0, 10),
        plane(0, 1, 0, 0),
        plane(0, 0, 1, 10),
        plane(0, 0, -1, 10),
      ];
      expect(testAABB(p, box(20, 1, 0, 30, 5, 5))).toBe('outside'); // x > 10
    });

    it('combined planes: box straddles one plane', () => {
      const p = [
        plane(1, 0, 0, 10),
        plane(-1, 0, 0, 10),
        plane(0, 1, 0, 0),
        plane(0, 0, 1, 10),
        plane(0, 0, -1, 10),
      ];
      expect(testAABB(p, box(-5, 1, 0, 15, 5, 5))).toBe('intersects'); // crosses x=10
    });
  });

  describe('testSphere', () => {
    const p = [plane(0, 1, 0, 0)]; // inside: y >= 0

    it('inside: sphere fully above plane', () => {
      expect(testSphere(p, new BoundingSphere(new Vec3(0, 5, 0), 1))).toBe('inside');
    });

    it('outside: sphere fully below plane', () => {
      expect(testSphere(p, new BoundingSphere(new Vec3(0, -5, 0), 1))).toBe('outside');
    });

    it('intersects: sphere straddles the plane', () => {
      expect(testSphere(p, new BoundingSphere(new Vec3(0, 0, 0), 1))).toBe('intersects');
    });

    it('tangent: sphere just touches plane (d == -radius) counts as intersecting', () => {
      // center at y = -1, radius 1 -> d = -1 = -radius -> intersects (touching)
      expect(testSphere(p, new BoundingSphere(new Vec3(0, -1, 0), 1))).toBe('intersects');
    });
  });

  describe('testSphereCenterRadius', () => {
    const p = [plane(0, 1, 0, 0)];
    it('inside', () => {
      expect(testSphereCenterRadius(p, new Vec3(0, 5, 0), 1)).toBe('inside');
    });
    it('outside', () => {
      expect(testSphereCenterRadius(p, new Vec3(0, -5, 0), 1)).toBe('outside');
    });
    it('intersects', () => {
      expect(testSphereCenterRadius(p, new Vec3(0, 0, 0), 1)).toBe('intersects');
    });
  });

  describe('cullAABBs', () => {
    it('keeps inside and intersecting boxes, culls the outside one', () => {
      const p = [plane(0, 1, 0, 0)]; // inside: y >= 0
      const boxes = [
        box(0, 1, 0, 2, 2, 2), // inside
        box(0, -5, 0, 2, -1, 2), // outside
        box(0, -1, 0, 2, 1, 2), // intersects
      ];
      const flags: Array<'visible' | 'culled'> = [];
      const visible = cullAABBs(p, boxes, flags);
      expect(visible).toBe(2); // inside + intersects
      expect(flags).toEqual(['visible', 'culled', 'visible']);
    });
  });

  describe('cullSpheres', () => {
    it('keeps inside and intersecting spheres, culls the outside one', () => {
      const p = [plane(0, 1, 0, 0)];
      const centers = [new Vec3(0, 5, 0), new Vec3(0, -5, 0), new Vec3(0, 0, 0)];
      const radii = [1, 1, 1];
      const flags: Array<'visible' | 'culled'> = [];
      const visible = cullSpheres(p, centers, radii, flags);
      expect(visible).toBe(2);
      expect(flags).toEqual(['visible', 'culled', 'visible']);
    });
  });

  describe('classification type', () => {
    it('is a valid union', () => {
      const values: FrustumClassification[] = ['inside', 'intersects', 'outside'];
      expect(values).toContain('inside');
      expect(values).toContain('intersects');
      expect(values).toContain('outside');
    });
  });
});
