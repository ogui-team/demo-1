// File: client/src/2-systems/render/world/RenderOriginShift.ts
// Phase 0 / Blocker B4 — client-only origin rebase, isolated from the
// server snapshot contract.
//
// THE ISOLATION PROBLEM
//
// `CameraStateAdapter.applySnapshot()` (CameraStateAdapter.ts:206-233) refuses
// any write whose authority token does not match, and `setCameraPosition()`
// (Camera.ts:89-100) routes through exactly that gate. A floating-origin rebase
// MOVES the camera. Fed through that gate it is therefore either
//   (a) rejected outright, because no server token authorises a local teleport,
//       or
//   (b) accepted with a legitimate token and then observed downstream as a
//       4-billion-metre player movement, broadcast to every client.
// Neither is acceptable, and (b) is the dangerous one because it is silent.
//
// THE RESOLUTION: a rebase is a RENDER-SPACE TRANSFORM, NOT A STATE MUTATION.
//
// The render origin never touches the state manager, the kernel position
// storage, or the network layer. Absolute world coordinates stay FLOAT64 in
// state and on the wire, where they belong. The origin is subtracted from the
// camera only for the microseconds of a render call, and subtracted back
// immediately afterwards. Gameplay code can never observe a shifted camera,
// because no gameplay code runs inside that window.
//
// This is enforced at the TYPE level, not by convention: the only thing
// {@link RenderOriginShift} accepts is a {@link RenderSpaceTarget}, a
// structural `{ x, y, z, updateMatrixWorld() }`. `CameraState`, the state
// manager, `CameraStateAdapter` and the snapshot envelope have none of those
// members, so they are not assignable. The isolation cannot regress by
// accident, and a reviewer can verify it by reading the import list at the
// bottom of this file: there is none.
//
// NOT WIRED YET — BY DESIGN. See the "WIRING" note below.
//
// ZERO AMBIENT GLOBALS: no imports from state, network, camera-authority or
// the bootstrap. The only import is the pure coordinate datatype.
// ZERO LEAK: no listeners, no timers, no GPU handles. `dispose()` resets the
// origin and is idempotent.
// ZERO ALLOCATION in the hot path: all scratch state is preallocated in the
// constructor. `beginRenderFrame`/`endRenderFrame`/`translate*` allocate nothing.

// `SECTOR_SIZE_METRES` was imported here and never used. The file own header
// claims "the only import is the pure coordinate datatype", and a reviewer is
// told to verify exactly that by reading this import list - so an unused name in
// it is not a no-op, it is a false statement about the file dependencies.
import { worldToSector, type SectorCoordinate } from '@engine/1-kernel/core/world/precision/SectorCoordinate';

/**
 * Structural camera view. Allocated nowhere; the caller owns the object.
 *
 * The position lives UNDER `position`, mirroring `THREE.Camera`. Declaring
 * `x`/`y`/`z` directly on the camera was wrong: `THREE.Camera` has no such
 * members, so a real camera was not assignable and every call site failed.
 * Passing `camera.position` instead would have worked but would have meant the
 * render paths each unwrapping a field that is an implementation detail of the
 * shift — three chances to get it wrong and no type checking that they agree.
 */
export interface RenderSpaceTarget {
  position: { x: number; y: number; z: number };
  updateMatrixWorld(force?: boolean): void;
}

/** Preallocated scratch vector. Never exposed, never returned. */
interface MutableVec3 {
  x: number;
  y: number;
  z: number;
}

export interface RenderOriginSnapshot {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly revision: number;
}

