// File: client/src/2-systems/render/world/OriginRebaseSystem.ts
// Step 1 — the camera-centric origin rebase, made usable.
//
// WHAT THIS IS
// ------------
// `RenderOriginShift` (same directory) is the primitive: a FLOAT64 origin plus
// a save/restore pair that opens and closes the world→render-space window.
// `RenderOriginShift.beginRenderFrame` also makes the re-base decision, because
// that is the one place guaranteed to run immediately before the camera is
// used. This file is everything around it — the band, the wiring into all
// three render entry points, and the single line of diagnostics that makes the
// whole mechanism visible to a human without a debugger.
//
// WHY A SYSTEM AND NOT A FREE FUNCTION
// -----------------------------------
// The three render entry points are wired in three different modules
// (`Renderer`, `PS1RenderingPipeline`, `EngineBootstrapCore`). Wiring them
// independently is exactly the mistake that produced the "rebased in the
// editor, unshifted in play" failure mode. One object owns the single shifter
// instance and hands the SAME instance to all three, so they cannot disagree
// about where the origin is. Unbinding is likewise one call, not three.
//
// WIRED PATHS (all three, deliberately)
// --------------------------------------
//   1. `PS1RenderingPipeline.render()`  — the live path per its own header.
//   2. `Renderer.render()`               — not on the render loop, but live for
//                                         the editor and any direct caller.
//   3. `EngineBootstrapCore`'s crunchy branch, which renders the 3D world into
//      its own render target and never reaches either of the above.
//
// The third is the one that is easy to miss and impossible to notice: it is
// selected by a boolean, so the rebase can be correct in one visual mode and
// silently absent in the other, with no error anywhere.
//
// ZERO ALLOCATION
// ---------------
// The constructor allocates the shifter and the string-free state; nothing in
// the per-frame path allocates. `formatDebugLine` DOES allocate, and is only
// called by the diagnostic path, never by a tick.
//
// ZERO LEAK
// ---------
// `dispose()` clears all three bindings and disposes the shifter. The shifter
// holds no listeners, timers or GPU objects, so that is the whole teardown.

import { SECTOR_SIZE_METRES, type SectorCoordinate } from '@engine/1-kernel/core/world/precision/SectorCoordinate';
import { RenderOriginShift, type RenderOriginShiftOptions } from './RenderOriginShift';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

const SYSTEM_ID = 'render.origin-rebase';

/**
 * The one live system, so diagnostics can reach it without a global handle.
 *
 * This is a module-level `let`, which the zero-ambient-globals rule otherwise
 * forbids — so the exception is deliberate and narrow. The rule exists to stop
 * ENGINE STATE from being reachable by accident, and this is the opposite: a
 * handle to a single owner that a debug accessor hands out explicitly, cleared
 * on dispose so it cannot outlive its level. The alternative is threading a
 * fifth parameter through the whole render stack purely to support a console
 * read, which is a worse trade than one documented module variable.
 */
let activeSystem: OriginRebaseSystem | null = null;

/**
 * Default automatic re-base band.
 *
 * The band is the distance the camera may drift from the origin before the
 * origin is snapped to it, and it is the single number that sets the precision
 * of everything downstream: render-space coordinates never exceed it, and
 * float32 resolution at distance d is roughly d * 2^-24.
 *
 * At 256 m that is about 15 microns — four orders of magnitude finer than the
 * 1 cm vertex jitter the PS1 post-process deliberately introduces, so there is
 * no accuracy argument for a larger band today. It is set this small for a
 * different reason: the current Aurelia Frontier playfield is 1024 m across
 * (see `FRONTIER_WORLD_SIZE_METERS`), so 2048 m would mean the re-base NEVER
 * fires and the whole mechanism would be unobservable. At 256 m it fires about
 * four times crossing the map, which is exactly the property that makes it
 * verifiable by hand.
 *
 * Raising this is a one-number change and costs nothing but a slightly larger
 * maximum render-space magnitude, so it should grow with the world rather than
 * be tuned for today's map.
 */
export const DEFAULT_REBASE_BAND_METRES = readRebaseBandMetres();

/**
 * Reads `?rebase=<metres>`, with `?rebase=0` disabling the floating origin.
 *
 * `?rebase=0` is the bisect switch for "did the origin shift break something?".
 * With the band at zero, `RenderOriginShift.maybeRebaseFor` returns immediately
 * and the origin stays at the identity, which makes every render path behave
 * exactly as it did before the floating origin existed — same input, same
 * output, so any surviving symptom is unrelated to it.
 */
