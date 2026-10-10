/**
 * FrontierCrowdSystem — in-browser invariant suite.
 *
 * WHY THIS EXISTS
 * ---------------
 * The host terminal is unavailable, so `tsc`, `vitest` and every CLI script
 * are out of reach. This suite therefore runs inside the real application
 * bundle and is triggered by `?test=crowd` (see `bootstrapClientRuntime.ts`),
 * with the runner also parked on `window.__frontierCrowdSuite` so it can be
 * re-run from the F12 console without a reload.
 *
 * It is NOT collected by vitest: the config's `include` is rooted at the
 * repository `test` directory, so nothing under `client/src` is picked up. The
 * glob is written out here without its wildcard prefix on purpose — a literal
 * double-star followed by a slash contains a comment terminator, which closed
 * this block early and produced a wall of parse errors.
 *
 * WHAT IT PROVES
 * --------------
 * These are the six failure modes that would each be a real bug rather than a
 * cosmetic one, and each has a specific way of showing up:
 *
 *   A  Coincident spawns       — a stacked spawn cancels the separation sum to
 *                                zero. A `v / |v|` solver divides by zero here
 *                                and writes NaN into a transform permanently.
 *   B  Linked-list cycle       — a cycle in `cellNext` does not degrade, it
 *                                hangs: `solve()` walks chains with no budget.
 *   C  Out-of-bounds clamping  — clamping distant actors to a border cell
 *                                re-creates the O(n^2) the grid removes.
 *   D  Unclamped step          — an unclamped step flings a mob through the
 *                                terrain floor, from which collision cannot
 *                                recover it.
 *   E  Allocation in the loop  — one reallocation per tick is a GC pause in
 *                                the middle of combat.
 *   F  Flocking forces         — cohesion and alignment must steer
 *                                non-touching actors, must not reach past
 *                                the perception radius, and must stay inside
 *                                the same step clamp as separation.
 *
 * The suite asserts on OBSERVABLE state (applied positions, chain audit,
 * buffer identity). It does not assert on private fields, and it introduces no
 * branch into the solve path.
 *
 * USAGE
 *   1. `http://localhost:3000/?test=crowd`
 *   2. Read the console. Expect `[CROWD_SUITE: PASS] ...`
 *   3. Or from F12 at any time: `__frontierCrowdSuite()`
 */

import { FrontierCrowdSystem } from '../FrontierCrowdSystem';
import { FRONTIER_CROWD } from '../FrontierContracts';

interface Check {
  readonly name: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface FrontierCrowdSuiteResult {
  readonly passed: boolean;
  readonly checks: readonly Check[];
  readonly durationMs: number;
}

/** Records the positions the system asks the world to apply. */
class PositionRecorder {
  readonly positions = new Map<string, { x: number; y: number; z: number }>();

  readonly write = (entityId: string, x: number, y: number, z: number): void => {
    this.positions.set(entityId, { x, y, z });
  };

  allFinite(): boolean {
    for (const pos of this.positions.values()) {
      if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) return false;
    }
    return true;
  }
}

function createHarness(origin: { x: number; y: number; z: number }): {
  system: FrontierCrowdSystem;
  recorder: PositionRecorder;
} {
  const recorder = new PositionRecorder();
  const system = new FrontierCrowdSystem({
    getOrigin: () => origin,
    setPositionWriter: recorder.write,
  });
  return { system, recorder };
}

/**
 * Runs one full frame: stage the actors, solve, apply.
 *
 * The actor list is rebuilt every frame on purpose — that mirrors how the
 * runtime drives it, and it is what makes Test E meaningful, since a solver
 * that quietly reallocated would do it here.
 */
function tick(
  system: FrontierCrowdSystem,
  actors: ReadonlyArray<{ id: string; x: number; y: number; z: number; radius: number }>,
): void {
  system.beginFrame();
  for (const actor of actors) {
    system.pushActor({
      entityId: actor.id,
      x: actor.x,
      y: actor.y,
      z: actor.z,
      radius: actor.radius,
    });
  }
  system.update();
  system.apply();
}

function maxPairwiseDistanceXZ(positions: ReadonlyArray<{ x: number; z: number }>): number {
  let max = 0;
  for (let i = 0; i < positions.length; i += 1) {
    for (let j = i + 1; j < positions.length; j += 1) {
      const dx = positions[i].x - positions[j].x;
      const dz = positions[i].z - positions[j].z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d > max) max = d;
    }
  }
  return max;
}

