/**
 * scripts/v8-jit/hot-loop-harness.ts
 *
 * The measured program for `scripts/v8-jit-scorecard.mjs`.
 *
 * WHAT IT RUNS, AND WHY THESE MODULES
 * -----------------------------------
 * The deopt trace is only as meaningful as the code it runs, so this drives the
 * engine's actual hot path rather than a synthetic microbenchmark. Every module
 * below is the one the game uses at runtime:
 *
 *   EntityRegistry     — handle minting and dense-index lookup, the thing whose
 *                        bit-packing has to stay inside V8's Smi range
 *   PositionStorage    — the struct-of-arrays position store, double buffered
 *   VelocityStorage    — ditto
 *   HealthStorage      — ditto
 *   SimulationKernel   — `tickOnce`, the actual per-tick entry point
 *   FrameMemoryArena   — the bump allocator
 *   FrustumCuller      — the branchless cull loop
 *
 * THE SHAPE OF A GOOD HARNESS
 * ---------------------------
 * Three phases, and each exists for a reason:
 *
 *   warm-up   Runs the same code with the same shapes. This is where TurboFan
 *             compiles and where any *warm-up* deopts happen. They are excluded
 *             from the gate on purpose: a deopt while a function is still
 *             collecting feedback is not a pessimisation, it is the compiler
 *             doing its job.
 *   measured  Same code, same data shapes, nothing new. **Every** deopt in here
 *             is a real regression, because the entire point of the exercise is
 *             that the steady state should be stable enough to stay optimised.
 *   status    Reads `%GetOptimizationStatus` for each hot function, which is the
 *             direct assertion: not "did it deopt" but "is it optimised right
 *             now".
 *
 * `%GetOptimizationStatus` is why `--allow-natives-syntax` is on the command
 * line. It is a V8 intrinsic, not JavaScript, so the harness cannot be run
 * through a bundler and cannot run inside vitest. See `register-ts.cjs`.
 *
 * OUTPUT CONTRACT
 * ---------------
 * Machine-readable lines on stdout, all prefixed so the scorecard's parser
 * cannot be confused by V8's own trace output:
 *
 *   JITPHASE <name>
 *   JITSTATUS <function>=<statusBits>
 *   JITRESULT <json>
 *
 * WHY THERE IS A `--mode` FLAG
 * ---------------------------
 * The scorecard counts deoptimisations by **differencing two runs**, not by
 * reading a phase marker out of the merged log:
 *
 *   --mode=warmup   run the warm-up loop only
 *   --mode=full     warm-up, then the measured loop
 *
 *   steady-state deopts = bailoutCount(full) - bailoutCount(warmup)
 *
 * The obvious alternative — emit a marker and count bailouts after it — does not
 * work, and it fails silently. V8's `--trace-opt` output is written through C++
 * `stdout` buffering while the harness writes through Node's stream buffering;
 * those two layers do not share an order. A marker can land before the trace
 * lines that follow it in wall-clock order, so "bailouts after the marker"
 * silently becomes "almost none", and the gate passes while the engine is
 * deoptimising every frame. A total count from two independent runs has no
 * ordering assumption in it at all.
 *
 * That failure mode is worth stating plainly, because a gate that cannot fail is
 * worse than no gate: it is a gate that reports success.
 */

import { EntityRegistry } from '../../client/src/1-kernel/core/kernel/EntityRegistry';
import { PositionStorage } from '../../client/src/1-kernel/core/kernel/PositionStorage';
import { VelocityStorage } from '../../client/src/1-kernel/core/kernel/VelocityStorage';
import { HealthStorage } from '../../client/src/1-kernel/core/kernel/HealthStorage';
import { SimulationKernel } from '../../client/src/1-kernel/core/kernel/SimulationKernel';
import {
  FrameMemoryArena,
} from '../../client/src/1-kernel/core/runtime/allocator/FrameMemoryArena';
import { FrustumCuller } from '../../client/src/0-foundation/foundation/gpu/FrustumCuller';
import {
  FrontierCrowdSystem,
} from '../../client/src/2-systems/gameplay/systems/frontier/FrontierCrowdSystem';
import type { FrontierCrowdActor } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierCrowdSystem';
import { DummyEnemySystem } from '../../client/src/2-systems/gameplay/systems/spawning/DummyEnemySystem';
import { isSmi } from '../../client/src/0-foundation/foundation/SmiNumbers';

