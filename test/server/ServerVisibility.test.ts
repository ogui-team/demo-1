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

/**
 * Point 17 of `docs/SCALE_AUDIT_30_POINTS.md` — server-side line of sight.
 *
 * The invariant under test is the one the audit said was missing: a player
 * behind a wall must not be replicated to the player looking at them. Everything
 * else here exists so that fix cannot be shipped in a form that trades a
 * wallhack for a strobe.
 *
 * Each case below is written to FAIL if its guarantee is removed. The two worth
 * naming: `keeps a just-hidden player replicated for the grace window` fails if
 * the latch is dropped, and `does not resurrect a target that was never seen`
 * fails if the latch defaults to "reveal" — which is the mistake that turns a
 * filter into a no-op.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_TARGET_PADDING_METRES,
  VisibilityMemory,
  VisibilityProbe,
  type OcclusionRaycaster,
  type Vec3Like,
} from '../../server/src/snapshot/ServerVisibility';

// ── Test doubles ─────────────────────────────────────────────────────────────

/**
 * A single wall slab standing on the X axis at `wallX`, tall enough to block a
 * chest-height ray and thin enough that the two players are clearly on either
 * side of it.
 */
const WALL_HALF_THICKNESS = 0.5;
const WALL_HEIGHT = 4;

interface RaycastCall {
  origin: Vec3Like;
  direction: Vec3Like;
  maxDistance: number;
}

/**
 * Records what it was asked, so a test can assert the ray is NORMALISED — a
 * direction of length 2 would halve every `t` and quietly make `maxDistance`
 * mean twice what the caller intended.
 */
class RecordingRaycaster implements OcclusionRaycaster {
  readonly calls: RaycastCall[] = [];
  wallX: number | null = 0;
  enabled = true;

  constructor() {
    // The probe reuses one scratch object for both arguments. Copy on the way in
    // or every recorded call is the same two objects with their final values.
    this.calls = [];
  }

  raycast(origin: Vec3Like, direction: Vec3Like, maxDistance: number) {
    this.calls.push({
      origin: { ...origin },
      direction: { ...direction },
      maxDistance,
    });
    if (!this.enabled || this.wallX === null) return null;
    const originY = origin.y;
    const dirX = direction.x;
    if (originY > WALL_HEIGHT) return null;
    if (Math.abs(dirX) < 1e-9) return null;
    const t = (this.wallX - origin.x) / dirX;
    if (t <= 0 || t >= maxDistance) return null;
    return { colliderId: 'wall', distance: t };
  }
}

const VIEWER: Vec3Like = { x: -20, y: 0, z: 0 };
const BEHIND_WALL: Vec3Like = { x: 20, y: 0, z: 0 };
const SAME_SIDE: Vec3Like = { x: -60, y: 0, z: 0 };

// ── The probe ────────────────────────────────────────────────────────────────

describe('VisibilityProbe', () => {
  let raycaster: RecordingRaycaster;

  beforeEach(() => {
    raycaster = new RecordingRaycaster();
  });

  it('reports no line of sight across a wall', () => {
    const probe = new VisibilityProbe({ raycaster });
    expect(probe.hasLineOfSight(VIEWER, BEHIND_WALL)).toBe(false);
  });

  it('reports line of sight when nothing is between', () => {
    const probe = new VisibilityProbe({ raycaster, minOccludedDistance: 0 });
    expect(probe.hasLineOfSight(VIEWER, SAME_SIDE)).toBe(true);
  });

  it('normalises the ray direction, so maxDistance means metres', () => {
    const probe = new VisibilityProbe({ raycaster });
    probe.hasLineOfSight(VIEWER, BEHIND_WALL);
    const call = raycaster.calls[0];
    const length = Math.hypot(call.direction.x, call.direction.y, call.direction.z);
    expect(length).toBeCloseTo(1, 6);
  });

  it('stops the ray short of the target, so a target in a doorway is not self-occluding', () => {
    const probe = new VisibilityProbe({ raycaster });
    probe.hasLineOfSight(VIEWER, BEHIND_WALL);
    const fullDistance = Math.hypot(
      BEHIND_WALL.x - VIEWER.x,
      (BEHIND_WALL.y + 1.2) - (VIEWER.y + 1.6),
      BEHIND_WALL.z - VIEWER.z,
    );
    expect(raycaster.calls[0].maxDistance).toBeCloseTo(
      fullDistance - DEFAULT_TARGET_PADDING_METRES,
      6,
    );
  });

  it('raises the ray to eye height rather than casting from the feet', () => {
    const probe = new VisibilityProbe({ raycaster });
    probe.hasLineOfSight(VIEWER, BEHIND_WALL);
    expect(raycaster.calls[0].origin.y).toBeCloseTo(1.6, 6);
  });

  it('treats two entities inside each other\'s personal space as visible', () => {
    const probe = new VisibilityProbe({ raycaster });
    expect(probe.hasLineOfSight(VIEWER, { x: VIEWER.x + 1, y: 0, z: 0 })).toBe(true);
  });

  it('is clear, not wrong, on a map whose collision layout is empty', () => {
    const empty = new RecordingRaycaster();
    empty.wallX = null;
    const probe = new VisibilityProbe({ raycaster: empty });
    expect(probe.hasLineOfSight(VIEWER, BEHIND_WALL)).toBe(true);
  });

  it('counts what it decided, so /status can distinguish flat ground from a broken layout', () => {
    const probe = new VisibilityProbe({ raycaster });
    probe.hasLineOfSight(VIEWER, BEHIND_WALL);
    probe.hasLineOfSight(VIEWER, SAME_SIDE);
    probe.hasLineOfSight(VIEWER, { x: VIEWER.x + 1, y: 0, z: 0 });
    const diagnostics = probe.getDiagnostics();
    expect(diagnostics.probes).toBe(3);
    expect(diagnostics.blocked).toBe(1);
    expect(diagnostics.clear).toBe(2);
    expect(diagnostics.skippedTooClose).toBe(1);
  });
});