// ─────────────────────────────────────────────────────────────────────────────
// Test A — coincident pairs & NaN resistance
// ─────────────────────────────────────────────────────────────────────────────

function testCoincidentNaNResistance(): Check[] {
  const checks: Check[] = [];
  // The origin is placed ON the actors rather than at the world origin.
  // With the origin at (0,0,0), actors at (50,50) sit outside the 32 m hashed
  // half-span and would all be clamped into one border cell — the test would
  // still pass, but it would be testing the clamped path, not the intended one.
  const origin = { x: 50, y: 50, z: 0 };
  const count = 5;
  const radius = 0.5;

  const buildActors = () =>
    Array.from({ length: count }, (_, index) => ({
      id: `mob_${index}`,
      x: 50.0,
      y: 50.0,
      z: 0.0,
      radius,
    }));

  const runScenario = (): { x: number; y: number; z: number }[] => {
    const { system, recorder } = createHarness(origin);
    let actors = buildActors();
    for (let step = 0; step < 5; step += 1) {
      tick(system, actors);
      // Feed the applied positions back in, so the run actually evolves
      // instead of re-testing the same initial overlap five times.
      actors = actors.map((actor) => {
        const applied = recorder.positions.get(actor.id);
        return {
          id: actor.id,
          x: applied ? applied.x : actor.x,
          y: applied ? applied.y : actor.y,
          z: applied ? applied.z : actor.z,
          radius,
        };
      });
    }
    system.dispose();
    return actors.map((actor) => ({ x: actor.x, y: actor.y, z: actor.z }));
  };

  const first = runScenario();
  const second = runScenario();

  const allFinite = first.every(
    (p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z),
  );
  checks.push({
    name: 'A1 no NaN/Infinity after 5 ticks of fully coincident actors',
    passed: allFinite,
    detail: `positions: ${JSON.stringify(first)}`,
  });

  const spread = maxPairwiseDistanceXZ(first);
  checks.push({
    name: 'A2 coincident actors drift apart',
    passed: spread > 0,
    detail: `max pairwise XZ distance = ${spread.toFixed(6)} m`,
  });

  // The determinism claim is only worth anything if it is checked against a
  // second independent run, not asserted about the first one.
  const identical = first.every(
    (p, index) =>
      p.x === second[index].x && p.y === second[index].y && p.z === second[index].z,
  );
  checks.push({
    name: 'A3 identical inputs produce bit-identical outputs (deterministic)',
    passed: identical,
    detail: identical
      ? 'run 1 and run 2 matched exactly on all axes'
      : `run1=${JSON.stringify(first)} run2=${JSON.stringify(second)}`,
  });

  return checks;
}

// ─────────────────────────────────────────────────────────────────────────────
// Test B — linked-list cycle / sentinel termination
// ─────────────────────────────────────────────────────────────────────────────

function testBroadphaseChainIntegrity(): Check[] {
  const checks: Check[] = [];
  const origin = { x: 0, y: 0, z: 0 };
  const count = 30;

  // Packed into well under one cell, so a single bucket holds the whole
  // population. That maximises chain length, which is exactly the shape that
  // would expose a cycle or a missing sentinel.
  const actors = Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    return {
      id: `chain_${index}`,
      x: Math.cos(angle) * 0.4,
      y: 0,
      z: Math.sin(angle) * 0.4,
      radius: 0.5,
    };
  });

  const { system, recorder } = createHarness(origin);
  tick(system, actors);
  const audit = system.auditBroadphaseChains();
  system.dispose();

  checks.push({
    name: 'B1 no cycle in any broadphase chain',
    passed: !audit.cycleDetected,
    detail: `cycleDetected=${audit.cycleDetected}, longestChain=${audit.longestChain}`,
  });

  checks.push({
    name: 'B2 every chain terminates at the -1 sentinel',
    passed: audit.terminatedAtSentinel,
    detail: `terminatedAtSentinel=${audit.terminatedAtSentinel}`,
  });

  checks.push({
    name: 'B3 no chain link points outside the actor array',
    passed: !audit.outOfRangeLink,
    detail: `outOfRangeLink=${audit.outOfRangeLink}`,
  });

  checks.push({
    name: `B4 no traversal exceeds the ${count}-actor population`,
    passed: audit.longestChain <= count && audit.totalLinks <= count,
    detail: `longestChain=${audit.longestChain}, totalLinks=${audit.totalLinks}, actors=${count}`,
  });

  checks.push({
    name: 'B5 solve still produced finite output for the packed population',
    passed: recorder.allFinite(),
    detail: `applied ${recorder.positions.size} positions`,
  });

  return checks;
}

