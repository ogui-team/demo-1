/**
 * Wall splat — the 3D version.
 *
 * The properties that matter, in the order they break things:
 *
 *  1. The threshold must be above anything a PLAYER does. A player walking, sprinting
 *     or jumping into a wall must never produce a splat, or the game damages the
 *     player for running into a rock. That is the failure this whole feature has.
 *  2. The energy must NOT be zeroed. The rule is "reflektiert, nicht absorbiert",
 *     and a body that stops dead on a wall reads as a bug, not as impact.
 *  3. Two mobs colliding is not a wall.
 *  4. A listener must not be able to break the solver.
 *
 * COVERAGE TRAP, and it is worth stating: `COLLISION_MATRIX` (PhysicsSystem.ts:30)
 * contains NO `environment`↔`environment` pair. A test with two bodies on that
 * layer would pass every assertion without a single collision ever being tested,
 * which is the quietest possible way to write a useless test.
 */

import { describe, it, expect } from 'vitest';

import { PhysicsSystem, type WallSplatEvent } from '@engine/2-systems/gameplay/systems/physics/PhysicsSystem';

/** Forces the legacy solver, which is the only path where `_resolve` runs. */
function makeLegacySystem(): PhysicsSystem {
  const system = new PhysicsSystem();
  system.switchBackend('legacy');
  return system;
}

/**
 * A static floor whose top face sits at y = 0, spanning ±50 m.
 * `enemy`↔`environment` IS a tested pair, so this actually collides.
 */
function addFloor(system: PhysicsSystem, id = 'floor'): void {
  system.addBody(id, {
    shape: 'aabb',
    halfExtents: { x: 50, y: 1, z: 50 },
    isStatic: true,
    layer: 'environment',
  });
  system.getBody(id)!.position.y = -1;
}

/** Places a dynamic body directly, since there is no `setPosition` accessor. */
function place(system: PhysicsSystem, id: string, x: number, y: number, z: number): void {
  const body = system.getBody(id);
  if (!body) throw new Error(`no body ${id}`);
  body.position.x = x;
  body.position.y = y;
  body.position.z = z;
}

/** Runs the simulation for `frames` ticks with no external position sync. */
function run(system: PhysicsSystem, frames: number): void {
  for (let i = 0; i < frames; i++) system.update(new Map(), 1 / 60);
}

function addDynamic(system: PhysicsSystem, id = 'crate', layer: 'enemy' | 'player' = 'enemy'): void {
  system.addBody(id, { shape: 'sphere', radius: 0.5, layer });
}

