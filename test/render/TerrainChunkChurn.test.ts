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

// File: test/render/TerrainChunkChurn.test.ts
//
// THE TEST THE POOL'S OWN SELFTEST CANNOT BE
// --------------------------------------------
// `TerrainChunkPool.selftest.ts` acquires and releases slots on a FIXED set of
// keys. That proves the pool is correct. It cannot prove a streaming SYSTEM is,
// because the interesting failures only appear when the observer CROSSES A SECTOR
// BOUNDARY and the resident set has to follow it.
//
// Every one of the ways a streaming system dies looks like this: the resident set
// stops following the observer, or slots leak while it follows, or the buffers get
// reallocated per chunk instead of reused. None of those is visible from inside
// one sector.
//
// This drives the REAL pool, store, policy and scheduler together. The only stub
// is the mesh factory, because the store's whole point is that it never constructs
// a three.js object itself — so a stub here is not a workaround, it is the
// contract.
//
// The two bugs this would have caught are documented in
// `TerrainChunkRender.test.ts`: the fixed high-tier index range, and the
// duplicated vertex stride.
//
// ONE TRAP THAT COST TWO OF THESE CASES, RECORDED SO IT IS NOT PAID AGAIN
// -----------------------------------------------------------------------
// `scheduler.plan` is the LAST frame's plan, and a converged plan is empty BY
// DESIGN — that is the no-churn requirement this file also pins. Two cases read it
// after `settle()` and asserted that the plan still wanted a chunk, which is a churn
// report dressed as a residency check; against correct code they failed with an
// empty array.
//
// The rule: **ask what the plan wanted across the whole settle window, and only
// assert that on a cold pass.** A warm address is usually already resident at the
// right detail — sector (1,0,0) is HIGH detail while the observer still stands in
// sector 0, because its nearest corner is 0 m from either — and then the correct
// answer is silence. Asserting anything about a warm plan is asserting churn.

import { describe, expect, it } from 'vitest';
import { TerrainChunkPool } from '@engine/2-systems/render/world/terrain/TerrainChunkPool';
import { TerrainChunkStore, type ChunkMeshHandle } from '@engine/2-systems/render/world/terrain/TerrainChunkStore';
import { TerrainChunkScheduler } from '@engine/2-systems/render/world/terrain/TerrainChunkScheduler';
import {
  DEFAULT_LOD_RINGS,
  TerrainResidencyPolicy,
} from '@engine/2-systems/render/world/terrain/TerrainResidencyPolicy';
import { SECTOR_SIZE_METRES, packSector } from '@engine/1-kernel/core/world/precision/SectorCoordinate';
import type { RenderOriginShift } from '@engine/2-systems/render/world/RenderOriginShift';

const CAPACITY = 64;

/** Counts visibility changes so a detached chunk is distinguishable from a live one. */
function makeStubFactory(): {
  createMesh: (handle: never, lod: number) => ChunkMeshHandle;
  disposed: () => number;
} {
  let disposedCount = 0;
  return {
    disposed: () => disposedCount,
    createMesh: (): ChunkMeshHandle => {
      let visible = false;
      return {
        dispose: () => {
          disposedCount += 1;
          visible = false;
        },
        setVisible: (next: boolean) => {
          visible = next;
        },
        isVisible: () => visible,
      };
    },
  };
}

interface Harness {
  pool: TerrainChunkPool;
  store: TerrainChunkStore;
  scheduler: TerrainChunkScheduler;
  moveTo(sectorX: number, sectorZ: number): void;
  residentKeys(): number[];
  dispose(): void;
}

/**
 * A live streaming system with a fixed identity origin.
 *
 * Identity rather than a real origin deliberately: this test is about the
 * OBSERVER crossing sectors, and a moving origin would move the sector boundary
 * under the observer too. The origin arithmetic is covered separately, by
 * `TerrainChunkRender.test.ts`.
 */