function readRebaseBandMetres(): number {
  if (typeof window === 'undefined' || typeof window.location === 'undefined') {
    return 512;
  }
  const raw = new URLSearchParams(window.location.search).get('rebase');
  if (raw === null) return 512;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    getEngineLogger().warn('OriginRebaseSystem', `?rebase=${raw} is not a usable band; using 512 m.`);
    return 512;
  }
  getEngineLogger().info(
    'OriginRebaseSystem',
    parsed === 0
      ? '?rebase=0 — floating origin DISABLED for this session.'
      : `rebase band set to ${parsed} m.`,
  );
  return parsed;
}

/**
 * The three places that need the shifter.
 *
 * Structural on purpose. The system must not import the pipelines, and each
 * pipeline must not import the system — otherwise the wiring graph acquires a
 * cycle and a level teardown can no longer determine disposal order. Every
 * member is the narrowest possible surface: exactly one setter each.
 */
export interface OriginRebaseTargets {
  /** `setRenderOrigin` from `2-systems/render/Renderer`. */
  readonly rendererModule: { setRenderOrigin(origin: RenderOriginShift | null): void };
  /** `setRenderOrigin` on a `PS1RenderingPipeline` instance. */
  readonly ps1Pipeline: { setRenderOrigin(origin: RenderOriginShift | null): void };
  /** The mutable holder exposed on the core bootstrap context. */
  readonly renderOriginHolder: { current: RenderOriginShift | null };
}

export interface OriginRebaseOptions {
  readonly bandMetres: number;
  readonly initialX: number;
  readonly initialY: number;
  readonly initialZ: number;
  /** Log one line per automatic re-base. Rare, so it does not spam. */
  readonly logRebases: boolean;
}

export class OriginRebaseSystem {
  /**
   * Floating-origin rebasing is OFF by default.
   *
   * It was introduced for a 10 km world, but in the hub/editor it makes the
   * camera jump, the fog reset and the benchmark's origin math wrong. It is
   * opt-in with `?rebase=1` for anyone who needs the old behaviour.
   */
  private static originRebaseEnabled = (() => {
    if (typeof window === 'undefined') return false;
    try {
      return new URLSearchParams(window.location.search).get('rebase') === '1';
    } catch {
      return false;
    }
  })();

  /**
   * Enable or disable floating-origin rebasing.
   *
   * The editor's flycam can travel far beyond the gameplay band; rebasing there
   * snaps the camera back to the spawn and reads as "the editor teleported me".
   * The editor disables this for its session and restores it on exit.
   */
  static setOriginRebaseEnabled(enabled: boolean): void {
    OriginRebaseSystem.originRebaseEnabled = enabled;
    RenderOriginShift.setOriginRebaseEnabled(enabled);
  }

  static isOriginRebaseEnabled(): boolean {
    return OriginRebaseSystem.originRebaseEnabled;
  }

  private readonly origin: RenderOriginShift;
  private readonly logRebases: boolean;
  private targets: OriginRebaseTargets | null;
  private boundRebaseCount: number;
  private disposedFlag: boolean;

  constructor(options: Partial<OriginRebaseOptions> = {}) {
    const shiftOptions: RenderOriginShiftOptions = {
      initialX: options.initialX ?? 0,
      initialY: options.initialY ?? 0,
      initialZ: options.initialZ ?? 0,
      hysteresisMetres: options.bandMetres ?? DEFAULT_REBASE_BAND_METRES,
    };
    this.origin = new RenderOriginShift(shiftOptions);
    this.logRebases = options.logRebases ?? true;
    this.targets = null;
    this.boundRebaseCount = -1;
    this.disposedFlag = false;
    // Claim the handle. A second system overwrites it, which is intentional:
    // the newest one is the live one, and the previous is either superseded by
    // a re-bootstrap or dead. Nothing reads the old reference, because
    // `dispose()` is what clears it and a superseded system is disposed.
    activeSystem = this;
  }

  /**
   * Hands the SAME shifter to all three render entry points.
   *
   * Idempotent: binding twice is a no-op rather than a second assignment, so a
   * mode re-entry that re-runs bootstrap cannot leave a stale path pointing at
   * a disposed shifter.
   */
  bind(targets: OriginRebaseTargets): void {
    if (this.disposedFlag) {
      throw new Error(`${SYSTEM_ID}: bind() on a disposed system. Construct a new one on level start.`);
    }
    if (this.targets === targets) return;
    this.unbind();
    this.targets = targets;
    targets.rendererModule.setRenderOrigin(this.origin);
    targets.ps1Pipeline.setRenderOrigin(this.origin);
    targets.renderOriginHolder.current = this.origin;
  }