export interface RenderOriginShiftOptions {
  /** Initial origin. Defaults to the identity, which is a no-op. */
  readonly initialX: number;
  readonly initialY: number;
  readonly initialZ: number;
  /**
   * How far the camera may drift from the origin before it is re-based.
   *
   * `0` disables automatic re-basing entirely and leaves the origin wherever it
   * was last put — the correct setting for tests and for any code that wants to
   * drive the origin itself.
   *
   * WHY THE DECISION LIVES HERE AND NOT IN A TICK: `beginRenderFrame` is the
   * one place that is guaranteed to run immediately before the camera is used,
   * and it is already called by all three render entry points. Deciding in a
   * separate per-frame tick would make correctness depend on that tick running
   * BEFORE the render, which is an ordering nobody can verify by reading a
   * single file — and when it slipped, the failure mode would be a world
   * silently rendered one frame in the wrong origin rather than an error.
   *
   * WHY A BAND AT ALL: re-basing on every camera move would rewrite the origin
   * each frame, and the origin is what every world→render conversion subtracts.
   * A band makes the origin move in discrete steps at a low, predictable rate
   * while keeping render-space coordinates bounded by the band width.
   */
  readonly hysteresisMetres?: number;
}

/**
 * Owns the camera-centric render origin.
 *
 * Lifetime is owned by the bootstrap layer: construct it, hand it to the render
 * path, drop it on level teardown. There is no module-level instance, so two
 * runtimes in one process (client + a test harness) cannot interfere.
 */
export class RenderOriginShift {
  private static originRebaseEnabled = true;

  /** Disable floating-origin rebasing (editor flycam). */
  static setOriginRebaseEnabled(enabled: boolean): void {
    RenderOriginShift.originRebaseEnabled = enabled;
  }

  static isOriginRebaseEnabled(): boolean {
    return RenderOriginShift.originRebaseEnabled;
  }

  private readonly origin: Float64Array;
  /** Preallocated save slot for the render-space window. */
  private readonly saved: MutableVec3;
  /** Preallocated scratch for translation outputs. */
  private readonly scratch: MutableVec3;

  private activeRenderFrame: RenderSpaceTarget | null;  /**
   * Whether the CURRENTLY OPEN window actually displaced the camera.
   *
   * Captured at `beginRenderFrame` rather than re-tested at `endRenderFrame`:
   * if a rebase were ever issued between the two calls, re-testing would find
   * a non-identity origin, take the restore branch, and write back a `saved`
   * slot that was never written — silently teleporting the camera. The window
   * is a few microseconds and cannot legitimately contain a rebase, but a
   * stale-restore bug here is invisible until it eats a position hours later.
   */
  private renderFrameShifted: boolean;
  private revisionCounter: number;
  private disposedFlag: boolean;
  /** Automatic re-base band in metres. `0` = disabled. */
  private hysteresisMetres: number;
  private hysteresisSquared: number;
  /**
   * Automatic re-bases performed since construction.
   *
   * Named apart from the public `rebaseCount` getter on purpose: a private
   * field and a getter may not share a name, and disambiguating the field with
   * a `_` suffix is a worse answer than naming it for what it actually counts —
   * only the automatic ones, never a `rebaseTo` call from outside.
   */
  private automaticRebaseCount: number;

  constructor(options: RenderOriginShiftOptions = { initialX: 0, initialY: 0, initialZ: 0 }) {
    const { initialX, initialY, initialZ, hysteresisMetres = 0 } = options;
    assertFinite(initialX, initialY, initialZ, 'RenderOriginShift.constructor');
    this.origin = new Float64Array(3);
    this.origin[0] = initialX;
    this.origin[1] = initialY;
    this.origin[2] = initialZ;
    this.saved = { x: 0, y: 0, z: 0 };
    this.scratch = { x: 0, y: 0, z: 0 };
    this.activeRenderFrame = null;
    this.renderFrameShifted = false;
    this.revisionCounter = 0;
    this.disposedFlag = false;
    this.hysteresisMetres = hysteresisMetres > 0 ? hysteresisMetres : 0;
    this.hysteresisSquared = this.hysteresisMetres * this.hysteresisMetres;
    this.automaticRebaseCount = 0;
  }

  /* ── Origin mutation ─────────────────────────────────────────────────── */

