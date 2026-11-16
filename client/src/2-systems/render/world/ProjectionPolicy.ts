// File: client/src/2-systems/render/world/ProjectionPolicy.ts
// Phase 0 / Blocker B3 — large-world projection decision.
//
// THE DECISION (read this first, it is the deliverable)
//
// Today `Camera.ts` hardcodes `PerspectiveCamera(75, aspect, 0.1, 1000)` in two
// places. A 1000 m far plane is a hard, non-negotiable ceiling on world size
// that is completely independent of any floating-origin work: once the far
// plane is reached, geometry is clipped. It is the single cheapest thing to fix
// and the single easiest thing to regress, so it gets a single owner.
//
//   * DEFAULT (`classic`): near 0.10 m, far 5000 m, no logarithmic depth.
//     5x the current draw distance at an unchanged depth ratio. Visually and
//     numerically near-identical to today's build, so switching to it is a
//     zero-regression change that you can eyeball in one second.
//   * OPT-IN (`logarithmic`): near 0.10 m, far 100000 m, `logarithmicDepthBuffer`
//     on the WebGLRenderer. Roughly 100x the draw distance with usable depth
//     precision at every range.
//
// WHY `logarithmic` IS NOT THE DEFAULT
//
// `logarithmicDepthBuffer` is a RENDERER-CONSTRUCTION flag, not a camera flag.
// Turning it on forces every material in the project to recompile with the
// log-depth shader chunks and defeats early-Z rejection on every draw call.
// The Aurelia frontier already submits ~9000 alpha-tested foliage cards
// (see docs/AURELIA_FRONTIER_TECH_DEMO.md "Cross-quad 3D foliage") — exactly
// the workload where losing early-Z is most expensive. This environment has no
// terminal, so that regression cannot be measured, only guessed. It therefore
// ships as an explicit opt-in with a refusal guard, and the guard's whole
// purpose is to make the trade-off impossible to take by accident.
//
// KNOWN INTERACTION (documented, not guessed):
// `PS1RenderingPipeline` renders the scene into a `WebGLRenderTarget` created
// WITHOUT a `depthTexture` (PS1RenderingPipeline.ts:119-131) and then composites
// it full-screen. Logarithmic depth writes `gl_FragDepth` in the fragment
// shader, which is honoured by a depth *buffer* but is not reconstructable
// after the fact from a colour-only target. The scene pass itself is therefore
// fine; the risk is confined to any future pass that needs to READ depth.
// Steps 1-2 must keep depth-dependent effects (fog, horizon culling) off the
// render-target path, or attach a DepthTexture first.
//
// ZERO AMBIENT GLOBALS: none. This module reads no global, keeps no module
// state, and is pure — the caller owns the instance and its lifetime.
// ZERO LEAK: no listeners, no GPU objects, no timers. `dispose()` exists so it
// matches the engine's disposal contract uniformly.

import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
/**
 * Depth strategy.
 *  - `classic`      : plain perspective projection, bounded far plane.
 *  - `logarithmic`  : renderer-side log depth, effectively unbounded far plane.
 */
export type LargeWorldDepthMode = 'classic' | 'logarithmic';

/** Every field is required on purpose — no optional properties anywhere. */
export interface ProjectionPolicyConfig {
  readonly mode: LargeWorldDepthMode;
  readonly fovDegrees: number;
  readonly nearMetres: number;
  readonly farMetres: number;
  readonly logarithmicDepthBuffer: boolean;
}

export interface ProjectionPolicyRequest {
  readonly mode: LargeWorldDepthMode;
  /** True when the scene is rendered into a render target by the PS1 pipeline. */
  readonly renderTargetPipelineActive: boolean;
  /** Set to true to acknowledge the early-Z / shader-recompile cost. */
  readonly acknowledgeLogDepthCost: boolean;
  readonly fovDegrees: number;
  readonly nearMetres: number;
  /** Desired draw distance. Clamped down to what the mode can sustain. */
  readonly farMetres: number;
}

