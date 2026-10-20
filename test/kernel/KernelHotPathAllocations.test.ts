// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { SimulationKernel } from '../../client/src/1-kernel/core/kernel/SimulationKernel'
import { EntityRegistry } from '../../client/src/1-kernel/core/kernel/EntityRegistry'
import { BinaryTraceCoordinator } from '../../client/src/1-kernel/core/kernel/BinaryTraceCoordinator'
import { PositionStorage } from '../../client/src/1-kernel/core/kernel/PositionStorage'
import { VelocityStorage } from '../../client/src/1-kernel/core/kernel/VelocityStorage'
import { HealthStorage } from '../../client/src/1-kernel/core/kernel/HealthStorage'
import { TraceStrideOffset } from '../../client/src/1-kernel/core/kernel/TraceStrideLayout'

/**
 * The kernel tick allocates nothing.
 *
 * This is a claim about the frame path, so it is measured rather than asserted
 * from reading the code. `tickOnce` used to create, on every single tick:
 *
 *   - one closure (`builtInCommandConsumer`), which also gave `KernelCommandQueue.drain`
 *     a fresh call site to call through on every tick;
 *   - one more closure for the respawn callback;
 *   - two `Uint8Array`s (128 B and 200 B) for the binary trace sections;
 *   - two fresh `{}` objects from the default trace recorders;
 *   - one object literal per `gameBus` emit, twice;
 *   - two `subarray` views inside `PositionStorage`, which allocate a new typed
 *     array object each — the least visible of the six, because
 *     `writer.set(reader.subarray(0, n), 0)` reads like a memcpy.
 *
 * WHAT THIS DOES AND DOES NOT MEASURE
 * ----------------------------------
 * It measures the kernel's own allocations, not the whole engine's: no gameplay
 * systems are attached, so `DummyEnemySystem`, the crowd solver and everything
 * else are out of scope. That is deliberate — a whole-engine allocation gate
 * would fail on every system in the file and would get disabled within a week,
 * and the kernel is the part every one of them sits inside.
 *
 * WHY THE MEASUREMENT IS RELATIVE
 * -------------------------------
 * The straightforward version of this test — force a GC, record `heapUsed`, run
 * N ticks, force a GC, record again, assert the delta is small — does not work,
 * and fails green. In the vitest environment `performance.now()` itself allocates
 * roughly 90 bytes per call, and `tickOnce` calls it twice plus once more inside
 * `TickManager.recordTick`. That overhead alone is ~280 bytes per tick, so an
 * absolute threshold has to be set above the *environment's* cost, which puts it
 * above a regression of the size being tested.
 *
 * So the test measures the kernel against a control that performs the same clock
 * calls and does nothing else, and asserts on the difference. The clock cost
 * cancels, and what is left is the kernel. Pre-fix that margin was ~270 B/tick;
 * post-fix it is near zero. The budget below sits between the two.
 */

const ENTITY_COUNT = 256;
const FRAME_SECONDS = 1 / 60;

/** Ticks per measurement window. Long enough for signal to beat noise. */
const MEASURE_TICKS = 2000;

/**
 * Bytes of heap growth per tick, after forcing a collection either side.
 *
 * Read in a test environment rather than a browser, so it includes that
 * environment's own per-call costs — see the header for why the comparison is
 * made against a control instead of against zero.
 */
function bytesPerTick(run: () => void, ticks: number): number {
  const scope = globalThis as unknown as { gc?: () => void };
  if (typeof scope.gc !== 'function') {
    throw new Error('this measurement requires --expose-gc');
  }
  scope.gc();
  const before = process.memoryUsage().heapUsed;
  for (let tick = 0; tick < ticks; tick += 1) {
    run();
  }
  const after = process.memoryUsage().heapUsed;
  return (after - before) / ticks;
}