/**
 * Live mobs driven through `DummyEnemySystem.update()`.
 *
 * 128, not 64: the separation fallback is all-pairs, so the inner loop is
 * quadratic and 128 mobs is where a regression in it becomes visible in the tick
 * time rather than lost in noise. Above ~256 the harness spends most of its budget
 * inside that loop and stops sampling anything else usefully.
 */
const MOB_COUNT = 128;

/** Distance between spawned mobs, in metres. Tight enough to make them interact. */
const MOB_SPACING = 2.5;
/** Entities simulated per tick. High enough to trip the optimiser, low enough to run fast. */
const ENTITY_COUNT = 4096;

/**
 * Kernel registry capacity.
 *
 * Larger than {@link ENTITY_COUNT} because the kernel population, the mob
 * population and the crowd solver's actors all draw from the SAME registry, and
 * the mobs are spawned after the kernel's are. Without headroom the mob spawn
 * finds zero free slots, every `getDenseIndex` returns -1, and the mob update
 * silently ticks nothing — which reports as a perfectly clean result from an
 * empty world, the worst possible outcome for this harness.
 */
const REGISTRY_CAPACITY = ENTITY_COUNT + MOB_COUNT + 128;

/** Ticks in each phase. 3000 is comfortably past V8's tier-up thresholds. */
const TICKS_PER_PHASE = 3000;

/**
 * Optimisation-status samples taken across the measured phase.
 *
 * 60 samples over 3000 ticks catches a function that is persistently
 * deoptimised within ~50 ticks of a deopt, which is far shorter than V8's
 * re-optimisation threshold. A deopt that lasts less than that is also not worth
 * failing a build over.
 */
const STEADY_STATE_SAMPLES = 60;

/**
 * Actors pushed into the crowd solver per frame.
 *
 * 512 of the system's 2048-actor capacity: enough that the 33×33 grid and the
 * linked-list buckets are genuinely loaded, low enough that the solve stays a
 * reasonable fraction of the 3000-tick budget.
 */
const CROWD_ACTORS = 512;



/**
 * `%GetOptimizationStatus` — a V8 intrinsic, reached through `eval`.
 *
 * It is not imported and not declared: a `declare function` would be erased by
 * the type system but *emitted* by the transpiler as a runtime statement, which
 * is a syntax error. `eval` is the only way to name a native-syntax global from
 * ordinary code, and it is why this harness cannot be bundled — a bundler would
 * either reject the `eval` or scope it differently.
 *
 * V8's status bits used here:
 *   kMaglevved  (1 << 5) — reached Maglev, the mid-tier JIT
 *   kOptimized  (1 << 4) — has optimised code (the gate)
 *   kTurboFanned(1 << 6) — reached the top tier
 */
const V8_STATUS_OPTIMIZED = 1 << 4;
const V8_STATUS_MAGLEVVED = 1 << 5;
const V8_STATUS_TURBOFANNED = 1 << 6;

// Not `eval('%GetOptimizationStatus')`: the `%` sigil is only valid at a call
// site, so evaluating the bare name is a syntax error ("unexpected end of
// input"). `new Function` compiles in the global scope with native syntax
// enabled, which is where the intrinsic resolves.
const getOptimizationStatus: (fn: Function) => number = new Function(
  'fn',
  'return %GetOptimizationStatus(fn);',
) as (fn: Function) => number;

function emit(line: string): void {
  // `process.stdout.write` rather than `console.log`: console.log formats and
  // adds a trailing newline through the stream machinery, and this has to stay
  // interleaved correctly with V8's trace on the same pipe.
  process.stdout.write(`${line}\n`);
}