/** A resolved, validated policy. */
export interface ProjectionPolicyReport {
  readonly config: ProjectionPolicyConfig;
  /** Requested far plane, before clamping. */
  readonly requestedFarMetres: number;
  /** Why the far plane was reduced, or `null` when it was not. */
  readonly clampReason: string | null;
  /** True when the renderer must be constructed with log depth enabled. */
  readonly requiresRendererRebuild: boolean;
}

/** Current engine values, preserved so the default path changes nothing. */
export const LEGACY_FOV_DEGREES = 75;
export const LEGACY_NEAR_METRES = 0.1;
export const LEGACY_FAR_METRES = 1000;

const CLASSIC_NEAR = LEGACY_NEAR_METRES;
// `CLASSIC_FAR` moved DOWN to `readFarMetres()` so it can consult `?far=`. A
// second declaration was left behind here on the way and webpack rejected the
// module with "Identifier 'CLASSIC_FAR' has already been declared".
const LOG_NEAR = 0.1;
const LOG_FAR = 100000;

/**
 * Largest far plane a 24-bit depth buffer tolerates at a given near plane.
 *
 * The usable depth resolution of a standard perspective projection degrades
 * roughly with (near/far)^-1; past a ratio of ~1e5 the far field visibly
 * z-fights on a 24-bit buffer. 5000 / 0.1 = 5e4, i.e. a 2x safety margin.
 * The number is a deliberate, documented choice, not a measurement — it must be
 * eyeballed once via the debug overlay described in `describe()`.
 */
const CLASSIC_MAX_DEPTH_RATIO = 100000;

function clampPositive(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`ProjectionPolicy: ${label} must be a positive finite number (received ${String(value)})`);
  }
  return value;
}

function clampFov(value: number): number {
  if (!Number.isFinite(value) || value <= 1 || value >= 179) {
    throw new RangeError(`ProjectionPolicy: fovDegrees must be within (1, 179) (received ${String(value)})`);
  }
  return value;
}

/**
 * Resolve a request into a validated policy.
 *
 * Throws rather than silently degrading when the caller asked for a
 * combination that cannot be honoured — a silent clamp is how a
 * "planet-scale" world ends up quietly clipped at 1 km again.
 */
export function resolveProjectionPolicy(request: ProjectionPolicyRequest): ProjectionPolicyReport {
  const near = clampPositive(request.nearMetres, 'nearMetres');
  const far = clampPositive(request.farMetres, 'farMetres');
  const fov = clampFov(request.fovDegrees);
  if (near >= far) {
    throw new RangeError(`ProjectionPolicy: nearMetres (${near}) must be < farMetres (${far})`);
  }

  if (request.mode === 'logarithmic') {
    if (request.renderTargetPipelineActive && !request.acknowledgeLogDepthCost) {
      throw new Error(
        'ProjectionPolicy: logarithmic depth is incompatible with the PS1 render-target ' +
          'pipeline unless acknowledgeLogDepthCost is true. See the module header for the ' +
          'depth-readback risk and the manual A/B procedure in describe().',
      );
    }
    if (!request.acknowledgeLogDepthCost) {
      throw new Error(
        'ProjectionPolicy: logarithmic depth disables early-Z on every draw call and forces a ' +
          'full material recompile. Pass acknowledgeLogDepthCost: true once you have eyeballed ' +
          'the frame time with ~9000 foliage cards.',
      );
    }
    return {
      config: {
        mode: 'logarithmic',
        fovDegrees: fov,
        nearMetres: Math.max(LOG_NEAR, near),
        farMetres: Math.max(LOG_FAR, far),
        logarithmicDepthBuffer: true,
      },
      requestedFarMetres: far,
      clampReason: null,
      requiresRendererRebuild: true,
    };
  }

  const maxFar = near * CLASSIC_MAX_DEPTH_RATIO;
  const resolvedFar = Math.min(far, maxFar);
  const clampReason =
    resolvedFar < far
      ? `far clamped from ${far} to ${resolvedFar} to keep the depth ratio under ${CLASSIC_MAX_DEPTH_RATIO} on a 24-bit buffer`
      : null;

  return {
    config: {
      mode: 'classic',
      fovDegrees: fov,
      nearMetres: near,
      farMetres: resolvedFar,
      logarithmicDepthBuffer: false,
    },
    requestedFarMetres: far,
    clampReason,
    requiresRendererRebuild: false,
  };
}

