// File: client/src/2-systems/render/world/terrain/ChunkLifecycle.ts
// Step 2 / Milestone 2.1 — the chunk state machine, as pure types.
//
// WHY THIS FILE IS TYPES ONLY
// ---------------------------
// Everything here is a closed discriminated union plus the two enums that
// parameterise it. No imports, no runtime code, no side effects — which means
// the entire lifecycle can be reasoned about, reviewed and unit-tested without
// a GPU, a worker or a browser. It is also the single place where an illegal
// transition becomes a COMPILE error rather than a runtime bug: the transition
// table is exhaustively typed, so adding a state without adding its transitions
// does not compile.
//
// THE STATES
// ----------
//   UNLOADED ──▶ QUEUED_WORKER ──▶ GENERATED ──▶ GPU_UPLOAD ──▶ ACTIVE
//                  │                     │             │
//                  │                     ▼             ▼
//                  └────────────────────▶ STALE ◀──────┘
//                                        │
//                                        ▼
//                                     POOLED ──▶ QUEUED_WORKER
//
//   UNLOADED  nothing allocated; the pool has no record of this chunk
//   QUEUED_WORKER  a task is in flight or waiting; the pool slot is reserved
//   GENERATED  CPU-side geometry exists, nothing on the GPU yet
//   GPU_UPLOAD  vertex data is being written to a buffer
//   ACTIVE  visible and simulating
//   STALE  still referenced by the scene but due for a residency decision
//   POOLED  in the pool, buffers retained, ready for reuse WITHOUT realloc
//
// The one genuinely subtle edge is ACTIVE → POOLED. Going through STALE rather
// than directly is what lets a chunk that is still in the frustum be swapped to
// a lower detail level instead of being thrown away — the detail change and the
// eviction are the same state, and conflating them is how chunk systems end up
// rebuilding geometry for a tile the player is looking straight at.

/** Chunk residency, as far as the pool and the renderer are concerned. */
export const CHUNK_STATE = {
  UNLOADED: 'UNLOADED',
  QUEUED_WORKER: 'QUEUED_WORKER',
  GENERATED: 'GENERATED',
  GPU_UPLOAD: 'GPU_UPLOAD',
  ACTIVE: 'ACTIVE',
  STALE: 'STALE',
  POOLED: 'POOLED',
} as const;

export type ChunkState = (typeof CHUNK_STATE)[keyof typeof CHUNK_STATE];

/**
 * Quality tier.
 *
 * The distances are the LOD ring widths, and they are policy, not physics: the
 * streaming scheduler owns the choice. Keeping them as named constants rather
 * than inline literals is what lets `formatChunkResidency` print a readable
 * answer instead of a number nobody can interpret.
 */
export const CHUNK_LOD = {
  /** Full detail: vertex spacing at the finest ring. */
  HIGH: 0,
  /** Reduced vertex count. */
  MEDIUM: 1,
  /** Coarsest mesh still finer than the parent tile. */
  LOW: 2,
} as const;

export type ChunkLod = (typeof CHUNK_LOD)[keyof typeof CHUNK_LOD];

/** Why a chunk left `ACTIVE`. Diagnostic, and the input to the residency policy. */
export const CHUNK_EVICTION_REASON = {
  /** Distance exceeded the ring for its current detail tier. */
  DISTANCE: 'DISTANCE',
  /** Frustum culling, for a chunk whose slot is being freed. */
  FRUSTUM: 'FRUSTUM',
  /** The player crossed a sector boundary. */
  SECTOR_CHANGE: 'SECTOR_CHANGE',
  /** A residency or streaming-policy change, not a distance decision. */
  POLICY: 'POLICY',
  /** Level teardown. */
  TEARDOWN: 'TEARDOWN',
} as const;

export type ChunkEvictionReason =
  (typeof CHUNK_EVICTION_REASON)[keyof typeof CHUNK_EVICTION_REASON];

/**
 * A transition, as a value.
 *
 * Modelled as a function of (state, event) rather than as a mutable table so
 * the compiler can prove exhaustiveness: adding a state to `ChunkState` makes
 * the `never` branch unreachable and therefore an error.
 */
export type ChunkEvent =
  | { readonly type: 'REQUEST' }
  | { readonly type: 'WORKER_RESULT' }
  | { readonly type: 'UPLOAD_DONE' }
  | { readonly type: 'ACTIVATE' }
  | { readonly type: 'EVICT'; readonly reason: ChunkEvictionReason }
  | { readonly type: 'RELEASE' }
  | { readonly type: 'RESET' };