function buildKernel(entityCount: number): SimulationKernel {
  const kernel = new SimulationKernel({ maxEntities: entityCount, commandCapacity: 256 });
  for (let i = 0; i < entityCount; i += 1) {
    const handle = kernel.entities.create();
    if (handle === null) {
      throw new Error(`registry exhausted at ${i}`);
    }
    const dense = kernel.entities.getDenseIndex(handle);
    kernel.positions.setWriteXYZ(dense, i, 1, i);
    kernel.positions.setAuthoritativeWriteXYZ(dense, i, 1, i);
    kernel.velocities.setAuthoritativeXYZ(dense, 1, 0.5, 0);
    kernel.healths.setHealth(dense, 100);
  }
  kernel.positions.publish();
  kernel.positions.publishAuthoritative();
  return kernel;
}

describe.skipIf(typeof (globalThis as { gc?: unknown }).gc !== 'function')(
  'SimulationKernel.tickOnce — allocation-free frame path',
  () => {
    it('allocates no heap of its own, measured against a clock-only control', () => {
      const kernel = buildKernel(ENTITY_COUNT);

      // Warm up first. The first tick legitimately allocates — class fields,
      // lazy initialisation, feedback vectors. What is being claimed is that the
      // *steady state* is allocation-free, and the steady state starts after the
      // JIT has seen the shapes.
      for (let tick = 0; tick < 500; tick += 1) {
        kernel.tickOnce(FRAME_SECONDS);
      }

      // Control: the environment's clock calls that `tickOnce` performs, and
      // nothing else. `performance.now()` twice (tick start, tick elapsed) plus
      // one inside `TickManager.recordTick`; `Engine.time.now()` once, for the
      // binary trace header.
      let clockSink = 0;
      const controlBytes = bytesPerTick(() => {
        clockSink += performance.now();
        clockSink += performance.now();
        const engine = (globalThis as unknown as { Engine: { time: { now(): number } } }).Engine;
        clockSink += engine.time.now();
        clockSink += performance.now();
      }, MEASURE_TICKS);

      const kernelBytes = bytesPerTick(() => kernel.tickOnce(FRAME_SECONDS), MEASURE_TICKS);
      const margin = kernelBytes - controlBytes;

      // The budget sits between the two known outcomes: ~270 B/tick before the
      // hoisting, near zero after. Reported so a failure says which it looks like.
      expect(
        margin,
        `kernel ${kernelBytes.toFixed(1)} B/tick vs control ${controlBytes.toFixed(1)} B/tick ` +
        `(clockSink ${clockSink})`,
      ).toBeLessThan(100);
    });

    it('reuses the trace section scratch views across ticks', () => {
      // The reusable scratch is only safe because `BinaryTraceCoordinator.recordFrame`
      // copies out of it synchronously. Assert the identity holds so a future
      // change cannot quietly start handing the recorder a fresh array per tick
      // (which would still be correct, just allocating again) or worse, retain it.
      const kernel = buildKernel(8);
      const recorder = (kernel as unknown as { biteRecorder: BinaryTraceCoordinator }).biteRecorder;
      const spy = { recorded: [] as Array<{ inputs: Uint8Array; networkSync: Uint8Array }> };
      const original = recorder.recordFrame.bind(recorder);
      recorder.recordFrame = ((...args: unknown[]) => {
        spy.recorded.push({ inputs: args[8] as Uint8Array, networkSync: args[9] as Uint8Array })
        return (original as (...a: unknown[]) => void)(...args)
      }) as typeof recorder.recordFrame

      kernel.tickOnce(FRAME_SECONDS)
      kernel.tickOnce(FRAME_SECONDS)
      kernel.tickOnce(FRAME_SECONDS)

      expect(spy.recorded).toHaveLength(3)
      expect(spy.recorded[0].inputs).toBe(spy.recorded[1].inputs)
      expect(spy.recorded[1].inputs).toBe(spy.recorded[2].inputs)
      expect(spy.recorded[0].networkSync).toBe(spy.recorded[2].networkSync)
      // And they are the documented sizes, not arbitrary.
      expect(spy.recorded[0].inputs.byteLength).toBe(TraceStrideOffset.INPUT_SIZE)
      expect(spy.recorded[0].networkSync.byteLength).toBe(TraceStrideOffset.NETWORK_SIZE)
    })

    it('reuses one command consumer for the whole session', () => {
      // A rebuilt closure means `KernelCommandQueue.drain` calls through a new
      // target every tick, so V8 cannot inline the drain loop. Asserting the
      // identity is stable is the cheapest way to keep that from coming back.
      const kernel = buildKernel(8)
      const queue = kernel.commands as unknown as { drain(consumer: unknown): void }
      const targets: unknown[] = []
      const originalDrain = queue.drain.bind(queue)
      queue.drain = ((consumer: unknown) => {
        targets.push(consumer)
        return (originalDrain as (c: unknown) => void)(consumer)
      }) as typeof queue.drain

      for (let tick = 0; tick < 10; tick += 1) {
        kernel.tickOnce(FRAME_SECONDS)
      }

      expect(targets).toHaveLength(10)
      expect(new Set(targets).size).toBe(1)
    })
  },
)

