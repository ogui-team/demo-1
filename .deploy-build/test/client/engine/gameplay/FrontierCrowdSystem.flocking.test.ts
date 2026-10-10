import { describe, expect, it } from 'vitest';
import { FRONTIER_CROWD } from '@engine/2-systems/gameplay/systems/frontier/FrontierContracts';
import {
  FrontierCrowdActor,
  FrontierCrowdSystem,
} from '@engine/2-systems/gameplay/systems/frontier/FrontierCrowdSystem';

/**
 * Punkt 14 (Boids/Flocking) — cohesion and alignment in the crowd
 * solver.
 *
 * The solver is pure: positions and headings go in through
 * `pushActor`, resolved deltas come out through the `onResolved`
 * port, and every value is deterministic float arithmetic over a
 * fixed grid walk. That makes the whole feature testable without an
 * engine — the same contract the in-browser suite
 * (`client/src/.../__tests__/FrontierCrowdSystemInBrowserTest.ts`)
 * exercises live; these are the CI-run halves.
 *
 * Mutation-checked:
 *   - deleting the flock gate in `solve()` fails the cohesion and
 *     alignment suites (the deltas become 0 — the early-out path);
 *   - folding the flock terms AFTER the relaxation instead of into
 *     the pre-relaxation sum fails the clamp suite (the effective
 *     weights no longer match the contract values);
 *   - dropping the `contacts === 0 && flockNeighbours === 0`
 *     early-out change fails the "outside the perception radius"
 *     suite (a non-contacting pair would still emit a zero delta...
 *     no — it would emit NOTHING, which is what is asserted; the
 *     real mutation it guards is reverting to `contacts === 0`
 *     alone, which zeroes the cohesion delta of the first suite).
 */

function createHarness(origin = { x: 0, y: 0, z: 0 }) {
  const deltas = new Map<string, { x: number; y: number; z: number }>();
  const system = new FrontierCrowdSystem({
    getOrigin: () => origin,
    setPositionWriter: null,
    onResolved: (entityId, deltaX, deltaY, deltaZ) => {
      deltas.set(entityId, { x: deltaX, y: deltaY, z: deltaZ });
    },
  });
  return { system, deltas };
}

/**
 * One frame of the documented call order:
 * `beginFrame()` → N × `pushActor()` → `update()` → `apply()`.
 */
function runFrame(
  system: FrontierCrowdSystem,
  actors: readonly FrontierCrowdActor[],
): void {
  system.beginFrame();
  for (const actor of actors) system.pushActor(actor);
  system.update();
  system.apply();
}

/**
 * A small actor: 0.3 m radius keeps the contact band at
 * ((0.3 + 0.3) × 1.0 × 0.9)² ≈ 0.29 m², so every pair below is
 * outside CONTACT and inside or outside FLOCKING purely by distance —
 * the two forces are isolated by construction, not by luck.
 */
function actor(
  entityId: string,
  x: number,
  z: number,
  headingX = 1,
  headingZ = 0,
): FrontierCrowdActor {
  return { entityId, x, y: 0, z, radius: 0.3, headingX, headingZ };
}

