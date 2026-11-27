// File: client/src/1-kernel/core/particles/ParticleGraph.ts
//
// Milestone 16 — GPU particle simulation math (CPU model of the compute pass):
// spawn-rate accumulator, curl-ish noise, and Euler integration with gravity +
// drag. Pure and deterministic (seeded noise), so it is unit-testable.

export interface Vec3 { x: number; y: number; z: number }
export interface Particle { pos: Vec3; vel: Vec3; life: number; maxLife: number }

/** Accumulator-based spawner: returns how many to spawn this frame. */
export class Spawner {
  private acc = 0;
  constructor(private readonly ratePerSecond: number) {}
  step(dt: number): number {
    this.acc += this.ratePerSecond * dt;
    const n = Math.floor(this.acc);
    this.acc -= n;
    return n;
  }
}

/** A cheap divergence-ish curl noise from sines (deterministic, no tables). */
export function curlNoise(x: number, y: number, z: number): Vec3 {
  const s = 0.0173;
  return {
    x: Math.sin(y * 12.9898 + z * 78.233) * s,
    y: Math.sin(z * 39.346 + x * 11.135) * s,
    z: Math.sin(x * 73.156 + y * 52.235) * s,
  };
}

/** Advance one particle: gravity + drag + curl, then integrate position. */
export function integrate(particle: Particle, dt: number, gravity: Vec3, drag: number): void {
  const curl = curlNoise(particle.pos.x, particle.pos.y, particle.pos.z);
  particle.vel.x += (gravity.x + curl.x) * dt;
  particle.vel.y += (gravity.y + curl.y) * dt;
  particle.vel.z += (gravity.z + curl.z) * dt;
  const damp = Math.max(0, 1 - drag * dt);
  particle.vel.x *= damp; particle.vel.y *= damp; particle.vel.z *= damp;
  particle.pos.x += particle.vel.x * dt;
  particle.pos.y += particle.vel.y * dt;
  particle.pos.z += particle.vel.z * dt;
  particle.life -= dt;
}

/** A burst spawner: spawn `count` at once, then nothing. */
export function burst(count: number): number { return Math.max(0, Math.floor(count)); }