// ─────────────────────────────────────────────────────────────────────────────
// Test C — out-of-bounds drop instead of border clamping
// ─────────────────────────────────────────────────────────────────────────────

function testOutOfBoundsDrop(): Check[] {
  const checks: Check[] = [];
  const origin = { x: 0, y: 0, z: 0 };

  // Two actors far outside the hashed window, plus two legitimately in range
  // and far enough apart to land in different cells. The in-range pair is the
  // control: without it, "the grid is empty" would pass trivially.
  const actors = [
    { id: 'oob_neg', x: -9999, y: 0, z: -9999, radius: 0.5 },
    { id: 'oob_pos', x: 9999, y: 0, z: 9999, radius: 0.5 },
    { id: 'in_a', x: -10, y: 0, z: 0, radius: 0.5 },
    { id: 'in_b', x: 10, y: 0, z: 0, radius: 0.5 },
  ];

  const { system, recorder } = createHarness(origin);
  let threw: string | null = null;
  try {
    tick(system, actors);
  } catch (error) {
    threw = error instanceof Error ? error.message : String(error);
  }

  const debug = system.getDebugState() as Record<string, unknown>;
  const audit = system.auditBroadphaseChains();
  const dropped = debug.droppedOutsideGrid as number;
  const activeInGrid = debug.activeInGrid as number;
  system.dispose();

  checks.push({
    name: 'C1 out-of-bounds actors throw no bounds exception',
    passed: threw === null,
    detail: threw === null ? 'no exception' : `threw: ${threw}`,
  });

  checks.push({
    name: 'C2 both out-of-bounds actors were dropped, not clamped',
    passed: dropped === 2,
    detail: `droppedOutsideGrid=${dropped} (expected 2)`,
  });

  checks.push({
    name: 'C3 only the in-range actors entered the grid',
    passed: activeInGrid === 2,
    detail: `activeInGrid=${activeInGrid} (expected 2)`,
  });

  // The direct proof that the border cells were not used as a dumping ground:
  // had the OOB pair been clamped in, totalLinks would be 4, not 2.
  checks.push({
    name: 'C4 border cells received no links from out-of-bounds actors',
    passed: audit.totalLinks === 2,
    detail: `totalLinks=${audit.totalLinks} (expected 2 — a clamp would give 4), longestChain=${audit.longestChain}`,
  });

  checks.push({
    name: 'C5 no out-of-bounds actor was written a position',
    passed: !recorder.positions.has('oob_neg') && !recorder.positions.has('oob_pos'),
    detail: `wrote ids: ${JSON.stringify([...recorder.positions.keys()])}`,
  });

  return checks;
}

// ─────────────────────────────────────────────────────────────────────────────
// Test D — per-tick step clamp
// ─────────────────────────────────────────────────────────────────────────────

