/**
 * ProjectilePool.test.ts
 *
 * Guards the projectile object pool: expired projectiles are returned to the
 * pool, `isActive` flips correctly, and no projectile leaks out of the tracked
 * set. Acquire → fire → expire → release → re-acquire must cycle cleanly.
 */
import { describe, expect, it, vi } from 'vitest';
import { ProjectileSystem } from '@engine/2-systems/gameplay/systems/combat/ProjectileSystem';
import type { ProjectileBlueprint } from '@shared/contracts';

const blueprint: ProjectileBlueprint = {
  id: 'test_arrow',
  name: 'Test Arrow',
  speed: 40,
  lifetime: 1,
  trajectory: 'linear',
  impact: 'impact',
  radius: 0.1,
  damage: 10,
  damageType: 'bullet',
  gravityScale: 0.5,
};

const makeSystem = () => {
  const removedBodies: string[] = [];
  const physicsMock = {
    getBody: vi.fn(() => ({ position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } })),
    overlapSphere: vi.fn((): string[] => []),
    raycastFirst: vi.fn(() => null),
    addBody: vi.fn(),
    removeBody: vi.fn((id: string) => removedBodies.push(id)),
  };
  const healthMock = { applyDamage: vi.fn(() => 10) };
  const ps = new ProjectileSystem(physicsMock as never, healthMock as never, { poolSize: 10 });
  ps.registerBlueprint(blueprint);
  return { ps, physicsMock, removedBodies, healthMock };
};

describe('projectile pool lifecycle', () => {
  it('spawn and expire returns the projectile to the pool', () => {
    const { ps, physicsMock, removedBodies } = makeSystem();
    const before = ps.getDiagnostics();

    const p = ps.spawn('test_arrow', 'owner', { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    expect(p).not.toBeNull();
    expect(ps.getActiveCount()).toBe(1);
    expect(physicsMock.addBody).toHaveBeenCalled();

    // Age it past lifetime: update() caps dt at 0.1s per call, so loop it.
    for (let i = 0; i < 15; i += 1) ps.update(0.1);
    expect(ps.getActiveCount()).toBe(0);
  });

  it('re-acquires a recycled projectile with fresh state', () => {
    const { ps } = makeSystem();
    const p1 = ps.spawn('test_arrow', 'owner', { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    const id1 = p1!.id;
    for (let i = 0; i < 15; i += 1) ps.update(0.1);
    expect(ps.getActiveCount()).toBe(0);

    const p2 = ps.spawn('test_arrow', 'owner', { x: 5, y: 5, z: 5 }, { x: 0, y: 1, z: 0 });
    expect(p2).not.toBeNull();
    expect(p2!.id).not.toBe(id1); // new instance id
    expect(p2!.position).toEqual({ x: 5, y: 5, z: 5 });
    expect(p2!.age).toBe(0);
    expect(ps.getActiveCount()).toBe(1);
  });

  it('clearAll returns every active projectile to the pool', () => {
    const { ps } = makeSystem();
    ps.spawn('test_arrow', 'owner', { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    ps.spawn('test_arrow', 'owner', { x: 1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    expect(ps.getActiveCount()).toBe(2);

    ps.clearAll();
    expect(ps.getActiveCount()).toBe(0);

    const stats = ps.getDiagnostics();
    expect(stats.active).toBe(0);
    expect(stats.available).toBeGreaterThan(0);
  });

  it('unknown blueprint returns null without touching the pool', () => {
    const { ps } = makeSystem();
    const before = ps.getDiagnostics();
    const p = ps.spawn('does_not_exist', 'owner', { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    expect(p).toBeNull();
    const after = ps.getDiagnostics();
    expect(after.total).toBe(before.total);
    expect(after.active).toBe(0);
  });

  describe('instigatorId + self-collision grace (M3)', () => {
    it('defaults instigatorId to ownerId and sets 150ms grace', () => {
      const { ps } = makeSystem();
      const p = ps.spawn('test_arrow', 'owner_42', { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
      expect(p).not.toBeNull();
      expect(p!.instigatorId).toBe('owner_42');
      expect(p!.ownerId).toBe('owner_42');
      expect(p!.selfCollisionGraceMs).toBe(150);
    });

    it('allows overriding instigatorId at spawn', () => {
      const { ps } = makeSystem();
      const p = ps.spawn('test_arrow', 'owner_42', { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { instigatorId: 'shooter_99' });
      expect(p).not.toBeNull();
      expect(p!.instigatorId).toBe('shooter_99');
      expect(p!.ownerId).toBe('owner_42');
    });

  it('ignores owner hits during self-collision grace', () => {
    const { ps, physicsMock, healthMock } = makeSystem();
    const p = ps.spawn('test_arrow', 'owner_42', { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });

    // Grace active: owner in overlap sphere → no damage applied (age 140ms < 150ms grace).
    physicsMock.overlapSphere.mockReturnValue(['owner_42']);
    for (let i = 0; i < 14; i += 1) ps.update(0.01); // age = 0.14s
    expect(healthMock.applyDamage).not.toHaveBeenCalled();
  });
  });
});