/**
 * Write the warm-up marker to **stderr**.
 *
 * stderr, not stdout, and that is the whole reason for the choice: the scorecard
 * merges both streams and needs this line to be ordered against V8's `--trace-opt`
 * lines, which V8 also writes to stdout. Two different streams have no
 * guaranteed relative order; one stream does.
 */
function markMeasured(): void {
  process.stderr.write('JITPHASE measured\n');
  process.stderr.write('JITMEASUREDBEGIN\n');
}

/** A function under test, for the optimization-status report. */
interface HotFunction {
  readonly name: string;
  readonly fn: Function;
}

const hotFunctions: HotFunction[] = [];

function track(name: string, fn: Function): void {
  hotFunctions.push({ name, fn });
}

/**
 * `--mode=warmup` runs the warm-up loop only; `--mode=full` adds the measured
 * loop. The scorecard differences the two processes' bailout counts.
 */
const MODE = (() => {
  const flag = process.argv.find((arg) => arg.startsWith('--mode='));
  const mode = flag ? flag.slice('--mode='.length) : 'full';
  if (mode !== 'warmup' && mode !== 'full') {
    throw new Error(`unknown --mode ${mode}; expected warmup or full`);
  }
  return mode;
})();

// ── The measured loops ─────────────────────────────────────────────────────
//
// Each is a free function rather than a closure inside the phase loop, so V8 has
// a name for it in the trace. An anonymous closure shows up as
// `<JSFunction (sfi = ...)>` and attribution becomes guesswork.

/** Per-tick position/velocity integration over the SoA stores. */
function integratePositions(
  positions: PositionStorage,
  velocities: VelocityStorage,
  healths: HealthStorage,
  entities: EntityRegistry,
  dt: number,
): void {
  const write = positions.getWriteBuffer();
  const velocity = velocities.getAuthoritativeBuffer();
  const active = entities.activeCount;

  // Monomorphic on every access: `write` and `velocity` are always Float32Array,
  // `healths.getHealthBuffer()` always Float32Array. No union, no `undefined`
  // sneaking in on the first tick, no prototype change mid-loop.
  for (let dense = 0; dense < active; dense += 1) {
    const base = dense * 3;
    write[base] += velocity[base] * dt;
    write[base + 1] += velocity[base + 1] * dt;
    write[base + 2] += velocity[base + 2] * dt;
  }
  positions.publish();
  for (let dense = 0; dense < active; dense += 1) {
    healths.setHealth(dense, healths.getHealth(dense) + dt);
  }
}
track('integratePositions', integratePositions);

/** Handle churn: the create/destroy path, and the Smi invariant under it. */
function churnEntities(registry: EntityRegistry, live: number[]): void {
  // Spawn a batch, retire the same number, keep the rest. Matching the counts
  // matters: an unmatched churn converges on a small equilibrium population, and
  // then the integration loop below is iterating a few hundred entities instead
  // of four thousand — the trace would look clean because there is no work in
  // it, not because the code is well optimised.
  const spawnCount = 64;
  for (let i = 0; i < spawnCount; i += 1) {
    const handle = registry.create();
    if (handle === null) {
      break;
    }
    live.push(handle);
    // Assert the invariant on every single mint rather than sampling it. A
    // deopt hides in the tick where it starts; sampling would miss it.
    if (!isSmi(handle)) {
      throw new Error(`handle ${handle} escaped the Smi range`);
    }
  }
  for (let i = 0; i < spawnCount && live.length > 0; i += 1) {
    // Deterministic victim selection: reproducible from the frame index alone.
    const index = (i * 7) % live.length;
    const handle = live[index];
    if (registry.destroy(handle)) {
      live.splice(index, 1);
    }
  }
}
track('churnEntities', churnEntities);

/** Bump-allocate scratch, then recycle the arena. */
function useArena(arena: FrameMemoryArena, count: number): number {
  const floats = arena.allocF32(count);
  if (floats === null) {
    return 0;
  }
  let sum = 0;
  for (let i = 0; i < count; i += 1) {
    floats[i] = i;
    sum += floats[i];
  }
  return sum;
}
track('useArena', useArena);