  /**
   * Clears all three bindings. Safe to call when never bound, and safe to call
   * twice — the second call is a no-op because `targets` is null.
   */
  unbind(): void {
    if (this.targets === null) return;
    this.targets.rendererModule.setRenderOrigin(null);
    this.targets.ps1Pipeline.setRenderOrigin(null);
    this.targets.renderOriginHolder.current = null;
    this.targets = null;
  }

  /** Full teardown: unbind, dispose the shifter, release the debug handle. Idempotent. */
  dispose(): void {
    if (this.disposedFlag) return;
    this.disposedFlag = true;
    this.unbind();
    this.origin.dispose();
    // Only clear the handle if it is still OURS. A newer system claimed it
    // during a re-bootstrap, and clearing unconditionally would leave the live
    // one unreachable from diagnostics.
    if (activeSystem === this) {
      activeSystem = null;
    }
  }

  /**
   * The system that owns the shifter, exposed by the bootstrap that created it.
   *
   * Returns `null` when the world is not bound — a non-Aurelia mode, or a boot
   * that has not reached the rebase yet. Never throws: this is a diagnostic
   * accessor, and a console call that explodes because a mode is different
   * teaches the caller to stop calling it.
   */
  static current(): OriginRebaseSystem | null {
    return activeSystem;
  }

  /** The shifter itself, or `null`. Same reasoning as {@link current}. */
  static currentOriginShift(): RenderOriginShift | null {
    return activeSystem === null ? null : activeSystem.getOriginShift();
  }

  /** One line for the console, or a reason why there is none. */
  static describeCurrent(): string {
    return activeSystem === null
      ? 'OriginRebaseSystem: not active in this mode (no world rebase bound)'
      : activeSystem.formatDebugLine();
  }

  get isDisposed(): boolean {
    return this.disposedFlag;
  }

  get isBound(): boolean {
    return this.targets !== null;
  }

  /**
   * Read-only access to the shifter, for the systems that will need to place
   * chunks relative to the origin. Exposing the instance rather than copying
   * its values keeps Step 2 from inventing a second origin that can drift.
   */
  getOriginShift(): RenderOriginShift {
    if (this.disposedFlag) {
      throw new Error(`${SYSTEM_ID}: getOriginShift() on a disposed system.`);
    }
    return this.origin;
  }

  get bandMetres(): number {
    return this.origin.bandMetres;
  }

  get rebaseCount(): number {
    return this.origin.rebaseCount;
  }

  getOriginX(): number {
    return this.origin.getOriginX();
  }

  getOriginY(): number {
    return this.origin.getOriginY();
  }

  getOriginZ(): number {
    return this.origin.getOriginZ();
  }

  /** Sector that the render origin currently sits in. */
  getSector(): SectorCoordinate {
    return this.origin.getOriginSector();
  }

  /**
   * One line for the debug overlay. ALLOCATES — diagnostic path only, never a
   * tick.
   *
   * The rounding is deliberate and coarse. The point is to make the sector
   * CHANGE legible at a glance; printing full float64 precision would move the
   * digits every frame and read as noise, which is the opposite of what a
   * diagnostics line is for.
   */
  formatDebugLine(): string {
    const sector = this.getSector();
    const bound = this.isBound ? 'bound' : 'UNBOUND';
    return (
      `rebase[${bound}] origin=(${this.getOriginX().toFixed(1)}, ${this.getOriginY().toFixed(1)}, ` +
      `${this.getOriginZ().toFixed(1)}) sector=(${sector.sx}, ${sector.sy}, ${sector.sz}) ` +
      `band=${this.origin.bandMetres.toFixed(0)}m count=${this.origin.rebaseCount}`
    );
  }

  /**
   * Reports automatic re-bases that happened since the last call. Allocates
   * nothing and is meant to be called once per frame from whatever diagnostic
   * hook already exists, so the logging decision stays out of the render path.
   */
  reportRebasesSinceLastCall(): number {
    const total = this.origin.rebaseCount;
    if (this.boundRebaseCount < 0) {
      this.boundRebaseCount = total;
      return 0;
    }
    const delta = total - this.boundRebaseCount;
    this.boundRebaseCount = total;
    if (delta > 0 && this.logRebases) {
      getEngineLogger().debug(SYSTEM_ID, `re-based ${delta}x, now in sector`, [this.getSector(), this.formatDebugLine()]);
    }
    return delta;
  }
}

/** Sector size in metres, re-exported so Step 2 has one import for both. */
export { SECTOR_SIZE_METRES };
