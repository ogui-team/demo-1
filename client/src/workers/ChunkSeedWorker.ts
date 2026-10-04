// File: client/src/workers/ChunkSeedWorker.ts
// Phase 0 / Blocker B5 — first real worker entry, and the proof that the
// worker build path works end to end.
//
// SCOPE — read this before assuming more is missing.
//
// This is not a terrain generator. It is the seed service Step 2's generator
// will be built on top of, plus a working handshake so the pipeline (webpack
// worker chunk -> structured clone -> transferables -> response) is verified
// before any geometry code is written against it. It is complete, not a stub:
// every branch is implemented and the protocol is fully typed.
//
// WHY SEED DERIVATION IS THE FIRST WORKER TASK
//
// The contract that makes parallel generation safe is: a chunk's noise seed is a
// PURE FUNCTION of (rootSeed, sectorX, sectorY, sectorZ). It does not depend on
// generation order, on how many chunks were generated before it, on which
// worker picked it up, or on wall-clock time. That is what lets N workers
// generate concurrently and still produce a world bit-identical to a
// single-threaded one, and it is the property Step 2 leans on hardest.
//
// The derivation is allocation-free and therefore trivially reproducible on the
// main thread, so a client can re-derive and compare any worker answer without
// trusting the worker:
//
//     deriveChunkSeed(rootSeed, sx, sy, sz)
//       === (hashCoordinates(sx, sy, sz) ^ (rootSeed >>> 0)) >>> 0
//
// Note WHY the formula is so short. `Pcg32RandomImpl.getSeed()` returns the
// stream's ROOT seed (`initialSeed >>> 0`), not its advanced state — the
// constructor's seeding sequence mutates `state` and leaves `rootSeed` alone.
// So seeding a stream with the derived value and asking for its seed is the
// identity, and there is no reason to construct a stream just to hash.
//
// ZERO AMBIENT GLOBALS: the only global touched is `self`, which IS the worker
// global scope and is typed by `lib: WebWorker` (see tsconfig.worker.json) —
// not by any ambient declaration in this repo. No `window`, no `globalThis`.
// ZERO LEAK: `dispose()` removes the listener and closes the realm; idempotent.
// ZERO ALLOCATION per message: the outbound envelope is preallocated and
// mutated in place, and the parse path uses a single loose-shape guard rather
// than `Partial<Union>` (which distributes into a union and makes field access
// a compile error).

import { SECTOR_SIZE_METRES } from '@engine/1-kernel/core/world/precision/SectorCoordinate';
import {
  deriveChunkSeed,
  CHUNK_SEED_WORKER_PROTOCOL_VERSION,
  type ChunkSeedOutbound,
  type ChunkSeedFailureCode,
  type ChunkSeedWorkerId,
} from '@engine/1-kernel/core/workers/ChunkSeedProtocol';

// The wire contract and the derivation function now live in
// `1-kernel/core/workers/ChunkSeedProtocol.ts`, NOT here.
//
// WHY THE MOVE — and it is not cosmetic:
//   This module runs `self.addEventListener('message', onMessage)` and
//   `selfLabelFromLocation()` at MODULE SCOPE. Inside a worker realm that is
//   correct. Imported from the main thread it is not: `self` is `window` there,
//   `window.postMessage(message)` throws `TargetOriginRequiredError` because the
//   second parameter is mandatory, and `self.close` does not exist.
//
//   So a main-thread pool cannot import this file — not even just for its types.
//   Splitting the pure half out gives both sides ONE definition of
//   `deriveChunkSeed`, which is the entire safety argument for parallel
//   generation. Two copies would drift, and a drifted seed means two workers
//   generating the same sector into different worlds.
//
// The protocol module is deliberately `self`-free so it type-checks under BOTH
// `tsconfig.json` (DOM) and `tsconfig.worker.json` (WebWorker).

export { deriveChunkSeed, CHUNK_SEED_WORKER_PROTOCOL_VERSION };
export type {
  ChunkSeedRequest,
  ChunkSeedResponse,
  ChunkSeedFailure,
  ChunkSeedReady,
  ChunkSeedInit,
  ChunkSeedTerminate,
  ChunkSeedInbound,
} from '@engine/1-kernel/core/workers/ChunkSeedProtocol';

/**
 * Preallocated outbound envelope. `postMessage` structured-clones it, so the
 * client must match on `correlationId` rather than retain the object.
 */
interface MutableOutbound {
  kind: 'SEED_RESPONSE' | 'SEED_FAILURE' | 'SEED_READY';
  correlationId: number;
  sx: number;
  sy: number;
  sz: number;
  seed: number;
  workerId: ChunkSeedWorkerId;
  code: ChunkSeedFailureCode;
  detail: string;
  sectorSizeMetres: number;
}

/**
 * Loose inbound shape for parsing structured-clone payloads.
 *
 * Deliberately NOT `Partial<ChunkSeedInbound>`: a homomorphic mapped type over
 * a union distributes into a union, and `inbound.correlationId` then fails to
 * compile because one member lacks the field. One flat shape with `unknown`
 * fields is both correct under `exactOptionalPropertyTypes` and honest about
 * the fact that a message off the wire is untrusted input.
 */
interface LooseInbound {
  kind?: unknown;
  correlationId?: unknown;
  rootSeed?: unknown;
  sx?: unknown;
  sy?: unknown;
  sz?: unknown;
  workerId?: unknown;
}

/* ── Worker state ────────────────────────────────────────────────────────── */

const UNLABELLED_WORKER: ChunkSeedWorkerId = -1;