// ── The latch ────────────────────────────────────────────────────────────────

describe('VisibilityMemory', () => {
  let memory: VisibilityMemory;

  beforeEach(() => {
    memory = new VisibilityMemory(1500);
  });

  it('reveals a target that is currently visible', () => {
    expect(memory.isRevealed('a', 'b', true, 1000)).toBe(true);
  });

  it('denies a target that has never been seen', () => {
    // The failure mode this guards: a latch that defaults to revealed is not a
    // filter, it is the absence of one.
    expect(memory.isRevealed('a', 'b', false, 1000)).toBe(false);
  });

  it('keeps a just-hidden target replicated for the grace window', () => {
    memory.isRevealed('a', 'b', true, 1000);
    expect(memory.isRevealed('a', 'b', false, 2000)).toBe(true);
    expect(memory.isRevealed('a', 'b', false, 2400)).toBe(true);
  });

  it('stops replicating once the grace window has expired', () => {
    memory.isRevealed('a', 'b', true, 1000);
    expect(memory.isRevealed('a', 'b', false, 1000 + 1500)).toBe(false);
  });

  it('refreshes the window while the target is visible again', () => {
    memory.isRevealed('a', 'b', true, 1000);
    memory.isRevealed('a', 'b', false, 2000);
    // Visible again at 2000 — the window must restart from here, not from 1000.
    memory.isRevealed('a', 'b', true, 2000);
    expect(memory.isRevealed('a', 'b', false, 3000)).toBe(true);
    expect(memory.isRevealed('a', 'b', false, 3600)).toBe(false);
  });

  it('keeps two viewers\' memories apart', () => {
    memory.isRevealed('a', 'b', true, 1000);
    // Viewer `c` has never seen `b`, and must not inherit viewer `a`'s memory.
    expect(memory.isRevealed('c', 'b', false, 1100)).toBe(false);
  });

  it('does not let one target\'s grace cover a different target', () => {
    memory.isRevealed('a', 'b', true, 1000);
    expect(memory.isRevealed('a', 'c', false, 1100)).toBe(false);
  });

  it('drops expired entries instead of holding them until disconnect', () => {
    memory.isRevealed('a', 'b', true, 1000);
    memory.isRevealed('a', 'b', false, 2600);
    expect(memory.getDiagnostics().trackedPairs).toBe(0);
  });

  it('forgets everything a departing viewer was remembering', () => {
    memory.isRevealed('a', 'b', true, 1000);
    memory.forgetViewer('a');
    expect(memory.getDiagnostics().trackedPairs).toBe(0);
    // And a player id reused by the next session starts from nothing.
    expect(memory.isRevealed('a', 'b', false, 1100)).toBe(false);
  });

  it('reports what the latch cost, so grace grants are visible rather than inferred', () => {
    memory.isRevealed('a', 'b', true, 1000);
    memory.isRevealed('a', 'b', false, 1200);
    memory.isRevealed('a', 'b', false, 5000);
    const diagnostics = memory.getDiagnostics();
    expect(diagnostics.grantedByLineOfSight).toBe(1);
    expect(diagnostics.grantedByGrace).toBe(1);
    expect(diagnostics.denied).toBe(1);
  });
});