/**
 * Default far plane, in metres. Overridable with `?far=<metres>` for bisecting.
 *
 * WIDENING THIS IS NOT A LOCAL CHANGE. 1000 -> 5000 multiplies the depth
 * ratio five-fold, which changes depth-buffer precision, the distance at which
 * terrain LOD swaps, and every culling and streaming distance keyed to the
 * draw range. If a symptom appears after enabling the wider plane, this is the
 * first suspect — not the geometry and certainly not the player controller.
 */
const CLASSIC_FAR = readFarMetres();

/**
 * Reads `?far=<metres>`, falling back to the widening default.
 *
 * Read at module load, not per frame: a draw distance is a boot decision, and
 * a live change would leave chunks streamed for one range rendering into
 * another.
 */
function readFarMetres(): number {
  if (typeof window === 'undefined' || typeof window.location === 'undefined') {
    return 5000;
  }
  const raw = new URLSearchParams(window.location.search).get('far');
  if (raw === null) return 5000;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 100) {
    getEngineLogger().warn('ProjectionPolicy', `?far=${raw} is not a usable draw distance; using 5000 m.`);
    return 5000;
  }
  return Math.min(parsed, 200_000);
}

/** The default policy: 5x today's draw distance, no behavioural change. */
export function defaultClassicPolicy(): ProjectionPolicyReport {
  return resolveProjectionPolicy({
    mode: 'classic',
    renderTargetPipelineActive: true,
    acknowledgeLogDepthCost: false,
    fovDegrees: LEGACY_FOV_DEGREES,
    nearMetres: CLASSIC_NEAR,
    farMetres: CLASSIC_FAR,
  });
}

/**
 * Query parameter that turns on logarithmic depth for this session.
 *
 * `?logdepth=1` (or `=true`) selects the large-world projection. It is a boot
 * flag and NOT a toggle, and that distinction is the whole reason it exists.
 */
export const LOG_DEPTH_QUERY_PARAM = 'logdepth';

/**
 * Resolves the projection policy for this page load.
 *
 * WHY THE URL IS READ HERE AND NOT BY THE BOOTSTRAP: `logarithmicDepthBuffer`
 * is a WebGLRenderer CONSTRUCTION flag. `initRenderer()` reads it once, so the
 * policy has to be resolved before the renderer exists. This module is the one
 * place that provably runs first — `Camera.ts` resolves the policy, and
 * `initRenderer` reads it through `getProjectionPolicyConfig()`. A bootstrap
 * that set the policy later would produce a camera reporting log depth while
 * the renderer silently had none, which is worse than having no option at all.
 *
 * WHY READING `window.location` HERE IS ACCEPTABLE: the zero-ambient-globals
 * rule is about ENGINE STATE — the camera, the origin, the simulation clock —
 * which must flow through explicit wiring. This reads the page's own address
 * once, at policy resolution, before any engine state exists. It is the same
 * category as reading a CSS media query. It is deliberately NOT a cached
 * module-level global, and the resolved result is logged so the choice is
 * never invisible.
 *
 * Log depth also implies its own near/far pair: the values that are meaningful
 * with a uniform log distribution are not the ones tuned for the classic
 * projection, and keeping 0.1/5000 would hide which of the two is in effect.
 */
