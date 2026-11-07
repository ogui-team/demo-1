import { describe, expect, it } from 'vitest';
import {
  CollisionMatrix,
  defaultCollisionMatrix,
  COLLISION_LAYER,
  type CollisionLayer,
} from '../../../client/src/1-kernel/physics/CollisionMatrix';

const { World, Player, Monster, Trigger, Drop, Projectile } = COLLISION_LAYER;

describe('CollisionMatrix — defaults', () => {
  it('World collides with Player, Monster, Drop, Projectile', () => {
    expect(defaultCollisionMatrix.shouldCollide(World, Player)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(World, Monster)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(World, Drop)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(World, Projectile)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(World, Trigger)).toBe(false);
  });

  it('Player collides with World, Monster, Drop, Projectile', () => {
    expect(defaultCollisionMatrix.shouldCollide(Player, World)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(Player, Monster)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(Player, Drop)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(Player, Projectile)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(Player, Trigger)).toBe(false);
  });

  it('Monster collides with World and Player', () => {
    expect(defaultCollisionMatrix.shouldCollide(Monster, World)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(Monster, Player)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(Monster, Monster)).toBe(false);
    expect(defaultCollisionMatrix.shouldCollide(Monster, Trigger)).toBe(false);
    expect(defaultCollisionMatrix.shouldCollide(Monster, Drop)).toBe(false);
    expect(defaultCollisionMatrix.shouldCollide(Monster, Projectile)).toBe(false);
  });

  it('Trigger collides with nothing', () => {
    expect(defaultCollisionMatrix.shouldCollide(Trigger, World)).toBe(false);
    expect(defaultCollisionMatrix.shouldCollide(Trigger, Player)).toBe(false);
    expect(defaultCollisionMatrix.shouldCollide(Trigger, Monster)).toBe(false);
  });

  it('Projectile collides with World and Monster', () => {
    expect(defaultCollisionMatrix.shouldCollide(Projectile, World)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(Projectile, Monster)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(Projectile, Player)).toBe(false);
  });

  it('is symmetric for World↔Player', () => {
    expect(defaultCollisionMatrix.shouldCollide(World, Player)).toBe(
      defaultCollisionMatrix.shouldCollide(Player, World),
    );
  });
});

describe('CollisionMatrix — mutation', () => {
  it('setCollidesWith enables a pair', () => {
    const m = new CollisionMatrix([]);
    m.setCollidesWith(World, new Set([Monster]));
    expect(m.shouldCollide(World, Monster)).toBe(true);
    // Not symmetric unless set both ways.
    expect(m.shouldCollide(Monster, World)).toBe(false);
  });

  it('setSymmetric enables both directions', () => {
    const m = new CollisionMatrix([]);
    m.setSymmetric(Player, Trigger);
    expect(m.shouldCollide(Player, Trigger)).toBe(true);
    expect(m.shouldCollide(Trigger, Player)).toBe(true);
  });

  it('setAsymmetric disables both directions', () => {
    const m = new CollisionMatrix([]);
    m.setSymmetric(Player, Trigger);
    m.setAsymmetric(Player, Trigger);
    expect(m.shouldCollide(Player, Trigger)).toBe(false);
    expect(m.shouldCollide(Trigger, Player)).toBe(false);
  });

  it('collidingLayers lists the colliding layers', () => {
    const m = new CollisionMatrix([]);
    m.setSymmetric(World, Monster);
    const layers = m.collidingLayers(World);
    expect(layers).toContain(Monster);
    expect(layers).not.toContain(Trigger);
  });

  it('freeze locks the matrix', () => {
    const m = new CollisionMatrix([]);
    m.setSymmetric(World, Player);
    m.freeze();
    expect(m.frozen).toBe(true);
    expect(() => m.setSymmetric(World, Player)).toThrow(/frozen/);
    expect(() => m.setAsymmetric(World, Player)).toThrow(/frozen/);
    expect(() => m.setCollidesWith(World, new Set([Player]))).toThrow(/frozen/);
    // Queries still work.
    expect(m.shouldCollide(World, Player)).toBe(true);
  });
});

describe('CollisionMatrix — clone / serialize', () => {
  it('clone produces an independent mutable copy', () => {
    const orig = defaultCollisionMatrix.clone();
    expect(orig.frozen).toBe(false);
    orig.setSymmetric(World, Trigger);
    expect(orig.shouldCollide(World, Trigger)).toBe(true);
    expect(defaultCollisionMatrix.shouldCollide(World, Trigger)).toBe(false);
  });

  it('toArray / fromArray round-trips', () => {
    const arr = defaultCollisionMatrix.toArray();
    expect(arr).toHaveLength(6);
    const restored = CollisionMatrix.fromArray(arr);
    expect(restored.shouldCollide(World, Player)).toBe(true);
    expect(restored.shouldCollide(Trigger, Player)).toBe(false);
  });

  it('rejects out-of-range layers', () => {
    const m = new CollisionMatrix();
    expect(() => m.shouldCollide(-1, 0)).toThrow(/out of range/);
    expect(() => m.shouldCollide(0, 6)).toThrow(/out of range/);
    expect(() => m.shouldCollide(100, 0)).toThrow(/out of range/);
    expect(() => m.getMask(99)).toThrow(/out of range/);
  });
});