function buildHarness(capacity = CAPACITY, maxAttached = capacity): Harness {
  const pool = new TerrainChunkPool({ capacity });
  const factory = makeStubFactory();
  const store = new TerrainChunkStore({
    pool,
    // Typed as never: the store's factory signature takes the handle, and the
    // stub does not use it. Without the cast this fails to satisfy the parameter.
    createMesh: factory.createMesh as unknown as (handle: never, lod: number) => ChunkMeshHandle,
    maxAttached,
  });
  const policy = new TerrainResidencyPolicy({
    rings: DEFAULT_LOD_RINGS,
    evictHysteresisFactor: 0.25,
    requestBudget: 0,
  });

  const observer = { x: 0, z: 0 };
  let revision = 0;

  const scheduler = new TerrainChunkScheduler({
    store,
    policy,
    originShift: {
      getOriginX: () => 0,
      getOriginY: () => 0,
      getOriginZ: () => 0,
      get revision(): number {
        return revision;
      },
      get rebaseCount(): number {
        return 0;
      },
    } as unknown as RenderOriginShift,
    getObserver: () => observer,
    applyOrigin: () => {},
    sectorRadiusOverride: 0,
  });

  return {
    pool,
    store,
    scheduler,
    moveTo: (sectorX: number, sectorZ: number) => {
      observer.x = sectorX * SECTOR_SIZE_METRES + SECTOR_SIZE_METRES / 2;
      observer.z = sectorZ * SECTOR_SIZE_METRES + SECTOR_SIZE_METRES / 2;
      revision += 1;
    },
    residentKeys: () => store.residentKeys(),
    dispose: () => {
      scheduler.dispose();
      store.dispose();
      pool.dispose();
    },
  };
}

/**
 * Run frames to convergence and report every key the plan asked for along the way.
 *
 * THE RETURN VALUE IS THE POINT, and getting it wrong is what made two of these
 * cases fail against a correct implementation. `scheduler.plan` is the LAST frame's
 * plan, and a converged plan is **empty by design** — that is the no-churn
 * requirement, and the case below pins it explicitly. So asserting on
 * `plan.requests` after settling says "this system still wants to load a chunk it
 * already holds", which is a churn bug report wearing the clothes of a residency
 * check.
 *
 * "Did the system ever ask for it" is the union over the window, and it is the
 * honest half of the pair the assertions want: the POLICY asked, and the STORE
 * attached. A failure then names which of the two stopped.
 */
function settle(harness: Harness, frames = 8): number[] {
  const asked = new Set<number>();
  for (let frame = 0; frame < frames; frame += 1) {
    harness.scheduler.update();
    const plan = harness.scheduler.plan;
    if (plan === null) continue;
    for (const decision of plan.requests) {
      if (decision !== undefined) asked.add(decision.key);
    }
  }
  return Array.from(asked);
}