function testStepClamp(): Check[] {
  const checks: Check[] = [];
  const origin = { x: 0, y: 0, z: 0 };
  const count = 100;
  const radius = 0.5;

  // 100 bodies on a 0.5 m circle: every body overlaps every other, so the
  // separation sum is as large as the design will ever see in practice.
  const actors = Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    return {
      id: `clamp_${index}`,
      x: Math.cos(angle) * 0.5,
      y: 0,
      z: Math.sin(angle) * 0.5,
      radius,
    };
  });

  const { system, recorder } = createHarness(origin);

  let current = actors;
  let worstDisplacement = 0;
  let worstActor = '';
  let allFinite = true;

  for (let step = 0; step < 20; step += 1) {
    const before = new Map<string, { x: number; z: number }>();
    for (const actor of current) before.set(actor.id, { x: actor.x, z: actor.z });

    tick(system, current);

    for (const [id, pos] of recorder.positions) {
      if (!Number.isFinite(pos.x) || !Number.isFinite(pos.z)) {
        allFinite = false;
        continue;
      }
      const previous = before.get(id);
      if (!previous) continue;
      const dx = pos.x - previous.x;
      const dz = pos.z - previous.z;
      const displacement = Math.sqrt(dx * dx + dz * dz);
      if (displacement > worstDisplacement) {
        worstDisplacement = displacement;
        worstActor = id;
      }
    }

    current = current.map((actor) => {
      const applied = recorder.positions.get(actor.id);
      return {
        id: actor.id,
        x: applied ? applied.x : actor.x,
        y: 0,
        z: applied ? applied.z : actor.z,
        radius,
      };
    });
  }
  system.dispose();

  // The clamp is `scale = maxStep / |step|` then a multiply, so the result can
  // land a float ULP above the budget. 1e-6 m is far tighter than that noise and
  // far looser than any real violation.
  const epsilon = 1e-6;
  const limit = FRONTIER_CROWD.maxSeparationMeters;

  checks.push({
    name: 'D1 per-tick displacement never exceeds the separation budget',
    passed: worstDisplacement <= limit + epsilon,
    detail: `worst=${worstDisplacement.toFixed(9)} m (${worstActor}) vs limit=${limit} m`,
  });

  checks.push({
    name: 'D2 the clamp is actually engaged (worst case is non-trivial)',
    passed: worstDisplacement > limit * 0.5,
    detail:
      `worst=${worstDisplacement.toFixed(9)} m — if this were ~0 the test would be ` +
      'proving nothing, since an unconstrained solver on 100 overlapping ' +
      'bodies must exceed the budget',
  });

  checks.push({
    name: 'D3 no NaN across 20 ticks of 100 mutually overlapping bodies',
    passed: allFinite,
    detail: `allFinite=${allFinite}`,
  });

  return checks;
}

// ─────────────────────────────────────────────────────────────────────────────
// Test E — zero-allocation tick
// ─────────────────────────────────────────────────────────────────────────────

function testZeroAllocation(): Check[] {
  const checks: Check[] = [];
  const origin = { x: 0, y: 0, z: 0 };
  const { system } = createHarness(origin);

  const before = system.getBufferFingerprint();

  // Actor count ramps up to the high-water mark and back down, so the
  // recycled id array is forced to grow once and must not grow again.
  let actors = Array.from({ length: 8 }, (_, index) => ({
    id: `alloc_${index}`,
    x: (index % 4) * 0.3,
    y: 0,
    z: Math.floor(index / 4) * 0.3,
    radius: 0.5,
  }));

  for (let step = 0; step < 1000; step += 1) {
    tick(system, actors);
    if (step === 200) {
      actors = Array.from({ length: 40 }, (_, index) => ({
        id: `alloc_${index}`,
        x: (index % 8) * 0.3,
        y: 0,
        z: Math.floor(index / 8) * 0.3,
        radius: 0.5,
      }));
    }
  }

  const after = system.getBufferFingerprint();
  const audit = system.auditBroadphaseChains();
  system.dispose();

  const keys: Array<keyof typeof before> = [
    'posX', 'posY', 'posZ', 'radii',
    'outX', 'outY', 'outZ',
    'cellHeads', 'cellNext',
  ];
  const reallocated = keys.filter((key) => before[key] !== after[key]);

  checks.push({
    name: 'E1 no backing buffer was reallocated across 1000 ticks',
    passed: reallocated.length === 0,
    detail:
      reallocated.length === 0
        ? `all ${keys.length} buffers identical by reference (${before.totalBytes} B)`
        : `reallocated: ${reallocated.join(', ')}`,
  });

  checks.push({
    name: 'E2 buffer byte total is unchanged',
    passed: before.totalBytes === after.totalBytes,
    detail: `${before.totalBytes} B -> ${after.totalBytes} B`,
  });

  checks.push({
    name: 'E3 grid still acyclic after 1000 ticks',
    passed: !audit.cycleDetected && audit.terminatedAtSentinel,
    detail: `cycleDetected=${audit.cycleDetected}, terminatedAtSentinel=${audit.terminatedAtSentinel}`,
  });

  return checks;
}

