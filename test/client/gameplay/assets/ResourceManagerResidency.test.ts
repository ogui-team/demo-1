/**
 * Resource residency — the tick, and the budget in BYTES.
 *
 * WHAT THIS SUITE IS FOR
 * -----------------------
 * `ResourceManager` was fully implemented and had ZERO call sites. It was
 * constructed by the bootstrap, registered with the system registry, and
 * never ticked, never asked for anything, and never told about the world.
 * "Constructed" is not "wired" and "wired" is not "ticked" — all three were
 * false.
 *
 * So the suite asserts the three links separately:
 *
 *  1. `attach(onUpdate)` really subscribes, and the callback really reaches
 *     `update()`. A manager that is attached but never ticked has no answers,
 *     so its garbage collector never ran and its byte budget was a number on
 *     a field.
 *  2. `update(dt)` is SYNCHRONOUS. The engine's per-frame system list calls
 *     `update` and catches what it throws; a method that returned a promise
 *     would turn a failure inside it into an unhandled rejection — invisible
 *     to the tick, fatal to the session.
 *  3. The garbage collector releases until the resident set is under its BYTE
 *     budget. The old collector released at most TWO resources per pass,
 *     whatever they weighed, which is a budget in counts pretending to be a
 *     budget in bytes.
 */

const gltfMock = vi.hoisted(() => ({ parseShouldFail: false }));

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', async () => {
  const THREE = await import('three');
  function GLTFLoaderMock(this: any) {
    this.load = vi.fn();
    this.parse = vi.fn((_data: unknown, _path: string, onLoad?: (gltf: unknown) => void, onError?: (event: unknown) => void) => {
      if (gltfMock.parseShouldFail) {
        onError?.({ message: 'decode failed' });
        return;
      }
      const scene = new THREE.Group();
      scene.name = 'mocked-model';
      onLoad?.({
        scene,
        scenes: [scene],
        animations: [],
        parser: null,
        cameras: [],
        asset: { version: '2.0' },
        userData: {},
      });
    });
    this.setPath = vi.fn();
    // AssetLoader wires the meshopt decoder on every loader (legacy-core M4);
    // the real GLTFLoader has the method, so the mock must too.
    this.setMeshoptDecoder = vi.fn();
  }
  return { GLTFLoader: GLTFLoaderMock };
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResourceManager } from '@engine/gameplay/systems/assets/ResourceManager';
import { AssetFetchBudget } from '@engine/gameplay/systems/assets/AssetFetchBudget';
import { AssetLoadReport } from '@engine/gameplay/systems/assets/AssetLoadReport';
import { MemoryAssetCache } from '@engine/gameplay/systems/assets/AssetCache';

function okResponse(bytes: number): any {
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => new ArrayBuffer(bytes),
  };
}

function makeManager(options: { gpuBudgetBytes?: number } = {}): ResourceManager {
  return new ResourceManager({
    gpuBudgetBytes: options.gpuBudgetBytes ?? 1000,
    fetchBudget: new AssetFetchBudget({
      cache: new MemoryAssetCache(),
      fetchFn: async () => okResponse(64),
      retryBaseDelayMs: 0,
    }),
    report: new AssetLoadReport(),
    now: () => 1000,
  });
}

beforeEach(() => {
  gltfMock.parseShouldFail = false;
  vi.stubGlobal('fetch', vi.fn(async () => okResponse(64)));
});

describe('ResourceManager — the tick', () => {
  it('subscribes to a tick source and the callback reaches update()', () => {
    const manager = makeManager();
    let captured: ((dt: number) => void) | null = null;

    const unsubscribe = manager.attach((callback) => {
      captured = callback;
      return () => {
        captured = null;
      };
    });

    expect(manager.isAttached).toBe(true);
    expect(captured).not.toBeNull();

    captured!(0.016);
    expect(manager.ticks).toBe(1);

    captured!(0.016);
    expect(manager.ticks).toBe(2);

    unsubscribe();
    expect(manager.isAttached).toBe(false);
    expect(captured).toBeNull();
  });

  it('update() is SYNCHRONOUS — it returns nothing, not a promise', () => {
    const manager = makeManager();
    // The engine's tick list calls `update(dt)` and catches what it throws.
    // A promise here would turn a failure inside the GC into an unhandled
    // rejection: invisible to the tick, fatal to the session.
    const result = manager.update(0.016);
    expect(result).toBeUndefined();
    expect(result).not.toBeInstanceOf(Promise);
  });

  it('detaches cleanly even when it was never attached', () => {
    const manager = makeManager();
    expect(() => manager.detach()).not.toThrow();
    expect(manager.isAttached).toBe(false);
  });
});

