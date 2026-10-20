/**
 * The Rapier kernel's timestep and its collision groups.
 *
 * WHAT THIS GUARDS
 * ----------------
 * Two things the kernel used to get wrong, both of them silent:
 *
 *  1. THE TIMESTEP WAS IGNORED. `step()` took no argument and called
 *     `world.step()`, so Rapier integrated with its own default (1/60) no
 *     matter what the caller asked for. The caller's delta — the fixed step
 *     the whole client is built on — was thrown away in the one place that
 *     was supposed to be fixed. `world.timestep` is now set from the delta.
 *
 *  2. THE COLLISION GROUPS WERE NEVER SET. The kernel created colliders with
 *     Rapier's default groups, which interact with EVERYTHING, while the
 *     legacy narrow phase skipped every pair the interaction matrix did not
 *     list. Two owners of one mapping, disagreeing: mobs collided with mobs
 *     in Rapier and did not collide in the legacy solver.
 *
 * The kernel takes an injected Rapier runtime, so the world it drives is a
 * stand-in whose `timestep` and collider descriptions can be read back. That
 * is the seam the assertions below are written against — without it, the only
 * way to test the kernel is to await a WASM initialisation, and a test that
 * cannot fail because the thing it names cannot change is not a test.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_RAPIER_TIMESTEP,
  RapierPhysicsKernel,
  type RapierRuntime,
} from '@engine/2-systems/gameplay/systems/physics/RapierPhysicsKernel';
import { CollisionGroupRegistry } from '@engine/2-systems/gameplay/systems/physics/CollisionGroups';
import type { PhysicsBody } from '@engine/2-systems/gameplay/systems/physics/PhysicsSystem';

class FakeBodyDesc {
  translation = { x: 0, y: 0, z: 0 };
  setTranslation(x: number, y: number, z: number): this {
    this.translation = { x, y, z };
    return this;
  }
  setLinearDamping(): this { return this; }
  setAngularDamping(): this { return this; }
  setGravityScale(): this { return this; }
  setCcdEnabled(): this { return this; }
}

class FakeColliderDesc {
  sensor = false;
  /** null means "the kernel never set the groups". */
  collisionGroups: number | null = null;
  setSensor(value: boolean): this {
    this.sensor = value;
    return this;
  }
  setCollisionGroups(value: number): this {
    this.collisionGroups = value;
    return this;
  }
  setRestitution(): this { return this; }
  setFriction(): this { return this; }
  setDensity(): this { return this; }
}

class FakeRigidBody {
  position = { x: 0, y: 0, z: 0 };
  wakeUp = vi.fn();
  setTranslation(value: { x: number; y: number; z: number }): void {
    this.position = value;
  }
  translation(): { x: number; y: number; z: number } {
    return this.position;
  }
}

class FakeWorld {
  /** What Rapier integrates with. */
  timestep = 1 / 60;
  steps = 0;
  readonly colliders: FakeColliderDesc[] = [];
  readonly bodies: FakeRigidBody[] = [];

  createRigidBody(desc: FakeBodyDesc): FakeRigidBody {
    const body = new FakeRigidBody();
    body.position = { ...desc.translation };
    this.bodies.push(body);
    return body;
  }

  createCollider(desc: FakeColliderDesc, _body: FakeRigidBody): object {
    this.colliders.push(desc);
    return { desc };
  }

  removeRigidBody(): void { /* noop */ }

  step(): void {
    this.steps += 1;
  }
}

function createRuntime(): { runtime: RapierRuntime; world: FakeWorld } {
  const world = new FakeWorld();
  const runtime = {
    World: class {
      constructor() { return world as unknown as object; }
    } as unknown as RapierRuntime['World'],
    RigidBodyDesc: {
      fixed: () => new FakeBodyDesc(),
      dynamic: () => new FakeBodyDesc(),
      kinematicPositionBased: () => new FakeBodyDesc(),
    },
    ColliderDesc: {
      cuboid: () => new FakeColliderDesc(),
      ball: () => new FakeColliderDesc(),
    },
    init: async () => { /* noop */ },
  } as unknown as RapierRuntime;

  return { runtime, world };
}