describe('terrain streaming across sector boundaries', () => {
  it('makes the observer\'s own sector resident', () => {
    const harness = buildHarness();
    harness.moveTo(0, 0);
    settle(harness);
    const keys = harness.residentKeys();
    expect(keys.length).toBeGreaterThan(0);
    expect(keys).toContain(packSector({ sx: 0, sy: 0, sz: 0 }));
    harness.dispose();
  });

  it('follows the observer to a new sector and releases the old one', () => {
    // This is the test that found a real bug in `TerrainResidencyPolicy.plan()`:
    // it compared the observer's position in METRES against a candidate's SECTOR
    // INDEX, because `SectorRequest.sectorX` is a grid coordinate and
    // `nearestCornerDistanceSquared` subtracts `CHUNK_RADIUS_METRES`. At the
    // origin the two agree closely enough to pass, so every self-test case near
    // spawn was green. Walk one sector and the distance becomes nonsense.
    //
    // Asserted in two halves, policy first. "The resident set is empty" is a
    // symptom with two very different causes — the policy decided not to ask, or
    // it asked and the store failed to attach — and this way the failure names
    // which one.
    const harness = buildHarness();
    harness.moveTo(0, 0);
    settle(harness);
    expect(harness.residentKeys()).toContain(packSector({ sx: 0, sy: 0, sz: 0 }));

    // Four sectors east — well outside the load horizon, so the origin sector
    // must be gone, not merely demoted.
    //
    // `asked` is the union over the settle window, not the last plan: by the last
    // frame the new sector is already resident and correctly NOT re-requested.
    harness.moveTo(4, 0);
    const asked = settle(harness);

    const here = packSector({ sx: 4, sy: 0, sz: 0 });
    const there = packSector({ sx: 0, sy: 0, sz: 0 });
    expect(asked).toContain(here);

    const resident = harness.residentKeys();
    expect(resident).toContain(here);
    expect(resident).not.toContain(there);
    harness.dispose();
  });

  it('keeps the observer\'s own sector resident at EVERY distance, not just the origin', () => {
    // The shape of the bug above, as its own regression: the distance the policy
    // computes must stay small when the observer stands INSIDE a sector, however
    // far from the world origin that sector is. A metres-vs-sectors mix passes
    // this at (0,0) and fails it at every other address.
    //
    // A FRESH HARNESS PER ADDRESS, and that is load-bearing rather than tidy. With
    // one harness walked from address to address, the second address is usually
    // already resident at the right detail from the first — sector (1,0,0) is
    // HIGH-detail while the observer still stands in sector 0, because its nearest
    // corner is 0 m away either way — and the correct behaviour then is to request
    // NOTHING, which is the no-churn rule the next case pins. Asserting "the plan
    // asked for the observer's own sector" on a warm harness therefore asserts the
    // opposite of what it looks like it asserts, and it fails against correct code.
    //
    // A cold pass is the only state in which that statement is about the policy.
    for (const [sectorX, sectorZ] of [[0, 0], [1, 0], [4, 0], [0, 4], [-3, 7], [40, -25]] as const) {
      const harness = buildHarness();
      harness.moveTo(sectorX, sectorZ);
      const asked = settle(harness);
      const key = packSector({ sx: sectorX, sy: 0, sz: sectorZ });
      expect(asked, `sector (${String(sectorX)}, ${String(sectorZ)}) was never requested`).toContain(key);
      expect(harness.residentKeys(), `sector (${String(sectorX)}, ${String(sectorZ)}) is not resident`).toContain(key);
      harness.dispose();
    }
  });

  it('reaches a steady state and then stops churning', () => {
    // The single most wasteful streaming bug: a plan that keeps re-requesting
    // what is already resident. It is invisible frame to frame and ruinous over a
    // long session, and it is exactly what a real scheduler gets wrong when its
    // "is this chunk already right" check compares the wrong thing.
    const harness = buildHarness();
    harness.moveTo(0, 0);
    settle(harness, 8);

    let attachedOverFiveFrames = 0;
    for (let frame = 0; frame < 5; frame += 1) {
      harness.scheduler.update();
      attachedOverFiveFrames += harness.scheduler.readStats().attachedThisFrame;
    }
    expect(attachedOverFiveFrames).toBe(0);
    harness.dispose();
  });

  it('does not leak slots while the observer walks away and comes back', () => {
    const harness = buildHarness();
    harness.moveTo(0, 0);
    settle(harness, 8);
    const residentAtRest = harness.pool.inUse;

    // Out and back, crossing a boundary each way. Every step is a full
    // attach/detach cycle, so a leak of even one slot per crossing shows up as a
    // resident set that does not come back to where it started.
    harness.moveTo(6, 6);
    settle(harness);
    harness.moveTo(0, 0);
    settle(harness, 8);

    expect(harness.pool.inUse).toBe(residentAtRest);
    expect(harness.pool.readStats().exhausted).toBe(0);
    harness.dispose();
  });

  it('reuses buffers across a walk instead of reallocating them', () => {
    // The pool's zero-allocation claim, checked the only way it can be: by
    // comparing object identity of the shared arrays before and after the churn.
    const harness = buildHarness();
    harness.moveTo(0, 0);
    settle(harness, 8);

    const before = harness.store.snapshot().map((record) => harness.pool.verticesFor(record.slot).array);
    expect(before.length).toBeGreaterThan(0);

    harness.moveTo(5, 0);
    settle(harness);
    harness.moveTo(0, 0);
    settle(harness, 8);

    const after = harness.store.snapshot().map((record) => harness.pool.verticesFor(record.slot).array);
    // Every buffer in use afterwards was already in use before: the set is drawn
    // from the same pool, so a new array appearing would mean a new allocation.
    for (const array of after) expect(before).toContain(array);
    harness.dispose();
  });

  it('refuses rather than exceeding its capacity, and does not throw', () => {
    // A pool smaller than the candidate grid. Refusal is the correct outcome; the
    // thing being pinned is that it is COUNTED and survivable rather than fatal,
    // because a streaming system that throws on a busy frame dies exactly when the
    // player is moving fastest.
    const harness = buildHarness(8, 8);
    let threw = false;
    try {
      harness.moveTo(0, 0);
      settle(harness, 12);
      harness.moveTo(3, 3);
      settle(harness, 12);
    } catch {
      threw = true;
    }
    expect(threw).toBe(false);
    // Shedding is counted on the STORE, not the pool: the store is what refuses
    // when `maxAttached` is reached, and the pool only refuses when it is
    // exhausted. Conflating the two would hide which limit actually bit.
    expect(harness.store.readStats().shedForCapacity).toBeGreaterThan(0);
    expect(harness.pool.inUse).toBeLessThanOrEqual(8);
    harness.dispose();
  });

  it('disposes cleanly and refuses further work', () => {
    const harness = buildHarness();
    harness.moveTo(0, 0);
    settle(harness);
    harness.dispose();
    expect(harness.scheduler.isDisposed).toBe(true);
    expect(harness.store.isDisposed).toBe(true);
    expect(harness.pool.isDisposed).toBe(true);
    // Idempotent: a teardown that runs twice must not throw on the second pass.
    expect(() => harness.dispose()).not.toThrow();
  });
});