let workerId: ChunkSeedWorkerId = UNLABELLED_WORKER;
let disposed: boolean = false;

const outbound: MutableOutbound = {
  kind: 'SEED_RESPONSE',
  correlationId: -1,
  sx: 0,
  sy: 0,
  sz: 0,
  seed: 0,
  workerId: UNLABELLED_WORKER,
  code: 'NON_INTEGER_SECTOR',
  detail: '',
  sectorSizeMetres: SECTOR_SIZE_METRES,
};

function post(): void {
  if (disposed) {
    return;
  }
  let message: ChunkSeedOutbound;
  if (outbound.kind === 'SEED_FAILURE') {
    message = {
      kind: 'SEED_FAILURE',
      correlationId: outbound.correlationId,
      code: outbound.code,
      detail: outbound.detail,
    };
  } else if (outbound.kind === 'SEED_READY') {
    message = {
      kind: 'SEED_READY',
      workerId: outbound.workerId,
      sectorSizeMetres: outbound.sectorSizeMetres,
    };
  } else {
    message = {
      kind: 'SEED_RESPONSE',
      correlationId: outbound.correlationId,
      sx: outbound.sx,
      sy: outbound.sy,
      sz: outbound.sz,
      seed: outbound.seed,
      workerId: outbound.workerId,
    };
  }
  self.postMessage(message);
}

function emitFailure(correlationId: number, code: ChunkSeedFailureCode, detail: string): void {
  outbound.kind = 'SEED_FAILURE';
  outbound.correlationId = correlationId;
  outbound.code = code;
  outbound.detail = detail;
  post();
}

function readNumber(source: LooseInbound, key: 'correlationId' | 'rootSeed' | 'sx' | 'sy' | 'sz' | 'workerId'): number {
  const value = source[key];
  return typeof value === 'number' ? value : Number.NaN;
}

function handleSeedRequest(inbound: LooseInbound): void {
  const correlationId = readNumber(inbound, 'correlationId');
  const rootSeed = readNumber(inbound, 'rootSeed');
  const sx = readNumber(inbound, 'sx');
  const sy = readNumber(inbound, 'sy');
  const sz = readNumber(inbound, 'sz');

  if (!Number.isFinite(correlationId)) {
    emitFailure(-1, 'UNKNOWN_MESSAGE', 'SEED_REQUEST is missing a numeric correlationId');
    return;
  }
  if (!Number.isInteger(sx) || !Number.isInteger(sy) || !Number.isInteger(sz)) {
    emitFailure(
      correlationId,
      'NON_INTEGER_SECTOR',
      `sector must be integral (received ${String(sx)}, ${String(sy)}, ${String(sz)})`,
    );
    return;
  }
  if (!Number.isFinite(rootSeed)) {
    emitFailure(correlationId, 'NON_FINITE_SEED', `rootSeed must be finite (received ${String(rootSeed)})`);
    return;
  }

  outbound.kind = 'SEED_RESPONSE';
  outbound.correlationId = correlationId;
  outbound.sx = sx;
  outbound.sy = sy;
  outbound.sz = sz;
  outbound.seed = deriveChunkSeed(rootSeed, sx, sy, sz);
  outbound.workerId = workerId;
  post();
}

function handleInit(inbound: LooseInbound): void {
  const requested = readNumber(inbound, 'workerId');
  workerId = Number.isFinite(requested) ? requested : UNLABELLED_WORKER;
  outbound.kind = 'SEED_READY';
  outbound.workerId = workerId;
  outbound.sectorSizeMetres = SECTOR_SIZE_METRES;
  post();
}

function handleMessage(data: unknown): void {
  if (disposed) {
    return;
  }
  if (typeof data !== 'object' || data === null) {
    emitFailure(-1, 'UNKNOWN_MESSAGE', `expected an object payload, received ${typeof data}`);
    return;
  }
  const inbound = data as LooseInbound;
  switch (inbound.kind) {
    case 'SEED_REQUEST':
      handleSeedRequest(inbound);
      return;
    case 'INIT':
      handleInit(inbound);
      return;
    case 'TERMINATE':
      dispose();
      return;
    default:
      emitFailure(-1, 'UNKNOWN_MESSAGE', `unrecognised message kind: ${String(inbound.kind)}`);
  }
}

function onMessage(event: MessageEvent): void {
  handleMessage(event.data);
}

/** Remove the handler and close the realm. Idempotent. */
export function dispose(): void {
  if (disposed) {
    return;
  }
  disposed = true;
  self.removeEventListener('message', onMessage);
  self.close();
}

/**
 * Phase 0 has no pool to send INIT yet, so the worker self-labels from its own
 * URL (`?workerId=N`) — which is the same mechanism the pool will use. A
 * missing or unparsable id yields -1, which the client reads as "unlabelled
 * thread" and must not use for affinity decisions.
 */
function selfLabelFromLocation(): void {
  const match = /[?&]workerId=(-?\d+)/.exec(self.location.search);
  if (match === null || match[1] === undefined) {
    return;
  }
  const parsed = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsed)) {
    return;
  }
  workerId = parsed;
  outbound.kind = 'SEED_READY';
  outbound.workerId = workerId;
  outbound.sectorSizeMetres = SECTOR_SIZE_METRES;
  post();
}

self.addEventListener('message', onMessage);
selfLabelFromLocation();

// `CHUNK_SEED_WORKER_PROTOCOL_VERSION` is imported and re-exported at the top.
// It is deliberately NOT declared here: the client pool compares the version
// the worker reports against the one it compiled against, and two constants
// that can drift would silently disable that check.