describe('ResourceManager — the GPU BYTE budget', () => {
  it('reports bytes, not counts', async () => {
    const manager = makeManager({ gpuBudgetBytes: 1000 });
    manager.registerModel('m-bytes', '/m-bytes.glb', 0, 600);
    await manager.acquire('m-bytes');

    const diagnostics = manager.getDiagnostics();
    expect(diagnostics.gpuBytesInUse).toBe(600);
    expect(diagnostics.gpuBudgetBytes).toBe(1000);
    expect(diagnostics.gpuBudgetExceeded).toBe(false);
  });

  it('releases until the resident set is under the BYTE budget', async () => {
    const manager = makeManager({ gpuBudgetBytes: 1000 });
    // Six resources of 600 bytes: 3600 bytes, and getting under 1000 needs
    // FIVE of them released.
    //
    // The old collector released at most TWO per pass, whatever they weighed,
    // so it would have stopped at 2400 bytes — still over the budget, and the
    // difference between the two behaviours is invisible in a count-based
    // assertion. It is only visible in the BYTES.
    for (let index = 0; index < 6; index++) {
      manager.registerModel(`m-${index}`, `/m-${index}.glb`, 0, 600);
    }
    for (let index = 0; index < 6; index++) {
      await manager.acquire(`m-${index}`);
      manager.release(`m-${index}`);
    }
    expect(manager.gpuBytesInUse).toBe(3600);
    expect(manager.getDiagnostics().gpuBudgetExceeded).toBe(true);

    manager.update(1);

    expect(manager.gpuBytesInUse).toBeLessThanOrEqual(manager.gpuBudget);
    expect(manager.getDiagnostics().gpuBudgetExceeded).toBe(false);
  });

  it('does not release a resource that is still referenced', async () => {
    const manager = makeManager({ gpuBudgetBytes: 1000 });
    manager.registerModel('held', '/held.glb', 0, 600);
    manager.registerModel('free', '/free.glb', 0, 600);
    await manager.acquire('held');
    await manager.acquire('free');
    manager.release('free');
    // 'held' is still referenced, so it must survive the pass.
    manager.update(1);

    const statuses = new Map(
      (manager.getDiagnostics().resources as Array<{ id: string; status: string }>).map((entry) => [entry.id, entry.status]),
    );
    expect(statuses.get('held')).toBe('ready');
    expect(statuses.get('free')).toBe('idle');
  });

  it('charges a sound zero GPU bytes — it is CPU memory', async () => {
    const manager = makeManager({ gpuBudgetBytes: 1000 });
    manager.registerSound('s-1', '/s-1.wav', 0);
    await manager.acquire('s-1');
    expect(manager.gpuBytesInUse).toBe(0);
  });

  it('measures a real texture rather than trusting a declared number', async () => {
    const manager = makeManager({ gpuBudgetBytes: 1000 });
    // No declared gpuBytes: the cost has to be measured, and an unmeasurable
    // asset must not be free — a zero would make the budget unbounded while
    // looking exactly like a working budget.
    manager.registerModel('measured', '/measured.glb', 0);
    await manager.acquire('measured');
    expect(manager.gpuBytesInUse).toBeGreaterThan(0);
  });
});

describe('ResourceManager — the load budget is on the real path', () => {
  it('records the content hash so the next request carries a real cache-bust', async () => {
    const seen: string[] = [];
    const manager = new ResourceManager({
      gpuBudgetBytes: 0,
      fetchBudget: new AssetFetchBudget({
        cache: new MemoryAssetCache(),
        fetchFn: (async (url: string) => {
          seen.push(url);
          return okResponse(32);
        }) as unknown as typeof fetch,
        retryBaseDelayMs: 0,
      }),
      report: new AssetLoadReport(),
      now: () => 1000,
    });

    manager.registerModel('hashed', '/hashed.glb', 0, 64);
    await manager.acquire('hashed');
    expect(seen[0]).toBe('/hashed.glb');

    // Evict it, so the next acquire really goes back to the network.
    manager.release('hashed');
    manager.update(1);
    const statuses = new Map(
      (manager.getDiagnostics().resources as Array<{ id: string; status: string }>).map((entry) => [entry.id, entry.status]),
    );
    expect(statuses.get('hashed')).toBe('idle');

    await manager.acquire('hashed');

    // The SECOND request carries the hash of what was fetched first. The
    // literal `?v=1` could not do this: it never changed.
    expect(seen[1]).toMatch(/^\/hashed\.glb\?v=[0-9a-f]+$/);
    expect(seen[1]).not.toBe('/hashed.glb?v=1');
  });
});