/** The branchless cull, over the same SoA layout the renderer reads. */
function cullVisible(
  culler: FrustumCuller,
  xs: Float32Array,
  ys: Float32Array,
  zs: Float32Array,
  radii: Float32Array,
  count: number,
): number {
  return culler.cullSoA(xs, ys, zs, radii, count);
}
track('cullVisible', cullVisible);

/** A representative combat-tick payload for the kernel itself. */
function runKernelTick(kernel: SimulationKernel, dt: number): void {
  kernel.tickOnce(dt);
}
track('runKernelTick', runKernelTick);

/**
 * The crowd solver's full frame: `beginFrame` → `pushActor` × N → `update` →
 * `apply`.
 *
 * PRESENTED AS THE POSITIVE CONTROL, AND THAT IS ITS JOB
 * ------------------------------------------------------
 * `FrontierCrowdSystem` is the only per-frame system in the engine that is
 * already allocation-free, already fully typed-array, and already deterministic.
 * So it is the cheapest possible proof that the gate itself works: if the
 * scorecard reports a deoptimisation here, the measurement is broken rather than
 * the code.
 *
 * `apply` is included deliberately. Omitting it would exercise `validateAndMark`,
 * `rebuildGrid` and `solve` while never touching the commit path — a solve
 * without its apply is not the thing that runs in the frame.
 *
 * The actor is a single reused object with its fields written in place. Building a
 * fresh literal per actor per frame would be 500 allocations a frame of the exact
 * kind this harness exists to catch — and it would mean measuring the harness's
 * own sloppiness instead of the engine's.
 */
function crowdFrame(crowd: FrontierCrowdSystem, actor: FrontierCrowdActor, count: number): void {
  crowd.beginFrame();
  for (let index = 0; index < count; index += 1) {
    // A deterministic spiral, so the grid is genuinely exercised rather than
    // every actor landing in one bucket. A solver that only ever sees a uniform
    // distribution is a solver that has not been tested.
    const angle = index * 0.37;
    actor.entityId = `actor-${index}`;
    actor.x = Math.cos(angle) * (index % 7);
    actor.y = 0;
    actor.z = Math.sin(angle) * (index % 5);
    actor.radius = 0.4;
    actor.separationWeight = 1;
    crowd.pushActor(actor);
  }
  crowd.update();
  crowd.apply();
}
track('crowdFrame', crowdFrame);

/**
 * One `DummyEnemySystem.update()` at a real mob population.
 *
 * WHY THIS IS THE MOST IMPORTANT FUNCTION IN THE HARNESS
 * -------------------------------------------------------
 * Everything else here measures the kernel and the crowd solver, which were
 * already in decent shape. This measures the path where the real optimisation
 * work landed:
 *
 *   - the spatial-tier throttle, which was running a 4 Hz refresh at 60 Hz;
 *   - ~20 allocations per mob per frame (leash results, collision-authority
 *     entries, the `[material]` array per prefab child node);
 *   - the hidden-class unification of `DummyEnemy`, which was one `Map` holding
 *     three different object shapes and therefore a megamorphic receiver on every
 *     field read, twice per frame.
 *
 * All three were previously unmeasured. `test/client/DummyEnemyContactFloor.test.ts`
 * documents the reason it re-derives rather than drives this system: "it needs the
 * engine singleton, a simulation kernel and a live entity manager".
 *
 * THAT REASON IS ONLY TWO-THIRDS TRUE. Probed directly: the constructor takes a
 * `SimulationKernel` and nothing else, `runtime` is null until
 * `setRuntimeSurface`, and every runtime touch is an optional chain. With no
 * `entityManager` there are no visual entities, which is the expensive half of the
 * world and not the half being measured. So the simulation path constructs and
 * ticks headless, and the excuse for not measuring it turns out to be the `if
 * (!this.packAiSurface)` branch rather than a hard dependency.
 *
 * WHAT IS DELIBERATELY ABSENT
 * ---------------------------
 * `runtime` and `entityManager` are null, so the mesh graph, the visual
 * synchroniser's transform pushes and `createVisualEntity` do not run. That is a
 * real gap and it is stated rather than glossed: the synchroniser's own
 * `__poiseInitFor` attachment was one of the shape bugs, and it is not covered
 * here. What IS covered is the loop that walks `dummies` twice per frame, which is
 * where the megamorphic load lives.
 *
 * No pack AI surface is bound, so the built-in all-pairs separation fallback is
 * the live path — the quadratic branch, which is exactly the one worth watching.
 */
