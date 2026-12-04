import { describe, expect, it, vi } from 'vitest';
import {
  WorkerThreadPoolDispatcher,
  type Task,
  type WorkerConstructor,
  type WorkerLike,
} from '../../../client/src/1-kernel/worker/WorkerThreadPoolDispatcher';

// ─── Mock Worker ────────────────────────────────────────────────────────────

function makeMockWorker(id: number, delayMs = 0, shouldFail = false): WorkerLike {
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  let posted: unknown = null;
  let transferred: ArrayBufferLike[] | undefined;
  let terminated = false;
  return {
    postMessage(message: unknown, transfer?: ArrayBufferLike[]) {
      posted = message;
      transferred = transfer;
      // simulate async worker processing
      setTimeout(() => {
        const listenersFor = listeners.get('message');
        if (listenersFor) {
          const task = message as Task<number, number>;
          const data = shouldFail
            ? { error: `worker ${id} failed`, taskId: task.id }
            : { taskId: task.id, output: task.input * 2, durationMs: delayMs };
          for (const cb of listenersFor) cb({ data });
        }
      }, delayMs);
    },
    terminate() {
      terminated = true;
    },
    addEventListener(type: string, cb: (e: unknown) => void) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type)!.push(cb);
    },
    removeEventListener(type: string, cb: (e: unknown) => void) {
      const arr = listeners.get(type);
      if (arr) {
        const i = arr.indexOf(cb);
        if (i >= 0) arr.splice(i, 1);
      }
    },
    __testOnly: { posted, transferred, terminated, listeners },
  } as unknown as WorkerLike;
}

function makeWorkerConstructor(delayMs = 0, shouldFail = false): WorkerConstructor {
  let counter = 0;
  return class MockWorker implements WorkerLike {
    private readonly id = counter++;
    private inst = makeMockWorker(this.id, delayMs, shouldFail);
    postMessage(message: unknown, transfer?: ArrayBufferLike[]) {
      this.inst.postMessage(message, transfer);
    }
    terminate() {
      this.inst.terminate();
    }
    addEventListener(type: string, cb: (e: unknown) => void) {
      this.inst.addEventListener(type, cb);
    }
    removeEventListener(type: string, cb: (e: unknown) => void) {
      this.inst.removeEventListener(type, cb);
    }
  } as unknown as WorkerConstructor;
}

describe('WorkerThreadPoolDispatcher', () => {
  it('dispatches tasks to workers and resolves with doubled output', async () => {
    const dispatcher = new WorkerThreadPoolDispatcher<number, number>(2, makeWorkerConstructor(5), 'worker.js');
    const p1 = dispatcher.enqueue({ kind: 'mul2', input: 21, priority: 0 });
    const p2 = dispatcher.enqueue({ kind: 'mul2', input: 22, priority: 0 });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.output).toBe(42);
    expect(r2.output).toBe(44);
    expect(r1.workerId).toBeDefined();
    expect(r2.workerId).toBeDefined();
    expect(dispatcher.inFlightTaskCount).toBe(0);
    expect(dispatcher.queuedTaskCount).toBe(0);
    dispatcher.shutdown();
  });

  it('honours priority (lower number first)', async () => {
    const dispatcher = new WorkerThreadPoolDispatcher<number, number>(1, makeWorkerConstructor(50), 'worker.js');
    const order: number[] = [];
    // pLow wird zuerst eingereiht und sofort an den freien Worker geschickt.
    // pHigh und pMid werden eingereiht, während der Worker beschäftigt ist.
    // Nach Abschluss von pLow läuft pHigh (Priority 0) vor pMid (Priority 5).
    dispatcher.enqueue({ kind: 'k', input: 1, priority: 10 }).then((r) => order.push(r.output));
    dispatcher.enqueue({ kind: 'k', input: 2, priority: 0 }).then((r) => order.push(r.output));
    dispatcher.enqueue({ kind: 'k', input: 3, priority: 5 }).then((r) => order.push(r.output));
    await new Promise((r) => setTimeout(r, 200));
    expect(order).toEqual([2, 4, 6]);
    dispatcher.shutdown();
  });

  it('rejects when worker fails', async () => {
    const dispatcher = new WorkerThreadPoolDispatcher<number, number>(1, makeWorkerConstructor(1, true), 'worker.js');
    await expect(dispatcher.enqueue({ kind: 'k', input: 1, priority: 0 })).rejects.toThrow(/failed/);
    dispatcher.shutdown();
  });

  it('rejects when task exceeds maxAgeMs', async () => {
    const dispatcher = new WorkerThreadPoolDispatcher<number, number>(1, makeWorkerConstructor(5000), 'worker.js', {
      maxTaskAgeMs: 10,
    });
    await expect(dispatcher.enqueue({ kind: 'k', input: 1, priority: 0 })).rejects.toThrow(/expired/);
    dispatcher.shutdown();
  });

  it('heartbeat marks worker alive', async () => {
    const dispatcher = new WorkerThreadPoolDispatcher<number, number>(1, makeWorkerConstructor(5), 'worker.js');
    const statsBefore = dispatcher.stats[0];
    expect(statsBefore.alive).toBe(true);
    dispatcher.heartbeat(statsBefore.id);
    expect(dispatcher.stats[0].lastHeartbeatMs).toBeGreaterThan(0);
    dispatcher.shutdown();
  });

  it('markWorkerDead fails pending tasks', async () => {
    const dispatcher = new WorkerThreadPoolDispatcher<number, number>(2, makeWorkerConstructor(100), 'worker.js');
    const p = dispatcher.enqueue({ kind: 'k', input: 1, priority: 0 });
    const workerId = dispatcher.stats[0].id;
    dispatcher.markWorkerDead(workerId);
    // the pending task assigned to worker 0 should fail
    await expect(p).rejects.toThrow(/worker/);
    dispatcher.shutdown();
  });

  it('workerStats tracks completed tasks and time', async () => {
    const dispatcher = new WorkerThreadPoolDispatcher<number, number>(2, makeWorkerConstructor(3), 'worker.js');
    await dispatcher.enqueue({ kind: 'k', input: 1, priority: 0 });
    await dispatcher.enqueue({ kind: 'k', input: 2, priority: 0 });
    const stats = dispatcher.stats;
    let completed = 0;
    for (const s of stats) completed += s.tasksCompleted;
    expect(completed).toBe(2);
    expect(stats.every((s) => s.alive)).toBe(true);
    dispatcher.shutdown();
  });
});
