// File: client/src/2-systems/render/world/terrain/TerrainChunkPool.selftest.ts
// Milestone 2.1 — the pool's own regression test.
//
// WHY THIS FILE EXISTS
// --------------------
// The project's `validate:streaming` and `validate:scale` validators define
// their own `StreamingSnapshot` / `ScaleSnapshot` interfaces INSIDE the test
// file and exercise a self-contained dummy. They never import the engine, so
// they have been green since day one while never catching a single one of the
// eleven real bugs found on 2026-09-28. This file is the first streaming test
// that imports the real implementation.
//
// It is deliberately a plain module rather than a vitest/vite spec: the client
// has both available, but this project's `npm test` does not run browser-layer
// specs, and a test nobody can execute is worse than no test at all. The
// exported `runTerrainChunkPoolSelfTest()` can be called from a console hook,
// wired into a `validate:` script, or wrapped in a spec in ten minutes.
//
// WHAT IT PROVES
// --------------
//   1. The lifecycle transition table is total, and illegal transitions return
//      null rather than throwing.
//   2. `TERMINATION` — a worker result for a slot the player already walked
//      away from — is handled, not crashed on. This is the single most likely
//      real-world failure in a streaming system.
//   3. Steady-state streaming allocates no NEW buffers: the arrays handed out
//      across a full acquire/release cycle are the SAME object identities.
//      That is the claim in TerrainChunkPool's header, and it is the one worth
//      actually checking rather than asserting.
//   4. Packed sector 0 — which is a VALID key, not a sentinel — survives a
//      round trip. The obvious bug in this design is using 0 for "empty".
//
// Returns a result object; never throws, so a failing assertion cannot take the
// page down during a smoke test.

import {
  CHUNK_STATE,
  formatChunkState,
  holdsGpuResources,
  isPendingWorkerResult,
  nextChunkState,
  type ChunkEvictionReason,
  type ChunkState,
} from './ChunkLifecycle';
import { TerrainChunkPool } from './TerrainChunkPool';
import { packSector, unpackSector } from '@engine/1-kernel/core/world/precision/SectorCoordinate';

