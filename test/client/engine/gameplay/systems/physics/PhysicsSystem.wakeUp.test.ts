/**
 * `PhysicsSystem.wakeUp()`.
 *
 * WHAT THIS GUARDS
 * ----------------
 * `PlayerPossessionService.stabilizePhysicsAfterPossession` asks the physics
 * system to "wake up body" through `(physicsSystem as any).wakeUp`. The `any`
 * cast was hiding the fact that NO SUCH METHOD EXISTED: the guard
 * `if ((physicsSystem as any).wakeUp)` was always false and the call never
 * ran. A method reached through a cast whose existence nobody proved is a
 * method that does not exist — and the thing it was supposed to do (make the
 * solver re-evaluate a body the caller had just made dynamic) silently did
 * not happen.
 *
 * The method exists now, and it does the work: it REBUILDS the kernel body
 * from the live snapshot (the caller mutates `body.isStatic` and
 * `body.gravityScale` directly, and the kernel keeps its own copy, so
 * without the rebuild the solver would keep simulating a FIXED body) and then
 * wakes it.
 */

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

import {
  PhysicsSystem,
  type PhysicsBody,
  type PhysicsBodyConfig,
  type RapierBackend,
} from '@engine/2-systems/gameplay/systems/physics/PhysicsSystem';

/** A stand-in for the Rapier backend, so the test can read what it was told. */
function createFakeBackend() {
  const upserted: Array<{ entityId: string; config: PhysicsBodyConfig }> = [];
  const woken: string[] = [];
  const backend: RapierBackend = {
    isReady: () => true,
    step: vi.fn(),
    syncBodyPose: vi.fn(),
    getBodyPosition: () => null,
    getBodyVelocity: () => null,
    upsertBody: (entityId, config) => { upserted.push({ entityId, config }); },
    removeBody: vi.fn(),
    clear: vi.fn(),
    onGravityChanged: vi.fn(),
    wakeUp: (entityId) => { woken.push(entityId); return true; },
    raycast: () => null,
    getDiagnostics: () => ({}),
  };
  return { backend, upserted, woken };
}

describe('PhysicsSystem.wakeUp', () => {
  let system: PhysicsSystem;

  beforeEach(() => {
    // Force the legacy backend so the test does not pull in a WASM runtime.
    (globalThis as unknown as { __physicsBackend?: string }).__physicsBackend = 'legacy';
    system = new PhysicsSystem();
  });

  afterEach(() => {
    (globalThis as unknown as { __physicsBackend?: string }).__physicsBackend = undefined;
  });

  it('is a real method, not a call through an `any` cast', () => {
    // The existence is the point: `typeof physicsSystem.wakeUp` used to be
    // 'undefined', and the call site could not tell.
    expect(typeof system.wakeUp).toBe('function');
  });

  it('returns false for a body it does not know', () => {
    expect(system.wakeUp('nobody')).toBe(false);
  });

  it('rebuilds the kernel body from the LIVE snapshot and then wakes it', () => {
    const { backend, upserted, woken } = createFakeBackend();
    system.setRapierBackend(backend);

    system.addBody('player', {
      shape: 'aabb',
      halfExtents: { x: 0.4, y: 0.9, z: 0.4 },
      layer: 'player',
      isStatic: true,
    });

    // The possession service mutates the snapshot directly.
    const body = system.getBody('player') as PhysicsBody;
    body.isStatic = false;

    expect(system.wakeUp('player')).toBe(true);

    // The kernel was told about the body TWICE: once by `addBody`, with the
    // config it was given, and once by the wake-up, with the config the
    // snapshot carries NOW.
    expect(upserted).toHaveLength(2);
    expect(upserted[0].config.isStatic).toBe(true);
    expect(upserted[1].entityId).toBe('player');
    expect(upserted[1].config.isStatic).toBe(false);
    expect(upserted[1].config.layer).toBe('player');

    // And it was woken.
    expect(woken).toEqual(['player']);
  });

  it('carries the body SHAPE into the rebuild', () => {
    const { backend, upserted } = createFakeBackend();
    system.setRapierBackend(backend);

    system.addBody('orb', { shape: 'sphere', radius: 0.75, layer: 'projectile' });
    system.wakeUp('orb');

    expect(upserted[0].config.shape).toBe('sphere');
    expect(upserted[0].config.radius).toBe(0.75);
  });

  it('does not touch the kernel when the body does not exist', () => {
    const { backend, upserted, woken } = createFakeBackend();
    system.setRapierBackend(backend);

    expect(system.wakeUp('ghost')).toBe(false);
    expect(upserted).toHaveLength(0);
    expect(woken).toHaveLength(0);
  });
});