function mobFrame(system: DummyEnemySystem, dt: number): void {
  system.update(dt);
}
track('mobFrame', mobFrame);

/**
 * The kernel's own tick, tracked directly rather than through the wrapper above.
 *
 * `runKernelTick` is a thin forwarder that gets Maglev-optimised and says
 * nothing about the code that matters. `tickOnce` is where the per-tick closure,
 * the typed-array scratch and the event payloads used to be allocated, so it is
 * the function whose optimisation status actually answers "did the tick become
 * stable".
 *
 * The reference is the *prototype method*, not `kernel.tickOnce.bind(kernel)`.
 * A bound function is a distinct wrapper object, and
 * `%GetOptimizationStatus` on one is not a supported query — on Node 24 it
 * aborts the process with a fatal V8 error rather than returning a number.
 */
function trackKernelHotPaths(kernel: SimulationKernel): void {
  const prototype = Object.getPrototypeOf(kernel) as Record<string, unknown>;
  const tickOnce = prototype['tickOnce'];
  if (typeof tickOnce === 'function') {
    track('tickOnce', tickOnce as Function);
  }
  const record = prototype['recordFrameToBite'];
  if (typeof record === 'function') {
    track('recordFrameToBite', record as Function);
  }
}

// ── World setup ────────────────────────────────────────────────────────────

interface HarnessWorld {
  registry: EntityRegistry;
  positions: PositionStorage;
  velocities: VelocityStorage;
  healths: HealthStorage;
  culler: FrustumCuller;
  arena: FrameMemoryArena;
  xs: Float32Array;
  ys: Float32Array;
  zs: Float32Array;
  radii: Float32Array;
  live: number[];
  kernel: SimulationKernel;
  crowd: FrontierCrowdSystem;
  crowdActor: FrontierCrowdActor;
  crowdSink: number;
  mobs: DummyEnemySystem;
}

function buildWorld(): HarnessWorld {
  const registry = new EntityRegistry(REGISTRY_CAPACITY);
  const positions = new PositionStorage(REGISTRY_CAPACITY);
  const velocities = new VelocityStorage(REGISTRY_CAPACITY);
  const healths = new HealthStorage(REGISTRY_CAPACITY);
  const xs = new Float32Array(ENTITY_COUNT);
  const ys = new Float32Array(ENTITY_COUNT);
  const zs = new Float32Array(ENTITY_COUNT);
  const radii = new Float32Array(ENTITY_COUNT).fill(0.5);
  const live: number[] = [];

  for (let i = 0; i < ENTITY_COUNT; i += 1) {
    const handle = registry.create();
    if (handle === null) {
      throw new Error(`registry exhausted at ${i}`);
    }
    live.push(handle);
    const dense = registry.getDenseIndex(handle);
    positions.setAuthoritativeWriteXYZ(dense, (i % 64) - 32, 1, ((i / 64) | 0) - 32);
    positions.setWriteXYZ(dense, (i % 64) - 32, 1, ((i / 64) | 0) - 32);
    velocities.setAuthoritativeXYZ(dense, 1, 0, 0);
    healths.setHealth(dense, 100);
    xs[i] = (i % 64) - 32;
    ys[i] = 1;
    zs[i] = ((i / 64) | 0) - 32;
  }
  positions.publish();
  positions.publishAuthoritative();

  const culler = new FrustumCuller(REGISTRY_CAPACITY);
  culler.setFromClipSpace(new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]));

  const kernel = new SimulationKernel({
    maxEntities: REGISTRY_CAPACITY,
    commandCapacity: 4096,
  });

  // The crowd solver, as the positive control.
  //
  // Both ports are always-bound functions, never `null` and never swapped: an
  // optional-chained `port?.()` that is sometimes absent is precisely the
  // `undefined | function` union that keeps a call site polymorphic, and wiring
  // it that way would make the control fail for a reason that has nothing to do
  // with the solver.
  const crowd = new FrontierCrowdSystem({
    getOrigin: () => ORIGIN,
    setPositionWriter: () => undefined,
    onResolved: () => undefined,
  });

  return {
    registry,
    positions,
    velocities,
    healths,
    culler,
    arena: new FrameMemoryArena(1024 * 1024),
    xs,
    ys,
    zs,
    radii,
    live,
    kernel,
    crowd,
    crowdActor: {
      entityId: 'actor-0',
      x: 0,
      y: 0,
      z: 0,
      radius: 0.4,
      separationWeight: 1,
    },
    crowdSink: 0,
    // No entityManager and no runtime surface: both are optional and the mob
    // system's own update path runs without them. That is what makes this
    // measurable without an engine — see `mobFrame`.
    mobs: buildMobSystem(kernel, registry),
  };
}