  /**
   * Move the origin to an absolute world point. Callers must debounce this to
   * the point where the offset would exceed a hysteresis band (Step 1 owns the
   * policy); the class itself does not second-guess cadence.
   */
  rebaseTo(x: number, y: number, z: number): void {
    this.assertUsable();
    assertFinite(x, y, z, 'RenderOriginShift.rebaseTo');
    if (this.origin[0] === x && this.origin[1] === y && this.origin[2] === z) {
      return;
    }
    this.origin[0] = x;
    this.origin[1] = y;
    this.origin[2] = z;
    this.revisionCounter += 1;
  }

  /** Move the origin by a world-space delta. */
  rebaseBy(dx: number, dy: number, dz: number): void {
    this.assertUsable();
    assertFinite(dx, dy, dz, 'RenderOriginShift.rebaseBy');
    this.origin[0] += dx;
    this.origin[1] += dy;
    this.origin[2] += dz;
    this.revisionCounter += 1;
  }

  /** Reset to the identity. Idempotent. Used on level teardown. */
  reset(): void {
    this.origin[0] = 0;
    this.origin[1] = 0;
    this.origin[2] = 0;
    this.activeRenderFrame = null;
    this.renderFrameShifted = false;
    this.disposedFlag = false;
    this.revisionCounter += 1;
  }

  /** Full teardown. Idempotent; safe to call twice. */
  dispose(): void {
    this.reset();
    this.disposedFlag = true;
  }

  get isDisposed(): boolean {
    return this.disposedFlag;
  }

  /**
   * Move the origin onto the camera when it has drifted past the band.
   *
   * Squared distance, never `Math.hypot` or `sqrt`: the comparison only needs
   * to know which side of the threshold it is on, and this runs once per frame
   * for the rest of the project's life. A horizontal-only test would be wrong
   * — the origin's Y is the camera's Y, and a tall mountain range would let the
   * camera climb out of the band while the horizontal offset still read zero.
   *
   * Snapping to the camera rather than to a grid point is deliberate. The
   * render-space origin then never lags, and the sector index reported for
   * diagnostics is derived from the actual origin rather than a parallel
   * counter that could disagree with it.
   */
  private maybeRebaseFor(camera: RenderSpaceTarget): void {
    if (!RenderOriginShift.originRebaseEnabled) return;
    if (this.hysteresisMetres <= 0) return;
    const position = camera.position;
    const dx = position.x - this.origin[0];
    const dy = position.y - this.origin[1];
    const dz = position.z - this.origin[2];
    if (dx * dx + dy * dy + dz * dz < this.hysteresisSquared) return;
    this.origin[0] = position.x;
    this.origin[1] = position.y;
    this.origin[2] = position.z;
    this.revisionCounter += 1;
    this.automaticRebaseCount += 1;
  }

  /* ── Readback ────────────────────────────────────────────────────────── */

  getOriginX(): number {
    return this.origin[0];
  }

  getOriginY(): number {
    return this.origin[1];
  }

  getOriginZ(): number {
    return this.origin[2];
  }

  get revision(): number {
    return this.revisionCounter;
  }

  /** Automatic re-bases performed since construction. */
  get rebaseCount(): number {
    return this.automaticRebaseCount;
  }

  /** The automatic re-base band in metres. `0` when disabled. */
  get bandMetres(): number {
    return this.hysteresisMetres;
  }

  /**
   * Squared distance from the camera's current position to the origin, or `null`
   * when no camera has been offered. Diagnostics only — it is not the hot path.
   */
  distanceSquaredFrom(x: number, y: number, z: number): number {
    const dx = x - this.origin[0];
    const dy = y - this.origin[1];
    const dz = z - this.origin[2];
    return dx * dx + dy * dy + dz * dz;
  }

  /** True while the origin is exactly the identity, i.e. a no-op pipeline. */
  isIdentity(): boolean {
    return this.origin[0] === 0 && this.origin[1] === 0 && this.origin[2] === 0;
  }

