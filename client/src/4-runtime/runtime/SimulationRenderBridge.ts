/**
 * 4-runtime/runtime/SimulationRenderBridge.ts
 *
 * Wires the offload simulation worker into the main GameLoop:
 *
 *   - onUpdate:   ticks the worker with dt (simulation advances off main thread)
 *   - onRender:   reads interpolated transforms from the SharedArrayBuffer via
 *                 TripleBuffer-style alpha lerp and hands them to consumers
 *
 * Registration goes through GameLoop's public `onUpdate`/`onRender`, so nothing
 * about the loop itself changes and existing render/update callbacks are untouched.
 *
 * Consumers register an entity index with `trackEntity(index)` and a callback
 * that receives the interpolated `{x,y,z}` each render frame. The bridge never
 * touches the DOM or three.js; it only hands out vectors. The caller applies
 * them to scene nodes, instanced matrices, or whatever it owns.
 */

import { getVisualDeltaTime, onRender, onUpdate } from '@engine/4-runtime/runtime/foundation/GameLoop';
import { SimulationWorkerClient, type SimulationWorkerClientConfig } from './SimulationWorkerClient';
import { buildTransformSABLayout } from '@engine/0-foundation/memory/TransformSABLayout';

interface TrackedEntity {
  index: number;
  cb: (out: { x: number; y: number; z: number }) => void;
  out: { x: number; y: number; z: number };
}

export class SimulationRenderBridge {
  private client: SimulationWorkerClient;
  private entities = new Map<number, TrackedEntity>();
  private unsubs: (() => void)[] = [];
  private started = false;

  constructor(config: SimulationWorkerClientConfig = {}) {
    this.client = new SimulationWorkerClient(config);
  }

  /** Whether the bridge (and worker) is running. */
  get running(): boolean {
    return this.started;
  }

  /** Whether a SharedArrayBuffer is in use (shared) or private fallback. */
  get shared(): boolean {
    return this.client.shared;
  }

  /** Capacity of the shared transform region. */
  get capacity(): number {
    return this.client.getCapacity();
  }

  /** Track an entity index so its interpolated transform is read each render frame. */
  trackEntity(index: number, cb: (out: { x: number; y: number; z: number }) => void): void {
    if (this.entities.has(index)) return;
    this.entities.set(index, { index, cb, out: { x: 0, y: 0, z: 0 } });
  }

  untrackEntity(index: number): void {
    this.entities.delete(index);
  }

  /** Latest frame stamp from the worker. */
  frame(): number {
    return this.client.frame();
  }

  /** Start the client and register loop callbacks. */
  start(): void {
    if (this.started) return;
    this.client.start();

    this.unsubs.push(
      onUpdate((dt: number) => {
        this.client.tick(dt);
      }),
      onRender(() => {
        // Alpha for fixed 60 Hz simulation: accumulator / fixedDt, clamped.
        const fixedDt = 1 / 60;
        const alpha = Math.max(0, Math.min(1, getVisualDeltaTime() / fixedDt));
        for (const e of this.entities.values()) {
          this.client.readTransform(e.index, alpha, e.out);
          e.cb(e.out);
        }
      }),
    );

    this.started = true;
  }

  /** Stop the client and unregister loop callbacks. Idempotent. */
  stop(): void {
    if (!this.started) return;
    for (const unsub of this.unsubs) unsub();
    this.unsubs = [];
    this.client.dispose();
    this.started = false;
  }
}

export { SimulationWorkerClient, buildTransformSABLayout };
export default SimulationRenderBridge;