/**
 * A `DummyEnemySystem` with a live population and no engine around it.
 *
 * Spawned once and never re-spawned. Re-spawning inside the measured loop would
 * measure object construction — three hidden-class transitions and two hundred
 * allocations — instead of the update path, which is the thing under test.
 */
function buildMobSystem(kernel: SimulationKernel, registry: EntityRegistry): DummyEnemySystem {
  const system = new DummyEnemySystem(kernel);

  // The mob system allocates from the SAME registry the kernel harness uses, so
  // the two populations share slots and the combined `activeCount` stays inside
  // one capacity. Spawning past it would make every `getDenseIndex` return -1 and
  // the mobs would quietly stop ticking — a green result from an empty world,
  // which is the worst possible outcome for this harness.
  const budget = Math.min(MOB_COUNT, Math.max(0, REGISTRY_CAPACITY - registry.activeCount - 64));
  for (let index = 0; index < budget; index += 1) {
    // A line of mobs, so the separation fallback has real neighbours to find and
    // the walk does the work it does in a fight rather than the trivial case.
    system.spawnDummy(
      index * MOB_SPACING,
      0,
      0,
      'default',
      'decay-husk',
      undefined,
      1,
      null,
    );
  }
  if (budget < MOB_COUNT) {
    throw new Error(
      `mob harness only fitted ${budget}/${MOB_COUNT} mobs into the shared registry; `
      + 'raise ENTITY_COUNT or lower MOB_COUNT',
    );
  }
  return system;
}

/**
 * The crowd's authority origin.
 *
 * A single frozen object returned by the config getter every frame. The getter
 * is called once per `update`, so returning a fresh literal here would be one
 * allocation per tick of the harness's own making.
 */
const ORIGIN: Readonly<{ x: number; y: number; z: number }> = Object.freeze({ x: 0, y: 0, z: 0 });

/**
 * One combat tick, expressed exactly as the three-phase harness needs it.
 *
 * Every call site sees the same argument types on every tick. That is the whole
 * monomorphism requirement, stated as code rather than as an intention: if a
 * future change passes `null` here on some path, or an `undefined` from a
 * failed allocation, the trace will show the resulting deopt and the gate will
 * fail. That is the intended feedback loop.
 */
function combatTick(world: HarnessWorld, dt: number): void {
  integratePositions(world.positions, world.velocities, world.healths, world.registry, dt);
  churnEntities(world.registry, world.live);
  useArena(world.arena, 64);
  cullVisible(world.culler, world.xs, world.ys, world.zs, world.radii, ENTITY_COUNT);
  world.arena.resetFrame();
  crowdFrame(world.crowd, world.crowdActor, CROWD_ACTORS);
  mobFrame(world.mobs, dt);
  runKernelTick(world.kernel, dt);
}
track('combatTick', combatTick);