// ─────────────────────────────────────────────────────────────────────────────
// Test F — flocking (cohesion + alignment)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `tick` with headings staged. The flocking forces read the
 * per-actor heading, so this variant passes it; everything else
 * is the same documented call order.
 */
function tickWithHeadings(
  system: FrontierCrowdSystem,
  actors: ReadonlyArray<{
    id: string;
    x: number;
    y: number;
    z: number;
    radius: number;
    headingX: number;
    headingZ: number;
  }>,
): void {
  system.beginFrame();
  for (const actor of actors) {
    system.pushActor({
      entityId: actor.id,
      x: actor.x,
      y: actor.y,
      z: actor.z,
      radius: actor.radius,
      headingX: actor.headingX,
      headingZ: actor.headingZ,
    });
  }
  system.update();
  system.apply();
}

function testFlockingForces(): Check[] {
  const checks: Check[] = [];
  const origin = { x: 0, y: 0, z: 0 };
  // 0.3 m radii put the contact band at ((0.3 + 0.3) × 0.9)² ≈
  // 0.29 m², so every pair below is outside CONTACT and inside
  // or outside FLOCKING purely by distance — the two forces are
  // isolated by construction.
  const radius = 0.3;

  // F1 — cohesion. Two actors 1.8 m apart: inside the 2 m
  // perception radius, outside the contact band, with identical
  // headings so alignment is exactly zero. Any movement is pure
  // cohesion toward the midpoint.
  {
    const { system, recorder } = createHarness(origin);
    tickWithHeadings(system, [
      { id: 'cohesion_left', x: -0.9, y: 0, z: 0, radius, headingX: 1, headingZ: 0 },
      { id: 'cohesion_right', x: 0.9, y: 0, z: 0, radius, headingX: 1, headingZ: 0 },
    ]);
    const left = recorder.positions.get('cohesion_left');
    const right = recorder.positions.get('cohesion_right');
    checks.push({
      name: 'F1 cohesion moves non-touching actors toward their midpoint',
      passed:
        left !== undefined &&
        right !== undefined &&
        left.x > -0.9 &&
        right.x < 0.9 &&
        left.z === 0 &&
        right.z === 0,
      detail: `left.x=${left ? left.x.toFixed(6) : 'none'} right.x=${right ? right.x.toFixed(6) : 'none'}`,
    });
    system.dispose();
  }

  // F2 — alignment. 'a' heads +x between two neighbours that head
  // -x. The neighbours' centroid is exactly 'a's own position, so
  // cohesion is zero and the movement is pure alignment: 'a' must
  // turn around.
  {
    const { system, recorder } = createHarness(origin);
    tickWithHeadings(system, [
      { id: 'align_a', x: 0, y: 0, z: 0, radius, headingX: 1, headingZ: 0 },
      { id: 'align_b', x: -1, y: 0, z: 0, radius, headingX: -1, headingZ: 0 },
      { id: 'align_c', x: 1, y: 0, z: 0, radius, headingX: -1, headingZ: 0 },
    ]);
    const a = recorder.positions.get('align_a');
    checks.push({
      name: 'F2 alignment turns an actor toward the average neighbour heading',
      passed: a !== undefined && a.x < 0 && a.z === 0,
      detail: `a.x=${a ? a.x.toFixed(6) : 'none'}`,
    });
    system.dispose();
  }

  // F3 — perception radius. 2.5 m apart is beyond
  // `flockRadiusMeters` (capped at one cell so the 3×3 walk
  // cannot miss a pair inside it) and far outside the contact
  // band: neither force has a neighbour, so nothing is written.
  {
    const { system, recorder } = createHarness(origin);
    tickWithHeadings(system, [
      { id: 'perc_near', x: -1.25, y: 0, z: 0, radius, headingX: 1, headingZ: 0 },
      { id: 'perc_far', x: 1.25, y: 0, z: 0, radius, headingX: 1, headingZ: 0 },
    ]);
    checks.push({
      name: 'F3 a pair outside the perception radius is untouched',
      passed: !recorder.positions.has('perc_near') && !recorder.positions.has('perc_far'),
      detail: `wrote ids: ${JSON.stringify([...recorder.positions.keys()])}`,
    });
    system.dispose();
  }

  // F4 — the clamp. A coincident stack with divergent headings:
  // separation pushes and alignment pulls act on the SAME sum,
  // and the hard per-tick clamp must still bound the result.
  {
    const { system, recorder } = createHarness(origin);
    const count = 6;
    const actors = Array.from({ length: count }, (_, index) => {
      const angle = (index / count) * Math.PI * 2;
      return {
        id: `flock_stack_${index}`,
        x: 0,
        y: 0,
        z: 0,
        radius,
        headingX: Math.cos(angle),
        headingZ: Math.sin(angle),
      };
    });
    tickWithHeadings(system, actors);

    let worst = 0;
    let allFinite = true;
    for (const pos of recorder.positions.values()) {
      if (!Number.isFinite(pos.x) || !Number.isFinite(pos.z)) {
        allFinite = false;
        continue;
      }
      const displacement = Math.sqrt(pos.x * pos.x + pos.z * pos.z);
      if (displacement > worst) worst = displacement;
    }
    const limit = FRONTIER_CROWD.maxSeparationMeters;
    checks.push({
      name: 'F4 combined separation and flocking step stays clamped',
      passed:
        allFinite &&
        recorder.positions.size === count &&
        worst <= limit + 1e-6,
      detail: `worst=${worst.toFixed(9)} m vs limit=${limit} m, emitted=${recorder.positions.size}/${count}`,
    });
    system.dispose();
  }

  return checks;
}