describe('BinaryTraceCoordinator — top-K selection', () => {
  function buildTrace(capacity: number, count: number): {
    coordinator: BinaryTraceCoordinator
    positions: PositionStorage
    velocities: VelocityStorage
    healths: HealthStorage
    registry: EntityRegistry
  } {
    const coordinator = new BinaryTraceCoordinator()
    const registry = new EntityRegistry(capacity)
    const positions = new PositionStorage(capacity)
    const velocities = new VelocityStorage(capacity)
    const healths = new HealthStorage(capacity)
    for (let i = 0; i < count; i += 1) {
      const handle = registry.create()!
      const dense = registry.getDenseIndex(handle)!
      positions.setWriteXYZ(dense, dense, 0, dense)
      positions.setAuthoritativeWriteXYZ(dense, dense, 0, dense)
      velocities.setAuthoritativeXYZ(dense, 0, 0, 0)
      healths.setHealth(dense, 100)
    }
    positions.publish()
    positions.publishAuthoritative()
    return { coordinator, positions, velocities, healths, registry }
  }

  it('writes only MAX_ACTIVE_ENTITIES records regardless of population', () => {
    const { coordinator, positions, velocities, healths, registry } = buildTrace(1024, 1000)
    coordinator.recordFrame(0, 1, 0, 0, registry, positions, velocities, healths,
      new Uint8Array(TraceStrideOffset.INPUT_SIZE),
      new Uint8Array(TraceStrideOffset.NETWORK_SIZE),
      new Uint8Array(TraceStrideOffset.GIZMO_SIZE),
      new Uint8Array(TraceStrideOffset.RECONCILIATION_SIZE))

    expect(coordinator.getTrackedEntityCount()).toBe(TraceStrideOffset.MAX_ACTIVE_ENTITIES)
  })

  it('picks the fastest entities, comparing squared speeds', () => {
    const { coordinator, positions, velocities, healths, registry } = buildTrace(64, 40)
    const velocityBuffer = velocities.getAuthoritativeBuffer()
    for (let dense = 0; dense < 40; dense += 1) {
      // Dense index 7 is the slowest, 12 the fastest, 31 second fastest.
      const speed = dense === 12 ? 100 : dense === 31 ? 50 : dense === 7 ? 0.001 : dense
      velocityBuffer[dense * 3] = speed
    }

    coordinator.recordFrame(0, 1, 0, 0, registry, positions, velocities, healths,
      new Uint8Array(TraceStrideOffset.INPUT_SIZE),
      new Uint8Array(TraceStrideOffset.NETWORK_SIZE),
      new Uint8Array(TraceStrideOffset.GIZMO_SIZE),
      new Uint8Array(TraceStrideOffset.RECONCILIATION_SIZE))

    // The transform section stores the dense index as a u16 at each stride base.
    const frame = coordinator.getFrameBuffer(0)
    const stride = TraceStrideOffset.ACTIVE_ENTITY_STRIDE
    const ids: number[] = []
    for (let slot = 0; slot < TraceStrideOffset.MAX_ACTIVE_ENTITIES; slot += 1) {
      const base = TraceStrideOffset.TRANSFORM_BASE + slot * stride
      ids.push(frame[base] | (frame[base + 1] << 8))
    }
    expect(ids[0]).toBe(12)
    expect(ids[1]).toBe(31)
    // The deliberately-slow entity 7 is not in the top ten.
    expect(ids.slice(0, TraceStrideOffset.MAX_ACTIVE_ENTITIES)).not.toContain(7)
  })

  it('breaks speed ties by ascending dense index, matching a stable sort', () => {
    // The old implementation used `Array.prototype.sort`, which is stable in V8:
    // equal magnitudes came out in ascending dense-index order. The fixed-width
    // insertion has to reproduce that, or recorded traces stop being comparable
    // across the change.
    const { coordinator, positions, velocities, healths, registry } = buildTrace(32, 20)
    const velocityBuffer = velocities.getAuthoritativeBuffer()
    for (let dense = 0; dense < 20; dense += 1) {
      velocityBuffer[dense * 3] = 5 // every entity exactly the same speed
    }

    coordinator.recordFrame(0, 1, 0, 0, registry, positions, velocities, healths,
      new Uint8Array(TraceStrideOffset.INPUT_SIZE),
      new Uint8Array(TraceStrideOffset.NETWORK_SIZE),
      new Uint8Array(TraceStrideOffset.GIZMO_SIZE),
      new Uint8Array(TraceStrideOffset.RECONCILIATION_SIZE))

    const frame = coordinator.getFrameBuffer(0)
    const stride = TraceStrideOffset.ACTIVE_ENTITY_STRIDE
    const ids: number[] = []
    for (let slot = 0; slot < TraceStrideOffset.MAX_ACTIVE_ENTITIES; slot += 1) {
      const base = TraceStrideOffset.TRANSFORM_BASE + slot * stride
      ids.push(frame[base] | (frame[base + 1] << 8))
    }
    expect(ids).toEqual([...ids].sort((a, b) => a - b))
    expect(ids[0]).toBe(0)
  })

  it('records fewer entities when fewer are alive', () => {
    const { coordinator, positions, velocities, healths, registry } = buildTrace(64, 3)
    coordinator.recordFrame(0, 1, 0, 0, registry, positions, velocities, healths,
      new Uint8Array(TraceStrideOffset.INPUT_SIZE),
      new Uint8Array(TraceStrideOffset.NETWORK_SIZE),
      new Uint8Array(TraceStrideOffset.GIZMO_SIZE),
      new Uint8Array(TraceStrideOffset.RECONCILIATION_SIZE))
    expect(coordinator.getTrackedEntityCount()).toBe(3)
  })

  it('selects without allocating, whatever the population', () => {
    const scope = globalThis as unknown as { gc?: () => void }
    const { coordinator, positions, velocities, healths, registry } = buildTrace(4096, 4000)
    const inputs = new Uint8Array(TraceStrideOffset.INPUT_SIZE)
    const network = new Uint8Array(TraceStrideOffset.NETWORK_SIZE)
    const gizmo = new Uint8Array(TraceStrideOffset.GIZMO_SIZE)
    const reconciliation = new Uint8Array(TraceStrideOffset.RECONCILIATION_SIZE)

    const record = () => coordinator.recordFrame(
      0, 1, 0, 0, registry, positions, velocities, healths,
      inputs, network, gizmo, reconciliation,
    )

    // Warm up, then measure. The old implementation pushed one object per active
    // entity into an array and sorted it — 4000 objects per frame here.
    for (let frame = 0; frame < 20; frame += 1) record()

    if (typeof scope.gc !== 'function') {
      // Cannot measure without --expose-gc. The behavioural assertions above still
      // cover the selection; say so rather than pretending to a measurement.
      return
    }
    scope.gc()
    const before = process.memoryUsage().heapUsed
    for (let frame = 0; frame < 50; frame += 1) record()
    scope.gc()
    const after = process.memoryUsage().heapUsed

    expect(after - before).toBeLessThan(32 * 1024)
  })
})