describe('FrontierCrowdSystem — flocking', () => {
  it('cohesion steers two non-touching actors toward their midpoint', () => {
    const { system, deltas } = createHarness();
    // 1.8 m apart: inside the 2 m perception radius, outside the
    // contact band. Equal headings make alignment exactly zero, so
    // the delta is pure cohesion.
    runFrame(system, [actor('left', -0.9, 0), actor('right', 0.9, 0)]);

    const left = deltas.get('left');
    const right = deltas.get('right');
    expect(left).toBeDefined();
    expect(right).toBeDefined();
    expect(left!.x).toBeGreaterThan(0);
    expect(right!.x).toBeLessThan(0);
    // Planar forces only: the solver owns no Y authority, and
    // neither force has a Z component for this layout.
    expect(left!.y).toBe(0);
    expect(left!.z).toBe(0);
    expect(right!.y).toBe(0);
    expect(right!.z).toBe(0);
  });

  it('alignment steers an actor toward the average neighbour heading', () => {
    const { system, deltas } = createHarness();
    // 'a' heads +x; both neighbours head -x. The neighbours'
    // centroid is exactly 'a's own position, so cohesion is zero
    // and the delta is pure alignment: 'a' must turn around.
    runFrame(system, [
      actor('a', 0, 0, 1, 0),
      actor('b', -1, 0, -1, 0),
      actor('c', 1, 0, -1, 0),
    ]);

    const a = deltas.get('a');
    expect(a).toBeDefined();
    expect(a!.x).toBeLessThan(0);
    expect(a!.z).toBe(0);
  });

  it('leaves a pair outside the perception radius untouched', () => {
    const { system, deltas } = createHarness();
    // 2.5 m apart: beyond `flockRadiusMeters` (2.0, capped at one
    // cell so the 3×3 walk cannot miss a pair inside it) and far
    // outside the contact band. Neither force has a neighbour.
    runFrame(system, [actor('near', -1.25, 0), actor('far', 1.25, 0)]);

    expect(deltas.has('near')).toBe(false);
    expect(deltas.has('far')).toBe(false);
  });

  it('keeps an isolated actor at exactly zero', () => {
    const { system, deltas } = createHarness();
    runFrame(system, [actor('solo', 0, 0)]);
    expect(deltas.has('solo')).toBe(false);
  });

  it('clamps the combined separation and flocking step', () => {
    const { system, deltas } = createHarness();
    // A coincident stack with divergent headings: separation pushes
    // (deterministic axis per pair) and alignment pulls act on the
    // SAME sum, and the hard clamp must still bound the result —
    // the dense-ring fling must stay unreachable with flocking on.
    const stack: FrontierCrowdActor[] = [];
    for (let i = 0; i < 6; i += 1) {
      const angle = (i / 6) * Math.PI * 2;
      stack.push(actor(`stack${i}`, 0, 0, Math.cos(angle), Math.sin(angle)));
    }
    runFrame(system, stack);

    // The symmetric heading spread makes every alignment steer
    // non-zero, so every actor emits.
    expect(deltas.size).toBe(stack.length);
    for (const delta of deltas.values()) {
      expect(Number.isFinite(delta.x)).toBe(true);
      expect(Number.isFinite(delta.y)).toBe(true);
      expect(Number.isFinite(delta.z)).toBe(true);
      const magnitude = Math.sqrt(delta.x * delta.x + delta.z * delta.z);
      expect(magnitude).toBeLessThanOrEqual(
        FRONTIER_CROWD.maxSeparationMeters + 1e-6,
      );
    }
  });

  it('is deterministic across two runs of the same input', () => {
    const first = createHarness();
    const second = createHarness();
    const actors = [
      actor('a', 0, 0, 1, 0),
      actor('b', -1, 0, -1, 0),
      actor('c', 1, 0, -1, 0),
      actor('d', 0, 1, 0, 1),
    ];
    runFrame(first.system, actors);
    runFrame(second.system, actors);

    expect(first.deltas.size).toBe(second.deltas.size);
    for (const [id, delta] of first.deltas) {
      const other = second.deltas.get(id);
      expect(other).toBeDefined();
      expect(delta.x).toBe(other!.x);
      expect(delta.y).toBe(other!.y);
      expect(delta.z).toBe(other!.z);
    }
  });

  it('exposes the flocking budgets in the debug state', () => {
    const { system } = createHarness();
    const budgets = (system.getDebugState() as { budgets: Record<string, number> })
      .budgets;
    expect(budgets.cohesionWeight).toBe(FRONTIER_CROWD.cohesionWeight);
    expect(budgets.alignmentWeight).toBe(FRONTIER_CROWD.alignmentWeight);
    expect(budgets.flockRadiusMeters).toBe(FRONTIER_CROWD.flockRadiusMeters);
  });
});
