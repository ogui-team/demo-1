// @vitest-environment happy-dom
// Milestone 16 — particle spawner accumulator, curl noise determinism, integration.

import { describe, expect, it } from 'vitest';
import { Spawner, curlNoise, integrate, type Particle } from '@engine/1-kernel/core/public-api';

describe('ParticleGraph', () => {
  it('accumulates fractional spawns', () => {
    const spawner = new Spawner(10); // 10/s
    expect(spawner.step(0.05)).toBe(0); // 0.5 accumulated
    expect(spawner.step(0.05)).toBe(1); // reaches 1.0
  });

  it('curl noise is deterministic', () => {
    expect(curlNoise(1, 2, 3)).toEqual(curlNoise(1, 2, 3));
  });

  it('integrates a particle under gravity and drag', () => {
    const p: Particle = { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, life: 1, maxLife: 1 };
    integrate(p, 0.1, { x: 0, y: -9.8, z: 0 }, 0);
    expect(p.vel.y).toBeLessThan(0);
    expect(p.pos.y).toBeLessThan(0);
    expect(p.life).toBeCloseTo(0.9, 5);
  });
});