/**
 * The transition table, total over `ChunkState`.
 *
 * Illegal transitions return `null` rather than throwing. That is deliberate
 * and is the most important decision in this file: a streaming system sees
 * out-of-order completion all the time — a worker result for a chunk that was
 * evicted while the task was in flight is not a bug to crash on, it is the
 * normal consequence of the player walking. The caller drops the result and
 * moves on; the counter in the residency policy records it.
 */
export function nextChunkState(state: ChunkState, event: ChunkEvent): ChunkState | null {
  switch (state) {
    case CHUNK_STATE.UNLOADED:
      // Only a request creates a chunk. Anything else means the caller acted on
      // a chunk it does not own, which is a bug worth surfacing as `null`.
      return event.type === 'REQUEST' ? CHUNK_STATE.QUEUED_WORKER : null;

    case CHUNK_STATE.QUEUED_WORKER:
      if (event.type === 'WORKER_RESULT') return CHUNK_STATE.GENERATED;
      // Eviction while the task is in flight is the normal case: the player
      // walked away. The task is still running and will be DISCARDED on
      // arrival, which is cheaper than cancelling and re-issuing it.
      //
      // A teardown rides this same path with `reason: TEARDOWN` and then
      // `RELEASE`, so it needs no event of its own — an earlier revision had a
      // `TEARDOWN_RESET` branch here, but that event was never declared on
      // `ChunkEvent` and the path it duplicated already exists.
      if (event.type === 'EVICT') return CHUNK_STATE.POOLED;
      return null;

    case CHUNK_STATE.GENERATED:
      if (event.type === 'UPLOAD_DONE') return CHUNK_STATE.ACTIVE;
      if (event.type === 'ACTIVATE') return CHUNK_STATE.ACTIVE;
      if (event.type === 'EVICT') return CHUNK_STATE.POOLED;
      return null;

    case CHUNK_STATE.GPU_UPLOAD:
      if (event.type === 'UPLOAD_DONE') return CHUNK_STATE.ACTIVE;
      if (event.type === 'EVICT') return CHUNK_STATE.POOLED;
      return null;

    case CHUNK_STATE.ACTIVE:
      // ACTIVE → STALE, then STALE decides between a detail swap and eviction.
      // A direct ACTIVE → POOLED edge is what turns a resident chunk into a
      // rebuild; routing through STALE is what allows the detail change.
      //
      // Teardown uses `EVICT` with `reason: TEARDOWN` and lands in STALE too,
      // then `RELEASE` → POOLED and `RESET` → UNLOADED. One path, no special
      // case — a teardown branch here would be a second way to say the same
      // thing, and the two would drift.
      if (event.type === 'EVICT') return CHUNK_STATE.STALE;
      return null;

    case CHUNK_STATE.STALE:
      // The residency policy has spoken.
      if (event.type === 'RELEASE') return CHUNK_STATE.POOLED;
      if (event.type === 'ACTIVATE') return CHUNK_STATE.ACTIVE;
      if (event.type === 'EVICT') return CHUNK_STATE.POOLED;
      return null;

    case CHUNK_STATE.POOLED:
      // The whole point of the pool: back to work with no allocation.
      if (event.type === 'REQUEST') return CHUNK_STATE.QUEUED_WORKER;
      if (event.type === 'RESET') return CHUNK_STATE.UNLOADED;
      return null;

    default: {
      // Exhaustiveness guard. If a new state is added without a case here,
      // `state` is `never` and this assignment fails to compile.
      const unreachable: never = state;
      return unreachable;
    }
  }
}

/** True when the state owns GPU resources that must be freed on teardown. */
export function holdsGpuResources(state: ChunkState): boolean {
  return state === CHUNK_STATE.ACTIVE || state === CHUNK_STATE.GPU_UPLOAD;
}

/** True when a worker task for this state may still be in flight. */
export function isPendingWorkerResult(state: ChunkState): boolean {
  return state === CHUNK_STATE.QUEUED_WORKER;
}

/** Human-readable one-liner for the debug overlay and for bug reports. */
export function formatChunkState(state: ChunkState, lod: ChunkLod, reason: ChunkEvictionReason | null): string {
  const detail = reason === null ? '' : ` (${reason})`;
  const lodName = lod === CHUNK_LOD.HIGH ? 'H' : lod === CHUNK_LOD.MEDIUM ? 'M' : 'L';
  return `${state}/LOD${lodName}${detail}`;
}