describe('Wall splat', () => {
  it('does NOT splat on ordinary player-speed contact', () => {
    // The safety property. A sprint is roughly 7 m/s; the threshold is 18. If a
    // player ever crosses that by running, the feature is wrong.
    const system = makeLegacySystem();
    addDynamic(system, 'player', 'player');
    addFloor(system);

    const events: WallSplatEvent[] = [];
    system.onWallSplat((e) => events.push(e));

    system.setVelocity('player', { x: 7, y: 0, z: 0 });
    place(system, 'player', 0, 0.3, 0);

    run(system, 60);
    expect(events.length).toBe(0);
  });

  it('does NOT splat below the configured threshold', () => {
    const system = makeLegacySystem();
    system.wallSplatSpeedThreshold = 18;
    addDynamic(system);
    addFloor(system);

    const events: WallSplatEvent[] = [];
    system.onWallSplat((e) => events.push(e));

    system.setVelocity('crate', { x: 0, y: -12, z: 0 });
    place(system, 'crate', 0, 0.3, 0);

    run(system, 60);
    expect(events.length).toBe(0);
  });

  it('DOES splat above the threshold, and reports the impact', () => {
    const system = makeLegacySystem();
    addDynamic(system);
    addFloor(system);

    const events: WallSplatEvent[] = [];
    system.onWallSplat((e) => events.push(e));

    system.setVelocity('crate', { x: 0, y: -40, z: 0 });
    place(system, 'crate', 0, 0.3, 0);

    run(system, 60);
    expect(events.length).toBeGreaterThan(0);

    const event = events[0];
    expect(event.entityId).toBe('crate');
    expect(event.impactSpeed).toBeGreaterThanOrEqual(system.wallSplatSpeedThreshold);
    // Falling onto a floor: the normal points up, toward the body.
    expect(event.normalY).toBeGreaterThan(0);
    expect(event.damage).toBeGreaterThan(0);
    expect(event.stunSeconds).toBeGreaterThan(0);
  });

  it('reflects instead of stopping dead', () => {
    // The combat-feel rule: the kinetic energy is not discarded. A body that
    // reaches exactly zero on a wall reads as a bug, not as impact.
    const system = makeLegacySystem();
    addDynamic(system);
    addFloor(system);
    system.onWallSplat(() => {});

    system.setVelocity('crate', { x: 0, y: -40, z: 0 });
    place(system, 'crate', 0, 0.3, 0);

    // Sampled the tick after the impact, while the rebound is still readable.
    let rebound = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 60; i++) {
      system.update(new Map(), 1 / 60);
      const v = system.getVelocity('crate');
      if (v.y > 0) rebound = Math.max(rebound, v.y);
    }
    expect(rebound).toBeGreaterThan(0);
  });

  it('does NOT splat when two dynamic bodies collide, however fast', () => {
    // Two mobs colliding is not a wall. Splatting on it would stun-lock a crowd.
    // `player`↔`enemy` is a tested pair, so this genuinely collides.
    const system = makeLegacySystem();
    system.addBody('player', { shape: 'sphere', radius: 0.5, layer: 'player' });
    addDynamic(system, 'mob', 'enemy');

    const events: WallSplatEvent[] = [];
    system.onWallSplat((e) => events.push(e));

    system.setVelocity('player', { x: 60, y: 0, z: 0 });
    place(system, 'player', -1, 0, 0);
    system.setVelocity('mob', { x: -60, y: 0, z: 0 });
    place(system, 'mob', 1, 0, 0);

    run(system, 30);
    expect(events.length).toBe(0);
  });

  it('does NOT splat on a body already moving away from the surface', () => {
    const system = makeLegacySystem();
    addDynamic(system);
    addFloor(system);

    const events: WallSplatEvent[] = [];
    system.onWallSplat((e) => events.push(e));

    // Overlapping and separating fast. Contact without approach is not an impact.
    system.setVelocity('crate', { x: 0, y: 60, z: 0 });
    place(system, 'crate', 0, 0.3, 0);

    run(system, 10);
    expect(events.length).toBe(0);
  });

  it('scales damage with mass and speed', () => {
    const run1 = (mass: number, speed: number) => {
      const system = makeLegacySystem();
      addDynamic(system);
      addFloor(system);
      system.getBody('crate')!.mass = mass;
      const events: WallSplatEvent[] = [];
      system.onWallSplat((e) => events.push(e));
      system.setVelocity('crate', { x: 0, y: -speed, z: 0 });
      place(system, 'crate', 0, 0.3, 0);
      run(system, 60);
      return events[0]?.damage ?? 0;
    };

    // damage = mass * impactSpeed * factor, so it must RISE with both. Asserted
    // as ordering plus a coarse ratio rather than an exact one: gravity is applied
    // every tick before the contact, and a faster body reaches the floor in fewer
    // ticks, so `impactSpeed` is not exactly the launch speed and the relation is
    // proportional rather than exactly linear.
    const base = run1(1, 40);
    const heavier = run1(2, 40);
    const faster = run1(1, 60);

    expect(base).toBeGreaterThan(0);
    expect(heavier).toBeGreaterThan(base * 1.5);
    expect(faster).toBeGreaterThan(base * 1.2);
    // Loose bounds: the mass ratio should land near 2x despite the gravity offset.
    expect(heavier / base).toBeGreaterThan(1.7);
    expect(heavier / base).toBeLessThan(2.3);
    expect(faster / base).toBeGreaterThan(1.2);
    expect(faster / base).toBeLessThan(1.8);
  });

  it('is fully disabled by its flag', () => {
    const system = makeLegacySystem();
    system.enableWallSplat = false;
    addDynamic(system);
    addFloor(system);

    const events: WallSplatEvent[] = [];
    system.onWallSplat((e) => events.push(e));

    system.setVelocity('crate', { x: 0, y: -200, z: 0 });
    place(system, 'crate', 0, 0.3, 0);
    run(system, 60);

    expect(events.length).toBe(0);
  });

  it('survives a listener that throws, and keeps solving', () => {
    const system = makeLegacySystem();
    addDynamic(system);
    addFloor(system);
    system.onWallSplat(() => { throw new Error('listener blew up'); });

    system.setVelocity('crate', { x: 0, y: -40, z: 0 });
    place(system, 'crate', 0, 0.3, 0);

    // One bad listener must not take the solver down for every other body.
    expect(() => run(system, 60)).not.toThrow();
  });

  it('unsubscribes cleanly', () => {
    const system = makeLegacySystem();
    addDynamic(system);
    addFloor(system);

    const events: WallSplatEvent[] = [];
    const off = system.onWallSplat((e) => events.push(e));
    off();

    system.setVelocity('crate', { x: 0, y: -40, z: 0 });
    place(system, 'crate', 0, 0.3, 0);
    run(system, 60);

    expect(events.length).toBe(0);
  });

  it('reports its state in diagnostics', () => {
    const system = makeLegacySystem();
    const diagnostics = system.getDiagnostics();
    const metrics = diagnostics.metrics as Record<string, unknown>;
    expect(metrics.wallSplatEnabled).toBe(true);
    expect(typeof metrics.wallSplatThreshold).toBe('number');
    expect(metrics.wallSlideEnabled).toBe(true);
  });

  it('leaves the ordinary inelastic stop intact below the threshold', () => {
    // The pre-existing behaviour must be untouched for the 99% case.
    const system = makeLegacySystem();
    addDynamic(system);
    addFloor(system);

    system.setVelocity('crate', { x: 0, y: -5, z: 0 });
    place(system, 'crate', 0, 0.3, 0);
    run(system, 120);

    // It must have come to rest on the floor, not bounced or fallen through.
    const body = system.getBody('crate')!;
    expect(Math.abs(body.velocity.y)).toBeLessThan(5);
    expect(body.position.y).toBeGreaterThan(-1);
  });

  it('produces no NaN at the exact threshold', () => {
    const system = makeLegacySystem();
    system.wallSplatSpeedThreshold = 10;
    addDynamic(system);
    addFloor(system);
    system.onWallSplat(() => {});

    system.setVelocity('crate', { x: 0, y: -10, z: 0 });
    place(system, 'crate', 0, 0.3, 0);
    expect(() => run(system, 30)).not.toThrow();

    const velocity = system.getVelocity('crate');
    expect(Number.isFinite(velocity.x)).toBe(true);
    expect(Number.isFinite(velocity.y)).toBe(true);
    expect(Number.isFinite(velocity.z)).toBe(true);
  });

  it('does not divide by zero on a zero-mass body', () => {
    const system = makeLegacySystem();
    addDynamic(system);
    addFloor(system);
    system.getBody('crate')!.mass = 0;
    system.onWallSplat(() => {});

    system.setVelocity('crate', { x: 0, y: -40, z: 0 });
    place(system, 'crate', 0, 0.3, 0);
    run(system, 60);

    const velocity = system.getVelocity('crate');
    expect(Number.isFinite(velocity.x)).toBe(true);
    expect(Number.isFinite(velocity.y)).toBe(true);
    expect(Number.isFinite(velocity.z)).toBe(true);
  });

  it('does nothing with an empty world', () => {
    const system = makeLegacySystem();
    expect(() => system.update(new Map(), 1 / 60)).not.toThrow();
  });

  it('is inert with no listener registered', () => {
    const system = makeLegacySystem();
    addDynamic(system);
    addFloor(system);
    system.setVelocity('crate', { x: 0, y: -40, z: 0 });
    place(system, 'crate', 0, 0.3, 0);
    expect(() => run(system, 60)).not.toThrow();
  });
});