// ─────────────────────────────────────────────────────────────────────────────
// Runner
// ─────────────────────────────────────────────────────────────────────────────

const TESTS: ReadonlyArray<{ label: string; run: () => Check[] }> = [
  { label: 'A · Coincident pairs & NaN resistance', run: testCoincidentNaNResistance },
  { label: 'B · Broadphase chain integrity', run: testBroadphaseChainIntegrity },
  { label: 'C · Out-of-bounds drop invariant', run: testOutOfBoundsDrop },
  { label: 'D · Per-tick separation clamp', run: testStepClamp },
  { label: 'E · Zero-allocation tick', run: testZeroAllocation },
  { label: 'F · Flocking (cohesion + alignment)', run: testFlockingForces },
];

/**
 * Runs every invariant and prints a structured report.
 *
 * Never throws: a thrown test would abort the remaining tests and leave the
 * operator with a partial picture. Failures are reported as FAIL lines and
 * reflected in the returned result and the exit line.
 */
export function runFrontierCrowdBrowserSuite(): FrontierCrowdSuiteResult {
  const startedAt =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();

  const checks: Check[] = [];
  console.groupCollapsed('%c[CROWD_SUITE] FrontierCrowdSystem invariant suite', 'color:#4fc3f7;font-weight:bold');

  for (const test of TESTS) {
    console.group(`%c${test.label}`, 'color:#90a4ae');
    let produced: Check[];
    try {
      produced = test.run();
    } catch (error) {
      // A thrown test is itself the finding. Record it and keep going, so one
      // broken invariant does not hide the state of the other five.
      produced = [
        {
          name: `${test.label} threw`,
          passed: false,
          detail: error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error),
        },
      ];
    }
    for (const check of produced) {
      checks.push(check);
      const tag = check.passed ? '%cPASS' : '%cFAIL';
      const color = check.passed ? 'color:#66bb6a' : 'color:#ef5350';
      // eslint-disable-next-line no-console
      console.log(`${tag} ${check.name}`, `${color} — ${check.detail}`);
      if (!check.passed) console.assert(false, `[CROWD_SUITE] ${check.name}: ${check.detail}`);
    }
    console.groupEnd();
  }

  const passed = checks.every((check) => check.passed);
  const failed = checks.filter((check) => !check.passed);
  const durationMs =
    (typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now()) - startedAt;

  console.groupEnd();

  if (passed) {
    console.log(
      '%c[CROWD_SUITE: PASS] All invariants verified deterministically.',
      'color:#66bb6a;font-weight:bold',
      `${checks.length} checks in ${durationMs.toFixed(1)} ms`,
    );
  } else {
    console.log(
      '%c[CROWD_SUITE: FAIL] %d of %d invariants failed.',
      'color:#ef5350;font-weight:bold',
      failed.length,
      checks.length,
    );
    for (const check of failed) console.error(`  ✗ ${check.name} — ${check.detail}`);
  }

  return { passed, checks, durationMs };
}
