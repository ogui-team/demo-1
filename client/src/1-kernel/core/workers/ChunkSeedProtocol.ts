/**
 * 1-kernel/core/workers/ChunkSeedProtocol.ts
 *
 * The wire contract for `workers/ChunkSeedWorker.ts`, and the single
 * definition of the derivation both threads must agree on.
 *
 * WHY THIS IS A SEPARATE FILE
 * ---------------------------
 * `ChunkSeedWorker.ts` executes `self.addEventListener('message', ...)` and
 * `selfLabelFromLocation()` at MODULE SCOPE. That is correct inside a worker
 * realm and catastrophic outside one:
 *
 *  - `self` is `window` on the main thread, so `window.postMessage(message)`
 *    throws `TargetOriginRequiredError` — the second parameter is required.
 *  - `self.close()` does not exist on `window`.
 *
 * So the main thread cannot import the worker module to get at its types or
 * its derivation function. Splitting the pure half out means the pool and the
 * worker share one definition instead of two copies that can drift — which is
 * the exact failure the worker chunk is configured to avoid.
 *
 * WHAT LIVES HERE
 * ---------------
 * Types, `deriveChunkSeed`, `createChunkNoiseStream`. Nothing that touches
 * `self`. This file is imported by BOTH the worker (compiled against
 * `tsconfig.worker.json`, lib `["ES2020","WebWorker"]`) and the main-thread
 * pool (compiled against `tsconfig.json`, lib with DOM), so it must stay free
 * of ambient globals in both directions — no `window`, no `self`, no
 * `document`.
 *
 * A NOTE ON THE `@shared/contracts` IMPORT SHAPE
 * ----------------------------------------------
 * The webpack alias is EXACT, not a prefix:
 *
 *   '@shared/contracts': '.../packages/shared-contracts/src/index.ts'
 *
 * So `@shared/contracts/sdk/deterministic-utils` does NOT resolve — it would
 * try to append a subpath onto a path that already points at a file. The
 * `tsconfig.json` `paths` entry `@shared/contracts/*` is a prefix mapping, so
 * TypeScript accepts the subpath and webpack rejects it. The two configs
 * disagree, and the bundler is the authority. Import the barrel.
 *
 * COMPILER PLACEMENT — why this is not under `src/workers/`
 * ---------------------------------------------------------
 * `tsconfig.worker.json` includes only `src/workers`. A file outside that
 * directory is compiled by the MAIN ts-loader rule, i.e. with the DOM lib.
 * That is the safe direction: this module needs no DOM, and being
 * type-checked with DOM available cannot produce a missing-global error here.
 * Putting it under `src/workers/` instead would drag the main-thread pool into
 * the worker project, where `self` is `DedicatedWorkerGlobalScope` and the
 * pool's `self`-free code would still compile — but the pool would then be
 * excluded from the main project by `tsconfig.json`'s `exclude`, and would
 * stop being type-checked at all by the normal build.
 */

import { Pcg32RandomImpl, hashCoordinates } from '@shared/contracts';
import { SECTOR_SIZE_METRES } from '@engine/1-kernel/core/world/precision/SectorCoordinate';

export { SECTOR_SIZE_METRES };

// ─── Protocol (discriminated unions, closed) ───────────────────────────────

export type ChunkSeedWorkerId = number;

export interface ChunkSeedRequest {
  readonly kind: 'SEED_REQUEST';
  readonly correlationId: number;
  readonly rootSeed: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
}

export interface ChunkSeedResponse {
  readonly kind: 'SEED_RESPONSE';
  readonly correlationId: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly seed: number;
  readonly workerId: ChunkSeedWorkerId;
}

export type ChunkSeedFailureCode = 'NON_INTEGER_SECTOR' | 'NON_FINITE_SEED' | 'UNKNOWN_MESSAGE';

export interface ChunkSeedFailure {
  readonly kind: 'SEED_FAILURE';
  readonly correlationId: number;
  readonly code: ChunkSeedFailureCode;
  readonly detail: string;
}

export interface ChunkSeedReady {
  readonly kind: 'SEED_READY';
  readonly workerId: ChunkSeedWorkerId;
  readonly sectorSizeMetres: number;
}

export interface ChunkSeedInit {
  readonly kind: 'INIT';
  readonly workerId: ChunkSeedWorkerId;
}

export interface ChunkSeedTerminate {
  readonly kind: 'TERMINATE';
}

export type ChunkSeedInbound = ChunkSeedRequest | ChunkSeedInit | ChunkSeedTerminate;
export type ChunkSeedOutbound =
  | ChunkSeedResponse
  | ChunkSeedFailure
  | ChunkSeedReady;

/**
 * Bumped only if the wire protocol changes shape. The pool refuses workers that
 * report a different version rather than silently misinterpreting their
 * replies.
 */
export const CHUNK_SEED_WORKER_PROTOCOL_VERSION = 1;

// ─── Pure derivation (must stay bit-identical on both threads) ─────────────

/**
 * THE contract. Pure, allocation-free, order-independent.
 *
 * Both `hashCoordinates` and the xor are exact 32-bit integer operations, so
 * this produces the same value in every JS engine, in every worker, and on the
 * Node server. That is the property that lets N workers generate concurrently
 * and still produce a world bit-identical to a single-threaded one.
 *
 * WHY THE FORMULA IS SO SHORT
 * --------------------------
 * `Pcg32RandomImpl.getSeed()` returns the stream's ROOT seed
 * (`initialSeed >>> 0`), not its advanced state — the constructor's seeding
 * sequence mutates `state` and leaves `rootSeed` alone. Seeding a stream with
 * the derived value and asking for its seed is therefore the identity, so
 * there is no reason to construct a stream just to hash.
 */
export function deriveChunkSeed(
  rootSeed: number,
  sx: number,
  sy: number,
  sz: number,
): number {
  return (hashCoordinates(sx, sy, sz) ^ (rootSeed >>> 0)) >>> 0;
}

/**
 * Build the noise stream a generator would consume for this chunk. Lives here
 * so the main thread and the worker cannot drift apart on which stream object
 * backs a given chunk.
 */
export function createChunkNoiseStream(seed: number): Pcg32RandomImpl {
  return new Pcg32RandomImpl(seed >>> 0);
}