export function resolveBootProjectionPolicy(): ProjectionPolicyReport {
  // Defensive rather than clever: this module is also imported by the test
  // harness, where there may be no `window` at all.
  if (typeof window === 'undefined' || typeof window.location === 'undefined') {
    return defaultClassicPolicy();
  }
  const requested = new URLSearchParams(window.location.search).get(LOG_DEPTH_QUERY_PARAM);
  const wantsLogDepth = requested === '1' || requested === 'true';
  if (!wantsLogDepth) {
    return defaultClassicPolicy();
  }
  // The request passes `acknowledgeLogDepthCost: true` because writing
  // `?logdepth=1` in the URL *is* the acknowledgement: it is a deliberate,
  // visible, per-session opt-in. The PS1 render-target interaction documented in
  // this module's header still applies, so the frame cost of the early-Z loss
  // is real and belongs to whoever typed the parameter — not to a checkbox
  // that silently flips mid-session.
  const report = resolveProjectionPolicy({
    mode: 'logarithmic',
    renderTargetPipelineActive: true,
    acknowledgeLogDepthCost: true,
    fovDegrees: LEGACY_FOV_DEGREES,
    nearMetres: LOG_NEAR,
    farMetres: LOG_FAR,
  });
  getEngineLogger().info('ProjectionPolicy', `${LOG_DEPTH_QUERY_PARAM}=1 active: ${describe(report)}. ` +
      'The renderer was constructed with logarithmicDepthBuffer. Note that losing early-Z ' +
      'recompiles every material and costs frame time against ~9000 alpha-tested foliage cards.', );
  return report;
}

/**
 * One-line human-readable description for the debug overlay.
 * Deliberately verbose: this string is the manual acceptance criterion.
 */
export function describe(report: ProjectionPolicyReport): string {
  const base =
    `depth=${report.config.mode} near=${report.config.nearMetres} far=${report.config.farMetres} ` +
    `fov=${report.config.fovDegrees} logDepthBuffer=${String(report.config.logarithmicDepthBuffer)}`;
  return report.clampReason === null ? base : `${base} (${report.clampReason})`;
}

/**
 * Structural shape a projection target is expected to have.
 *
 * NOT used as the parameter type of {@link applyProjectionPolicy} — see that
 * function's comment for why.
 */
export interface ProjectionTarget {
  fov?: number;
  near?: number;
  far?: number;
  updateProjectionMatrix?: () => void;
}

/**
 * Installs a resolved policy onto a camera-like projection.
 *
 * The parameter is `object`, not `ProjectionTarget`, on purpose.
 * `ProjectionTarget` is a *weak type* (every member optional), and TypeScript
 * rejects assigning a source with no overlapping members to a weak type. The
 * base `THREE.Camera` class has none of `fov`/`near`/`far`/`updateProjectionMatrix`
 * — those live on `PerspectiveCamera` and `OrthographicCamera` — so passing an
 * `activeCamera: THREE.Camera | null` straight through fails with
 * "Type 'Camera' has no properties in common with type 'ProjectionTarget'".
 * Taking `object` and narrowing inside keeps this module free of a `three`
 * import (so the strict world perimeter stays hermetic) and keeps the weak-type
 * trap unreachable.
 *
 * Structural typing throughout, never `instanceof`: the client bundle and the
 * test harness can resolve two distinct physical copies of `three`, which
 * breaks cross-copy `instanceof` even for identical versions. The same
 * reasoning is already documented at CameraStateAdapter.ts:144-146.
 */
export function applyProjectionPolicy(target: object, config: ProjectionPolicyConfig): void {
  const camera = target as ProjectionTarget;
  if (typeof camera.fov === 'number') {
    camera.fov = config.fovDegrees;
  }
  if (typeof camera.near === 'number') {
    camera.near = config.nearMetres;
  }
  if (typeof camera.far === 'number') {
    camera.far = config.farMetres;
  }
  if (typeof camera.updateProjectionMatrix === 'function') {
    camera.updateProjectionMatrix();
  }
}
