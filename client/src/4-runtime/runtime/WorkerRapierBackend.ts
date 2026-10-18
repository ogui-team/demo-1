/**
 * 4-runtime/runtime/WorkerRapierBackend.ts
 *
 * Rapier backend that runs the narrowphase in the simulation Web Worker
 * (client/src/workers/SimulationWorker.ts) instead of on the main thread.
 *
 * Implements the `RapierBackend` interface owned by PhysicsSystem (2-systems),
 * so layers stay intact: 2-systems knows only the interface; 4-runtime owns the
 * worker client. Rapier itself is optional (`@dimforge/rapier3d-compat` is not a
 * declared dependency), so the worker degrades to a pass-through and this
 * backend stays safe to construct in every build.
 *
 * Usage (from a 4-runtime bootstrap/coordinator):
 *   const client = new SimulationWorkerClient({ capacity: 8192 });
 *   await client.start();
 *   physicsSystem.setRapierBackend(new WorkerRapierBackend(client));
 *   physicsSystem.switchBackend('rapier');
 *
 * Each frame PhysicsSystem syncs poses into this backend (syncBodyPose), then
 * calls step(dt); this backend flushes all bodies to the worker, which steps
 * Rapier and writes authoritative positions back into the shared transform
 * region for the render thread to interpolate.
 */

import { RapierBackend, type PhysicsBody, type PhysicsBodyConfig } from '@engine/2-systems/gameplay/systems/physics/PhysicsSystem';
import { SimulationWorkerClient, type SimBody } from './SimulationWorkerClient';

export interface WorkerRapierBackendConfig {
  /** Max entities the shared transform region / rapier world can hold. */
  capacity?: number;
}

export class WorkerRapierBackend implements RapierBackend {
  private readonly client: SimulationWorkerClient;
  private readonly indexById = new Map<string, number>();
  private readonly bodyData = new Map<string, SimBody>();
  private nextIndex = 0;

  constructor(client: SimulationWorkerClient, config: WorkerRapierBackendConfig = {}) {
    this.client = client;
    if (config.capacity !== undefined) {
      // The client's capacity is fixed at construction; note the intent here.
      // eslint-disable-next-line no-console
      console.warn('[WorkerRapierBackend] capacity is fixed at SimulationWorkerClient construction');
    }
  }

  isReady(): boolean {
    return this.client.started;
  }

  /** Assign a stable dense index to an entity id (capacity-bound). */
  private ensureIndex(entityId: string): number {
    let idx = this.indexById.get(entityId);
    if (idx === undefined) {
      idx = this.nextIndex++;
      if (idx >= this.client.getCapacity()) {
        // Capacity exhausted: cannot track this body in the worker.
        return -1;
      }
      this.indexById.set(entityId, idx);
    }
    return idx;
  }

  upsertBody(entityId: string, config: PhysicsBodyConfig, bodySnapshot: PhysicsBody): void {
    const idx = this.ensureIndex(entityId);
    if (idx < 0) return;
    this.bodyData.set(entityId, {
      id: entityId,
      x: bodySnapshot.position.x,
      y: bodySnapshot.position.y,
      z: bodySnapshot.position.z,
      vx: bodySnapshot.velocity.x,
      vy: bodySnapshot.velocity.y,
      vz: bodySnapshot.velocity.z,
      isStatic: config.isStatic ?? false,
      shape: config.shape === 'sphere' ? 'sphere' : 'aabb',
      radius: config.radius ?? 0.5,
      halfExtents: config.halfExtents ?? { x: 0.5, y: 0.5, z: 0.5 },
    });
  }

  syncBodyPose(entityId: string, position: { x: number; y: number; z: number }): void {
    const data = this.bodyData.get(entityId);
    if (data) {
      data.x = position.x;
      data.y = position.y;
      data.z = position.z;
    }
  }

  getBodyPosition(entityId: string): { x: number; y: number; z: number } | null {
    const idx = this.indexById.get(entityId);
    if (idx === undefined) return null;
    const out = { x: 0, y: 0, z: 0 };
    // alpha = 1 reads the authoritative (current) position the worker wrote.
    const ok = this.client.readTransform(idx, 1, out);
    return ok ? out : null;
  }

  getBodyVelocity(): { x: number; y: number; z: number } | null {
    // Worker path streams positions back; velocity is not reconstructed here.
    // Legacy/local rapier remains the authority for velocity-derived behavior.
    return null;
  }

  step(dt: number = 1 / 60): void {
    if (!this.client.started) return;
    const bodies = Array.from(this.bodyData.values());
    this.client.tickRapier(dt, bodies);
  }

  removeBody(entityId: string): void {
    this.indexById.delete(entityId);
    this.bodyData.delete(entityId);
  }

  clear(): void {
    this.indexById.clear();
    this.bodyData.clear();
    this.nextIndex = 0;
  }

  onGravityChanged(nextGravity: { x: number; y: number; z: number }): void {
    this.client.initRapier(nextGravity);
  }

  raycast(): { entityId: string; distance: number; point: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } }[] | null {
    // Raycast readback through the worker is not wired in milestone 1; legacy
    // rapier/local path remains the authority for queries.
    return null;
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      backend: 'worker-rapier',
      started: this.client.started,
      shared: this.client.shared,
      capacity: this.client.getCapacity(),
      bodies: this.bodyData.size,
      frame: this.client.frame(),
    };
  }
}

export default WorkerRapierBackend;