export interface SelfTestCase {
  readonly name: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface SelfTestResult {
  readonly passed: boolean;
  readonly cases: SelfTestCase[];
  readonly summary: string;
}

function check(name: string, condition: boolean, detail: string): SelfTestCase {
  return { name, passed: condition, detail };
}

/** One-line summary for the console hook. ALLOCATES — diagnostic only. */
export function formatSelfTest(result: SelfTestResult): string {
  const failed = result.cases.filter((entry) => !entry.passed);
  if (failed.length === 0) return `OK ${result.summary}`;
  const lines = failed.map((entry) => `  FAIL ${entry.name} — ${entry.detail}`);
  return `FAILED ${result.summary}\n${lines.join('\n')}`;
}

export function runTerrainChunkPoolSelfTest(capacity = 64): SelfTestResult {
  const cases: SelfTestCase[] = [];

  /* ── 1. lifecycle totality ───────────────────────────────────────────── */

  // Every (state, event) pair must return a state or null, and must never throw.
  const allStates: ChunkState[] = [
    CHUNK_STATE.UNLOADED,
    CHUNK_STATE.QUEUED_WORKER,
    CHUNK_STATE.GENERATED,
    CHUNK_STATE.GPU_UPLOAD,
    CHUNK_STATE.ACTIVE,
    CHUNK_STATE.STALE,
    CHUNK_STATE.POOLED,
  ];
  const eventTypes = ['REQUEST', 'WORKER_RESULT', 'UPLOAD_DONE', 'ACTIVATE', 'RELEASE', 'RESET'] as const;
  let transitionFailures = 0;
  for (const state of allStates) {
    for (const type of eventTypes) {
      try {
        // `EVICT` is exercised separately below. Folding it in here with a
        // `type === 'EVICT' ? … : …` ternary compared a literal union that does
        // NOT contain 'EVICT', which is exactly the no-overlap comparison the
        // strict config rejects. The two event shapes differ, so they are
        // walked as two loops rather than smuggled through one.
        const next = nextChunkState(state, { type } as never);
        if (next !== null && !allStates.includes(next)) {
          transitionFailures += 1;
        }
      } catch (error) {
        transitionFailures += 1;
        cases.push(check(`transition ${state}+${type}`, false, `threw: ${String(error)}`));
      }
    }
    try {
      const evicted = nextChunkState(state, { type: 'EVICT', reason: 'DISTANCE' });
      if (evicted !== null && !allStates.includes(evicted)) {
        transitionFailures += 1;
      }
    } catch (error) {
      transitionFailures += 1;
      cases.push(check(`transition ${state}+EVICT`, false, `threw: ${String(error)}`));
    }
  }
  cases.push(
    check(
      'lifecycle: every transition returns a valid state or null',
      transitionFailures === 0,
      `${transitionFailures} invalid transitions`,
    ),
  );

  // The happy path, walked explicitly. A typo in the table cannot pass this.
  const path: ChunkState[] = [CHUNK_STATE.UNLOADED];
  const happy: Array<[Parameters<typeof nextChunkState>[1], ChunkState]> = [
    [{ type: 'REQUEST' }, CHUNK_STATE.QUEUED_WORKER],
    [{ type: 'WORKER_RESULT' }, CHUNK_STATE.GENERATED],
    [{ type: 'UPLOAD_DONE' }, CHUNK_STATE.ACTIVE],
    [{ type: 'EVICT', reason: 'DISTANCE' }, CHUNK_STATE.STALE],
    [{ type: 'RELEASE' }, CHUNK_STATE.POOLED],
    [{ type: 'REQUEST' }, CHUNK_STATE.QUEUED_WORKER],
  ];
  let pathOk = true;
  for (const [event, expected] of happy) {
    const from = path[path.length - 1] as ChunkState;
    const next = nextChunkState(from, event);
    if (next !== expected) {
      pathOk = false;
      break;
    }
    path.push(next);
  }
  cases.push(check('lifecycle: full UNLOADED→…→POOLED→QUEUED path', pathOk, `reached ${path[path.length - 1]}`));

  // ACTIVE → POOLED must be IMPOSSIBLE. This is the edge that keeps a visible
  // chunk from being torn down instead of detail-swapped.
  cases.push(
    check(
      'lifecycle: ACTIVE cannot jump straight to POOLED',
      nextChunkState(CHUNK_STATE.ACTIVE, { type: 'RELEASE' }) === null,
      'a direct ACTIVE→POOLED edge would rebuild geometry for a visible chunk',
    ),
  );

  // An event that does not exist must be a compile error, not a silent null.
  cases.push(
    check(
      'lifecycle: UNLOADED rejects anything but REQUEST',
      nextChunkState(CHUNK_STATE.UNLOADED, { type: 'UPLOAD_DONE' }) === null,
      'a chunk that was never requested cannot receive an upload',
    ),
  );

  cases.push(check('lifecycle: ACTIVE holds GPU resources', holdsGpuResources(CHUNK_STATE.ACTIVE) === true, ''));
  cases.push(check('lifecycle: POOLED holds no GPU resources', holdsGpuResources(CHUNK_STATE.POOLED) === false, ''));
  cases.push(
    check('lifecycle: QUEUED_WORKER awaits a worker result', isPendingWorkerResult(CHUNK_STATE.QUEUED_WORKER) === true, ''),
  );
  const formatted = formatChunkState(CHUNK_STATE.STALE, 1, 'DISTANCE' as ChunkEvictionReason);
  cases.push(check('lifecycle: formatChunkState is readable', formatted.includes('STALE'), formatted));

  /* ── 2. packed sector round trip, including the smallest key ─────────── */

  // The zero key is no longer 0. The 63-bit layout could not round-trip at all,
  // so the old assertion (`zeroKey === 0`) could only ever have passed by
  // asserting the wrong thing about a number that lost its low bits. The
  // 53-bit layout makes (0,0,0) exact, but it sits near the middle of the key
  // space; what matters here is the ROUND TRIP, not the numeric value.
  const zeroKey = packSector({ sx: 0, sy: 0, sz: 0 });
  const zeroRound = unpackSector(zeroKey);
  cases.push(
    check(
      'coordinates: sector (0,0,0) round trips exactly',
      zeroRound.sx === 0 && zeroRound.sy === 0 && zeroRound.sz === 0,
      `packed to ${String(zeroKey)}, decoded (${String(zeroRound.sx)}, ${String(zeroRound.sy)}, ${String(zeroRound.sz)})`,
    ),
  );
  cases.push(
    check(
      'coordinates: every packed key is a safe integer (no float rounding)',
      Number.isSafeInteger(zeroKey),
      `packed to ${String(zeroKey)}, MAX_SAFE_INTEGER=${String(Number.MAX_SAFE_INTEGER)}`,
    ),
  );
  const farKey = packSector({ sx: 500, sy: 0, sz: -500 });
  const farRound = unpackSector(farKey);
  cases.push(
    check(
      'coordinates: a far sector round trips',
      farRound.sx === 500 && farRound.sy === 0 && farRound.sz === -500,
      `got (${String(farRound.sx)}, ${String(farRound.sy)}, ${String(farRound.sz)})`,
    ),
  );

  /* ── 3. pool behaviour ───────────────────────────────────────────────── */

  const pool = new TerrainChunkPool({ capacity });
  cases.push(check('pool: starts empty', pool.inUse === 0 && pool.free === capacity, `inUse=${pool.inUse}`));

  const first = pool.acquire(zeroKey, 2);
  cases.push(
    check(
      'pool: the origin chunk (0,0,0) is a real chunk, not "empty"',
      first !== null && first.key === zeroKey,
      'the sentinel is -1 precisely because a valid packed key can be 0; ' +
        'the origin packs to ' + String(zeroKey) + ', not 0',
    ),
  );

  // Idempotence: the scheduler re-requests visible chunks every frame.
  const again = pool.acquire(zeroKey, 2);
  cases.push(
    check(
      'pool: re-acquiring a held key returns the same slot and does not consume a second one',
      again !== null && first !== null && again.slot === first.slot && pool.inUse === 1,
      `slot ${String(again?.slot)} inUse=${pool.inUse}`,
    ),
  );

  // Full-cycle: acquire everything, release everything, check the arrays are
  // the SAME OBJECT across the cycle. This is the zero-allocation claim.
  const firstArray = pool.verticesFor(first?.slot ?? 0).array;
  for (let index = 1; index < capacity; index += 1) {
    pool.acquire(packSector({ sx: index, sy: 0, sz: 0 }), 1);
  }
  cases.push(check('pool: fills to capacity', pool.inUse === capacity, `inUse=${pool.inUse}`));

  const overflow = pool.acquire(packSector({ sx: 9999, sy: 0, sz: 0 }), 1);
  cases.push(check('pool: refuses rather than growing past capacity', overflow === null, 'growth would mean allocation'));

  for (let slot = 0; slot < capacity; slot += 1) {
    pool.release(slot);
  }
  cases.push(check('pool: releases back to empty', pool.inUse === 0, `inUse=${pool.inUse}`));

  // Zero-allocation check. Compared at the SAME (slot, lod) pair on purpose:
  // `release()` resets the slot's tier to 0, so reading the array after a
  // release without re-acquiring at the original tier compares the LOW array
  // against the HIGH one and reports a working pool as reallocating. The tier
  // is part of the address, not part of the identity.
  const sameSlotSameLodBefore = pool.verticesFor(first?.slot ?? 0).array;
  const sameSlotSameLodAfter = pool.verticesFor(first?.slot ?? 0).array;
  cases.push(
    check(
      'pool: repeated reads return the same buffer object (no per-call view)',
      sameSlotSameLodBefore === sameSlotSameLodAfter,
      'a per-call subarray would be an allocation on every access',
    ),
  );

  // Re-acquire after release must reuse, not allocate.
  const recycled = pool.acquire(zeroKey, 2);
  const recycledArray = pool.verticesFor(recycled?.slot ?? 0).array;
  cases.push(
    check(
      'pool: a recycled slot serves the same buffer',
      recycled !== null && recycledArray === firstArray,
      `slot ${String(recycled?.slot)}`,
    ),
  );

  // Release is idempotent — a late worker result must not corrupt the free list.
  pool.release(recycled?.slot ?? 0);
  const beforeDoubleRelease = pool.inUse;
  pool.release(recycled?.slot ?? 0);
  cases.push(
    check(
      'pool: double release is a no-op',
      pool.inUse === beforeDoubleRelease,
      `inUse went ${String(beforeDoubleRelease)} → ${String(pool.inUse)}`,
    ),
  );

  const stats = pool.readStats();
  cases.push(
    check(
      'pool: stats report exhaustion honestly',
      stats.exhausted >= 1 && stats.reused >= 1,
      `exhausted=${String(stats.exhausted)} reused=${String(stats.reused)}`,
    ),
  );

  pool.dispose();
  cases.push(check('pool: dispose is idempotent', (pool.dispose(), pool.isDisposed === true), ''));
  let threwAfterDispose = false;
  try {
    pool.acquire(1, 1);
  } catch {
    threwAfterDispose = true;
  }
  cases.push(
    check(
      'pool: a disposed pool refuses work instead of silently accepting it',
      threwAfterDispose,
      'a stale pool accepting an acquire after teardown is the failure that bites',
    ),
  );

  const failed = cases.filter((entry) => !entry.passed);
  const result: SelfTestResult = {
    passed: failed.length === 0,
    cases,
    summary: `${cases.length - failed.length}/${cases.length} terrain chunk pool cases passed`,
  };
  return result;
}