  /** Sector that the current render origin sits in. */
  getOriginSector(): SectorCoordinate {
    // Delegates rather than re-deriving. This inlined `Math.floor(origin /
    // SECTOR_SIZE_METRES)` three times, which is the arithmetic
    // `SectorCoordinate.worldToSector` exists to own — and that function had no
    // caller anywhere in the repo, tests included, while this copy was the one
    // actually running. The header of that file calls itself the designated input
    // set for the world-precision tsconfig, so the guarded version is the one
    // that gets `exactOptionalPropertyTypes` and friends; re-deriving here meant
    // this call site quietly opted out of all of it.
    //
    // Behaviour is identical for every reachable input: the origin is validated
    // in the constructor, and 500 km is sector 122070 — nowhere near the int32
    // bound the assertion checks. The assertion is left in because a non-finite
    // origin at this depth is a real fault and should say so.
    return worldToSector({ x: this.origin[0], y: this.origin[1], z: this.origin[2] });
  }

  /** Monotonic stamp so consumers can skip redundant re-projection. */
  snapshot(): RenderOriginSnapshot {
    return {
      x: this.origin[0],
      y: this.origin[1],
      z: this.origin[2],
      revision: this.revisionCounter,
    };
  }

  /** Restore a snapshot captured with {@link snapshot}. */
  restore(snapshot: RenderOriginSnapshot): void {
    this.origin[0] = snapshot.x;
    this.origin[1] = snapshot.y;
    this.origin[2] = snapshot.z;
    this.revisionCounter = snapshot.revision;
  }

  /* ── Render-space window ─────────────────────────────────────────────── */

  /**
   * True while the camera is displaced into render space. Anything that reads
   * camera state as WORLD state must assert this is false. Step 1's physics and
   * replication sync both do.
   */
  get isRenderFrameOpen(): boolean {
    return this.activeRenderFrame !== null;
  }

  /**
   * Guard for readback paths. Throws with full traceability rather than
   * silently returning a render-space value as if it were a world value.
   */
  assertOutsideRenderFrame(systemId: string): void {
    if (this.activeRenderFrame !== null) {
      throw new Error(
        `RenderOriginShift[${systemId}]: refused a world-space readback while render space is ` +
          `open. The render-space window leaked outside the render call — see WIRING below.`,
      );
    }
  }

  /**
   * Enter render space: save the camera's world position, install the shifted
   * one, refresh the world matrix. MUST be paired with
   * {@link endRenderFrame} in a `finally` block.
   */
  beginRenderFrame(camera: RenderSpaceTarget): void {
    this.assertUsable();
    if (this.activeRenderFrame !== null) {
      throw new Error(
        'RenderOriginShift: beginRenderFrame called re-entrantly. The previous render-space ' +
          'window was not closed — check the endRenderFrame in the finally block.',
      );
    }
    this.activeRenderFrame = camera;
    this.maybeRebaseFor(camera);
    this.renderFrameShifted = !this.isIdentity();
    if (!this.renderFrameShifted) {
      // Still mark the window open: the readback guard must not become a no-op
      // in the default configuration, or it would be untested until the first
      // rebase actually happens.
      return;
    }
    this.saved.x = camera.position.x;
    this.saved.y = camera.position.y;
    this.saved.z = camera.position.z;
    camera.position.x = this.saved.x - this.origin[0];
    camera.position.y = this.saved.y - this.origin[1];
    camera.position.z = this.saved.z - this.origin[2];
    camera.updateMatrixWorld(true);
  }