function makeBody(overrides: Partial<PhysicsBody> = {}): PhysicsBody {
  return {
    position: { x: 0, y: 1, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    force: { x: 0, y: 0, z: 0 },
    shape: { shape: 'aabb', halfExtents: { x: 0.5, y: 1, z: 0.5 } },
    layer: 'enemy',
    isStatic: false,
    isTrigger: false,
    ...overrides,
  } as PhysicsBody;
}

describe('RapierPhysicsKernel — timestep and collision groups', () => {
  it('sets the world timestep from the delta it was given', () => {
    const { runtime, world } = createRuntime();
    const kernel = new RapierPhysicsKernel({ x: 0, y: -9.81, z: 0 }, runtime);

    kernel.step(1 / 30);

    expect(world.timestep).toBe(1 / 30);
    expect(world.steps).toBe(1);
  });

  it('keeps the timestep it was given across consecutive steps', () => {
    const { runtime, world } = createRuntime();
    const kernel = new RapierPhysicsKernel({ x: 0, y: -9.81, z: 0 }, runtime);

    kernel.step(1 / 120);
    kernel.step(1 / 120);
    kernel.step(1 / 30);

    expect(world.timestep).toBe(1 / 30);
    expect(world.steps).toBe(3);
  });

  it('refuses a zero or non-finite delta instead of freezing the world', () => {
    const { runtime, world } = createRuntime();
    const kernel = new RapierPhysicsKernel({ x: 0, y: -9.81, z: 0 }, runtime);

    kernel.step(0);
    expect(world.timestep).toBe(DEFAULT_RAPIER_TIMESTEP);

    kernel.step(Number.NaN);
    expect(world.timestep).toBe(DEFAULT_RAPIER_TIMESTEP);

    kernel.step(-1);
    expect(world.timestep).toBe(DEFAULT_RAPIER_TIMESTEP);
  });

  it('gives every collider the collision groups the matrix asks for', () => {
    const { runtime, world } = createRuntime();
    const kernel = new RapierPhysicsKernel({ x: 0, y: -9.81, z: 0 }, runtime);
    const registry = new CollisionGroupRegistry();

    kernel.upsertBody('mob', { shape: 'aabb', halfExtents: { x: 1, y: 1, z: 1 }, layer: 'enemy' }, makeBody());

    expect(world.colliders).toHaveLength(1);
    expect(world.colliders[0].collisionGroups).toBe(registry.groupsFor('enemy'));
    // Not null: the kernel SET the groups, it did not leave them at Rapier's
    // "everything collides with everything" default.
    expect(world.colliders[0].collisionGroups).not.toBeNull();
  });

  it('gives a trigger body the groups of its own layer', () => {
    const { runtime, world } = createRuntime();
    const kernel = new RapierPhysicsKernel({ x: 0, y: -9.81, z: 0 }, runtime);
    const registry = new CollisionGroupRegistry();

    kernel.upsertBody(
      'pad',
      { shape: 'aabb', halfExtents: { x: 1, y: 0.2, z: 1 }, layer: 'trigger', isTrigger: true },
      makeBody({ layer: 'trigger' }),
    );

    expect(world.colliders[0].collisionGroups).toBe(registry.groupsFor('trigger'));
    expect(world.colliders[0].sensor).toBe(true);
  });

  it('wakes a body it knows and refuses one it does not', () => {
    const { runtime, world } = createRuntime();
    const kernel = new RapierPhysicsKernel({ x: 0, y: -9.81, z: 0 }, runtime);

    kernel.upsertBody('mob', { shape: 'sphere', radius: 0.5, layer: 'enemy' }, makeBody());

    expect(kernel.wakeUp('mob')).toBe(true);
    expect(world.bodies[0].wakeUp).toHaveBeenCalledTimes(1);
    expect(kernel.wakeUp('nobody')).toBe(false);
  });

  it('reports the timestep it is actually integrating with', () => {
    const { runtime, world } = createRuntime();
    const kernel = new RapierPhysicsKernel({ x: 0, y: -9.81, z: 0 }, runtime);

    kernel.step(1 / 45);

    expect(kernel.getDiagnostics().worldTimestep).toBe(1 / 45);
    expect(world.timestep).toBe(1 / 45);
  });
});