// ── Phases ─────────────────────────────────────────────────────────────────

function main(): void {
  emit(`JITCONFIG entities=${ENTITY_COUNT} ticks=${TICKS_PER_PHASE} mode=${MODE}`);
  process.stderr.write(`JITPHASE warmup\n`);

  /** Filled in during the measured phase; reported in `JITRESULT`. */
  let steadyState: { samples: number; instabilityEvents: number; unstableSamples: Record<string, number> } | null = null;

  const world = buildWorld();
  const dt = 1 / 60;
  trackKernelHotPaths(world.kernel);

  // Warm-up: identical code, identical shapes. Everything the compiler needs to
  // learn, it learns here.
  for (let tick = 0; tick < TICKS_PER_PHASE; tick += 1) {
    combatTick(world, dt);
  }

  if (MODE === 'full') {
    // Measured: the same calls with the same shapes. Any deopt that the warm-up
    // run did not also produce is a steady-state regression, which is what the
    // differencing in the scorecard isolates.
    markMeasured();

    // Steady-state stability, sampled.
    //
    // This is the measurement the gate actually trusts, and it does not parse
    // V8's log at all. Every `sampleEvery` ticks each tracked function's
    // optimisation status is re-read; a tracked function found *not* optimised
    // has been deoptimised since the last sample. That is a direct reading, with
    // no dependence on the interleaving of two differently-buffered streams, and
    // unlike a log-parsed count it cannot be fooled by JIT scheduling noise that
    // differs between two processes.
    //
    // Sampling rather than checking every tick: a status read is a runtime call
    // through the natives-syntax bridge, and 3000 ticks x 8 functions of it would
    // perturb the thing being measured.
    const sampleEvery = Math.max(1, Math.floor(TICKS_PER_PHASE / STEADY_STATE_SAMPLES));
    const unstableSamples: Record<string, number> = {};
    let instabilityEvents = 0;
    let samples = 0;

    for (let tick = 0; tick < TICKS_PER_PHASE; tick += 1) {
      combatTick(world, dt);
      if (tick % sampleEvery === 0) {
        samples += 1;
        for (const { name, fn } of hotFunctions) {
          if ((getOptimizationStatus(fn) & V8_STATUS_OPTIMIZED) === 0) {
            instabilityEvents += 1;
            unstableSamples[name] = (unstableSamples[name] ?? 0) + 1;
          }
        }
      }
    }
    steadyState = { samples, instabilityEvents, unstableSamples };
  }

  // Status: the direct assertion. `optimized` is the gate; everything else is
  // context for a human reading the report.
  const statusReport: Record<string, number> = {};
  let allOptimized = true;
  for (const { name, fn } of hotFunctions) {
    const status = getOptimizationStatus(fn);
    statusReport[name] = status;
    emit(`JITSTATUS ${name}=${status}`);
    if ((status & V8_STATUS_OPTIMIZED) === 0) {
      allOptimized = false;
    }
  }

  emit(`JITRESULT ${JSON.stringify({
    mode: MODE,
    entities: ENTITY_COUNT,
    ticks: TICKS_PER_PHASE,
    steadyState,
    allOptimized,
    turbofanned: Object.keys(statusReport).filter(
      (name) => (statusReport[name] & V8_STATUS_TURBOFANNED) !== 0,
    ),
    maglevOnly: Object.keys(statusReport).filter(
      (name) => (statusReport[name] & V8_STATUS_MAGLEVVED) !== 0
        && (statusReport[name] & V8_STATUS_TURBOFANNED) === 0,
    ),
    statuses: statusReport,
    activeEntities: world.registry.activeCount,
    // Reported so the number can be checked rather than assumed: a harness that
    // silently spawned zero mobs would report a perfectly clean result from an
    // empty world.
    liveMobs: world.mobs.getDummyCounts().alive,
  })}`);
}

main();