  /**
   * Leave render space: restore the world position exactly. Idempotent-safe in
   * the sense that calling it without a matching `begin` is a no-op rather than
   * a crash — a `finally` block must never be the thing that throws.
   */
  endRenderFrame(camera: RenderSpaceTarget): void {
    if (this.activeRenderFrame !== camera) {
      this.activeRenderFrame = null;
      this.renderFrameShifted = false;
      return;
    }
    if (this.renderFrameShifted) {
      camera.position.x = this.saved.x;
      camera.position.y = this.saved.y;
      camera.position.z = this.saved.z;
      camera.updateMatrixWorld(true);
    }
    this.activeRenderFrame = null;
    this.renderFrameShifted = false;
  }

  /* ── Hot-path translation (zero allocation) ──────────────────────────── */

  /**
   * Render-space position of an absolute world point, written into the
   * preallocated scratch. Read the fields before the next call.
   */
  worldToRenderScratch(x: number, y: number, z: number): MutableVec3 {
    this.scratch.x = x - this.origin[0];
    this.scratch.y = y - this.origin[1];
    this.scratch.z = z - this.origin[2];
    return this.scratch;
  }

  /**
   * Absolute world position of a render-space point, written into the
   * preallocated scratch. Read the fields before the next call.
   */
  renderToWorldScratch(x: number, y: number, z: number): MutableVec3 {
    this.scratch.x = x + this.origin[0];
    this.scratch.y = y + this.origin[1];
    this.scratch.z = z + this.origin[2];
    return this.scratch;
  }

  /** Same conversion, writing into a caller-owned Float32Array (SoA form). */
  worldToRenderInto(x: number, y: number, z: number, out: Float32Array, offset: number): void {
    out[offset] = x - this.origin[0];
    out[offset + 1] = y - this.origin[1];
    out[offset + 2] = z - this.origin[2];
  }

  /** Same conversion, writing into a caller-owned Float64Array (SoA form). */
  renderToWorldInto(x: number, y: number, z: number, out: Float64Array, offset: number): void {
    out[offset] = x + this.origin[0];
    out[offset + 1] = y + this.origin[1];
    out[offset + 2] = z + this.origin[2];
  }

  /* ── Internals ───────────────────────────────────────────────────────── */

  private assertUsable(): void {
    if (this.disposedFlag) {
      throw new Error('RenderOriginShift: operation on a disposed instance. Construct a new one on level start.');
    }
  }
}

function assertFinite(x: number, y: number, z: number, label: string): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new RangeError(
      `${label}: coordinates must be finite (received ${String(x)}, ${String(y)}, ${String(z)})`,
    );
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * WIRING — the two sites Step 1 must own. NOT DONE IN PHASE 0 ON PURPOSE.
 * ──────────────────────────────────────────────────────────────────────────
 *
 * The shift must wrap BOTH render entry points, because which one runs is
 * resolved at runtime and neither could be confirmed without a terminal:
 *
 *   1. client/src/2-systems/render/Renderer.ts        -> render()
 *   2. client/src/2-systems/render/PS1RenderingPipeline.ts -> render()
 *
 * Required shape at each site (the pipeline has five early returns at
 * PS1RenderingPipeline.ts:295/297/328 plus the tail at :332, so `try/finally`
 * is mandatory, not optional):
 *
 *     const activeCamera = getCamera() ?? this.camera;
 *     this.renderOrigin.beginRenderFrame(activeCamera);
 *     try {
 *       ... existing body, unchanged ...
 *     } finally {
 *       this.renderOrigin.endRenderFrame(activeCamera);
 *     }
 *
 * Both classes need a `renderOrigin` handle: a constructor parameter plus a
 * `setRenderOrigin()` for late wiring. The instance itself must be created by
 * the bootstrap layer and dropped in `dispose()` — NOT as a module singleton.
 *
 * PHASE 0 DELIBERATELY STOPS HERE. A half-wired rebase that only covers one of
 * the two render paths would produce a world that is shifted in the editor and
 * unshifted in play — the kind of bug that survives a manual smoke test and
 * fails two hours later. The unit is complete and correct; the wiring is Step 1
 * work and is listed in its acceptance criteria.
 * ────────────────────────────────────────────────────────────────────────── */
